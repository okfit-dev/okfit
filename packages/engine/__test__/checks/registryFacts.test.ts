import { assert, describe, it } from "@effect/vitest";
import type { Actor, OkfitConfig } from "@okfit/core";
import { CoreChecks, Facts } from "@okfit/core";
import { Effect, Option } from "effect";
import { describeChecksOver } from "../../src/checks/status.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import type { LoadedProfile } from "../../src/profiles/load.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, probe } from "../utils/checks.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";

// The registry's projections of the config: `TypeRules` holds only what today's checks read, and a tag, a scaffold and one
// namespace's severities each move only what read them. Proved with the engine's own run log (`checkRuns`) over probe
// checks, so a rerun that should not happen shows as a name in an exact list.

/** What each probe saw, run by run, for the reads it declares. */
const seen = {
	types: [] as Array<unknown>,
	tags: [] as Array<unknown>,
	scaffolds: [] as Array<unknown>,
};

const typesWatch = probe({
	id: "types-watch",
	code: "footnote-undefined",
	scope: "bundle",
	reads: { rules: Facts.TypeRules },
	give: ({ values }) => {
		seen.types.push(values.rules);
		return [];
	},
});
const tagsWatch = probe({
	id: "tags-watch",
	code: "footnote-source-unknown",
	scope: "bundle",
	reads: { rules: Facts.Tags },
	give: ({ values }) => {
		seen.tags.push(values.rules);
		return [];
	},
});
const scaffoldsWatch = probe({
	id: "scaffolds-watch",
	code: "actor-email",
	scope: "bundle",
	reads: { scaffolds: Facts.Scaffolds },
	give: ({ values }) => {
		seen.scaffolds.push(values.scaffolds);
		return [];
	},
});
const recipesWatch = probe({
	id: "recipes/photos",
	code: "recipes/missing-photo",
	alsoCodes: ["recipes/slow-render"],
	source: "profile",
	scope: "bundle",
	reads: {},
	give: () => [finding("a.md", "recipes/missing-photo", "no photo")],
});
const cookingWatch = probe({
	id: "cooking/heat",
	code: "cooking/burnt",
	source: "profile",
	scope: "bundle",
	reads: {},
});
const coreWatch = probe({ id: "core-watch", code: "broken-links", scope: "bundle", reads: {} });

const WATCHES = [typesWatch, tagsWatch, scaffoldsWatch, recipesWatch, cookingWatch, coreWatch];
const registry = WATCHES.map(({ check }) => check);

const ran = (outcome: EventOutcome) => outcome.checkRuns.map(({ id }) => id).sort();

const base = (over: Partial<OkfitConfig> = {}): OkfitConfig => ({
	...sessionConfig({ recipes: { missing_photo: "warn" }, cooking: { burnt: "warn" } }),
	types: {
		Module: { description: "A module.", required: ["resource"], scaffold: { body: "# {title}\n\nOne.\n" } },
		Note: { description: "A note." },
	},
	tags: { alpha: { description: "First." }, beta: { description: "Second." } },
	...over,
});

/** Gives the root `config`, runs one event of `tier` and answers what it reran. */
const started = () =>
	Effect.gen(function* () {
		for (const each of [seen.types, seen.tags, seen.scaffolds]) each.length = 0;
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: registry });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: base() }))]);
		const first = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "edit" }));
		return { engine, first };
	});

const regive = (engine: EngineShape, config: OkfitConfig) =>
	Effect.gen(function* () {
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config }))]);
		return ran(yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "edit" })));
	});

const SEED = { [`${ROOT}/a.md`]: moduleConcept("A") };

describe("the registry facts", () => {
	it.effect("a first event runs every probe once (control)", () =>
		Effect.gen(function* () {
			const { first } = yield* started();
			assert.deepStrictEqual(ran(first), [
				"cooking/heat",
				"core-watch",
				"recipes/photos",
				"scaffolds-watch",
				"tags-watch",
				"types-watch",
			]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("changing one tag's description reruns no check that reads TypeRules", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const config = base({ tags: { alpha: { description: "First, reworded." }, beta: { description: "Second." } } });
			assert.deepStrictEqual(yield* regive(engine, config), ["tags-watch"]);
			assert.deepStrictEqual((seen.tags.at(-1) as { tags: unknown }).tags, config.tags);
			// A tag added is a tag definition too, and still no type rule.
			assert.deepStrictEqual(
				yield* regive(engine, base({ tags: { ...config.tags, gamma: { description: "Third." } } })),
				["tags-watch"],
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("the required tags move the tag facts, the type rules and the derived scaffolds, which write them", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const required = base({ concepts: { required: [], tags: { required: ["alpha"] } } });
			assert.deepStrictEqual(yield* regive(engine, required), ["scaffolds-watch", "tags-watch", "types-watch"]);
			assert.deepStrictEqual((seen.tags.at(-1) as { required: unknown }).required, ["alpha"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("editing a type's scaffold reruns no TypeRules reader and moves the scaffolds", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const edited = base({
				types: {
					Module: { description: "A module.", required: ["resource"], scaffold: { body: "# {title}\n\nTwo.\n" } },
					Note: { description: "A note." },
				},
			});
			assert.deepStrictEqual(yield* regive(engine, edited), ["scaffolds-watch"]);
			const held = seen.scaffolds.at(-1) as Record<string, { _tag: string; success?: { body: string } }>;
			assert.strictEqual(held.Module?._tag, "Success");
			assert.strictEqual(held.Module?.success?.body, "# {title}\n\nTwo.\n");
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("what a TypeRules reader sees leaves out the scaffold and keeps the keys checks read", () =>
		Effect.gen(function* () {
			yield* started();
			const rules = seen.types.at(-1) as { types: Record<string, Record<string, unknown>> };
			assert.deepStrictEqual({ ...rules.types.Module }, { required: ["resource"] });
			assert.deepStrictEqual({ ...rules.types.Note }, {});
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a type's description reruns no type-rules reader; its required keys move its rules and its scaffold", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const described = base({
				types: {
					Module: { ...base().types?.Module, description: "A module, reworded." },
					Note: { description: "A note." },
				},
			});
			assert.deepStrictEqual(yield* regive(engine, described), []);
			const requiring = base({
				types: {
					Module: { ...described.types?.Module, required: ["resource", "owner"] },
					Note: { description: "A note." },
				},
			});
			assert.deepStrictEqual(yield* regive(engine, requiring), ["scaffolds-watch", "types-watch"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a config rebuilt from the same declarations, and an edit to anything else, moves nothing", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const rebuilt = JSON.parse(JSON.stringify(base())) as OkfitConfig;
			assert.deepStrictEqual(yield* regive(engine, rebuilt), []);
			assert.deepStrictEqual(
				yield* regive(engine, { ...rebuilt, actors: { agent: "agent:claude" as Actor, humans: [] } }),
				[],
			);
			assert.deepStrictEqual(yield* regive(engine, { ...rebuilt, bundle: { path: "elsewhere" } }), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a scaffold that does not fit its type is held as a failure, and rebuilt, moves nothing", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			// Declared options with no `description`, while the derived frontmatter still names it.
			const broken = base({
				types: {
					Module: { description: "A module.", scaffold: { options: { title: { description: "t", required: true } } } },
					Note: { description: "A note." },
				},
			});
			assert.deepStrictEqual(yield* regive(engine, broken), ["scaffolds-watch", "types-watch"]);
			const held = seen.scaffolds.at(-1) as Record<
				string,
				{ _tag: string; failure?: { _tag: string; option: string } }
			>;
			assert.strictEqual(held.Module?._tag, "Failure");
			assert.strictEqual(held.Module?.failure?._tag, "ScaffoldOptionUnknown");
			assert.strictEqual(held.Module?.failure?.option, "description");
			assert.strictEqual(held.Note?._tag, "Success");
			assert.deepStrictEqual(yield* regive(engine, JSON.parse(JSON.stringify(broken)) as OkfitConfig), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

describe("a profile code's severity is a fact per code, so one namespace's edit reruns only its own checks", () => {
	it.effect("[lint.recipes] reruns the recipes check and nothing else; [lint.cooking] the cooking one", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			assert.deepStrictEqual(
				yield* regive(engine, base({ lint: { ...base().lint, recipes: { missing_photo: "info" } } })),
				["recipes/photos"],
			);
			assert.deepStrictEqual(
				yield* regive(
					engine,
					base({ lint: { ...base().lint, recipes: { missing_photo: "info" }, cooking: { burnt: "info" } } }),
				),
				["cooking/heat"],
			);
			// A core key moves only the checks that emit it.
			assert.deepStrictEqual(
				yield* regive(
					engine,
					base({
						lint: {
							...base().lint,
							recipes: { missing_photo: "info" },
							cooking: { burnt: "info" },
							broken_links: "error",
						},
					}),
				),
				["core-watch"],
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a check is off only when every one of its codes is, and runs again when one is back", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const lint = (recipes: Record<string, "off" | "warn">) =>
				base({ lint: { ...base().lint, recipes, cooking: { burnt: "warn" } } });
			// One of two codes off: the check still runs, and is told which is off.
			assert.deepStrictEqual(yield* regive(engine, lint({ missing_photo: "warn", slow_render: "off" })), [
				"recipes/photos",
			]);
			assert.deepStrictEqual(recipesWatch.offs.at(-1), ["recipes/slow-render"]);
			// Both off: it is switched off and does not run.
			assert.deepStrictEqual(yield* regive(engine, lint({ missing_photo: "off", slow_render: "off" })), []);
			assert.deepStrictEqual(yield* regive(engine, lint({ missing_photo: "warn", slow_render: "off" })), [
				"recipes/photos",
			]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a profile code's finding reports at the severity [lint.<namespace>] sets, or is dropped when off", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const severityOf = Effect.map(
				engine.bundleDiagnostics(ROOT),
				(byFile) => byFile.get("a.md")?.find(({ code }) => code === "recipes/missing-photo")?.severity,
			);
			assert.strictEqual(yield* severityOf, "warning");
			yield* regive(engine, base({ lint: { ...base().lint, recipes: { missing_photo: "info" } } }));
			assert.strictEqual(yield* severityOf, "info");
			// No setting and no declared default reads as error, as `OkfitConfig.severityFor` says.
			yield* regive(engine, base({ lint: { ...base().lint, recipes: {} } }));
			assert.strictEqual(yield* severityOf, "error");
			yield* regive(engine, base({ lint: { ...base().lint, recipes: { missing_photo: "off" } } }));
			assert.isUndefined(yield* severityOf);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it("the status a front end lists resolves a profile code through the same table", () => {
		const status = (lint: OkfitConfig["lint"]) =>
			describeChecksOver([recipesWatch.check, coreWatch.check], {
				config: sessionConfig(lint),
				profile: Option.none(),
			}).map(({ id, severity, status: state }) => [id, severity, state]);
		assert.deepStrictEqual(status({ recipes: { missing_photo: "info", slow_render: "info" } }), [
			["recipes/photos", "info", "implemented"],
			["core-watch", "warning", "implemented"],
		]);
		// Unset: a code with no setting and no declared default is an error, and one set off is off.
		assert.deepStrictEqual(status({})[0], ["recipes/photos", "error", "implemented"]);
		assert.deepStrictEqual(status({ recipes: { missing_photo: "off", slow_render: "off" } })[0], [
			"recipes/photos",
			"off",
			"disabled-by-config",
		]);
		assert.deepStrictEqual(status({ recipes: { missing_photo: "off" } })[0], [
			"recipes/photos",
			"mixed",
			"implemented",
		]);
	});
});

describe("the lint keys that set nothing are a fact over the config and the profile", () => {
	const profileNamed = (name: string, code: string): LoadedProfile => ({
		name,
		origin: "builtin",
		manifest: {
			profile: { name, contract: 1 },
			codes: { [code]: { description: "A finding.", default: "warn" } },
		},
		config: { extensions: {} },
		checks: [],
		code: "none",
	});

	it.effect("a change of profile alone reruns config-unknown-key, and an edit of a core level does not", () =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine(
				{ disabledChecks: NO_GIT_CHECKS },
				{ checks: [CoreChecks.configUnknownKey] },
			);
			const config = sessionConfig({ recipes: { missing_photo: "warn" } });
			const event = (profile: LoadedProfile, held: OkfitConfig) =>
				Effect.gen(function* () {
					yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: held, profile: Option.some(profile) }))]);
					const outcome = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "edit" }));
					const messages = ((yield* engine.bundleDiagnostics(ROOT)).get("") ?? []).map(({ message }) => message);
					return { ran: ran(outcome), messages };
				});
			const recipes = profileNamed("recipes", "missing-photo");
			assert.deepStrictEqual(yield* event(recipes, config), { ran: ["config-unknown-key"], messages: [] });
			const other = yield* event(profileNamed("cooking", "burnt"), config);
			assert.deepStrictEqual(other.ran, ["config-unknown-key"]);
			assert.strictEqual(other.messages.length, 1);
			assert.include(other.messages[0], '"lint.recipes"');
			const edited = sessionConfig({ recipes: { missing_photo: "warn" }, broken_links: "error" });
			assert.deepStrictEqual((yield* event(profileNamed("cooking", "burnt"), edited)).ran, []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
