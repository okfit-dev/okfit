/**
 * The open Markdown documents that lie in no bundle and that the project lints (`[markdown] files`): what makes a document
 * one of them, its findings, and publishing them.
 *
 * @packageDocumentation
 */

import type { Git } from "@effected/git";
import { LspUri } from "@effected/lsp";
import { LineIndex } from "@effected/source";
import type { Diagnostic } from "@okfit/core";
import type { BundleSet, RepositoryLinter } from "@okfit/engine";
import {
	collect,
	describeFailure,
	isRepositoryFileTooLarge,
	lintsRepositoryFiles,
	repositoryCandidate,
	repositoryFiles,
	repositoryLinter,
} from "@okfit/engine";
import type { Duration, FileSystem, Scope } from "effect";
import { Effect, Option, Path, Result } from "effect";
import { hasBom, toBufferRange, withoutBom } from "../convert/bom.js";
import { toLspDiagnostic } from "../convert/diagnostic.js";
import { URI_OPTIONS } from "../convert/platform.js";
import { warn } from "../internal/logLine.js";
import type { LspTransportShape } from "../protocol/LspTransport.js";
import type { OpenDocument } from "./documents.js";
import type { SetResolution } from "./registry.js";
import { makeScheduler } from "./scheduler.js";

/**
 * One open document outside every bundle that the project lints.
 *
 * @internal
 */
export interface RepositoryDocument extends OpenDocument {
	/** Relative to the project root. */
	readonly file: string;
	/** The findings of a text of the document, given and placed without its byte order mark. */
	readonly findingsIn: (text: string) => Effect.Effect<ReadonlyArray<Diagnostic>>;
}

/**
 * The open documents that no bundle holds. A document the project does not lint, which is every one when its config has no
 * `[markdown] files`, is known here by its text alone: nothing is asked or published for it.
 *
 * @internal
 */
export interface RepositoryDocuments {
	/** A workspace folder's set was resolved: it says which documents the project lints, and by what config. */
	readonly onResolve: (folder: string, resolution: SetResolution) => Effect.Effect<void>;
	/** A workspace folder was dropped. */
	readonly onFolderDropped: (folder: string) => Effect.Effect<void>;
	/** A document no bundle holds was opened, or its buffer changed. */
	readonly record: (path: string, text: string, version: number) => Effect.Effect<void>;
	/** A document was closed, or a bundle holds it now: what was published for it is taken back. */
	readonly forget: (path: string) => Effect.Effect<void>;
	/** Files changed on disk, so which of them git lists may have too. */
	readonly refresh: Effect.Effect<void>;
	/** The open document at `path` when the project lints it. */
	readonly at: (path: string) => Effect.Effect<Option.Option<RepositoryDocument>>;
	/** Waits until what was scheduled has been published. */
	readonly settle: Effect.Effect<void>;
}

/** What one workspace folder's project lints outside its bundles. */
interface FolderScope {
	readonly set: BundleSet;
	readonly lint: RepositoryLinter;
	readonly candidate: (path: string) => string | undefined;
	/** The files as last listed; `undefined` until a document needs them. */
	files: ReadonlySet<string> | undefined;
}

interface Held {
	text: string;
	version: number;
	/** The text and the linter of what was last published, so the same is not judged twice. */
	judged: { readonly text: string; readonly lint: RepositoryLinter } | undefined;
	/** Findings are published for it. */
	shown: boolean;
	/** It is larger than the command line reads, so nothing is said of it here either. */
	tooLarge: boolean;
}

/**
 * Builds {@link RepositoryDocuments}.
 *
 * @remarks
 * Git is asked (`repositoryFiles`) when a document is opened or saved, when files changed on disk and when a folder is
 * resolved, and only while a document is open that the config's globs select. A keystroke judges the buffer and asks
 * nothing. Work is debounced as a bundle's is, on one scheduler. Closing the scope interrupts it.
 *
 * @internal
 */
export const makeRepositoryDocuments = (
	transport: LspTransportShape,
	options: { readonly delay: Duration.Input; readonly maxWait: Duration.Input },
): Effect.Effect<RepositoryDocuments, never, Git | FileSystem.FileSystem | Path.Path | Scope.Scope> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const context = yield* Effect.context<Git | FileSystem.FileSystem | Path.Path>();
		// Each is changed only between two yields, so a run and an event never see half a change.
		const scopes = new Map<string, FolderScope>();
		const open = new Map<string, Held>();

		/** The project that lints the document: the one whose root is nearest to it, when folders are nested. */
		const placeOf = (at: string): { readonly scope: FolderScope; readonly file: string } | undefined =>
			[...scopes.values()]
				.flatMap((scope) => {
					const file = scope.candidate(at);
					return file !== undefined && scope.files?.has(file) === true ? [{ scope, file }] : [];
				})
				.sort((a, b) => b.scope.set.projectRoot.length - a.scope.set.projectRoot.length)[0];

		const send = (at: string, diagnostics: ReadonlyArray<ReturnType<typeof toLspDiagnostic>>) =>
			transport.sendNotification("textDocument/publishDiagnostics", {
				uri: LspUri.fromPath(at, URI_OPTIONS),
				diagnostics,
			});

		const takeBack = (at: string, held: Held): Effect.Effect<void> => {
			held.judged = undefined;
			if (!held.shown) return Effect.void;
			held.shown = false;
			return send(at, []);
		};

		const listFiles = (scope: FolderScope) =>
			repositoryFiles(scope.set).pipe(
				Effect.map(({ files }): ReadonlySet<string> => new Set(files)),
				Effect.catch((error) =>
					Effect.as(
						warn(`okfit-lsp: Markdown outside the bundles of ${scope.set.projectRoot}: ${describeFailure(error)}`),
						new Set<string>(),
					),
				),
			);

		const judge = (at: string, held: Held) =>
			Effect.gen(function* () {
				const place = held.tooLarge ? undefined : placeOf(at);
				if (place === undefined) return yield* takeBack(at, held);
				const { lint } = place.scope;
				const { text } = held;
				if (held.judged?.text === text && held.judged.lint === lint) return;
				const source = withoutBom(text);
				const found = Result.getOrElse(yield* lint(place.file, source), () => []);
				// The document was closed or changed meanwhile: what comes next publishes.
				if (open.get(at) !== held || held.text !== text) return;
				const index = LineIndex.make(source);
				const diagnostics = collect([], found, []).map((finding) => {
					const lsp = toLspDiagnostic(finding, index);
					return { ...lsp, range: toBufferRange(lsp.range, hasBom(text)) };
				});
				held.judged = { text, lint };
				if (!held.shown && diagnostics.length === 0) return;
				held.shown = diagnostics.length > 0;
				yield* send(at, diagnostics);
			});

		const scheduler = yield* makeScheduler({
			...options,
			run: (tier) =>
				Effect.gen(function* () {
					if (tier === "full")
						for (const scope of scopes.values())
							if ([...open.keys()].some((at) => scope.candidate(at) !== undefined))
								scope.files = yield* listFiles(scope);
					for (const [at, held] of [...open]) yield* judge(at, held);
				}).pipe(Effect.provideContext(context)),
		});

		/** Whether some folder's globs select the document; git may still ignore it. */
		const isSelected = (at: string): boolean => [...scopes.values()].some((scope) => scope.candidate(at) !== undefined);

		/** Whether a document is open that some folder's globs select. */
		const isWanted = (): boolean => [...open.keys()].some(isSelected);

		/**
		 * After the folders changed: a document none selects any more is taken back now, before a bundle that holds it publishes
		 * for it, and the rest are listed and judged again.
		 */
		const rescoped = Effect.gen(function* () {
			for (const [at, held] of [...open]) if (!isSelected(at)) yield* takeBack(at, held);
			if (isWanted()) yield* scheduler.schedule("full");
		});

		return {
			onResolve: (folder, resolution) =>
				Effect.suspend(() => {
					const before = scopes.get(folder);
					if (resolution._tag === "Failed" || !lintsRepositoryFiles(resolution.set)) {
						scopes.delete(folder);
						return before === undefined ? Effect.void : rescoped;
					}
					const { set } = resolution;
					if (before?.set === set) return Effect.void;
					scopes.set(folder, {
						set,
						lint: repositoryLinter(set),
						candidate: repositoryCandidate(set, path),
						// The last listing serves the code actions of a document until the new one is made.
						files: before?.files,
					});
					return rescoped;
				}),
			onFolderDropped: (folder) => Effect.suspend(() => (scopes.delete(folder) ? rescoped : Effect.void)),
			record: (at, text, version) =>
				Effect.suspend(() => {
					const held = open.get(at);
					const tooLarge = isRepositoryFileTooLarge(text);
					if (held === undefined) open.set(at, { text, version, judged: undefined, shown: false, tooLarge });
					else Object.assign(held, { text, version, tooLarge });
					if (!isSelected(at)) return Effect.void;
					return scheduler.schedule(held === undefined ? "full" : "edit");
				}),
			forget: (at) =>
				Effect.suspend(() => {
					const held = open.get(at);
					open.delete(at);
					return held === undefined ? Effect.void : takeBack(at, held);
				}),
			refresh: Effect.suspend(() => (isWanted() ? scheduler.schedule("full") : Effect.void)),
			at: (at) =>
				Effect.sync(() => {
					const held = open.get(at);
					const place = held === undefined || held.tooLarge ? undefined : placeOf(at);
					return held === undefined || place === undefined
						? Option.none()
						: Option.some({
								file: place.file,
								text: held.text,
								version: held.version,
								findingsIn: (text) =>
									Effect.map(place.scope.lint(place.file, text), (found) => Result.getOrElse(found, () => [])),
							});
				}),
			settle: scheduler.settle,
		} satisfies RepositoryDocuments;
	});
