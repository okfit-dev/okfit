import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { DateTime, Effect, Option, Path, Runtime, Schema } from "effect";
import { provideConfig } from "../../src/config/layer.js";
import { resolveProjectConfig } from "../../src/config/resolve.js";
import type { BundleSet } from "../../src/config/set.js";
import { resolveBundleSet, selectBundles } from "../../src/config/set.js";
import type { EngineFolderServices } from "../../src/engine/Engine.js";
import { makeEngine } from "../../src/engine/Engine.js";
import { resolveFolderSet, runEntries } from "../../src/engine/run.js";
import { forDiagnostics } from "../../src/render/exit.js";
import { JsonEnvelope } from "../../src/render/json.js";
import { collectSet, setEnvelope } from "../../src/render/set.js";
import type { SetRunResult } from "../../src/validate/runSet.js";
import { runSet } from "../../src/validate/runSet.js";
import { folderAt } from "./folders.js";
import { commit, git, initRepo } from "./git.js";
import { writeTree } from "./set.js";

/** What both reports are built from: the same shape `validate --format json` takes its options in. */
export interface ReportOptions {
	/** The clock, an ISO instant. */
	readonly now: string;
	/** `--bundle <name>`: only that bundle is acted on, and the set's own findings are left out. */
	readonly bundle?: string;
	/** `--skip-provenance`: the git-backed lints are skipped. */
	readonly skipProvenance?: boolean;
	/** `--target <version>`. */
	readonly target?: string;
}

/**
 * The envelope `okfit validate --format json` prints for a run of `result` over `set`, built exactly as the CLI builds it
 * (`reportOf` then `reportEnvelope`, with no positional targets), minus the keys that name the program: `okfit_version`,
 * `producer` and `distribution`. Both reports go through this one function, so a difference between them is a difference
 * between the two run results.
 */
const envelopeOf = (set: BundleSet, result: SetRunResult, options: ReportOptions) =>
	Effect.gen(function* () {
		const named = options.bundle !== undefined;
		// Naming a bundle asks about that bundle only, so the findings of the set itself are left out.
		const collected = collectSet({ ...result, issues: named ? [] : result.issues }, yield* Path.Path);
		const diagnostics = collected.diagnostics;
		const envelope = setEnvelope({
			okfitVersion: "parity",
			producer: "parity",
			set,
			result,
			collected,
			diagnostics,
			exitCode: forDiagnostics(diagnostics),
			// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
			...(options.target === undefined ? {} : { target: options.target }),
		});
		const {
			okfit_version: _version,
			producer: _producer,
			distribution: _distribution,
			...report
		} = Schema.encodeSync(JsonEnvelope)(envelope);
		return report;
	});

/**
 * `okfit validate --format json`'s envelope through `runSet`, without `okfit_version`, `producer`, `distribution`: the
 * project's config is resolved from `projectRoot`, its bundle set is run whole, and the bundles `selectBundles` picks are
 * reported.
 */
export const referenceReport = (
	projectRoot: string,
	options: ReportOptions,
): Effect.Effect<unknown, unknown, EngineFolderServices> =>
	Effect.flatMap(referenceRun(projectRoot, options), ({ set, result }) => envelopeOf(set, result, options));

/** What a run is built from: the set it ran over and what it produced, before either is turned into an envelope. */
export interface RunOfSet {
	readonly set: BundleSet;
	readonly result: SetRunResult;
}

/** `runSet`'s own run of `projectRoot`, for a test that compares the findings before the envelope sorts them. */
export const referenceRun = (
	projectRoot: string,
	options: ReportOptions,
): Effect.Effect<RunOfSet, unknown, EngineFolderServices> =>
	Effect.gen(function* () {
		const resolved = yield* resolveProjectConfig({
			pathArg: Option.none(),
			explicitConfigPath: Option.none(),
			cwd: projectRoot,
		}).pipe(provideConfig({ explicitConfigPath: Option.none(), discoveryCwd: projectRoot }));
		const set = yield* resolveBundleSet(resolved);
		const selected = yield* selectBundles(set, Option.fromNullishOr(options.bundle));
		const result = yield* runSet({
			set,
			bundles: selected,
			now: DateTime.makeUnsafe(options.now),
			tier: options.skipProvenance === true ? "edit" : "full",
			...(options.target === undefined ? {} : { target: options.target }),
		});
		return { set, result };
	});

/**
 * The same envelope built from the engine through the recipe a front end calls: `resolveFolderSet` adds the project's
 * folder, `selectBundles` picks the entries of the resolved set, and `runEntries` validates the present ones and reads the
 * run. `skipProvenance` is the `edit` tier; the engine runs the git-backed lints (`untracked: true`) on the `full` tier,
 * so `referenceReport` passes `runSet` no skip.
 */
export const engineReport = (
	projectRoot: string,
	options: ReportOptions,
): Effect.Effect<unknown, unknown, EngineFolderServices> =>
	Effect.flatMap(engineRun(projectRoot, options), ({ set, result }) => envelopeOf(set, result, options));

/** The engine's run of `projectRoot` through the recipe a front end calls, for a test that compares the unsorted findings. */
export const engineRun = (
	projectRoot: string,
	options: ReportOptions,
): Effect.Effect<RunOfSet, unknown, EngineFolderServices> =>
	Effect.scoped(
		Effect.gen(function* () {
			const engine = yield* makeEngine({});
			const now = DateTime.makeUnsafe(options.now);
			const tier = options.skipProvenance === true ? "edit" : "full";
			const { set } = yield* resolveFolderSet(engine, folderAt(projectRoot), { now, tier });
			const selected = yield* selectBundles(set, Option.fromNullishOr(options.bundle));
			const result = yield* runEntries(engine, projectRoot, selected, {
				now,
				tier,
				// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
				...(options.target === undefined ? {} : { target: options.target }),
			});
			return { set, result };
		}),
	);

/**
 * Every finding of a run in the order the run produced it, before the envelope's sort: per bundle, the conformance
 * findings and then the lint ones, each as its file, code, severity, offset and message. The envelope sorts by file, range
 * and code, so only this shows the order of findings that tie there and the order across files.
 */
export const unsortedFindings = (run: RunOfSet): ReadonlyArray<Readonly<Record<string, unknown>>> => [
	...run.result.issues.map((d) => ({ bundle: null, tier: "set", file: d.file, code: d.code, message: d.message })),
	...run.result.runs.flatMap((bundleRun) =>
		Option.match(bundleRun.result, {
			onNone: () => [],
			onSome: (result) =>
				[
					...result.report.conformance.map((d) => ["conformance", d] as const),
					...result.report.lint.map((d) => ["lint", d] as const),
					...result.profileDiagnostics.map((d) => ["profile", d] as const),
				].map(([tier, d]) => ({
					bundle: bundleRun.entry.name,
					tier,
					file: d.file,
					code: d.code,
					severity: d.severity,
					offset: d.range?.offset ?? null,
					message: d.message,
				})),
		}),
	),
];

/** The commit date of every seeded repository: pinned, so no report depends on when the test ran. */
const SEED_DATE = "2026-09-02T00:00:00Z";

/**
 * A real git repository at `dir` whose `origin` is `o/n` (the repository the fixtures' references name): `committed` is
 * written and committed at {@link SEED_DATE}, then `uncommitted` is written and left untracked.
 */
export const seedRepo = (
	dir: string,
	committed: Readonly<Record<string, string>>,
	uncommitted: Readonly<Record<string, string>> = {},
) =>
	Effect.gen(function* () {
		yield* writeTree(dir, committed);
		yield* Effect.sync(() => {
			initRepo(dir);
			git(dir, ["remote", "add", "origin", "https://github.com/o/n.git"]);
			commit(dir, "seed", SEED_DATE);
		});
		yield* writeTree(dir, uncommitted);
	});

/** What two failures must agree on: the tag, the message, and the process exit code the error asks for. */
export const failureOf = (error: unknown) => {
	const read = (key: PropertyKey): unknown =>
		typeof error === "object" && error !== null ? Reflect.get(error, key) : undefined;
	return { tag: read("_tag"), message: read("message"), exitCode: read(Runtime.errorExitCode) };
};

/** Replaces `root` in every string of `value` by `<root>`, so a stored report does not hold a temp path. */
export const withoutRoot = (value: unknown, root: string): unknown => {
	if (typeof value === "string") return value.replaceAll(root, "<root>");
	if (Array.isArray(value)) return value.map((item) => withoutRoot(item, root));
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutRoot(item, root)]));
	}
	return value;
};

/**
 * Symbolic links made inside `dir`: each key is a path relative to it, each value the link's text. Made after a commit, so
 * they are untracked; a parent directory is made when it is missing.
 */
export const seedLinks = (dir: string, links: Readonly<Record<string, string>>) =>
	Effect.sync(() => {
		for (const [rel, target] of Object.entries(links)) {
			mkdirSync(dirname(join(dir, rel)), { recursive: true });
			symlinkSync(target, join(dir, rel));
		}
	});

/**
 * `findings` grouped by bundle and file, each group in the order it was given: the order that is binding. Findings of
 * different files are never compared in sequence: the envelope, the CLI's human output and the language server (which
 * publishes per file) all present them per file, so only the order inside one file can be seen.
 */
export const withinFiles = (
	findings: ReadonlyArray<Readonly<Record<string, unknown>>>,
): Readonly<Record<string, ReadonlyArray<Readonly<Record<string, unknown>>>>> => {
	const groups: Record<string, Array<Readonly<Record<string, unknown>>>> = {};
	for (const finding of findings) {
		const key = JSON.stringify([finding.bundle, finding.file]);
		const group = groups[key] ?? [];
		group.push(finding);
		groups[key] = group;
	}
	return groups;
};
