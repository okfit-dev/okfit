import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type { CommitLogEntry } from "@effected/git";
import { Git, TreeIdentity, UnknownRefError } from "@effected/git";
import { MarkdownDocument } from "@effected/markdown";
import { relativeWithin } from "@effected/walker";
import type { Generated, GitFactsShape, Integrity, ParsedFile } from "@okfit/core";
import { Concept, ConceptId, Diagnostic, GitFacts, LoadedBundle, LoadedConcept, OkfitConfig } from "@okfit/core";
import { DateTime, Effect, FileSystem, Layer, Option, Path, Result } from "effect";
import type { Digest } from "effect/crypto";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { Provenance } from "../../src/provenance/Provenance.js";
import type { WorldOptions } from "./derivation.js";
import { FILE, REL, ROOT } from "./derivation.js";

const emptyDocument = Result.getOrThrow(MarkdownDocument.parseResult(""));

/** A concept at `path` (default the F4 fixture's path) with the given provenance fields and source text. */
export const conceptAt = (
	path: string,
	options: { readonly generated?: Generated; readonly source?: string; readonly integrity?: Integrity } = {},
): LoadedConcept =>
	LoadedConcept.make({
		id: Option.getOrThrow(ConceptId.normalize(path)),
		path,
		frontmatter: Concept.make({
			type: "Module",
			extensions: {},
			raw: {},
			...(options.generated === undefined ? {} : { generated: options.generated }),
			...(options.integrity === undefined ? {} : { integrity: options.integrity }),
		}),
		document:
			options.source === undefined ? emptyDocument : Result.getOrThrow(MarkdownDocument.parseResult(options.source)),
		computationBody: Option.none(),
	});

/** A bundle at {@link ROOT} of `concepts`. */
export const bundleOfConcepts = (...concepts: ReadonlyArray<LoadedConcept>): LoadedBundle =>
	LoadedBundle.make({
		root: ROOT,
		files: concepts.map(({ path }) => path),
		directories: [""],
		concepts: new Map(concepts.map((concept) => [concept.id, concept])),
		indexes: new Map(),
		logs: new Map(),
		diagnostics: [],
	});

/** What the engine hands a check for one document: its parse, with the concept as the loader made it. */
export const parsedOf = (concept: LoadedConcept): ParsedFile => ({ file: concept.path, diagnostics: [], concept });

/** The clock a check's input carries. */
export const NOW = DateTime.makeUnsafe("2026-10-01T00:00:00Z");

/** A bundle outside git: `Git` fails every repository question, and nothing else is reachable. */
export const outsideGit: Layer.Layer<Git | GitHistory | FileSystem.FileSystem | Path.Path | Digest.Digest> =
	Layer.mergeAll(
		Git.layerNotARepository(),
		GitHistory.layerTest({}),
		FileSystem.layerNoop({}),
		Path.layer,
		NodeCrypto.layerDigest,
	);

/** Every member of Git, GitHistory and FileSystem dies on a call: a scenario that provides this touches none of them. */
export const noGit: Layer.Layer<Git | GitHistory | FileSystem.FileSystem | Path.Path | Digest.Digest> = Layer.mergeAll(
	Git.layerTest({}),
	GitHistory.layerTest({}),
	FileSystem.layerNoop({}),
	Path.layer,
	NodeCrypto.layerDigest,
);

/**
 * The `GitFacts` a document's git tier is asked, scripted the way {@link world} scripts the raw services: the work tree
 * is `options.root`, `HEAD` and the older blobs answer `show`, and `history` answers the path log (`log`) newest first.
 * Any member the derivation does not use dies, so a test proves it asks for nothing else.
 */
export const factsWorld = (options: WorldOptions): Layer.Layer<GitFacts | Digest.Digest | Path.Path> => {
	const root = options.root ?? ROOT;
	const rel = options.rel ?? REL;
	const blobs = options.blobs ?? {};
	const realRoot = options.realPaths?.[root] ?? root;
	const git = Git.makeTest({
		repoRoot: () => Effect.succeed(root),
		treeIdentity: () => Effect.succeed(Option.some(TreeIdentity.make({ toplevel: root, commonDir: `${root}/.git` }))),
		show: (_cwd, ref, path): Effect.Effect<Option.Option<string>, UnknownRefError> => {
			if (ref === "HEAD") {
				return options.head === "unborn"
					? Effect.fail(new UnknownRefError({ ref: "HEAD", cwd: root }))
					: Effect.succeed(options.head);
			}
			const text = blobs[`${ref}:${path}`];
			return Effect.succeed(text === undefined ? Option.none<string>() : Option.some(text));
		},
		log: () =>
			options.history === undefined
				? Effect.die(new Error("git.log was reached but no history was scripted"))
				: Effect.succeed(
						options.history.map((entry) => ({
							sha: entry.sha,
							authoredAt: entry.authoredAt,
							committedAt: entry.committedAt,
							authorName: entry.authorName,
							authorEmail: entry.authorEmail,
							paths: [rel],
						})) as unknown as ReadonlyArray<CommitLogEntry>,
					),
	});
	const facts: GitFactsShape = {
		...git,
		locate: (_base, file) =>
			Effect.succeed({ root: realRoot, path: file === (options.file ?? FILE) ? Option.some(rel) : Option.none() }),
	};
	return Layer.mergeAll(Layer.succeed(GitFacts, facts), NodeCrypto.layerDigest, Path.layer);
};

/** `GitFacts` (and the pure `Path` a git check joins with) for a bundle outside git: no work tree, and nothing else is reachable. */
export const outsideFacts: Layer.Layer<GitFacts | Path.Path> = Layer.mergeAll(
	Layer.succeed(GitFacts, {
		...Git.makeTest({ treeIdentity: () => Effect.succeed(Option.none()) }),
		locate: () => Effect.die(new Error("locate was reached outside git")),
	}),
	Path.layer,
);

/** `GitFacts` that dies on any call (`Path` is pure and answers): a scenario that provides it touches none of git. */
export const noFacts: Layer.Layer<GitFacts | Path.Path> = Layer.mergeAll(
	Layer.succeed(GitFacts, {
		...Git.makeTest({}),
		locate: () => Effect.die(new Error("locate was reached")),
	}),
	Path.layer,
);

/**
 * What the two provenance checks give over a bundle, as the engine runs them: `bodyCheck` for every concept, then
 * `gitCheck` for every concept, each finding at the severity the config gives `generated-at-drift` (the runner's
 * re-severity), and nothing when that is `off` (the runner does not run a check whose codes are all off). Needs `GitFacts`
 * and `Digest`. Tests of the two tiers ask it what `Provenance.lint` once answered.
 */
export const provenanceLint = (bundle: LoadedBundle, config: OkfitConfig) =>
	Effect.gen(function* () {
		const severity = OkfitConfig.severityFor(config, "generated-at-drift");
		if (severity === "off") return [] as ReadonlyArray<Diagnostic>;
		const found: Array<Diagnostic> = [];
		for (const check of [Provenance.bodyCheck, Provenance.gitCheck]) {
			for (const [, concept] of bundle.concepts) {
				const entries = yield* check.run({
					root: bundle.root,
					file: concept.path,
					values: { document: parsedOf(concept) },
					now: NOW,
				});
				for (const entry of entries)
					found.push(entry.severity === severity ? entry : Diagnostic.make({ ...entry, severity }));
			}
		}
		return found as ReadonlyArray<Diagnostic>;
	});

/**
 * `GitFacts` over the real `Git` and file system, for an integration test: the kit's own answers, uncached, and `locate`
 * as the engine's does it (the real path of the root, then `relativeWithin`, refusing a link that leaves it).
 */
export const realGitFacts: Layer.Layer<GitFacts, never, Git | FileSystem.FileSystem | Path.Path> = Layer.effect(
	GitFacts,
	Effect.gen(function* () {
		const git = yield* Git;
		const fileSystem = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		return {
			...git,
			locate: (base: string, file: string) =>
				Effect.gen(function* () {
					const realRoot = yield* fileSystem.realPath(base);
					const inside = yield* relativeWithin(realRoot, file, { missing: "refuse" }).pipe(
						Effect.provideService(FileSystem.FileSystem, fileSystem),
						Effect.provideService(Path.Path, path),
					);
					return { root: realRoot, path: inside };
				}),
		} as GitFactsShape;
	}),
);
