import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { ProfileScope } from "../../src/profiles/external.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { withDir } from "../utils/git.js";
import { testOwner } from "../utils/owner.js";
import { PlainPlatform } from "../utils/platform.js";
import { resolverOver } from "../utils/profiles.js";
import { writeTree } from "../utils/set.js";

// What the resolver keeps of the profiles it has loaded is bounded by a count of manifests, never by how many times they
// were read or edited: a server that lives for days holds the same.

const COUNT = 200;
const owned = (root: string): ProfileScope => ({ projectRoot: root, confineRoot: root, code: "run", owner: testOwner });

describe("the resolver's last good profiles", () => {
	it.effect("hold at most a bounded number of manifests however many profiles are loaded", () =>
		withDir("okfit-retention-", (dir) =>
			Effect.gen(function* () {
				const resolver = yield* ProfileResolver;
				yield* writeTree(
					dir,
					Object.fromEntries(
						Array.from({ length: COUNT }, (_, index) => [
							`p${index}/okfit-profile.toml`,
							`[profile]\nname = "p${index}"\ncontract = 1\n`,
						]),
					),
				);
				for (let index = 0; index < COUNT; index++) {
					const outcome = yield* resolver
						.resolveExternal({ path: `p${index}` }, owned(dir))
						.pipe(Effect.provide(PlainPlatform));
					assert.strictEqual(outcome._tag, "Loaded");
				}
				const { loads, lastGood } = resolver.held();
				assert.isAtMost(loads, 64);
				assert.isAtMost(lastGood, 64 * 3);
				// control: the counts are not stuck at zero
				assert.isAbove(loads, 0);
				assert.isAbove(lastGood, 0);
			}),
		).pipe(Effect.provide(resolverOver([]))),
	);
});
