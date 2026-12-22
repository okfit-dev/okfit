import { rm } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Result } from "effect";
import { loadEach, loadSet } from "../../src/validate/references.js";
import { TWO_BUNDLES_TREE } from "../fixtures/folders.js";
import { unopenable } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { setAt, writeTree } from "../utils/set.js";

describe("loadEach", () => {
	it.effect("answers each present bundle or its failure, in set order, and leaves out one that is not mounted", () => {
		const blocked = new Set<string>();
		return withDir("okfit-load-each-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, TWO_BUNDLES_TREE);
				blocked.add(join(dir, "alpha/index.md"));
				const set = yield* setAt(dir);
				const loads = yield* loadEach(set);
				assert.deepStrictEqual(
					loads.map(({ entry, bundle }) => [entry.name, Result.isSuccess(bundle) ? "loaded" : bundle.failure._tag]),
					[
						["own", "loaded"],
						["alpha", "BundleReadError"],
						["beta", "loaded"],
					],
				);
				// Control: the strict load still fails whole.
				assert.strictEqual((yield* Effect.flip(loadSet(set)))._tag, "BundleReadError");

				yield* Effect.promise(() => rm(join(dir, "beta"), { recursive: true }));
				const without = yield* loadEach(yield* setAt(dir));
				assert.deepStrictEqual(
					without.map(({ entry }) => entry.name),
					["own", "alpha"],
				);
			}),
		).pipe(Effect.provide(unopenable(blocked)));
	});
});
