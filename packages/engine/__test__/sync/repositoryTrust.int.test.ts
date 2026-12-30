/**
 * @module-tag int
 */

// The two trust levels okfit reads a bundle's repository under (R20, R22). Strict is the default: a read nobody granted
// the consumer's trust runs under the kit's strict allow-list, so a forgotten grant fails closed. A bundle the
// resolver placed in no declared checkout sits in the consumer's own repository and is read in the pin form of the
// kit's untrusted mode (`repositoryTrustFor`): an ordinary repository's own keys are read, programs stay pinned, and
// include directives are followed and their keys pinned; only one the kit cannot follow (a target in the work tree, a
// cycle) or `core.sshCommand` is refused. A bundle in a declared checkout is sealed strict. A
// refusal is okfit's `RepositoryConfigRefusedError`, its keys redacted. Real git in temp directories, under the kit's
// `GitFixture` environment.

import { join } from "node:path";
import { assert, describe, it, layer } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { OkfitConfig } from "@okfit/core";
import { DateTime, Effect, FileSystem, Layer, Option, Path } from "effect";
import { repositoryTrustFor } from "../../src/config/repositoryTrust.js";
import { selectBundles } from "../../src/config/set.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { asConsumerRepository, asDeclaredCheckout, inBundleRepository } from "../../src/provenance/RepositoryGit.js";
import { planSync, runSync } from "../../src/sync/run.js";
import { diagnosticsOf, runSet } from "../../src/validate/runSet.js";
import { changeSince } from "../../src/verify/diff.js";
import { loadPreviews } from "../../src/verify/run.js";
import { NO_GIT_CHECKS } from "../utils/engine.js";
import { entryOf } from "../utils/entry.js";
import { TestPlatform } from "../utils/platform.js";
import { setAt, writeTree } from "../utils/set.js";
import { GitFixtureLayer } from "../utils/spawns.js";

const CONCEPT = "---\ntype: Module\ntitle: A\ngenerated:\n  by: human:ada\n---\n\n# A\n";
const TrustLayer = Layer.mergeAll(GitHistory.layer).pipe(Layer.provideMerge(GitFixtureLayer));
const NOW = DateTime.makeUnsafe("2026-12-01T00:00:00Z");

/**
 * Keys an ordinary repository carries: the kit's strict allow-list refuses the first three and admits the last
 * (round 5), and its pin form refuses none of them.
 */
const ORDINARY: ReadonlyArray<readonly [string, string]> = [
	["commit.template", ".gitmessage"],
	["fetch.recursesubmodules", "true"],
	["savvy.installlifecyclescripts", "true"],
	["branch.main.github-pr-owner-number", "o#r#1"],
];
const STRICT_REFUSED = ["commit.template", "fetch.recursesubmodules", "savvy.installlifecyclescripts"];

/** A committed repository at `<tmp>/<name>` with the bundle `okf/` (one unstamped concept) and `keys` in its own config. */
const repoWith = (keys: ReadonlyArray<readonly [string, string]>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const repo = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "okfit-trust-" }));
		yield* fs.makeDirectory(path.join(repo, "okf"));
		yield* fs.writeFileString(path.join(repo, "okf", "a.md"), CONCEPT);
		yield* GitFixture.git(repo, ["init", "-q", "-b", "main"]);
		yield* GitFixture.git(repo, ["add", "-A"]);
		yield* GitFixture.git(repo, ["commit", "-q", "-m", "seed"]);
		for (const [key, value] of keys) yield* GitFixture.git(repo, ["config", "--local", key, value]);
		return { repo, bundleRoot: path.join(repo, "okf"), concept: path.join(repo, "okf", "a.md") };
	});

/** Adds `keys` to the local config of a repository `repoWith` already made, returning its bundle paths. */
const repoWithAt = (repo: string, keys: ReadonlyArray<readonly [string, string]>) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		for (const [key, value] of keys) yield* GitFixture.git(repo, ["config", "--local", key, value]);
		return { repo, bundleRoot: path.join(repo, "okf"), concept: path.join(repo, "okf", "a.md") };
	});

/** The generated-mode plan, which walks the unstamped concept's history: every read runs in the bundle's repository. */
const plan = (bundleRoot: string, checkout: Option.Option<string>) =>
	planSync({
		bundleRoot,
		config: OkfitConfig.DEFAULTS,
		modes: new Set(["generated"]),
		dryRun: true,
		entry: entryOf(bundleRoot, "read-write", { checkout }),
	});

const refusedKeysOf = (error: { readonly _tag: string }): ReadonlyArray<string> | undefined =>
	error._tag === "RepositoryConfigRefusedError"
		? (error as unknown as { keys: ReadonlyArray<string> }).keys
		: undefined;

layer(TrustLayer)("strict by default, pin only for the consumer's own repository", (it) => {
	it.effect("an ordinary repository: the consumer's plan reads it; a checkout's is refused", () =>
		Effect.gen(function* () {
			const { bundleRoot } = yield* repoWith(ORDINARY);
			const consumer = yield* plan(bundleRoot, Option.none());
			assert.deepStrictEqual(consumer.result.generated.written, ["a"], "the concept was walked and stamped");
			const declared = yield* Effect.flip(plan(bundleRoot, Option.some("kb")));
			assert.deepStrictEqual(refusedKeysOf(declared), STRICT_REFUSED);
		}),
	);

	it.effect("actions/checkout's credential includeIf keys: the consumer's plan follows them and reads (#1518)", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const outside = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "okfit-creds-" }));
			const creds = path.join(outside, "git-credentials.config");
			yield* fs.writeFileString(creds, '[http "https://github.com/"]\n\textraheader = AUTHORIZATION: basic x\n');
			const { repo } = yield* repoWith([]);
			const gitDir = path.join(repo, ".git");
			const { bundleRoot } = yield* repoWithAt(repo, [
				...ORDINARY,
				[`includeIf.gitdir:${gitDir}.path`, creds],
				[`includeIf.gitdir:${gitDir}/worktrees/*.path`, creds],
				["includeIf.gitdir:/github/workspace/.git.path", creds],
				["includeIf.gitdir:/github/workspace/.git/worktrees/*.path", creds],
			]);
			const consumer = yield* plan(bundleRoot, Option.none());
			assert.deepStrictEqual(consumer.result.generated.written, ["a"], "the concept was walked and stamped");
		}),
	);

	it.effect("an include whose target is in the work tree is refused even in pin mode, named, value never printed", () =>
		Effect.gen(function* () {
			const { bundleRoot } = yield* repoWith([...ORDINARY, ["include.path", "../extra.cfg"]]);
			const refused = yield* Effect.flip(plan(bundleRoot, Option.none()));
			assert.deepStrictEqual(refusedKeysOf(refused), ["include.path"]);
			assert.include(refused.message, "include.path");
			assert.include(refused.message, "move the include's target outside the work tree, or remove the include");
			assert.notInclude(refused.message, "extra.cfg");
		}),
	);

	it.effect("a credential in a refused key name never reaches the error's keys or message", () =>
		Effect.gen(function* () {
			const { bundleRoot } = yield* repoWith([["url.https://alice:SECRETTOKEN@example.invalid/.insteadof", "x"]]);
			const refused = yield* Effect.flip(plan(bundleRoot, Option.some("kb")));
			const keys = refusedKeysOf(refused) ?? [];
			assert.strictEqual(keys.length, 1, refused.message);
			assert.include(keys[0] ?? "", "example.invalid");
			assert.notInclude(keys.join(" "), "SECRETTOKEN");
			assert.notInclude(refused.message, "SECRETTOKEN");
		}),
	);

	it.effect(
		"changeSince and the picker previews with no entry are strict; granted the consumer's trust they read",
		() =>
			Effect.gen(function* () {
				const { concept } = yield* repoWith(ORDINARY);
				const at = NOW;
				const strict = yield* Effect.flip(changeSince({ file: concept, at }));
				assert.deepStrictEqual(refusedKeysOf(strict), STRICT_REFUSED);
				const consumer = yield* changeSince({ file: concept, at }).pipe(
					repositoryTrustFor({ checkout: Option.none() }),
				);
				assert.strictEqual(consumer._tag, "diff");
				const candidate = {
					id: "a",
					path: concept,
					integrity: "drifted",
					boundAt: DateTime.formatIso(at),
				} as unknown as Parameters<typeof loadPreviews>[0][number];
				const noEntry = yield* loadPreviews([candidate]);
				assert.deepStrictEqual(noEntry.get("a")?.own, { _tag: "no-baseline", reason: "not-a-repository" });
				const granted = yield* loadPreviews([candidate]).pipe(repositoryTrustFor({ checkout: Option.none() }));
				assert.strictEqual(granted.get("a")?.own?._tag, "diff");
			}),
	);

	it.effect(
		"nesting: a consumer grant inside a sealed checkout stays strict, and a seal inside a grant is strict",
		() =>
			Effect.gen(function* () {
				const git = yield* Git;
				const { repo } = yield* repoWith(ORDINARY);
				const read = git.configList(repo, { scope: "local" }).pipe(inBundleRepository);
				assert.isAbove((yield* asConsumerRepository(read)).length, 0, "control: the granted read succeeds");
				// strict around pin
				const sealedGrant = yield* Effect.flip(asDeclaredCheckout(asConsumerRepository(read)));
				assert.deepStrictEqual(refusedKeysOf(sealedGrant), STRICT_REFUSED);
				// pin around strict
				const grantedSeal = yield* Effect.flip(asConsumerRepository(asDeclaredCheckout(read)));
				assert.deepStrictEqual(refusedKeysOf(grantedSeal), STRICT_REFUSED);
			}),
	);
});

describe("runSet", () => {
	layer(TrustLayer)((it) => {
		it.effect("a bundle in a managed checkout is read strictly, the consumer's own bundle in pin mode", () =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "okfit-trust-set-" }));
				const consumerFiles = {
					"okfit.toml":
						'[bundles.own]\npath = "own"\n[bundles.theirs]\npath = "co/pa/kb"\n[checkouts.pa]\nrepo = "o/pa"\npath = "co/pa"\nkind = "clone"\n',
					"own/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
					"own/a.md": CONCEPT,
					".gitignore": "co/\n",
				};
				yield* writeTree(dir, consumerFiles);
				yield* writeTree(path.join(dir, "co", "pa"), {
					"kb/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
					"kb/a.md": CONCEPT,
				});
				for (const repo of [dir, path.join(dir, "co", "pa")]) {
					yield* GitFixture.git(repo, ["init", "-q", "-b", "main"]);
					yield* GitFixture.git(repo, ["add", "-A"]);
					yield* GitFixture.git(repo, ["commit", "-q", "-m", "seed"]);
					for (const [key, value] of ORDINARY) yield* GitFixture.git(repo, ["config", "--local", key, value]);
				}
				const set = yield* setAt(dir);
				assert.deepStrictEqual(
					set.bundles.map((entry) => [entry.name, Option.getOrUndefined(entry.checkout)]),
					[
						["own", undefined],
						["theirs", "pa"],
					],
				);
				const own = set.bundles.filter((entry) => entry.name === "own");
				const ownRun = yield* runSet({ set, bundles: own, now: NOW, disabledChecks: NO_GIT_CHECKS });
				assert.strictEqual(ownRun.runs.length, 1, "control: the consumer's bundle validates in pin mode");
				const theirs = yield* selectBundles(set, Option.some("theirs"));
				// The refusal is that bundle's finding (it has no result), not a failed run, and names every refused key.
				const refused = yield* runSet({ set, bundles: theirs, now: NOW, disabledChecks: NO_GIT_CHECKS });
				const theirRun = refused.runs[0];
				assert.isTrue(Option.isNone(theirRun?.result ?? Option.some(undefined)));
				const findings = theirRun === undefined ? [] : diagnosticsOf(theirRun);
				assert.strictEqual(findings.length, 1);
				assert.strictEqual(findings[0]?.code, "bundle-config-invalid");
				for (const key of STRICT_REFUSED) assert.include(findings[0]?.message ?? "", key);
			}),
		);

		/** `lib` with ordinary keys and a program in its own git config, mounted as `checkouts` says; `ran` is the program's mark. */
		const mounted = (checkouts: string) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "okfit-trust-path-" }));
				const lib = path.join(dir, "outer", "lib");
				const ran = path.join(dir, "ran");
				const program = path.join(dir, "program.sh");
				yield* fs.writeFileString(program, `#!/bin/sh\nprintf ran >> '${ran}'\ncat\n`);
				yield* fs.chmod(program, 0o755);
				const monitor = path.join(dir, "monitor.sh");
				yield* fs.writeFileString(monitor, `#!/bin/sh\nprintf ran >> '${ran}'\n`);
				yield* fs.chmod(monitor, 0o755);
				yield* writeTree(dir, {
					"app/okfit.toml": `[bundles.theirs]\npath = "../outer/lib/kb"\naccess = "read-write"\n${checkouts}`,
				});
				yield* writeTree(lib, {
					".gitattributes": "*.md filter=up\n",
					"kb/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
					"kb/a.md": CONCEPT,
				});
				yield* GitFixture.git(lib, ["init", "-q", "-b", "main"]);
				yield* GitFixture.git(lib, ["add", "-A"]);
				yield* GitFixture.git(lib, ["commit", "-q", "-m", "seed"]);
				for (const [key, value] of [...ORDINARY, ["filter.up.clean", program], ["core.fsmonitor", monitor]] as const)
					yield* GitFixture.git(lib, ["config", "--local", key, value]);
				const set = yield* setAt(path.join(dir, "app"));
				const [entry] = set.bundles;
				if (entry === undefined) return assert.fail("the set has no bundle");
				const sync = (staged: boolean) =>
					planSync({
						bundleRoot: entry.root,
						config: entry.config,
						modes: new Set(["generated"]),
						dryRun: true,
						entry,
						...(staged ? { staged: { at: NOW } } : {}),
					});
				return { lib, ran, sync, concept: path.join(lib, "kb", "a.md") };
			});
		const LIB = '[checkouts.lib]\nrepo = "o/lib"\npath = "../outer/lib"\naccess = "read-write"\n';
		const OUTER = '[checkouts.outer]\nrepo = "o/outer"\npath = "../outer"\naccess = "read-write"\n';

		for (const [title, checkouts, read] of [
			["of kind path", `${LIB}kind = "path"\n`, true],
			["with no kind, which is path", LIB, true],
			["of kind path inside another of kind path", `${LIB}${OUTER}kind = "path"\n`, true],
			["of kind clone", `${LIB}kind = "clone"\n`, false],
			["of kind path inside one okfit manages", `${LIB}kind = "path"\n${OUTER}kind = "clone"\n`, false],
			["okfit manages inside one of kind path", `${LIB}kind = "clone"\n${OUTER}kind = "path"\n`, false],
		] as const) {
			it.effect(`a checkout ${title} is ${read ? "read as the consumer's own repository" : "read strictly"}`, () =>
				Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					const { ran, sync } = yield* mounted(checkouts);
					if (read) assert.deepStrictEqual((yield* sync(false)).result.generated.written, ["a"]);
					else assert.includeMembers([...(refusedKeysOf(yield* Effect.flip(sync(false))) ?? [])], STRICT_REFUSED);
					assert.isFalse(yield* fs.exists(ran), "a program its git config names ran");
				}),
			);
		}

		it.effect(
			"a staged run in a checkout of kind path is refused: it would end in a git add, which runs its filters",
			() =>
				Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					const { lib, ran, sync, concept } = yield* mounted(`${LIB}kind = "path"\n`);
					yield* fs.writeFileString(concept, `${CONCEPT}\nMore.\n`);
					yield* GitFixture.git(lib, ["add", "kb/a.md"]);
					assert.isTrue(yield* fs.exists(ran), "control: a git add runs the program");
					yield* fs.remove(ran);
					assert.includeMembers([...(refusedKeysOf(yield* Effect.flip(sync(true))) ?? [])], STRICT_REFUSED);
					assert.isFalse(yield* fs.exists(ran));
				}),
		);
	});
});

/** The fixture's run options drop a hook's variables from every spawn in their scope, so okfit runs here outside of it. */
const HookLayer = Layer.mergeAll(Git.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));

describe("a checkout read from the project's own git hook", () => {
	// git exports these to a hook. They name the project, and the checkout is another repository.
	const fromHookOf = <A, E, R>(project: string, self: Effect.Effect<A, E, R>) =>
		Effect.acquireUseRelease(
			Effect.sync(() => {
				const saved = { GIT_DIR: process.env.GIT_DIR, GIT_INDEX_FILE: process.env.GIT_INDEX_FILE };
				process.env.GIT_DIR = join(project, ".git");
				process.env.GIT_INDEX_FILE = join(project, ".git", "index");
				return saved;
			}),
			() => self,
			(saved) =>
				Effect.sync(() => {
					for (const [key, value] of Object.entries(saved)) {
						if (value === undefined) delete process.env[key];
						else process.env[key] = value;
					}
				}),
		);

	for (const [kind, unmanagedCheckout] of [
		["one okfit manages", false],
		["one of kind path", true],
	] as const) {
		it.effect(`${kind}: its own config and index answer, not the project's`, () =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const project = yield* repoWith(ORDINARY).pipe(Effect.provide(TrustLayer));
				const mounted = yield* repoWith([]).pipe(Effect.provide(TrustLayer));
				yield* fs.writeFileString(join(mounted.bundleRoot, "b.md"), CONCEPT);
				yield* GitFixture.git(mounted.repo, ["add", "okf/b.md"]).pipe(Effect.provide(TrustLayer));
				const staged = (repo: string) =>
					GitFixture.git(repo, ["diff", "--cached", "--name-only"]).pipe(Effect.provide(TrustLayer));
				const contents = GitFixture.git(mounted.repo, ["show", ":okf/b.md"]).pipe(Effect.provide(TrustLayer));
				const before = yield* contents;
				const result = yield* fromHookOf(
					project.repo,
					runSync({
						dryRun: false,
						bundleRoot: mounted.bundleRoot,
						entry: {
							...entryOf(mounted.bundleRoot, "read-write"),
							checkout: Option.some("shared"),
							...(unmanagedCheckout ? { unmanagedCheckout } : {}),
						},
						config: OkfitConfig.DEFAULTS,
						modes: new Set(["generated"]),
						staged: { at: NOW },
					}).pipe(Effect.provide(HookLayer)),
				);
				assert.deepStrictEqual(result.generated.written, ["b"]);
				// The stamped page is staged where it lives, and the commit under way gains nothing.
				assert.notStrictEqual(yield* contents, before);
				assert.strictEqual(yield* staged(project.repo), "");
			}).pipe(Effect.provide(TestPlatform)),
		);
	}
});
