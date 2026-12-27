import { assert, describe, it } from "@effect/vitest";
import type { AnyCheck, ProfileApi } from "@okfit/core";
import { ProfileFacts } from "@okfit/core";
import { Effect } from "effect";
import { loadProfile } from "../../src/profiles/load.js";

const manifest = { profile: { name: "pin", contract: 1 } };

const WHY =
	"ProfileApi is frozen: okfit promises this surface to every profile (okf/decisions/profile-contract.md). Removing or renaming a member or a fact breaks published profiles. Adding one is a new promise, decided on its own and, from 1.0.0, a new contract version: a fact core needs for its own checks goes in Facts and stays out of ProfileFacts";

/** Every member, checked against the type as well: one the type gains or loses fails the typecheck here. */
const MEMBERS: Readonly<Record<keyof ProfileApi, true>> = {
	contract: true,
	Check: true,
	Facts: true,
	Diagnostic: true,
	DiagnosticRange: true,
	DiagnosticFix: true,
	Effect: true,
	Path: true,
	Digest: true,
};

/** Every fact, checked against the type as the members are. */
const FACTS: Readonly<Record<keyof ProfileApi["Facts"], true>> = {
	Document: true,
	LinkTargets: true,
	SupersededByTarget: true,
	Bundle: true,
	Now: true,
	TypeRules: true,
	Tags: true,
	Scaffolds: true,
	Actors: true,
	ConfigFile: true,
	NonConcepts: true,
	Layout: true,
	DeclaredVersion: true,
	Walk: true,
	ReferencedConcepts: true,
};

/** What `register` is handed, as the loader hands it. */
const handed = Effect.gen(function* () {
	const seen: Array<ProfileApi> = [];
	yield* loadProfile({
		origin: "builtin",
		manifest,
		register: (api) => {
			seen.push(api);
			return { checks: [] };
		},
	});
	const [api] = seen;
	return api === undefined ? yield* Effect.die("register was not called") : api;
});

describe("the frozen surface of ProfileApi", () => {
	it.effect("has exactly the nine members it was frozen with", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(Object.keys(yield* handed).sort(), Object.keys(MEMBERS).sort(), WHY);
		}),
	);

	it.effect("offers exactly the fifteen facts it was frozen with", () =>
		Effect.gen(function* () {
			const api = yield* handed;
			assert.lengthOf(Object.keys(FACTS), 15);
			assert.deepStrictEqual(Object.keys(api.Facts).sort(), Object.keys(FACTS).sort(), WHY);
		}),
	);
});

describe("the facts the engine hands a profile's register", () => {
	it.effect("are the contract's list itself, not everything core has", () =>
		Effect.gen(function* () {
			assert.strictEqual((yield* handed).Facts, ProfileFacts);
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
