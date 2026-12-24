/**
 * @module-tag e2e
 */

// A bundle set that holds no bundle says so (multi-bundle slice 2, P1), and one whose every bundle is not mounted
// keeps its `not mounted` lines. Spawns the built bin over knowledge repositories in temp directories.

import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { note } from "./utils/set.js";

/** Every file under `dir` with its bytes, by relative path: what "nothing was written" compares. */
const snapshot = async (dir: string): Promise<Record<string, string>> => {
	const files = await readdir(dir, { recursive: true, withFileTypes: true });
	const entries = await Promise.all(
		files
			.filter((entry) => entry.isFile())
			.map(async (entry) => {
				const full = join(entry.parentPath, entry.name);
				return [full.slice(dir.length), await readFile(full, "utf8")] as const;
			}),
	);
	return Object.fromEntries(entries.toSorted(([a], [b]) => a.localeCompare(b)));
};

/**
 * Runs the built bin in a sandbox seeded with `seed`; `from` is a subdirectory of the project to run in. `root` is the
 * sandbox's project root, `before` and `after` snapshot the whole tree around the run.
 */
const inSandbox = (seed: Record<string, string>, args: ReadonlyArray<string>, from?: string) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		yield* Effect.promise(() => writeSeedInto(sandbox.cwd, seed));
		const cwd = from === undefined ? sandbox.cwd : join(sandbox.cwd, from);
		yield* Effect.promise(() => mkdir(cwd, { recursive: true }));
		const before = yield* Effect.promise(() => snapshot(sandbox.cwd));
		const result = yield* runOkfit(args, { ...sandbox, cwd });
		const after = yield* Effect.promise(() => snapshot(sandbox.cwd));
		yield* Effect.promise(() => rm(join(sandbox.cwd, ".."), { recursive: true, force: true }));
		return { ...result, root: sandbox.cwd, before, after };
	}).pipe(Effect.provide(TestPlatform));

/** `okfit init --knowledge-repo`'s root config, and nothing else: no `[bundle]`, no bundle directory. */
const EMPTY_KNOWLEDGE_REPO = { "okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n' };
const NO_BUNDLES = 'no bundles: okfit.toml declares none and its discovery patterns "*/okfit.toml" match nothing';

/** A checkout that declares one bundle and has nothing mounted at its path. */
const NOT_MOUNTED_ONLY = {
	"okfit.toml": '[checkouts.shared]\nrepo = "acme/shared"\npath = "bundles/shared"\nbundles = ["aa"]\n',
};
const NOT_MOUNTED = "bundle aa (bundles/shared/aa): not mounted";

interface Envelope {
	readonly bundles: ReadonlyArray<{ readonly name: string; readonly state: string }>;
}

describe("a bundle set with no bundle at all", () => {
	for (const args of [["validate"], ["lint"], ["sync", "--dry-run"], ["stale"], ["query", "list"]]) {
		it.effect(`okfit ${args.join(" ")} prints the line, and only the line, on stdout and exits 0`, () =>
			Effect.gen(function* () {
				const result = yield* inSandbox(EMPTY_KNOWLEDGE_REPO, args);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				assert.strictEqual(result.stdout.trim(), NO_BUNDLES);
			}),
		);
	}

	it.effect("okfit context reads once: the sentence, the line under it, no empty bundles heading", () =>
		Effect.gen(function* () {
			const result = yield* inSandbox(EMPTY_KNOWLEDGE_REPO, ["context"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.strictEqual(
				// Whether a scanner can run depends on the platform.
				result.stdout.replace(/^ {2}secrets: (?:not )?checked \(.*\)$/mu, "  secrets: SAID"),
				[
					`project root: ${result.root}`,
					"this project declares a bundle set with no bundle of its own",
					NO_BUNDLES,
					`config: ${result.root}/okfit.toml`,
					"agent: (unset)",
					"security:",
					"  secrets: SAID",
					"  profile code: held (config-unset)",
					"  plugin hooks: on",
					"  local config: none",
					"",
				].join("\n"),
			);
		}),
	);

	it.effect("okfit graph is still a graph, with the note as a comment inside it", () =>
		Effect.gen(function* () {
			const mermaid = yield* inSandbox(EMPTY_KNOWLEDGE_REPO, ["graph"]);
			assert.strictEqual(mermaid.exitCode, 0, mermaid.stderr);
			assert.strictEqual(mermaid.stdout, `flowchart TD\n  %% ${NO_BUNDLES}\n`);
			const dot = yield* inSandbox(EMPTY_KNOWLEDGE_REPO, ["graph", "--format", "dot"]);
			assert.strictEqual(dot.exitCode, 0, dot.stderr);
			assert.strictEqual(dot.stdout, `digraph "G" {\n  // ${NO_BUNDLES}\n}\n`);
		}),
	);

	it.effect("okfit sync without --dry-run prints the line, writes nothing and exits 0", () =>
		Effect.gen(function* () {
			const result = yield* inSandbox(EMPTY_KNOWLEDGE_REPO, ["sync"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.strictEqual(result.stdout.trim(), NO_BUNDLES);
			assert.isAbove(Object.keys(result.before).length, 0);
			assert.deepStrictEqual(result.after, result.before);
		}),
	);

	it.effect("okfit sync --format json has an empty bundles array and no human line on stdout", () =>
		Effect.gen(function* () {
			const result = yield* inSandbox(EMPTY_KNOWLEDGE_REPO, ["sync", "--format", "json"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.deepStrictEqual((JSON.parse(result.stdout) as Envelope).bundles, []);
			assert.notInclude(result.stdout, "no bundles");
			assert.deepStrictEqual(result.after, result.before);
		}),
	);

	it.effect("--bundle zz over an empty set is still the unknown-bundle usage error", () =>
		Effect.gen(function* () {
			const result = yield* inSandbox(EMPTY_KNOWLEDGE_REPO, ["validate", "--bundle", "zz"]);
			assert.strictEqual(result.exitCode, 64);
			assert.include(result.stderr, "zz");
			assert.notInclude(result.stdout, "no bundles");
		}),
	);

	it.effect("from a subdirectory the note and the exit-64 error show the config path the same way", () =>
		Effect.gen(function* () {
			const shownIn = (root: string) =>
				`no bundles: ${root}/okfit.toml declares none and its discovery patterns "*/okfit.toml" match nothing`;
			const listed = yield* inSandbox(EMPTY_KNOWLEDGE_REPO, ["validate"], "sub");
			assert.strictEqual(listed.exitCode, 0, listed.stderr);
			assert.strictEqual(listed.stdout.trim(), shownIn(listed.root));
			const error = yield* inSandbox(EMPTY_KNOWLEDGE_REPO, ["query", "get", "x"], "sub");
			assert.strictEqual(error.exitCode, 64);
			assert.strictEqual(
				error.stderr.trim(),
				`error: there is no bundle to resolve the target in (${shownIn(error.root)})`,
			);
		}),
	);

	for (const args of [
		["validate"],
		["lint"],
		["sync", "--dry-run"],
		["stale"],
		["graph"],
		["query", "list"],
		["context"],
	]) {
		it.effect(`okfit ${args.join(" ")} --format json carries an empty bundles array and no note`, () =>
			Effect.gen(function* () {
				const result = yield* inSandbox(EMPTY_KNOWLEDGE_REPO, [...args, "--format", "json"]);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				const envelope = JSON.parse(result.stdout) as Envelope;
				assert.deepStrictEqual(envelope.bundles, []);
				assert.notInclude(result.stdout, "no bundles");
			}),
		);
	}

	it.effect("names a set with an empty discovery list as one with no discovery patterns", () =>
		Effect.gen(function* () {
			const result = yield* inSandbox({ "okfit.toml": "[bundle_set]\ndiscover = []\n" }, ["validate"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.strictEqual(result.stdout.trim(), "no bundles: okfit.toml declares none and sets no discovery patterns");
		}),
	);

	for (const args of [
		["verify", "okf/index.md"],
		["query", "get", "x"],
		["mv", "a", "b"],
	]) {
		it.effect(`okfit ${args.join(" ")} is a usage error saying there is no bundle to resolve the target in`, () =>
			Effect.gen(function* () {
				const result = yield* inSandbox(EMPTY_KNOWLEDGE_REPO, args);
				assert.strictEqual(result.exitCode, 64);
				assert.include(result.stderr, "there is no bundle to resolve the target in");
				assert.include(result.stderr, NO_BUNDLES);
				assert.strictEqual(result.stdout, "");
			}),
		);
	}
});

describe("a project with one bundle", () => {
	const ONE_BUNDLE = {
		"okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
		"index.md": "# Index\n",
		"a.md": note(),
	};

	for (const [args, json] of [
		[["validate"], false],
		[["stale"], false],
		[["graph"], false],
		[["context"], false],
		[["validate", "--format", "json"], true],
		[["stale", "--format", "json"], true],
		[["graph", "--format", "json"], true],
		[["context", "--format", "json"], true],
	] as const) {
		it.effect(`okfit ${args.join(" ")} never says no bundles`, () =>
			Effect.gen(function* () {
				const result = yield* inSandbox(ONE_BUNDLE, [...args]);
				assert.strictEqual(result.exitCode, 0, result.stderr);
				// A clean human validate or stale prints nothing; the other outputs are never empty.
				if (json || args[0] === "graph" || args[0] === "context") assert.isAbove(result.stdout.length, 0);
				assert.notInclude(result.stdout, "no bundles");
				assert.notInclude(result.stderr, "no bundles");
			}),
		);
	}
});

describe("a bundle set whose every bundle is not mounted", () => {
	for (const args of [["validate"], ["lint"], ["stale"], ["graph"], ["query", "list"], ["context"]]) {
		for (const named of [[], ["--bundle", "aa"]]) {
			it.effect(`okfit ${[...args, ...named].join(" ")} lists it as not mounted and exits 0`, () =>
				Effect.gen(function* () {
					const result = yield* inSandbox(NOT_MOUNTED_ONLY, [...args, ...named]);
					assert.strictEqual(result.exitCode, 0, result.stderr);
					// `context` lists the bundles when it is not narrowed to one; narrowed, it prints the line.
					assert.include(result.stdout, args[0] === "context" && named.length === 0 ? "aa  not-mounted" : NOT_MOUNTED);
					assert.notInclude(result.stdout, "no bundles:");
				}),
			);
		}
	}

	it.effect("okfit context --bundle aa tells it right under the first line, before the vocabulary", () =>
		Effect.gen(function* () {
			const result = yield* inSandbox(NOT_MOUNTED_ONLY, ["context", "--bundle", "aa"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const lines = result.stdout.split("\n");
			assert.strictEqual(lines[0], `project root: ${result.root}`);
			assert.strictEqual(lines[1], NOT_MOUNTED);
			assert.strictEqual(lines.filter((l) => l === NOT_MOUNTED).length, 1);
			// a config was resolved for the project: a bundle chosen by name that has none of its own reports that one
			assert.include(lines, `config: ${join(result.root, "okfit.toml")}`);
			assert.notInclude(lines, "config: (none)");
			const json = yield* inSandbox(NOT_MOUNTED_ONLY, ["context", "--bundle", "aa", "--format", "json"]);
			assert.strictEqual(json.exitCode, 0, json.stderr);
			assert.strictEqual(
				(JSON.parse(json.stdout) as { readonly config_path: unknown }).config_path,
				join(json.root, "okfit.toml"),
			);
		}),
	);

	it.effect("okfit sync --dry-run notes it on stderr, as it always has, and exits 0", () =>
		Effect.gen(function* () {
			const result = yield* inSandbox(NOT_MOUNTED_ONLY, ["sync", "--dry-run"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.include(result.stderr, NOT_MOUNTED);
			assert.notInclude(result.stdout, "no bundles:");
		}),
	);

	it.effect("--format json lists the bundle with its state", () =>
		Effect.gen(function* () {
			const result = yield* inSandbox(NOT_MOUNTED_ONLY, ["validate", "--format", "json"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			const envelope = JSON.parse(result.stdout) as Envelope;
			assert.deepStrictEqual(
				envelope.bundles.map((b) => [b.name, b.state]),
				[["aa", "not-mounted"]],
			);
		}),
	);
});

describe("okfit context --bundle: the profile a bundle requested", () => {
	const PROJECT_WITH_BUNDLES = {
		"okfit.toml":
			'[bundle]\npath = "okf"\nprofile = "none"\n\n[bundles.cfg]\npath = "cfg"\n\n[bundles.bare]\npath = "bare"\n\n[checkouts.shared]\nrepo = "acme/shared"\npath = "vendor/shared"\nkind = "path"\nbundles = ["mounted"]\n',
		"okf/index.md": "# Index\n",
		"cfg/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
		"cfg/index.md": "# Cfg\n",
		"bare/index.md": "# Bare\n",
		"vendor/shared/mounted/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
		"vendor/shared/mounted/index.md": "# Mounted\n",
	};

	interface ContextJson {
		readonly config_path: string | null;
		readonly profile_requested: string | null;
	}

	const contextOf = (name: string) =>
		Effect.gen(function* () {
			const json = yield* inSandbox(PROJECT_WITH_BUNDLES, ["context", "--bundle", name, "--format", "json"]);
			assert.strictEqual(json.exitCode, 0, json.stderr);
			const human = yield* inSandbox(PROJECT_WITH_BUNDLES, ["context", "--bundle", name]);
			assert.strictEqual(human.exitCode, 0, human.stderr);
			return {
				envelope: JSON.parse(json.stdout) as ContextJson,
				root: json.root,
				humanRoot: human.root,
				lines: human.stdout.split("\n"),
			};
		});

	it.effect("a bundle with its own config reports that file and the profile it asked for", () =>
		Effect.gen(function* () {
			const { envelope, root, humanRoot, lines } = yield* contextOf("cfg");
			assert.strictEqual(envelope.config_path, `${root}/cfg/okfit.toml`);
			assert.strictEqual(envelope.profile_requested, "none");
			assert.include(lines, `config: ${humanRoot}/cfg/okfit.toml`);
		}),
	);

	it.effect("a bundle with no config of its own reports the project's file and requests no profile", () =>
		Effect.gen(function* () {
			const { envelope, root, humanRoot, lines } = yield* contextOf("bare");
			assert.strictEqual(envelope.config_path, `${root}/okfit.toml`);
			assert.isNull(envelope.profile_requested);
			assert.include(lines, `config: ${humanRoot}/okfit.toml`);
			assert.include(lines, "profile: (none)");
		}),
	);

	it.effect("a mounted checkout's bundle reports its own file and the profile it asked for", () =>
		Effect.gen(function* () {
			const { envelope, root } = yield* contextOf("mounted");
			assert.strictEqual(envelope.config_path, `${root}/vendor/shared/mounted/okfit.toml`);
			assert.strictEqual(envelope.profile_requested, "none");
		}),
	);
});
