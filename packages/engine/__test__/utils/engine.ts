import { NodeCrypto } from "@effect/platform-node";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { MemoryFileSystemFaults, MemoryFileSystemSeed } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import type { OkfitConfig } from "@okfit/core";
import type { FileSystem } from "effect";
import { DateTime, Effect, Layer, Option, Path } from "effect";
import type { Digest } from "effect/crypto";
import type { EngineShape } from "../../src/engine/Engine.js";
import type { BundleInputs, BundleOutcome, EngineChange, EngineEvent } from "../../src/engine/events.js";
import type { GivenBundle } from "../../src/engine/given.js";
import { singleBundleFolder } from "../../src/engine/given.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { collect, sort } from "../../src/render/sort.js";
import type { DiagnosticsByFile } from "../../src/session/diff.js";
import { groupByFile } from "../../src/session/diff.js";
import { withFallbackRange } from "../../src/session/range.js";
import type { RevalidateTier } from "../../src/session/tier.js";
import { run } from "../../src/validate/run.js";
import type { ProjectSeed } from "../fixtures/bundles.js";
import { ROOT, moduleConcept, mountProject, sessionConfig, sessionPlatform } from "./bundle.js";

/** The clock every engine test reads: fixed, so no lint depends on the wall clock. */
export const NOW = DateTime.makeUnsafe("2026-10-01T00:00:00Z");

/**
 * The checks the language server disables: the git-backed untracked-resource lint and the set's tracked-local-config
 * finding. Most engine tests run on doubles that answer no git question, so they build their engine with these off.
 */
export const NO_GIT_CHECKS: ReadonlySet<string> = new Set(["untracked", "config-local-tracked"]);

/**
 * The engine's own lints (`ENGINE_CHECKS`): they judge a bundle against the repository around it (its resources, its
 * surfaces, its references, what git tracks). A test of the lints core defines, over a bundle that sits in no repository
 * of its own, switches them off with `NO_GIT_CHECKS`.
 */
export const ENGINE_LINT_CHECKS: ReadonlySet<string> = new Set(["resources", "untracked", "surfaces", "references"]);

/** One bundle and the config and profile it is validated by; `root` defaults to the shared test bundle. */
export const inputsAt = (root = ROOT, overrides: Partial<GivenBundle> = {}): GivenBundle => ({
	root,
	projectRoot: "/repo",
	config: sessionConfig(),
	profile: Option.none(),
	...overrides,
});

/** {@link inputsAt} as the engine holds it for a step: for a test that builds a runner of its own. */
export const stepInputs = (root = ROOT, overrides: Partial<Omit<GivenBundle, "references">> = {}): BundleInputs => ({
	...inputsAt(root, overrides),
	entryIssues: 0,
});

/** A `FolderAdded` change for a folder that holds one bundle and nothing else, its config held in memory. */
export const givenBundle = (inputs: GivenBundle): EngineChange => ({
	_tag: "FolderAdded",
	folder: singleBundleFolder(inputs),
});

/** A `FolderRemoved` change for the folder {@link givenBundle} added for the bundle at `root`. */
export const bundleDropped = (root = ROOT): EngineChange => ({ _tag: "FolderRemoved", folder: root });

/** An event at the fixed clock; the tier defaults to `full`, `validate` to the engine's own default. */
export const eventOf = (
	changes: ReadonlyArray<EngineChange>,
	overrides: Partial<Omit<EngineEvent, "changes" | "now">> = {},
): EngineEvent => ({ changes, now: NOW, tier: "full", ...overrides });

/** The `Validated` outcome of a bundle; any other outcome fails the test with what it was. */
export const validatedOf = (outcome: BundleOutcome | undefined) => {
	if (outcome === undefined) throw new Error("no outcome for the bundle");
	if (outcome._tag !== "Validated") throw new Error(`expected Validated, got ${outcome._tag}`);
	return outcome;
};

/** A `DocumentOpened` change. */
export const opened = (path: string, text: string): EngineChange => ({ _tag: "DocumentOpened", path, text });

/** A `DocumentChanged` change. */
export const edited = (path: string, text: string): EngineChange => ({ _tag: "DocumentChanged", path, text });

/** A `DocumentClosed` change. */
export const closed = (path: string): EngineChange => ({ _tag: "DocumentClosed", path });

/** Commits `changes` and validates nothing: a buffer edit when they are all document changes. */
export const committing = (engine: EngineShape, changes: ReadonlyArray<EngineChange>) =>
	engine.dispatch(eventOf(changes, { validate: "none" }));

/** Commits `changes`, then validates the shared test bundle once and answers its `Validated` outcome. */
export const validating = (
	engine: EngineShape,
	changes: ReadonlyArray<EngineChange> = [],
	tier: RevalidateTier = "edit",
) =>
	Effect.map(engine.dispatch(eventOf(changes, { validate: [ROOT], tier })), (outcome) =>
		validatedOf(outcome.bundles.get(ROOT)),
	);

/** A bundle of two concepts whose `a.md` links to `c.md`, which does not exist: one `broken-links` finding. */
export const BROKEN_SEED = (at = ROOT): MemoryFileSystemSeed => ({
	[`${at}/a.md`]: moduleConcept("A", "See [C](c.md)."),
	[`${at}/b.md`]: moduleConcept("B"),
});

/** A bundle of two concepts that both link to a file that does not exist. */
export const TWO_BROKEN_SEED: MemoryFileSystemSeed = {
	[`${ROOT}/a.md`]: moduleConcept("A", "See [C](c.md)."),
	[`${ROOT}/b.md`]: moduleConcept("B", "See [Z](z.md)."),
};

/**
 * What `run` gives for `inputs`, rendered the way the session renders it, written out by hand: the expectation a
 * bundle's diagnostics are compared with.
 */
export const directDiagnostics = (inputs: GivenBundle, tier: RevalidateTier) =>
	run({
		root: inputs.root,
		projectRoot: inputs.projectRoot,
		config: inputs.config,
		profile: inputs.profile,
		now: NOW,
		tier,
		disabledChecks: NO_GIT_CHECKS,
	}).pipe(
		Effect.map(
			(result): DiagnosticsByFile =>
				groupByFile(
					sort(
						collect(result.report.conformance, result.report.lint, result.profileDiagnostics).map((diagnostic) =>
							withFallbackRange(result.bundle, diagnostic),
						),
					),
				),
		),
	);

/** The platform an engine needs, over a memfs volume: `Git` and `GitHistory` die on any call unless a layer stands in. */
export const enginePlatform = (
	seed: MemoryFileSystemSeed,
	options: {
		readonly faults?: MemoryFileSystemFaults;
		readonly git?: Layer.Layer<Git>;
		readonly history?: Layer.Layer<GitHistory>;
	} = {},
): Layer.Layer<FileSystem.FileSystem | Path.Path | Digest.Digest | Git | GitHistory> =>
	Layer.mergeAll(
		MemoryFileSystem.layerWith(seed, { faults: options.faults }),
		Path.layer,
		NodeCrypto.layerDigest,
		options.git ?? Git.layerTest({}),
		options.history ?? GitHistory.layerTest({}),
	);

/**
 * `Git` and `GitHistory` doubles that count every call made to either and then die, so a step that reaches the git
 * tier is counted and then stopped. The `Git` half is the kit's recorder with nothing stubbed: every member records its
 * call and dies naming itself.
 */
export const countingGit = (): {
	readonly git: Layer.Layer<Git>;
	readonly history: Layer.Layer<GitHistory>;
	readonly calls: () => number;
} => {
	const recorder = GitFixture.recorder();
	let historyCalls = 0;
	return {
		git: recorder.layerTest(),
		history: Layer.succeed(GitHistory, {
			pathLog: () =>
				Effect.suspend(() => {
					historyCalls += 1;
					return Effect.die("GitHistory.pathLog was reached");
				}),
		}),
		calls: () => recorder.calls.length + historyCalls,
	};
};

/**
 * The lint findings the engine reports for the bundle a project seed holds at `ROOT`, under `config`: one batch on a fresh
 * engine at the edit tier (so no git command is asked), the findings in the report's order. A test of one lint rule over a
 * hand-made bundle asks it what core's lint once answered.
 */
export const lintOfSeed = (
	seed: ProjectSeed,
	config: OkfitConfig,
	disabledChecks: ReadonlySet<string> = NO_GIT_CHECKS,
) =>
	run({
		root: ROOT,
		projectRoot: "/repo",
		config,
		profile: Option.none(),
		now: NOW,
		tier: "edit",
		disabledChecks,
	}).pipe(
		Effect.map((result) => result.report.lint),
		Effect.provide(sessionPlatform(mountProject(seed))),
	);
