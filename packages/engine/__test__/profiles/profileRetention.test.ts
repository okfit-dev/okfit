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

	it.effect(
		"keep a profile that is served again as the most recently used, so a profile in use is not the one to go",
		() =>
			withDir("okfit-retention-", (dir) =>
				Effect.gen(function* () {
					const resolver = yield* ProfileResolver;
					const resolve = (path: string) =>
						resolver.resolveExternal({ path }, owned(dir)).pipe(Effect.provide(PlainPlatform));
					yield* writeTree(dir, {
						"busy/okfit-profile.toml": '[profile]\nname = "busy"\ncontract = 1\n',
						...Object.fromEntries(
							Array.from({ length: COUNT }, (_, index) => [
								`p${index}/okfit-profile.toml`,
								`[profile]\nname = "p${index}"\ncontract = 1\n`,
							]),
						),
					});
					assert.strictEqual((yield* resolve("busy"))._tag, "Loaded");
					// the manifest is edited into something that does not parse: the last good profile stays in force
					yield* writeTree(dir, { "busy/okfit-profile.toml": "[profile\n" });
					for (let index = 0; index < COUNT; index++) {
						assert.strictEqual((yield* resolve(`p${index}`))._tag, "Loaded");
						const busy = yield* resolve("busy");
						assert.strictEqual(busy._tag, "Loaded", `the profile in use was dropped after ${index + 1} others`);
						assert.isDefined(busy._tag === "Loaded" ? busy.retained : undefined);
					}
				}),
			).pipe(Effect.provide(resolverOver([]))),
	);
});
