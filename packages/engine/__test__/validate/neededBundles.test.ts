import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { neededBundles } from "../../src/validate/neededBundles.js";
import { CHAINED_TREE, OWN, REFERENCING_TREE } from "../fixtures/folders.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { entryNamed, gitAnswering, setAt, writeTree } from "../utils/set.js";

/** The names of the bundles that validating `name` needs in the project at `dir`, sorted. */
const neededBy = (dir: string, name: string) =>
	Effect.gen(function* () {
		const set = yield* setAt(dir, gitAnswering("https://github.com/o/n.git"));
		const entry = entryNamed(set, name);
		const roots = (yield* neededBundles(set, [entry])).get(entry.root) ?? new Set<string>();
		return set.bundles
			.filter((bundle) => roots.has(bundle.root))
			.map((bundle) => bundle.name)
			.sort();
	}).pipe(Effect.provide(TestPlatform));

/** `bb`'s config declaring one reference `rr` into the checkout's repository at `path` (the whole of it when absent). */
const bbReferencing = (path?: string): string =>
	`${OWN}\n[references.rr]\nrepo = "o/n"\n${path === undefined ? "" : `path = "${path}"\n`}`;

describe("neededBundles", () => {
	it.effect("a bundle with no references needs itself, one with a reference needs its target too", () =>
		withDir("okfit-needed-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, REFERENCING_TREE);
				assert.deepStrictEqual(yield* neededBy(dir, "aa"), ["aa"]);
				assert.deepStrictEqual(yield* neededBy(dir, "bb"), ["aa", "bb"]);
			}),
		),
	);

	it.effect("the references of a referenced bundle are not followed, and a cycle ends", () =>
		withDir("okfit-needed-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, CHAINED_TREE);
				assert.deepStrictEqual(yield* neededBy(dir, "aa"), ["aa", "bb"]);
				yield* writeTree(dir, { "cc/bb/okfit.toml": bbReferencing("aa") });
				assert.deepStrictEqual(yield* neededBy(dir, "bb"), ["aa", "bb"]);
			}),
		),
	);

	it.effect("a root that covers several bundles needs each of them, and nothing outside it", () =>
		withDir("okfit-needed-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...REFERENCING_TREE, "cc/bb/okfit.toml": bbReferencing() });
				// `own` lies outside the checkout the reference names.
				assert.deepStrictEqual(yield* neededBy(dir, "bb"), ["aa", "bb", "cl"]);
			}),
		),
	);

	it.effect("a root inside a bundle, or reaching one through a link, needs that bundle", () =>
		withDir("okfit-needed-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...REFERENCING_TREE,
					"cc/aa/notes/x.md": "# X\n",
					"cc/bb/okfit.toml": bbReferencing("aa/notes"),
				});
				assert.deepStrictEqual(yield* neededBy(dir, "bb"), ["aa", "bb"]);
				yield* Effect.promise(() => symlink("aa", join(dir, "cc", "alias")));
				yield* writeTree(dir, { "cc/bb/okfit.toml": bbReferencing("alias") });
				assert.deepStrictEqual(yield* neededBy(dir, "bb"), ["aa", "bb"]);
			}),
		),
	);

	it.effect("a reference whose repository is not present needs nothing more", () =>
		withDir("okfit-needed-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...REFERENCING_TREE,
					"cc/bb/okfit.toml": `${OWN}\n[references.far]\nrepo = "o/absent"\n`,
				});
				assert.deepStrictEqual(yield* neededBy(dir, "bb"), ["bb"]);
			}),
		),
	);
});
