import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, Layer, Option } from "effect";
import { buildConfigLayer } from "../../src/config/layer.js";
import type { ResolvedProjectConfig } from "../../src/config/resolve.js";
import { resolveProjectConfig } from "../../src/config/resolve.js";
import type { BundleSet } from "../../src/config/set.js";
import { resolveBundleSet } from "../../src/config/set.js";
import type { BundleRun } from "../../src/validate/runSet.js";
import { testEnv } from "./configEnv.js";
import { TestPlatform } from "./platform.js";
import { recordingPlatform } from "./references.js";

/** What marks a directory's `.js` files as modules: a loader such as tsx (this workspace's `nodeOptions`) reads one without it as CommonJS. */
const MODULE_MARKER = `{ "type": "module" }\n`;

/** Writes `files` (relative path to text) under `dir`, creating parents. Reads as a typed Effect. */
export const writeTree = (dir: string, files: Readonly<Record<string, string>>): Effect.Effect<void> =>
	Effect.promise(async () => {
		for (const [rel, text] of Object.entries(files)) {
			await mkdir(dirname(join(dir, rel)), { recursive: true });
			await writeFile(join(dir, rel), text, "utf8");
			// A profile's code module is imported by Node itself, not by Vitest, so its directory says what its `.js` is.
			if (basename(rel) !== "okfit-profile.toml") continue;
			const marker = join(dirname(rel), "package.json");
			if (!(marker in files) && !existsSync(join(dir, marker))) await writeFile(join(dir, marker), MODULE_MARKER);
		}
	});

/** Creates the directories `rels` under `dir`. */
export const makeDirs = (dir: string, rels: ReadonlyArray<string>): Effect.Effect<void> =>
	Effect.promise(async () => {
		for (const rel of rels) await mkdir(join(dir, rel), { recursive: true });
	});

/** `resolveProjectConfig` for the project at `projectRoot` whose config is `okfit.toml` there, keeping its failure typed. */
export const tryResolvedAt = (projectRoot: string, git?: Layer.Layer<Git>) => {
	const explicit = Option.some(join(projectRoot, "okfit.toml"));
	return resolveProjectConfig({
		pathArg: Option.some(projectRoot),
		explicitConfigPath: explicit,
		cwd: projectRoot,
	}).pipe(
		Effect.provide(buildConfigLayer({ explicitConfigPath: explicit, discoveryCwd: projectRoot })),
		Effect.provide(git === undefined ? testEnv : Layer.merge(testEnv, git)),
	);
};

/** {@link tryResolvedAt}, dying on failure (the local overlay beside the project file applies). */
export const resolvedAt = (projectRoot: string, git?: Layer.Layer<Git>): Effect.Effect<ResolvedProjectConfig> =>
	Effect.orDie(tryResolvedAt(projectRoot, git));

/** A `Git` double whose `remoteUrl` answers `url` (or none). */
export const gitAnswering = (url: string | undefined): Layer.Layer<Git> =>
	Git.layerTest({ remoteUrl: () => Effect.succeed(url === undefined ? Option.none() : Option.some(url)) });

/** Resolves the bundle set of the project at `projectRoot`, over the live platform and the given `Git`. */
export const setAt = (projectRoot: string, git: Layer.Layer<Git> = gitAnswering(undefined)) =>
	Effect.gen(function* () {
		return yield* resolveBundleSet(yield* resolvedAt(projectRoot));
	}).pipe(Effect.provide(Layer.merge(TestPlatform, git)));

/** The bundle entry named `name`, failing the test when absent. */
export const entryNamed = (set: BundleSet, name: string) => {
	const found = set.bundles.find((b) => b.name === name);
	if (found === undefined)
		throw new Error(`no bundle named ${name}; have ${set.bundles.map((b) => b.name).join(", ")}`);
	return found;
};

/** The run of the bundle named `name`, failing the test when absent. */
export const getEntry = (runs: ReadonlyArray<BundleRun>, name: string): BundleRun => {
	const found = runs.find((r) => r.entry.name === name);
	if (found === undefined)
		throw new Error(`no run for bundle ${name}; have ${runs.map((r) => r.entry.name).join(", ")}`);
	return found;
};

/** The `RunResult` of the bundle named `name`, failing the test when it has none. */
export const resultOf = (runs: ReadonlyArray<BundleRun>, name: string) => {
	const result = getEntry(runs, name).result;
	if (Option.isNone(result)) throw new Error(`bundle ${name} has no result`);
	return result.value;
};

/**
 * Resolves the bundle set of the project at `projectRoot` over the recording filesystem and a recording `Git`:
 * `calls` holds every `<method> <path>` the filesystem was asked about, `gitCalls` the name of every `Git` member the set
 * asked, in order.
 */
export const recordedSetAt = (projectRoot: string, origin: string | undefined = undefined) =>
	Effect.gen(function* () {
		const calls: Array<string> = [];
		const recorder = GitFixture.recorder();
		const git = recorder.layerTest({
			remoteUrl: () => Effect.succeed(origin === undefined ? Option.none() : Option.some(origin)),
			repoRoot: (cwd) => Effect.succeed(cwd),
		});
		const resolved = yield* resolvedAt(projectRoot);
		const set = yield* resolveBundleSet(resolved).pipe(Effect.provide(Layer.merge(recordingPlatform(calls), git)));
		return { set, calls, gitCalls: recorder.calls.map((call) => call.member) };
	});

/**
 * The calls in `calls` that read, list, stat or open `target` or anything under it. `lstat`, `realPath` and `readLink`
 * of the link itself are the resolution of the link and are allowed: `linkItself` names a path whose own calls of
 * those three kinds are not counted.
 */
export const touching = (calls: ReadonlyArray<string>, target: string, linkItself?: string): ReadonlyArray<string> =>
	calls.filter((call) => {
		const [method, ...rest] = call.split(" ");
		const subject = rest.join(" ");
		if (subject.startsWith(target)) return linkItself === undefined || method !== "lstat";
		if (linkItself !== undefined && subject.startsWith(linkItself)) {
			return !["lstat", "realPath", "readLink"].includes(method ?? "") || subject !== linkItself;
		}
		return false;
	});
