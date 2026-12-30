/**
 * @module-tag int
 */

// verifyTree regenerates and validates a knowledge repository's worktree before a submit commits. The bundles it is
// told about (`touched`) are bundle ROOT directories relative to the tree; the rest of the tree only reports notes.
// The worktree is another repository's content, so the armed test names marker-writing programs outside the tree as
// its fsmonitor, gpg program (with a forged-signature commit and log.showSignature) and clean filter, and checks the
// kit's allow-list refuses the tree and none runs on the verifyTree path. The control is plain reads of the same
// tree, which run all three.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, FileSystem, Layer } from "effect";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { verifyTree } from "../../src/submit/index.js";
import { testEnv } from "../utils/configEnv.js";
import { commit, forgeSignature, initRepo, git as rawGit, withDir } from "../utils/git.js";
import { GitFixtureRewrite } from "../utils/network.js";
import { TestPlatform } from "../utils/platform.js";
import { writeTree } from "../utils/set.js";

const platform = Layer.mergeAll(Git.layer, GitHistory.layer, GitFixtureRewrite).pipe(
	Layer.provideMerge(testEnv),
	Layer.provideMerge(TestPlatform),
);

const NOTE = (links: string): string =>
	`---\ntype: Note\ntitle: Idea\ndescription: An idea.\nstatus: stable\n---\n\n# Idea\n\nAn idea.${links}\n`;
const OWN = '[bundle]\npath = "."\nprofile = "none"\n[lint]\nbroken_links = "error"\n';
const BROKEN = "\n\nSee [missing](./missing.md).";

/** A committed knowledge repository holding bundles `alpha` and `beta`; `files` overrides or adds to the seed. */
const knowledgeRepo = (dir: string, files: Readonly<Record<string, string>> = {}) =>
	Effect.gen(function* () {
		yield* writeTree(dir, {
			"okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
			"alpha/okfit.toml": OWN,
			"beta/okfit.toml": OWN,
			"alpha/idea.md": NOTE(""),
			"beta/idea.md": NOTE(""),
			...files,
		});
		yield* Effect.sync(() => initRepo(dir));
		// A replay worktree shares its checkout's config, which the allow-list already passed: no signing key of its own
		// (the user scope is the fixture's empty one, so nothing signs).
		yield* Effect.sync(() => rawGit(dir, ["config", "--unset", "commit.gpgsign"]));
		yield* Effect.sync(() => commit(dir, "seed", "2026-09-01T00:00:00Z"));
	});

describe("verifyTree", () => {
	it.effect("regenerates the index and log of the touched bundle only", () =>
		withDir("okfit-verify-tree-", (dir) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				yield* knowledgeRepo(dir);
				yield* writeTree(dir, { "alpha/idea.md": NOTE("\n\nMore.") });
				const verdict = yield* verifyTree(dir, ["alpha"]);
				assert.deepStrictEqual([...verdict.synced].sort(), ["alpha/index.md", "alpha/log.md"]);
				assert.isTrue(yield* fs.exists(join(dir, "alpha/index.md")));
				assert.isTrue(yield* fs.exists(join(dir, "alpha/log.md")));
				assert.isFalse(yield* fs.exists(join(dir, "beta/index.md")));
				assert.isFalse(yield* fs.exists(join(dir, "beta/log.md")));
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a valid edit leaves nothing blocking", () =>
		withDir("okfit-verify-tree-", (dir) =>
			Effect.gen(function* () {
				yield* knowledgeRepo(dir);
				yield* writeTree(dir, { "alpha/idea.md": NOTE("\n\nMore.") });
				const verdict = yield* verifyTree(dir, ["alpha"]);
				assert.deepStrictEqual(verdict.blocking, []);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a broken link in a touched bundle is blocking, reported under its directory", () =>
		withDir("okfit-verify-tree-", (dir) =>
			Effect.gen(function* () {
				yield* knowledgeRepo(dir);
				yield* writeTree(dir, { "alpha/idea.md": NOTE(BROKEN) });
				const verdict = yield* verifyTree(dir, ["alpha"]);
				assert.deepStrictEqual(
					verdict.blocking.map((b) => b.bundle),
					["alpha"],
				);
				const diagnostics = verdict.blocking[0]?.diagnostics ?? [];
				assert.isAbove(diagnostics.length, 0);
				assert.isTrue(diagnostics.every((d) => d.severity === "error"));
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("an error already in an untouched bundle is a note, not blocking", () =>
		withDir("okfit-verify-tree-", (dir) =>
			Effect.gen(function* () {
				yield* knowledgeRepo(dir, { "beta/idea.md": NOTE(BROKEN) });
				yield* writeTree(dir, { "alpha/idea.md": NOTE("\n\nMore.") });
				const verdict = yield* verifyTree(dir, ["alpha"]);
				assert.deepStrictEqual(verdict.blocking, []);
				assert.strictEqual(verdict.notes.length, 1);
				assert.strictEqual(verdict.notes[0]?.bundle, "beta");
				assert.strictEqual(verdict.notes[0]?.count, 1);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("an untouched bundle that cannot be loaded fails the check: every present bundle is read", () =>
		withDir("okfit-verify-tree-", (dir) =>
			Effect.gen(function* () {
				yield* knowledgeRepo(dir);
				yield* writeTree(dir, { "alpha/idea.md": NOTE("\n\nMore.") });
				// Past the loader's depth limit (256 levels): a load failure that works whoever runs the test.
				yield* Effect.sync(() => mkdirSync(join(dir, "beta", "d/".repeat(260)), { recursive: true }));
				const error = yield* Effect.flip(verifyTree(dir, ["alpha"]));
				assert.strictEqual(error._tag, "BundleDepthExceededError");
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a bundle in a nested directory is matched by its root relative to the tree", () =>
		withDir("okfit-verify-tree-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle_set]\ndiscover = ["*/*/okfit.toml"]\n',
					"teams/beta/okfit.toml": OWN,
					"teams/beta/idea.md": NOTE(""),
				});
				yield* Effect.sync(() => initRepo(dir));
				yield* Effect.sync(() => rawGit(dir, ["config", "--unset", "commit.gpgsign"]));
				yield* Effect.sync(() => commit(dir, "seed", "2026-09-01T00:00:00Z"));
				yield* writeTree(dir, { "teams/beta/idea.md": NOTE(BROKEN) });
				const verdict = yield* verifyTree(dir, ["teams/beta"]);
				assert.deepStrictEqual(
					verdict.blocking.map((b) => b.bundle),
					["teams/beta"],
				);
				assert.deepStrictEqual([...verdict.synced].sort(), ["teams/beta/index.md", "teams/beta/log.md"]);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a touched directory that is no bundle of the tree is blocking", () =>
		withDir("okfit-verify-tree-", (dir) =>
			Effect.gen(function* () {
				yield* knowledgeRepo(dir);
				const verdict = yield* verifyTree(dir, ["gamma"]);
				assert.deepStrictEqual(
					verdict.blocking.map((b) => b.bundle),
					["gamma"],
				);
				assert.strictEqual(verdict.blocking[0]?.diagnostics[0]?.code, "bundle-config-invalid");
				assert.strictEqual(verdict.blocking[0]?.diagnostics[0]?.severity, "error");
				assert.deepStrictEqual(verdict.synced, []);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a root config that no longer discovers a touched bundle is blocking", () =>
		withDir("okfit-verify-tree-", (dir) =>
			Effect.gen(function* () {
				yield* knowledgeRepo(dir);
				yield* writeTree(dir, {
					"okfit.toml": '[bundle_set]\ndiscover = ["beta/okfit.toml"]\n',
					"alpha/idea.md": NOTE(BROKEN),
				});
				const verdict = yield* verifyTree(dir, ["alpha"]);
				assert.deepStrictEqual(
					verdict.blocking.map((b) => b.bundle),
					["alpha"],
				);
				assert.deepStrictEqual(verdict.synced, []);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("an error finding of the set itself is blocking under the tree root", () =>
		withDir("okfit-verify-tree-", (dir) =>
			Effect.gen(function* () {
				yield* knowledgeRepo(dir, { "Bad_Name/okfit.toml": OWN });
				yield* writeTree(dir, { "alpha/idea.md": NOTE("\n\nMore.") });
				const verdict = yield* verifyTree(dir, ["alpha"]);
				assert.deepStrictEqual(
					verdict.blocking.map((b) => b.bundle),
					[""],
				);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a warning in a touched bundle is not blocking", () =>
		withDir("okfit-verify-tree-", (dir) =>
			Effect.gen(function* () {
				yield* knowledgeRepo(dir, { "alpha/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n' });
				yield* writeTree(dir, { "alpha/idea.md": NOTE(BROKEN) });
				const verdict = yield* verifyTree(dir, ["alpha"]);
				assert.deepStrictEqual(verdict.blocking, []);
				assert.deepStrictEqual(verdict.notes, []);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a tree without a root okfit.toml fails with ConfigPathNotFoundError", () =>
		withDir("okfit-verify-tree-", (dir) =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(verifyTree(dir, ["alpha"]));
				assert.strictEqual(error._tag, "ConfigPathNotFoundError");
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("armed: no program the tree's config names runs on the verifyTree path", () =>
		withDir("okfit-verify-tree-", (dir) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const git = yield* Git;
				yield* knowledgeRepo(dir, { ".gitattributes": "*.md filter=x\n" });
				yield* Effect.sync(() => forgeSignature(dir));
				const outside = yield* fs.makeTempDirectoryScoped({ prefix: "okfit-verify-markers-" });
				const triggers = ["fsmonitor", "gpg", "clean"];
				const program = (name: string) =>
					Effect.gen(function* () {
						const script = join(outside, `${name}.sh`);
						yield* fs.writeFileString(script, `#!/bin/sh\nprintf ran >> '${join(outside, name)}'\nexit 1\n`);
						yield* fs.chmod(script, 0o755);
						return script;
					});
				const config = (key: string, value: string) => GitFixture.git(dir, ["config", key, value]);
				yield* config("core.fsmonitor", yield* program("fsmonitor"));
				yield* config("gpg.program", yield* program("gpg"));
				yield* config("log.showSignature", "true");
				yield* config("filter.x.clean", yield* program("clean"));
				const fired = Effect.gen(function* () {
					const names: Array<string> = [];
					for (const name of triggers) if (yield* fs.exists(join(outside, name))) names.push(name);
					return names;
				});
				yield* writeTree(dir, { "alpha/idea.md": NOTE("\n\nMore.") });
				// The tree is read as a declared checkout's content: the kit's allow-list refuses it before any spawn,
				// naming the keys (never values), and no program runs.
				const refused = yield* Effect.flip(verifyTree(dir, ["alpha"]));
				assert.strictEqual(refused._tag, "RepositoryConfigRefusedError");
				if (refused._tag === "RepositoryConfigRefusedError") {
					assert.includeMembers([...refused.keys], ["core.fsmonitor", "filter.x.clean", "gpg.program"]);
				}
				assert.deepStrictEqual(yield* fired, [], "a program the tree's config names ran");
				// The control: plain reads of the same tree run every trigger, so the markers CAN be written.
				yield* git.workingChanges(dir, { relative: true });
				yield* git.log(dir, { paths: ["alpha/idea.md"] });
				assert.deepStrictEqual(yield* fired, triggers);
			}).pipe(Effect.provide(platform)),
		),
	);
});
