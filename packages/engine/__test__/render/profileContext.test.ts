import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig, ProfileManifest } from "@okfit/core";
import { OkfitConfig as Config, LintCode } from "@okfit/core";
import { Effect, Option, Schema } from "effect";
import { profileProseOf } from "../../src/config/prose.js";
import type { LoadedProfile } from "../../src/profiles/load.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import type { ContextCode } from "../../src/render/context.js";
import { ContextEnvelope, contextEnvelope, describeProfile } from "../../src/render/context.js";
import { HOSTILE_PROSE, fixtureBuiltin, resolverOver } from "../utils/profiles.js";

/** A profile with a described scaffold, a tag and one code of its own. */
const recipesManifest: Partial<ProfileManifest> = {
	profile: { name: "recipes", contract: 1, version: "0.3.0", description: "A recipe collection." },
	types: {
		Recipe: {
			description: "One dish.",
			required: ["x-okfit-serves"],
			scaffold: {
				file: "recipes/{slug}.md",
				options: {
					title: { description: "The dish's name.", required: true },
					serves: { description: "How many it feeds.", values: { "2": "two", "4": "four" } },
				},
				frontmatter: { "x-okfit-serves": "{serves}" },
				body: "# {title}\n",
			},
		},
	},
	tags: { vegan: { description: "Contains no animal products." } },
	codes: { "missing-photo": { description: "A Recipe has no photo.", default: "warn" } },
};

const load = (overrides: Partial<ProfileManifest> = recipesManifest) =>
	Effect.gen(function* () {
		const resolver = yield* ProfileResolver;
		return Option.getOrThrow(yield* resolver.resolve("recipes"));
	}).pipe(Effect.provide(resolverOver([fixtureBuiltin("recipes", overrides)])));

/** The config `okfit context` describes: `DEFAULTS < profile < file`. */
const merged = (profile: LoadedProfile, file: OkfitConfig = { extensions: {} }): OkfitConfig =>
	Config.merge(Config.merge(Config.DEFAULTS, profile.config), file);

const describe_ = (profile: LoadedProfile, file: OkfitConfig = { extensions: {} }) =>
	describeProfile({
		config: merged(profile, file),
		profile: Option.some(profile),
		profileProse: profileProseOf(profile.config, file),
	});

const base = {
	projectRoot: "/repo",
	bundleRoot: "/repo/okf",
	configPath: "/repo/okfit.toml",
	profile: "recipes",
	profileRequested: "recipes",
	indexPath: "/repo/okf/index.md",
	indexExists: true,
	checks: [],
	configStates: [],
} as const;

/** The codes a profile declares: everything `codes` lists that core does not own. */
const profileOwned = (codes: ReadonlyArray<ContextCode>) => codes.filter((code) => code.owner !== "core");

/** Core's codes are all there, each owned by core, in code order, with the level and words the `[lint]` table gives it. */
const assertCoreCodes = (codes: ReadonlyArray<ContextCode>) => {
	const core = codes.filter((code) => code.owner === "core");
	assert.deepStrictEqual(
		core.map((code) => code.code),
		[...LintCode.literals].sort(),
	);
	const links = core.find((code) => code.code === "broken-links");
	assert.strictEqual(links?.source, "core.lint");
	assert.strictEqual(links?.default, "warn");
	assert.strictEqual(links?.severity, "warning");
	assert.include(links?.description ?? "", "link");
};

describe("describeProfile", () => {
	it.effect(
		"names the profile source, version and description, and lists the profile's codes with their severity",
		() =>
			Effect.gen(function* () {
				const loaded = yield* load();
				const described = describe_(loaded);
				assert.deepStrictEqual(described.source, {
					origin: "builtin",
					name: "recipes",
					version: "0.3.0",
					description: "A recipe collection.",
					contract: 1,
					path: null,
					code_state: "none",
					code_owner_note: null,
					state: "committed",
					held: null,
					grant: null,
				});
				assert.deepStrictEqual(profileOwned(described.codes), [
					{
						code: "recipes/missing-photo",
						owner: "recipes",
						source: "profile",
						default: "warn",
						severity: "warning",
						description: "A Recipe has no photo.",
					},
				]);
			}),
	);

	it.effect("resolves a code's severity under the project's [lint.<namespace>] table, not its default", () =>
		Effect.gen(function* () {
			const loaded = yield* load();
			const file: OkfitConfig = { extensions: {}, lint: { recipes: { missing_photo: "off" } } } as OkfitConfig;
			const described = describe_(loaded, file);
			assert.deepStrictEqual(
				profileOwned(described.codes).map((code) => [code.code, code.default, code.severity]),
				[["recipes/missing-photo", "warn", "off"]],
			);
		}),
	);

	it.effect("reports the hold and the grant the bundle stands in, as words a program can match", () =>
		Effect.gen(function* () {
			const loaded = yield* load();
			const described = describeProfile({
				config: merged(loaded),
				profile: Option.some(loaded),
				profileProse: profileProseOf(loaded.config, { extensions: {} }),
				standing: {
					held: { reason: "ungranted", because: "never shown in the envelope", remedy: "okfit trust" },
					grant: { state: "absent", at: null, digestMatches: null },
				},
			});
			assert.deepStrictEqual(described.source?.held, { reason: "ungranted", remedy: "okfit trust" });
			assert.deepStrictEqual(described.source?.grant, { state: "absent", at: null, digest_matches: null });
			const tracked = describeProfile({
				config: merged(loaded),
				profile: Option.some(loaded),
				profileProse: profileProseOf(loaded.config, { extensions: {} }),
				standing: {
					held: undefined,
					grant: { state: "track", at: "2026-12-20T22:00:00Z", digestMatches: false },
				},
			});
			assert.isNull(tracked.source?.held);
			assert.deepStrictEqual(tracked.source?.grant, {
				state: "track",
				at: "2026-12-20T22:00:00Z",
				digest_matches: false,
			});
		}),
	);

	it.effect("carries the note that the working directory's owner stood in for the user, as the resolver words it", () =>
		Effect.gen(function* () {
			const loaded = yield* load();
			const note = "the user was taken to be the owner of the working directory";
			const described = describeProfile({
				config: merged(loaded),
				profile: Option.some(loaded),
				profileProse: profileProseOf(loaded.config, { extensions: {} }),
				codeOwnerNote: note,
			});
			assert.strictEqual(described.source?.code_owner_note, note);
		}),
	);

	it.effect("has no source and core's codes alone for a bundle with no profile", () =>
		Effect.sync(() => {
			const described = describeProfile({
				config: { extensions: {} },
				profile: Option.none(),
				profileProse: new Set(),
			});
			assert.isNull(described.source);
			assert.deepStrictEqual(profileOwned(described.codes), []);
			assertCoreCodes(described.codes);
		}),
	);
});

describe("the context envelope for a profile", () => {
	it.effect("lists its codes and its scaffolds, and marks where each type and tag was declared", () =>
		Effect.gen(function* () {
			const loaded = yield* load();
			const config = merged(loaded);
			const built = contextEnvelope({ ...base, config, profileDescription: describe_(loaded) });
			assert.strictEqual(built.profile_source?.name, "recipes");
			assert.deepStrictEqual(
				profileOwned(built.codes).map((code) => code.code),
				["recipes/missing-photo"],
			);
			assertCoreCodes(built.codes);
			const recipe = built.types.find((type) => type.name === "Recipe");
			assert.strictEqual(recipe?.origin, "profile");
			assert.isNull(recipe?.scaffold_error);
			// `serves` is optional, so `okfit new` leaves the key it fills to the author unless it is given.
			assert.deepStrictEqual(recipe?.pending, ["x-okfit-serves"]);
			assert.deepStrictEqual(recipe?.scaffold, {
				file: "recipes/{slug}.md",
				options: [
					{ name: "title", description: "The dish's name.", required: true, kind: null, values: null },
					{
						name: "serves",
						description: "How many it feeds.",
						required: false,
						kind: null,
						values: [
							{ name: "2", description: "two" },
							{ name: "4", description: "four" },
						],
					},
				],
			});
			assert.deepStrictEqual(
				built.tags.map((tag) => [tag.name, tag.origin]),
				[["vegan", "profile"]],
			);
			// What it says survives the wire.
			assert.deepStrictEqual(
				Schema.decodeUnknownSync(ContextEnvelope)(Schema.encodeSync(ContextEnvelope)(built)),
				built,
			);
		}),
	);

	it.effect("says `both` of a type the project's file changes, `project` of one only the file declares", () =>
		Effect.gen(function* () {
			const loaded = yield* load();
			const file: OkfitConfig = {
				extensions: {},
				types: { Recipe: { guidance: "One per dish." }, Menu: { description: "A day of dishes." } },
				tags: { local: { description: "Ours." } },
			};
			const built = contextEnvelope({
				...base,
				config: merged(loaded, file),
				profileDescription: describe_(loaded, file),
			});
			assert.deepStrictEqual(
				built.types.map((type) => [type.name, type.origin]),
				[
					["Menu", "project"],
					["Recipe", "both"],
				],
			);
			assert.deepStrictEqual(
				built.tags.map((tag) => [tag.name, tag.origin]),
				[
					["local", "project"],
					["vegan", "profile"],
				],
			);
		}),
	);

	it.effect("reports a scaffold that does not fit as a plain line and no scaffold, not as a failure", () =>
		Effect.gen(function* () {
			const loaded = yield* load({
				...recipesManifest,
				types: { Recipe: { scaffold: { options: { title: { description: "t" } } }, required: ["x-okfit-serves"] } },
			});
			const built = contextEnvelope({ ...base, config: merged(loaded), profileDescription: describe_(loaded) });
			const recipe = built.types.find((type) => type.name === "Recipe");
			assert.isNull(recipe?.scaffold);
			assert.deepStrictEqual(recipe?.pending, []);
			assert.match(String(recipe?.scaffold_error), /Recipe/);
			assert.notMatch(String(recipe?.scaffold_error), /\n/);
		}),
	);

	it.effect("describes a bundle with no profile with a null source, core's codes and every type its own", () =>
		Effect.sync(() => {
			const config: OkfitConfig = { extensions: {}, types: { Note: { description: "A note." } } };
			const built = contextEnvelope({ ...base, profile: null, profileRequested: "none", config });
			assert.isNull(built.profile_source);
			assert.deepStrictEqual(profileOwned(built.codes), []);
			assertCoreCodes(built.codes);
			assert.strictEqual(built.types[0]?.origin, "project");
			assert.deepStrictEqual(
				built.types[0]?.scaffold?.options.map((option) => option.name),
				["title", "description"],
			);
		}),
	);
});

// A profile is another author's data: what it says in its version, its description, a code's description or a scaffold
// option is untrusted text, even in the project's own bundle, and comes back as one plain line. What the project writes
// itself stays as it is written. The text is built from code points, never typed escapes.
const UNSAFE = new RegExp(
	`[\\p{Cc}${String.fromCodePoint(0x2028)}${String.fromCodePoint(0x2029)}${String.fromCodePoint(0x202a)}-${String.fromCodePoint(0x202e)}]`,
	"u",
);

describe("the context envelope cleans what a profile says", () => {
	const hostile = (label: string) => `${label} ${HOSTILE_PROSE}`;
	const profileManifest: Partial<ProfileManifest> = {
		profile: { name: "recipes", contract: 1, version: hostile("v"), description: hostile("d") },
		types: {
			Recipe: {
				required: ["owner"],
				fields: { owner: { description: hostile("field"), values: { gold: hostile("gold") } } },
			},
			Menu: {
				scaffold: {
					options: {
						title: { description: hostile("title"), required: true },
						kind: { description: hostile("kind"), values: { a: hostile("a") } },
					},
					frontmatter: { title: "{title}", kind: "{kind}" },
				},
			},
		},
		codes: { "missing-photo": { description: hostile("code"), default: "warn" } },
	};

	it.effect("cleans the profile's version, description and each code's description", () =>
		Effect.gen(function* () {
			const loaded = yield* load(profileManifest);
			const built = contextEnvelope({ ...base, config: merged(loaded), profileDescription: describe_(loaded) });
			const texts = [
				built.profile_source?.version,
				built.profile_source?.description,
				built.codes.find((code) => code.owner === "recipes")?.description,
			];
			for (const [index, label] of ["v", "d", "code"].entries()) {
				assert.isString(texts[index]);
				assert.notMatch(String(texts[index]), UNSAFE);
				assert.include(String(texts[index]), `${label} [31m x y`);
			}
		}),
	);

	it.effect("cleans a scaffold option the profile declares, and one derived from a field the profile described", () =>
		Effect.gen(function* () {
			const loaded = yield* load(profileManifest);
			const built = contextEnvelope({ ...base, config: merged(loaded), profileDescription: describe_(loaded) });
			const options = (type: string) => built.types.find((entry) => entry.name === type)?.scaffold?.options ?? [];
			const owner = options("Recipe").find((option) => option.name === "owner");
			const kind = options("Menu").find((option) => option.name === "kind");
			const texts = [
				owner?.description,
				owner?.values?.[0]?.description,
				options("Menu")[0]?.description,
				kind?.description,
				kind?.values?.[0]?.description,
			];
			assert.lengthOf(texts, 5);
			for (const text of texts) {
				assert.isString(text);
				assert.notMatch(String(text), UNSAFE);
				assert.include(String(text), "[31m x y");
			}
			assert.strictEqual(owner?.description, "field [31m x y");
		}),
	);

	it.effect("leaves what the project wrote itself as written, and cleans what it did not override", () =>
		Effect.gen(function* () {
			const raw = String.fromCodePoint(0x1b);
			const loaded = yield* load(profileManifest);
			const file: OkfitConfig = {
				extensions: {},
				types: { Menu: { scaffold: { options: { title: { description: `mine ${raw}[1m` } } } } },
			};
			const built = contextEnvelope({
				...base,
				config: merged(loaded, file),
				profileDescription: describe_(loaded, file),
			});
			const menu = built.types.find((entry) => entry.name === "Menu")?.scaffold?.options ?? [];
			assert.strictEqual(menu.find((option) => option.name === "title")?.description, `mine ${raw}[1m`);
			assert.notMatch(String(menu.find((option) => option.name === "kind")?.description), UNSAFE);
		}),
	);

	it.effect("carries a scaffold failure as one plain line", () =>
		Effect.gen(function* () {
			const loaded = yield* load({
				...profileManifest,
				types: { Recipe: { scaffold: { options: { title: { description: "t" } } } } },
			});
			const built = contextEnvelope({ ...base, config: merged(loaded), profileDescription: describe_(loaded) });
			const recipe = built.types.find((entry) => entry.name === "Recipe");
			assert.isNull(recipe?.scaffold);
			assert.deepStrictEqual(recipe?.pending, []);
			assert.notMatch(String(recipe?.scaffold_error), UNSAFE);
		}),
	);

	it.effect("carries a scaffold failure that quotes a hostile type name as one plain line", () =>
		Effect.gen(function* () {
			const name = `Bad${String.fromCodePoint(0x1b)}[31m${String.fromCodePoint(0x202e)}x\ny`;
			const loaded = yield* load({
				...recipesManifest,
				types: { [name]: { scaffold: { options: { title: { description: "t" } } }, required: ["x-okfit-serves"] } },
			});
			const built = contextEnvelope({ ...base, config: merged(loaded), profileDescription: describe_(loaded) });
			const failed = built.types.find((entry) => entry.scaffold_error !== null);
			assert.isNotNull(failed?.scaffold_error);
			assert.include(String(failed?.scaffold_error), "Bad");
			assert.notMatch(String(failed?.scaffold_error), UNSAFE);
		}),
	);

	it.effect(
		"cleans the headings and aliases of a shape the profile declares, and leaves the project's as written",
		() =>
			Effect.gen(function* () {
				// A decode refuses a control in a heading, so what is left to clean is its length. The merge is handed the raw text
				// all the same: the envelope does not rely on the decode.
				const loaded = yield* load({ ...recipesManifest, types: { Recipe: {} } });
				const profile: LoadedProfile = {
					...loaded,
					config: {
						extensions: {},
						types: {
							Recipe: {
								shape: {
									sections: {
										steps: { heading: hostile("steps"), aliases: [hostile("method")] },
										serving: { heading: hostile("serving"), aliases: [hostile("plating")] },
									},
								},
							},
						},
					},
				};
				const file: OkfitConfig = {
					extensions: {},
					types: {
						Recipe: { shape: { sections: { serving: { heading: hostile("ours"), aliases: [hostile("mine")] } } } },
					},
				};
				const built = contextEnvelope({
					...base,
					config: merged(profile, file),
					profileDescription: describe_(profile, file),
				});
				assert.deepStrictEqual(
					built.types[0]?.shape?.sections.map((section) => [section.id, section.heading, section.aliases]),
					[
						["serving", hostile("ours"), [hostile("mine")]],
						["steps", "steps [31m x y", ["method [31m x y"]],
					],
				);
			}),
	);
});
