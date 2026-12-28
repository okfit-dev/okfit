import { assert, describe, it } from "@effect/vitest";
import { Git, GitCommandError, NotARepositoryError } from "@effected/git";
import { Effect, Layer } from "effect";
import { localTrackedFindings } from "../../src/config/localTracked.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { commit, git, initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { firstPlugin, loadsOf, mountedPluginProject, pluginProject, uniqueKey } from "../utils/plugins.js";
import { entryNamed, resolvedAt, setAt, writeTree } from "../utils/set.js";

// A local overlay (`okfit.local.toml`) that git tracks is no longer private to the machine: a clone brings it. It can still
// refuse (`load_plugins = false`, `trusted = false`), but its `[checkouts.<n>] trusted = true` counts for nothing, exactly as
// under `--no-local`.

const DATE = "2026-09-01T00:00:00+00:00";
const TRUSTED = { "okfit.local.toml": "[checkouts.ss]\ntrusted = true\n" };

const repository = (dir: string, committed: Readonly<Record<string, string>>) =>
	Effect.gen(function* () {
		yield* writeTree(dir, committed);
		initRepo(dir);
		commit(dir, "seed", DATE);
	});

/** A real `Git` over the live platform, so the tracked-file question is answered by the repository itself. */
const realGit = Git.layer.pipe(Layer.provide(TestPlatform));

/** The checkouts that are trusted when git answers as `answers` does, and what became of the mounted bundle's plugin. */
const mounted = (dir: string, answers: Layer.Layer<Git> = realGit) =>
	Effect.gen(function* () {
		const resolved = yield* resolvedAt(dir, answers);
		const set = yield* resolveBundleSet(resolved);
		return {
			trusted: resolved.trustedCheckouts,
			state: firstPlugin(entryNamed(set, "aa").composition).state,
		};
	}).pipe(Effect.provide(Layer.merge(TestPlatform, answers)));

const RUNS = { trusted: ["ss"], state: "loaded" };
const HELD = { trusted: [], state: "refused" };

describe("a local file that git tracks trusts nothing", { timeout: 60_000 }, () => {
	it.effect(
		"its trusted = true for a checkout counts for nothing, and the control without tracking runs the plugin",
		() =>
			withDir("okfit-tracked-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* repository(dir, mountedPluginProject(key));
					yield* writeTree(dir, TRUSTED);
					git(dir, ["add", "okfit.local.toml"]);
					assert.deepStrictEqual(yield* mounted(dir), HELD);
					assert.strictEqual(loadsOf(key), 0);
					git(dir, ["rm", "--cached", "-q", "okfit.local.toml"]);
					assert.deepStrictEqual(yield* mounted(dir), RUNS);
					assert.strictEqual(loadsOf(key), 1);
				}),
			),
	);

	it.effect("it can still refuse: a tracked load_plugins = false keeps off the plugin the project declares", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* repository(dir, pluginProject(key));
				yield* writeTree(dir, { "okfit.local.toml": "load_plugins = false\n" });
				git(dir, ["add", "okfit.local.toml"]);
				assert.include((yield* resolvedAt(dir)).pluginsOff, "load_plugins is false in the local config file");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("the rest of a tracked local file still applies: only the trust is not taken", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				yield* repository(dir, mountedPluginProject(uniqueKey()));
				yield* writeTree(dir, {
					"okfit.local.toml": `${TRUSTED["okfit.local.toml"]}[bundles.pv]\npath = "pv"\n`,
					"pv/index.md": "# Index\n",
					"pv/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
				});
				git(dir, ["add", "okfit.local.toml"]);
				const set = yield* setAt(dir, realGit);
				assert.isDefined(set.bundles.find((entry) => entry.name === "pv"));
				assert.deepStrictEqual(yield* mounted(dir), HELD);
			}),
		),
	);

	// Git that cannot answer is not "not tracked": a file whose tracking is unknown is treated as tracked, so a clone's trust
	// never runs code because git was missing, broken or refused the directory. Only "not a repository" is a real "no".
	const failing = (error: GitCommandError | NotARepositoryError) =>
		Git.layerTest({ lsFiles: () => Effect.fail(error) });
	const asked = { kind: "failed", args: ["ls-files"] } as const;
	for (const [name, answers, expected] of [
		["outside a git repository the local file is honoured", () => realGit, RUNS],
		[
			"'not a repository' is a real answer: the local file is honoured",
			(cwd: string) => failing(new NotARepositoryError({ cwd })),
			RUNS,
		],
		[
			"when git cannot answer, the trust in the local file counts for nothing",
			(cwd: string) => failing(new GitCommandError({ ...asked, cwd, stderr: "fatal: boom", detail: "boom" })),
			HELD,
		],
		[
			"with git not installed (the spawn fails), the trust in the local file counts for nothing",
			(cwd: string) => failing(new GitCommandError({ ...asked, cwd, stderr: "", detail: "spawn git ENOENT" })),
			HELD,
		],
	] as const) {
		it.effect(name, () =>
			withDir("okfit-tracked-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { ...mountedPluginProject(uniqueKey()), ...TRUSTED });
					assert.deepStrictEqual(yield* mounted(dir, answers(dir)), expected);
				}),
			),
		);
	}

	it.effect("the config-local-tracked finding says that the file's trust counts for nothing", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				yield* repository(dir, mountedPluginProject(uniqueKey()));
				yield* writeTree(dir, TRUSTED);
				git(dir, ["add", "okfit.local.toml"]);
				const findings = yield* localTrackedFindings(yield* setAt(dir, realGit)).pipe(
					Effect.provide(Layer.merge(TestPlatform, realGit)),
				);
				assert.lengthOf(findings, 1);
				assert.include(findings[0]?.message, "okfit.local.toml");
				assert.include(findings[0]?.message, "trusted = true in it counts for nothing");
			}),
		),
	);
});
