import { existsSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, Layer, Option, Path } from "effect";
import { bundleForPath } from "../../src/config/choose.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { repositoryCandidate, repositoryFiles } from "../../src/repository/files.js";
import { fixRepository } from "../../src/repository/fix.js";
import { privateNameFindings } from "../../src/validate/privateNames.js";
import { git, initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { entryNamed, gitAnswering, resolvedAt, setAt, writeTree } from "../utils/set.js";
import { concept, own } from "../utils/setGraph.js";

/** A project whose config writes a bundle, a checkout and its own bundle in another case than the directories have. */

const DIRTY = "# T\n\nText. \n";
const CONFIG = `[bundle]\npath = "OKF"\nprofile = "none"\n[bundles.kb]\npath = "Docs/KB"\naccess = "read"\n[checkouts.co]\nrepo = "o/co"\npath = "CO"\n[lint.markdown]\nno_trailing_spaces = "warn"\n[markdown]\nfiles = ["**/*.md"]\n`;
const FILES = {
	"okfit.toml": CONFIG,
	"README.md": DIRTY,
	"okf/index.md": DIRTY,
	"docs/kb/b.md": DIRTY,
	"docs/kb/index.md": "# I\n",
	"docs/kb/okfit.toml": own(),
	"docs/kbs.md": DIRTY,
	"co/README.md": DIRTY,
};

/** The set of the project, over a disk in memory that finds a name in any case and any Unicode form, as APFS does. */
const setOnFoldingDisk = (files: Readonly<Record<string, string>>) =>
	withDir("okfit-spelling-", (dir) =>
		Effect.gen(function* () {
			// The config is read from the real disk, where the test need not know how names compare.
			yield* writeTree(dir, { "okfit.toml": files["okfit.toml"] ?? "" });
			const resolved = yield* resolvedAt(dir);
			const disk = MemoryFileSystem.layerWith(files, {
				root: dir,
				caseSensitive: false,
				normalizationSensitive: false,
			});
			const platform = Layer.mergeAll(TestPlatform, disk, gitAnswering(undefined));
			const listing = Layer.mergeAll(
				TestPlatform,
				disk,
				Git.layerTest({ lsFiles: () => Effect.succeed([]), untrackedFiles: () => Effect.succeed(Object.keys(files)) }),
			);
			const set = yield* resolveBundleSet(resolved).pipe(Effect.provide(platform));
			return {
				dir,
				set,
				path: yield* Path.Path.pipe(Effect.provide(TestPlatform)),
				listed: yield* repositoryFiles(set).pipe(Effect.provide(listing)),
			};
		}),
	);

const REAL_DISK_FOLDS = existsSync(import.meta.filename.toUpperCase());

describe("a directory the config spells in another case than the disk", () => {
	it.effect("holds its files: none of them is one outside the bundles", () =>
		Effect.gen(function* () {
			const { dir, listed, path, set } = yield* setOnFoldingDisk(FILES);
			assert.deepStrictEqual(listed.files, ["README.md", "docs/kbs.md"]);
			const candidate = repositoryCandidate(set, path);
			assert.deepStrictEqual(
				["docs/kb/b.md", "co/README.md", "docs/kbs.md"].map((file) => candidate(join(dir, file))),
				[undefined, undefined, "docs/kbs.md"],
			);
			const kb = entryNamed(set, "kb");
			assert.strictEqual(kb.spelledRoot, join(dir, "docs/kb"));
			const choice = bundleForPath(set, join(dir, "docs/kb/b.md"), path);
			assert.strictEqual(choice._tag === "Chosen" ? choice.path : choice._tag, join(dir, "Docs/KB/b.md"));
		}),
	);

	it.effect("holds them in another Unicode form too, whichever of the two git lists", () =>
		Effect.gen(function* () {
			const [composed, decomposed] = ["caf\u00e9", "cafe\u0301"];
			for (const [written, stored] of [
				[composed, decomposed],
				[decomposed, composed],
				// The disk and the config agree, and git lists the composed form.
				[decomposed, decomposed],
			] as const) {
				const { listed } = yield* setOnFoldingDisk({
					"okfit.toml": CONFIG.replace("Docs/KB", written),
					"okf/index.md": DIRTY,
					[`${stored}/b.md`]: DIRTY,
				});
				assert.deepStrictEqual(listed.files, []);
			}
		}),
	);

	it.effect("says nothing of a root spelled as the disk has it", () =>
		withDir("okfit-spelling-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...FILES, "okfit.toml": CONFIG.replace("OKF", "okf").replace("Docs/KB", "docs/kb") });
				const set = yield* setAt(dir);
				for (const { spelledRoot } of set.bundles) assert.isUndefined(spelledRoot);
			}),
		),
	);

	it.skipIf(!REAL_DISK_FOLDS)("is never written by the fixes of the files outside it, on a real disk", async () => {
		await Effect.runPromise(
			withDir("okfit-spelling-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, FILES);
					initRepo(dir);
					git(dir, ["add", "README.md"]);
					const set = yield* setAt(dir);
					const done = yield* fixRepository({ set, listed: yield* repositoryFiles(set), dryRun: true });
					assert.deepStrictEqual(
						done.edits.map(({ path }) => path),
						["README.md", "docs/kbs.md"],
					);
				}).pipe(Effect.provide(Layer.provideMerge(Git.layer, TestPlatform))),
			),
		);
	});

	it.effect("is private under either spelling", () =>
		withDir("okfit-spelling-", (dir) =>
			Effect.gen(function* () {
				const files = {
					"okfit.toml": `[bundle]\npath = "okf"\nprofile = "none"\n[bundles.kb]\npath = "KB"\nprivate = true\n`,
					"README.md": "[a](kb/secret.md)\n",
					"okf/index.md": "# I\n",
					"kb/okfit.toml": own(),
					"kb/index.md": "# I\n",
					"kb/README.md": "[a](secret.md)\n",
					"kb/secret.md": concept(),
				};
				yield* writeTree(dir, { "okfit.toml": files["okfit.toml"] });
				const resolved = yield* resolvedAt(dir);
				const disk = MemoryFileSystem.layerWith(files, { root: dir, caseSensitive: false });
				const list = Git.layerTest({
					remoteUrl: () => Effect.succeed(Option.none()),
					lsFiles: () => Effect.succeed([]),
					untrackedFiles: () => Effect.succeed(Object.keys(files)),
				});
				const found = yield* Effect.flatMap(resolveBundleSet(resolved), privateNameFindings).pipe(
					Effect.provide(Layer.mergeAll(TestPlatform, disk, list)),
				);
				assert.deepStrictEqual(
					found.map(({ file }) => file),
					["README.md"],
				);
			}),
		),
	);
});
