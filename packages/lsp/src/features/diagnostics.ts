/**
 * Diagnostics publishing: document events and watched-file changes schedule a
 * debounced whole-bundle revalidate, and each revalidate publishes one
 * `textDocument/publishDiagnostics` per document URI whose diagnostics changed, carrying that URI's whole current set.
 *
 * @packageDocumentation
 */

import { LspUri } from "@effected/lsp";
import type { RenderedDiagnostic, RevalidateTier } from "@okfit/engine";
import { describeFailure, untrustedLine } from "@okfit/engine";
import type { Scope } from "effect";
import { DateTime, Effect, Fiber, Option, Path } from "effect";
import { bomAt, toBufferRange } from "../convert/bom.js";
import { sourceIndexOf, toLspDiagnostic } from "../convert/diagnostic.js";
import { URI_OPTIONS } from "../convert/platform.js";
import { logLine, warn } from "../internal/logLine.js";
import { isUnder, respellUnder } from "../internal/paths.js";
import type { LspTransportShape } from "../protocol/LspTransport.js";
import type { LspDiagnostic } from "../protocol/types.js";
import type { OpenDocument, OpenDocuments } from "../session/documents.js";
import { makeDocumentMemory } from "../session/documents.js";
import type { SessionHandle, SessionRegistryShape, SetResolution } from "../session/registry.js";
import type { RepositoryDocuments } from "../session/repository.js";
import type { DocumentEvent } from "./documentSync.js";
import { UNPLACED, setReportFor } from "./setReport.js";

/**
 * The diagnostics feature a server wires onto document sync and
 * `workspace/didChangeWatchedFiles`.
 *
 * @internal
 */
export interface DiagnosticsFeature {
	/** Updates the owning session's overlay and open-document memory, then schedules a revalidate; a document outside every bundle root is ignored. */
	readonly onDocumentEvent: (event: DocumentEvent) => Effect.Effect<void>;
	/**
	 * Absolute paths. A config file change goes to the window as one event (`registry.configChanged`): a config that
	 * fails to load keeps serving its last good value and is published as a diagnostic on the file, one that loads
	 * installs fresh handles for the roots whose entry changed. Every live session is then scheduled for a full
	 * revalidate. A folder whose set failed to resolve is resolved again when a path under it changes, as is one
	 * with a bundle or checkout that appeared or vanished.
	 */
	readonly onWatchedFiles: (paths: ReadonlyArray<string>) => Effect.Effect<void>;
	/**
	 * The user's profile-code grants file changed (`okfit trust`, `okfit untrust`), or a user or system config file did: every
	 * workspace folder is resolved again, so each profile is judged against them as they are now, and every live bundle is
	 * validated in full.
	 */
	readonly onUserFilesChanged: Effect.Effect<void>;
	/**
	 * The folders or a folder's set changed, so an open document may have left its bundle or entered one: each that did is
	 * given, as its buffer is, to the one that serves it now. The editor sends no event for it.
	 */
	readonly onSetsChanged: Effect.Effect<void>;
	/**
	 * A config read that took too long has ended: the folders that could not be read are resolved again
	 * (`registry.refreshStalled`, which gives up on one that is always late), and once one can be read its bundles are
	 * validated and each open document given to the one that serves it now, one edited meanwhile included.
	 */
	readonly onReadAgain: Effect.Effect<void>;
	/** The open-document memory `onDocumentEvent` records into: each open buffer's current text and version, for the features that compute edits against it. */
	readonly documents: OpenDocuments;
}

/**
 * The registry's scheduler callback: read now, revalidate, publish once per
 * document URI whose diagnostics changed.
 *
 * @internal
 */
export type RevalidatePublisher = (handle: SessionHandle, tier: RevalidateTier) => Effect.Effect<void>;

/**
 * `makeRevalidatePublisher`'s result: the `RevalidatePublisher` a
 * `SessionRegistry` calls back into as `onRevalidate`, plus `clear` for its
 * `onDispose`.
 *
 * @internal
 */
export interface DiagnosticsPublisher {
	readonly publish: RevalidatePublisher;
	/** Publishes `[]` for every URI `root`'s session last published non-empty, then forgets `root`. A root with nothing remembered is a no-op. */
	readonly clear: (root: string) => Effect.Effect<void>;
	/**
	 * Publishes the findings of `folder`'s bundle set itself (`setReportFor`, with the window's `rejections` of config
	 * files) on the files they name, sending only the URIs whose set changed and `[]` for a URI that no longer has one.
	 * Remembered per folder, apart from the bundle roots, so a bundle's `clear` never clears it and it never clears a
	 * bundle's. A URI two folders both report on carries each distinct finding once.
	 */
	readonly publishSet: (
		folder: string,
		resolution: SetResolution,
		rejections?: ReadonlyArray<RenderedDiagnostic>,
	) => Effect.Effect<void>;
	/** Publishes `[]` for every URI `folder`'s set report last published and forgets the folder. */
	readonly clearSet: (folder: string) => Effect.Effect<void>;
}

/**
 * What a publisher needs from the registry, built after it (the registry takes the publisher as a constructor option):
 * read lazily, so a publisher built without it validates what the window holds without resolving the folder first.
 *
 * @internal
 */
export interface PublisherLinks {
	/** The session registry, once built. */
	readonly registry: () => SessionRegistryShape | undefined;
}

/**
 * Builds a `DiagnosticsPublisher` a `SessionRegistry` is constructed
 * with (`publish` as `onRevalidate`, `clear` composed into `onDispose`). Per
 * session root, remembers the URIs last published non-empty -- added when a
 * publish's diagnostics are non-empty, dropped when they are `[]` -- so
 * `clear` knows exactly what to take back. A bundle-level diagnostic
 * (engine file `""`) publishes against the bundle root's `index.md`, together
 * with that file's own diagnostics in one notification, and is remembered
 * under that URI like any other. A failed revalidate logs a
 * warning and publishes nothing; a refused one (a checkout whose own git config is refused) clears what the root had
 * published and publishes the finding on its root `index.md`. Built before the registry, since the
 * registry needs `publish`/`clear` as constructor options and `clear` must
 * already exist for the registry's `onDispose` to close over.
 *
 * Ranges are the editor's: a URI whose open buffer starts with a BOM has its line-0 positions one character
 * further right (`convert/bom.ts`), `documents` being where that is read. The publisher remembers the BOM state
 * each URI was last sent with and resends a URI whose state changed (a file opened with a BOM, or closed), even
 * when the engine's diagnostics for it did not.
 *
 * Build it in the scope the registry is built in, before the registry: a full revalidate resolves its folder on a
 * fiber of that scope, and the scope then ends that fiber before it disposes of what the registry holds.
 *
 * @internal
 */
export const makeRevalidatePublisher = (
	transport: LspTransportShape,
	documents: OpenDocuments,
	links?: PublisherLinks,
): Effect.Effect<DiagnosticsPublisher, never, Path.Path | Scope.Scope> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const scope = yield* Effect.scope;
		// Mutated only from synchronous, no-yield-point blocks (`remember`, `clear`'s read), so concurrent
		// publishes for different bundle roots never interleave a read with a write.
		const remembered = new Map<string, Set<string>>();
		// The BOM state each URI was last published with (absent: no BOM); read and written on the same terms.
		const sentWithBom = new Map<string, boolean>();

		const remember = (root: string, uri: string, isEmpty: boolean): void => {
			const current = remembered.get(root) ?? new Set<string>();
			if (isEmpty) current.delete(uri);
			else current.add(uri);
			if (current.size === 0) remembered.delete(root);
			else remembered.set(root, current);
		};

		// Bundle roots whose last revalidate was refused: their root `index.md` carries the refusal finding.
		const refusedRoots = new Set<string>();

		/**
		 * Sends one file's whole set (already in the editor's coordinates) and remembers it. Uninterruptible as one unit:
		 * the send must land before `remember` is updated, or a `Scope.close` (a dispose) interrupting this fiber
		 * between the two could delete a URI from the remembered set without the client ever having received the `[]` that
		 * justified the deletion -- `clear` would then never re-send it, leaving the client with a stale diagnostic forever.
		 */
		const sendDiagnostics = (
			root: string,
			target: string,
			diagnostics: ReadonlyArray<LspDiagnostic>,
			bom: boolean,
		): Effect.Effect<void> => {
			const uri = LspUri.fromPath(target, URI_OPTIONS);
			return Effect.uninterruptible(
				Effect.gen(function* () {
					yield* transport.sendNotification("textDocument/publishDiagnostics", { uri, diagnostics });
					remember(root, uri, diagnostics.length === 0);
					sentWithBom.set(uri, bom);
				}),
			);
		};

		/**
		 * A full revalidate resolves its folder first, and a handle the resolution replaced is the one it publishes for. The
		 * resolution runs on a fiber of its own, never interrupted: it may release this very root, and releasing closes the
		 * scope of the chain that is running this revalidate, which must be free to end (the join is interruptible) rather
		 * than wait on the release that waits on it. The fiber belongs to the publisher's scope, so closing that waits for a
		 * resolution under way and none starts after it. `undefined` stops the revalidate: the root is no longer served.
		 */
		const resolvedHandle = (handle: SessionHandle): Effect.Effect<SessionHandle | undefined> =>
			Effect.gen(function* () {
				const registry = links?.registry();
				if (registry === undefined) return handle;
				const refreshing = yield* Effect.forkIn(Effect.uninterruptible(registry.refreshRoot(handle)), scope);
				const refreshed = yield* Fiber.join(refreshing);
				if (Option.isNone(refreshed)) return undefined;
				return (yield* registry.sessions).find((live) => live.bundleRoot === handle.bundleRoot);
			});

		const publish: RevalidatePublisher = (scheduled, tier) =>
			Effect.gen(function* () {
				const handle = tier === "full" ? yield* resolvedHandle(scheduled) : scheduled;
				if (handle === undefined) return;
				const now = yield* DateTime.now;
				const outcome = yield* handle.session.revalidate({ now, tier });
				if (outcome._tag === "Unknown") return;
				if (outcome._tag === "Failed") {
					yield* warn(`okfit-lsp: revalidate failed for ${handle.bundleRoot}: ${describeFailure(outcome.error)}`);
					return;
				}
				if (outcome._tag === "Refused") {
					// A checkout whose own git config is refused is that bundle's finding on its root `index.md`, not a failed
					// revalidate. Everything else the root published is taken back first: the engine holds no result for it, and
					// its next successful revalidate reports every file again, the root `index.md` included, which clears this one.
					const target = path.join(handle.bundleRoot, "index.md");
					const { file, code, severity, message } = outcome.finding;
					const lsp = toLspDiagnostic(
						{ file, code, severity, source: "core.lint", message: untrustedLine(message) },
						undefined,
					);
					const bom = yield* bomAt(documents, target);
					yield* retire(handle.bundleRoot, LspUri.fromPath(target, URI_OPTIONS));
					yield* sendDiagnostics(
						handle.bundleRoot,
						target,
						[bom ? { ...lsp, range: toBufferRange(lsp.range, bom) } : lsp],
						bom,
					);
					refusedRoots.add(handle.bundleRoot);
					return;
				}
				const { changed, current, bundle } = outcome;
				// publishDiagnostics replaces a URI's whole set, so each URI is sent once with the union of
				// every engine key that lands on it: a bundle-level diagnostic ("") shares the root
				// index.md's URI with that file's own, and either one changing must resend both.
				const rootIndex = path.join(handle.bundleRoot, "index.md");
				const targets = new Map<string, { readonly keys: ReadonlyArray<string> }>();
				const addTarget = (file: string): void => {
					const target = file === "" ? rootIndex : path.join(handle.bundleRoot, file);
					targets.set(target, {
						keys: target === rootIndex ? ["index.md", ""] : [file],
					});
				};
				for (const file of changed.keys()) addTarget(file);
				// The refusal finding is still on the root `index.md` until this revalidate resends it.
				if (refusedRoots.delete(handle.bundleRoot)) addTarget("");
				// A file whose buffer gained or lost a BOM since it was last sent: its ranges moved though its set did not.
				for (const [file, entries] of current) {
					if (entries.length === 0) continue;
					const target = file === "" ? rootIndex : path.join(handle.bundleRoot, file);
					if (targets.has(target)) continue;
					const uri = LspUri.fromPath(target, URI_OPTIONS);
					if ((yield* bomAt(documents, target)) !== (sentWithBom.get(uri) ?? false)) addTarget(file);
				}
				yield* Effect.forEach(
					targets.entries(),
					([target, { keys }]) =>
						Effect.gen(function* () {
							const bom = yield* bomAt(documents, target);
							const diagnostics = keys.flatMap((key) => {
								const index = sourceIndexOf(bundle, key);
								return (current.get(key) ?? []).map((diagnostic) => {
									// Another repository's text: one plain line, never a client's Markdown or a bidi override.
									const lsp = toLspDiagnostic(
										handle.own ? diagnostic : { ...diagnostic, message: untrustedLine(diagnostic.message) },
										index,
									);
									return bom ? { ...lsp, range: toBufferRange(lsp.range, bom) } : lsp;
								});
							});
							yield* sendDiagnostics(handle.bundleRoot, target, diagnostics, bom);
						}),
					{ discard: true },
				);
			});

		/**
		 * Publishes `[]` for every URI `root` last published non-empty but `keep`, and forgets every URI of the root,
		 * `keep` included: the caller sends `keep`'s own set next, and that send remembers it again. The sends are
		 * uninterruptible like `sendDiagnostics`, since what is forgotten here is already gone when they begin.
		 */
		const retire = (root: string, keep?: string): Effect.Effect<void> => {
			const uris = [...(remembered.get(root) ?? [])].filter((uri) => uri !== keep);
			remembered.delete(root);
			for (const uri of uris) sentWithBom.delete(uri);
			// URIs last sent as [] are not in `remembered`; drop every entry under the root so none leak.
			for (const uri of [...sentWithBom.keys()]) {
				const target = LspUri.toPath(uri, URI_OPTIONS);
				if (Option.isSome(target) && isUnder(root, target.value)) sentWithBom.delete(uri);
			}
			return Effect.uninterruptible(
				Effect.forEach(
					uris,
					(uri) => transport.sendNotification("textDocument/publishDiagnostics", { uri, diagnostics: [] }),
					{ discard: true },
				),
			);
		};

		const clear = (root: string): Effect.Effect<void> => {
			refusedRoots.delete(root);
			return retire(root);
		};

		// The set report: what each folder reports per URI, and the signature last sent for each URI (a URI two folders report
		// on is sent once, with each distinct finding once, and cleared only when no folder reports on it).
		const setFindings = new Map<string, Map<string, ReadonlyArray<LspDiagnostic>>>();
		const setSent = new Map<string, string>();
		/** The last unplaced-finding warning logged per folder, so the same one is not logged again. */
		const unplacedLogged = new Map<string, string>();

		/** Sends the URIs whose merged findings differ from what was last sent, then remembers what was sent. */
		const syncSetUris = (uris: Iterable<string>): Effect.Effect<void> => {
			const sends: Array<{ readonly uri: string; readonly diagnostics: ReadonlyArray<LspDiagnostic> }> = [];
			const signatures = new Map<string, string | undefined>();
			for (const uri of new Set(uris)) {
				const merged: Array<LspDiagnostic> = [];
				const seen = new Set<string>();
				for (const report of setFindings.values()) {
					for (const diagnostic of report.get(uri) ?? []) {
						const signature = JSON.stringify(diagnostic);
						if (seen.has(signature)) continue;
						seen.add(signature);
						merged.push(diagnostic);
					}
				}
				const signature = merged.length === 0 ? undefined : JSON.stringify(merged);
				if (setSent.get(uri) === signature) continue;
				sends.push({ uri, diagnostics: merged });
				signatures.set(uri, signature);
			}
			// Remember what was sent in the same uninterruptible step as the send, as the bundle publish does.
			return Effect.uninterruptible(
				Effect.gen(function* () {
					yield* Effect.forEach(sends, (send) => transport.sendNotification("textDocument/publishDiagnostics", send), {
						discard: true,
					});
					for (const [uri, signature] of signatures) {
						if (signature === undefined) setSent.delete(uri);
						else setSent.set(uri, signature);
					}
				}),
			);
		};

		const publishSet = (
			folder: string,
			resolution: SetResolution,
			rejections: ReadonlyArray<RenderedDiagnostic> = [],
		): Effect.Effect<void> =>
			Effect.gen(function* () {
				const report = setReportFor(folder, resolution, path, rejections);
				// Why a profile's or a rule module's code did not run, for the finding that says so: each hold is the text its finding quotes.
				const holds =
					resolution._tag === "Resolved"
						? [...resolution.set.bundles, ...(resolution.set.ruleModules ?? [])].flatMap(({ held }) =>
								held === undefined ? [] : [held],
							)
						: [];
				const heldFor = (finding: RenderedDiagnostic) =>
					finding.code === "profile-code-skipped" || finding.code === "markdown-rules-skipped"
						? holds.find((held) => finding.message.includes(held.because))
						: undefined;
				const unplaced = report.get(UNPLACED);
				if (unplaced === undefined) {
					unplacedLogged.delete(folder);
				} else {
					// Warned about once per folder and message: a resolution repeats on every open, save and watched event.
					const line = logLine(
						`okfit-lsp: ${unplaced.length} finding(s) of the bundle set for ${folder} name no file to publish on: ${unplaced.map((finding) => finding.message).join("; ")}`,
					);
					if (unplacedLogged.get(folder) !== line) {
						unplacedLogged.set(folder, line);
						yield* Effect.logWarning(line);
					}
				}
				const before = setFindings.get(folder);
				const after = new Map<string, ReadonlyArray<LspDiagnostic>>();
				for (const [target, findings] of report) {
					if (target === UNPLACED) continue;
					after.set(
						LspUri.fromPath(target, URI_OPTIONS),
						findings.map((finding) => toLspDiagnostic(finding, undefined, heldFor(finding))),
					);
				}
				if (after.size === 0) setFindings.delete(folder);
				else setFindings.set(folder, after);
				yield* syncSetUris([...after.keys(), ...(before?.keys() ?? [])]);
			});

		const clearSet = (folder: string): Effect.Effect<void> => {
			const before = setFindings.get(folder);
			setFindings.delete(folder);
			unplacedLogged.delete(folder);
			return before === undefined ? Effect.void : syncSetUris(before.keys());
		};

		return { publish, clear, publishSet, clearSet };
	});

/** An open document's buffer, and the bundle that has it. */
interface OpenBuffer extends OpenDocument {
	home: { readonly root: string; readonly path: string } | undefined;
}

/**
 * Builds a {@link DiagnosticsFeature} over `registry`. Open and save
 * schedule the `full` tier, change and close the `edit` tier. Open and save
 * also retry a folder whose config failed to load. Open-document memory
 * (`session/documents.ts`) is registry-wide, not per-folder: ownership of a
 * path shifts with the workspace folder set. A document no bundle holds is
 * given to `outside`, which publishes for one the project lints.
 *
 * @internal
 */
export const makeDiagnosticsFeature = (
	registry: SessionRegistryShape,
	outside?: RepositoryDocuments,
): Effect.Effect<DiagnosticsFeature> =>
	Effect.gen(function* () {
		const documents = yield* makeDocumentMemory();
		/** Paths under a workspace folder that no served bundle contains, as of the last resolve; cleared by a watched change. */
		const unserved = new Set<string>();
		/** Every open document as the editor names it, and the bundle it was last given to: none for one outside them all. */
		const open = new Map<string, OpenBuffer>();

		/** Whether the document is with `owner` already. */
		const isWith = (buffer: OpenBuffer, owner: Option.Option<SessionHandle>): boolean =>
			buffer.home?.root === Option.getOrUndefined(owner)?.bundleRoot;

		/** Gives an open document to the bundle that serves it now, or to `outside`, and takes it from where it was. */
		const place = (at: string, buffer: OpenBuffer, owner: Option.Option<SessionHandle>): Effect.Effect<void> =>
			Effect.gen(function* () {
				const before = buffer.home;
				const root = Option.isNone(owner) ? undefined : owner.value.bundleRoot;
				if (before !== undefined && before.root !== root) {
					buffer.home = undefined;
					yield* documents.forget(before.path);
					const left = (yield* registry.sessions).find(({ bundleRoot }) => bundleRoot === before.root);
					if (left !== undefined) {
						yield* left.session.close(before.path);
						yield* left.scheduler.schedule("edit");
					}
				}
				if (Option.isNone(owner)) return yield* outside?.record(at, buffer.text, buffer.version) ?? Effect.void;
				yield* outside?.forget(at) ?? Effect.void;
				const { bundleRoot, entry, session } = owner.value;
				// One file, one key: a document reached through a link is kept under the bundle root's spelling.
				const path = respellUnder(entry, at);
				yield* buffer.home === undefined
					? session.open(path, buffer.text, buffer.version)
					: session.change(path, buffer.text, buffer.version);
				buffer.home = { root: bundleRoot, path };
				yield* documents.record(path, buffer.text, buffer.version);
			});

		const onDocumentEvent = (event: DocumentEvent): Effect.Effect<void> =>
			Effect.gen(function* () {
				if (event.kind === "open" || event.kind === "save") {
					// The full-tier triggers resolve the folder's bundle set afresh, so a fixed config recovers on the next one.
					unserved.delete(event.path);
					yield* registry.allowRetries(event.path);
					const found = yield* registry.sessionFor(event.path, { resolve: true });
					if (event.kind === "open")
						open.set(event.path, { text: event.text, version: event.version, home: undefined });
					const buffer = open.get(event.path);
					// A save changes no text: only a document that moved has to be given to its bundle.
					if (buffer !== undefined && (event.kind === "open" || !isWith(buffer, found.handle)))
						yield* place(event.path, buffer, found.handle);
					if (Option.isSome(found.handle)) return yield* found.handle.value.scheduler.schedule("full");
					return yield* outside?.refresh ?? Effect.void;
				}
				let owner = yield* registry.sessionAt(event.path);
				if (Option.isNone(owner) && !unserved.has(event.path)) {
					// A document the folder set gained after it was opened, or a first edit of a file nothing resolved yet:
					// resolve once. A document no bundle serves is remembered, so a keystroke burst in one resolves no set.
					const found = yield* registry.sessionFor(event.path, { resolve: true });
					owner = found.handle;
					if (Option.isNone(owner) && found.resolution !== undefined) unserved.add(event.path);
				}
				if (event.kind === "change") {
					const buffer: OpenBuffer = open.get(event.path) ?? { text: "", version: 0, home: undefined };
					open.set(event.path, Object.assign(buffer, { text: event.text, version: event.version }));
					yield* place(event.path, buffer, owner);
				} else {
					open.delete(event.path);
					yield* outside?.forget(event.path) ?? Effect.void;
					if (Option.isSome(owner)) {
						const path = respellUnder(owner.value.entry, event.path);
						yield* owner.value.session.close(path);
						yield* documents.forget(path);
					}
				}
				if (Option.isSome(owner)) yield* owner.value.scheduler.schedule("edit");
			});

		/** Gives each open document that left its bundle or entered one to the bundle that serves it now, but those that wait. */
		const placeMoved = Effect.fnUntraced(function* (waits: (at: string) => boolean) {
			for (const [at, buffer] of [...open]) {
				const live = yield* registry.sessionAt(at);
				if (Option.isSome(live) && isWith(buffer, live)) continue;
				if (Option.isNone(live) && waits(at)) continue;
				const owner = Option.isSome(live) ? live : yield* registry.sessionFor(at);
				if (isWith(buffer, owner)) continue;
				yield* place(at, buffer, owner);
				if (Option.isSome(owner)) yield* owner.value.scheduler.schedule("full");
			}
		});

		const onSetsChanged: Effect.Effect<void> = placeMoved(() => false);

		const onWatchedFiles = (paths: ReadonlyArray<string>): Effect.Effect<void> =>
			Effect.gen(function* () {
				unserved.clear();
				yield* registry.allowRetries();
				// A config file that changed or vanished is one window event: a config that fails to load keeps its last good
				// value and is published on the file, one that loads installs fresh handles for the roots it changed.
				yield* registry.configChanged(paths);
				yield* outside?.refresh ?? Effect.void;
				// A set can also change without any config file being touched: a bundle or checkout that came or went, or a
				// folder whose set failed to resolve (fixing its config, or anything under it, retries it).
				// A failed one that this event resolved already failed again.
				const outdated = yield* registry.outdated;
				const failed = (yield* registry.failed).filter((folder) => outdated.includes(folder));
				const moved = yield* registry.moved(paths);
				const folders = (yield* registry.folders).filter(
					(folder) =>
						moved.includes(folder) || (failed.includes(folder) && paths.some((changed) => isUnder(folder, changed))),
				);
				yield* registry.refreshFolders(folders);
				const live = yield* registry.sessions;
				yield* Effect.forEach(live, (handle) => handle.scheduler.schedule("full"), { discard: true });
			});

		/**
		 * The user's profile-code grants file (`okfit trust` or `okfit untrust` ran) or a user or system config file changed: every
		 * folder is resolved again, which judges each profile against them as they are now, and every live bundle is validated in full.
		 */
		const onUserFilesChanged: Effect.Effect<void> = Effect.gen(function* () {
			unserved.clear();
			yield* registry.allowRetries();
			yield* registry.refreshFolders(yield* registry.folders);
			const live = yield* registry.sessions;
			yield* Effect.forEach(live, (handle) => handle.scheduler.schedule("full"), { discard: true });
		});

		const onReadAgain: Effect.Effect<void> = Effect.gen(function* () {
			const still = yield* registry.refreshStalled;
			// To look for the bundle of a document in a folder that cannot be read yet would read the folder once more.
			const waits = (at: string) => still.some((folder) => isUnder(folder, at));
			for (const at of [...unserved]) if (!waits(at)) unserved.delete(at);
			yield* placeMoved(waits);
		});

		return { onWatchedFiles, onUserFilesChanged, onDocumentEvent, onSetsChanged, onReadAgain, documents };
	});
