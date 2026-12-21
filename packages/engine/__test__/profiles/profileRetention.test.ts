import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { ProfileScope } from "../../src/profiles/external.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { withDir } from "../utils/git.js";
import { trackedGrant } from "../utils/grants.js";
import { entryNamed, ownedByAnother, testOwner } from "../utils/owner.js";
import { PlainPlatform } from "../utils/platform.js";
import { resolverOver } from "../utils/profiles.js";
import { writeTree } from "../utils/set.js";

// What the resolver keeps of the profiles it has loaded is bounded by a count of manifests, never by how many times they
// were read or edited: a server that lives for days holds the same.

const COUNT = 200;
const owned = (root: string): ProfileScope => ({
	projectRoot: root,
	confineRoot: root,
	code: "run",
	owner: testOwner,
	grant: trackedGrant(root),
});

describe("the resolver's last good profiles", { timeout: 60_000 }, () => {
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

	it.effect(
		"never serve a profile that ran as the last good one once its files are another user's: ownership is read at each reload",
		() =>
			withDir("okfit-retention-", (dir) =>
				Effect.gen(function* () {
					const resolver = yield* ProfileResolver;
					yield* writeTree(dir, {
						"mine/okfit-profile.toml": '[profile]\nname = "mine"\ncontract = 1\nchecks = "./checks.js"\n',
						"mine/checks.js": "export default () => ({ checks: [] });\n",
					});
					const resolve = (foreign: (path: string) => boolean) =>
						resolver
							.resolveExternal({ path: "mine" }, owned(dir))
							.pipe(ownedByAnother(foreign), Effect.provide(PlainPlatform));
					const first = yield* resolve(() => false);
					assert.strictEqual(first._tag, "Loaded");
					assert.strictEqual(first._tag === "Loaded" ? first.profile.code : "none", "ran");
					// the manifest is edited into something that does not parse, and by now another user owns it: the profile that
					// ran is no last good for a held scope, so nothing is served from it
					yield* writeTree(dir, { "mine/okfit-profile.toml": "[profile\n" });
					const second = yield* resolve(entryNamed("okfit-profile.toml"));
					assert.strictEqual(second._tag, "Refused");
					// control: the same broken text under the user's own ownership still serves the profile that ran
					const control = yield* resolve(() => false);
					assert.strictEqual(control._tag, "Loaded");
					assert.strictEqual(control._tag === "Loaded" ? control.profile.code : "none", "ran");
					assert.isDefined(control._tag === "Loaded" ? control.retained : undefined);
					// a module another user now owns holds the code of a manifest that still loads, and the held profile is no run
					yield* writeTree(dir, {
						"mine/okfit-profile.toml": '[profile]\nname = "mine"\ncontract = 1\nchecks = "./checks.js"\n# v2\n',
					});
					const third = yield* resolve(entryNamed("checks.js"));
					assert.strictEqual(third._tag, "Loaded");
					assert.strictEqual(third._tag === "Loaded" ? third.profile.code : "none", "untrusted");
					assert.include(
						third._tag === "Loaded" ? (third.heldBecause ?? "") : "",
						"code module is owned by another user",
					);
				}),
			).pipe(Effect.provide(resolverOver([]))),
	);
});
