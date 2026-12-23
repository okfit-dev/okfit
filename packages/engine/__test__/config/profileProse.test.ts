import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { isProfileProse, profileProseOf } from "../../src/config/prose.js";
import { mergeWithProfile } from "../../src/config/resolve.js";
import { PlainPlatform } from "../utils/platform.js";
import { fixtureBuiltin, hostileProseBuiltin, resolverOver } from "../utils/profiles.js";

// Which strings of a resolved config a profile wrote. The merge is `DEFAULTS < profile < file`: an entry the file did
// not define is the profile's, and one the file defines is the project's, whatever the profile said.

describe("the profile prose of a resolved config", () => {
	it.effect("records each description and guidance the profile wrote and the file did not override", () =>
		Effect.gen(function* () {
			const merged = yield* mergeWithProfile({
				extensions: {},
				bundle: { profile: "hx" },
				types: { Note: { description: "The project's own words." } },
			}).pipe(Effect.provide(resolverOver([hostileProseBuiltin("x")])), Effect.provide(PlainPlatform));
			const prose = merged.profileProse;
			// The profile's, not overridden
			assert.isTrue(isProfileProse(prose, "types", "Note", "guidance"));
			assert.isTrue(isProfileProse(prose, "types", "Note", "fields", "owner", "description"));
			assert.isTrue(isProfileProse(prose, "types", "Note", "fields", "owner", "values", "gold"));
			assert.isTrue(isProfileProse(prose, "tags", "hx-tag", "description"));
			// The project overrode the description: it is the project's now
			assert.isFalse(isProfileProse(prose, "types", "Note", "description"));
			// Nothing the profile did not write
			assert.isFalse(isProfileProse(prose, "types", "Other", "description"));
			assert.isFalse(isProfileProse(prose, "types", "Note", "required"));
		}),
	);

	it.effect(
		"records a scaffold option's description and its values' descriptions, unless the file overrides them",
		() =>
			Effect.gen(function* () {
				const withScaffold = fixtureBuiltin("hx", {
					types: {
						Note: {
							scaffold: {
								options: {
									title: { description: "the profile's title", required: true },
									kind: { description: "the profile's kind", values: { a: "the profile's a", b: "the profile's b" } },
								},
								frontmatter: { kind: "{kind}" },
							},
						},
					},
				});
				const merged = yield* mergeWithProfile({
					extensions: {},
					bundle: { profile: "hx" },
					types: { Note: { scaffold: { options: { title: { description: "the project's title" } } } } },
				}).pipe(Effect.provide(resolverOver([withScaffold])), Effect.provide(PlainPlatform));
				const prose = merged.profileProse;
				assert.isTrue(isProfileProse(prose, "types", "Note", "scaffold", "options", "kind", "description"));
				assert.isTrue(isProfileProse(prose, "types", "Note", "scaffold", "options", "kind", "values", "a"));
				assert.isTrue(isProfileProse(prose, "types", "Note", "scaffold", "options", "kind", "values", "b"));
				// The project redescribed `title`: its words now
				assert.isFalse(isProfileProse(prose, "types", "Note", "scaffold", "options", "title", "description"));
				// An option nobody declared has no prose
				assert.isFalse(isProfileProse(prose, "types", "Note", "scaffold", "options", "description", "description"));
			}),
	);

	it("records a shape's headings and each list of aliases, unless the file writes its own", () => {
		const prose = profileProseOf(
			{
				extensions: {},
				types: {
					Note: {
						shape: {
							sections: { why: { heading: "Why", aliases: ["Reason"] }, rule: { heading: "Rule", aliases: ["Law"] } },
						},
					},
					Off: { shape: false },
				},
			},
			{
				extensions: {},
				types: { Note: { shape: { sections: { why: { heading: "Because" }, rule: { aliases: [] } } } } },
			},
		);
		const has = (id: string, key: string) => isProfileProse(prose, "types", "Note", "shape", "sections", id, key);
		assert.deepStrictEqual(
			[has("why", "heading"), has("why", "aliases"), has("rule", "heading"), has("rule", "aliases")],
			[false, true, true, false],
		);
		assert.strictEqual(prose.size, 2);
	});

	it.effect("is empty for no profile and for a profile that writes no prose", () =>
		Effect.gen(function* () {
			const none = yield* mergeWithProfile({ extensions: {}, bundle: { profile: "none" } }).pipe(
				Effect.provide(resolverOver([hostileProseBuiltin("x")])),
				Effect.provide(PlainPlatform),
			);
			assert.strictEqual(none.profileProse.size, 0);
			assert.strictEqual(profileProseOf({ extensions: {} }, { extensions: {} }).size, 0);
			assert.isTrue(Option.isNone(none.profile));
		}),
	);

	it.effect("keeps a name that every object has as an ordinary name", () =>
		Effect.sync(() => {
			const prose = profileProseOf(
				{ extensions: {}, types: JSON.parse('{"__proto__": {"description": "p"}, "constructor": {"guidance": "g"}}') },
				{ extensions: {} },
			);
			assert.isTrue(isProfileProse(prose, "types", "__proto__", "description"));
			assert.isTrue(isProfileProse(prose, "types", "constructor", "guidance"));
			assert.isFalse(isProfileProse(prose, "types", "toString", "description"));
		}),
	);
});
