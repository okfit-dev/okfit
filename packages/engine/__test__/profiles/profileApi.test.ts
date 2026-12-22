import { assert, describe, it } from "@effect/vitest";
import type { AnyCheck, ProfileApi } from "@okfit/core";
import { ProfileFacts } from "@okfit/core";
import { Effect } from "effect";
import { loadProfile } from "../../src/profiles/load.js";

const manifest = { profile: { name: "pin", contract: 1 } };

describe("the facts the engine hands a profile's register", () => {
	it.effect("are the frozen list of the contract, not everything core has", () =>
		Effect.gen(function* () {
			const seen: Array<ProfileApi> = [];
			yield* loadProfile({
				origin: "builtin",
				manifest,
				register: (api) => {
					seen.push(api);
					return { checks: [] };
				},
			});
			assert.lengthOf(seen, 1);
			assert.strictEqual(seen[0]?.Facts, ProfileFacts);
			assert.lengthOf(Object.keys(seen[0]?.Facts ?? {}), 14);
		}),
	);

	it.effect("a module that reaches for a fact outside the list is refused", () =>
		Effect.gen(function* () {
			const refused = yield* Effect.flip(
				loadProfile({
					origin: "builtin",
					manifest,
					register: (api) => ({
						checks: [
							api.Check.make({
								id: "pin/x",
								codes: ["pin/x"],
								source: "profile",
								scope: "document",
								status: "implemented",
								kind: "memoized",
								reads: { outline: (api.Facts as never as Record<string, never>).Outline },
								run: () => api.Effect.succeed([]),
							} as never) as AnyCheck,
						],
					}),
				}),
			);
			assert.strictEqual(refused.reason, "code-failed");
		}),
	);
});
