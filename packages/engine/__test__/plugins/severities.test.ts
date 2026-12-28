import { assert, describe, it } from "@effect/vitest";
import { OkfitConfig } from "@okfit/core";
import { Effect, Layer, Option } from "effect";
import { describeChecks } from "../../src/checks/status.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";
import { fixtureBuiltin, gated, probe, resolvedProfile, resolverOver } from "../utils/profiles.js";

describe("a plugin's default severity", { timeout: 60_000 }, () => {
	const tree = { [`${ROOT}/a.md`]: moduleConcept("A") };

	const severityOfLate = (lint: Parameters<typeof sessionConfig>[0]) =>
		Effect.gen(function* () {
			const profile = yield* resolvedProfile("probe");
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig(lint), profile }))]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			const found = (yield* engine.bundleDiagnostics(ROOT)).get("a.md") ?? [];
			return found.filter((diagnostic) => diagnostic.code === "probe/late").map((diagnostic) => diagnostic.severity);
		}).pipe(Effect.provide(Layer.mergeAll(enginePlatform(tree), resolverOver([probe()]))));

	it.effect("applies when [lint.<namespace>] sets nothing, and the config's own value wins over it", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* severityOfLate({}), ["warning"]);
			assert.deepStrictEqual(yield* severityOfLate({ probe: { late: "info" } }), ["info"]);
			assert.deepStrictEqual(yield* severityOfLate({ probe: { late: "off" } }), []);
		}),
	);
});

describe("describeChecks over a plugin's defaults", { timeout: 60_000 }, () => {
	it.effect("lists a profile code at the plugin's default and at the config's own value when it sets one", () =>
		Effect.gen(function* () {
			const profile = yield* resolvedProfile("probe");
			const severityOf = (config: OkfitConfig) =>
				describeChecks({ config, profile }).find((entry) => entry.id === "probe/late")?.severity;
			assert.strictEqual(severityOf(sessionConfig()), "warning");
			assert.strictEqual(severityOf(sessionConfig({ probe: { late: "info" } })), "info");
		}).pipe(Effect.provide(resolverOver([probe()]))),
	);
});

describe("a code whose default is off", { timeout: 60_000 }, () => {
	const tree = { [`${ROOT}/a.md`]: moduleConcept("A") };

	/** What a full event over the `fz` profile ran and reported, under `lint`. */
	const eventUnder = (lint: Parameters<typeof sessionConfig>[0]) =>
		Effect.gen(function* () {
			const profile = yield* resolvedProfile("fz");
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig(lint), profile }))]);
			const outcome = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			const found = (yield* engine.bundleDiagnostics(ROOT)).get("a.md") ?? [];
			return {
				ran: outcome.checkRuns.some(({ id }) => id === "fz/gate"),
				codes: found.filter(({ code }) => code === "fz/gate").map(({ severity }) => severity),
			};
		}).pipe(Effect.provide(Layer.mergeAll(enginePlatform(tree), resolverOver([gated()]))));

	it.effect("does not run and reports nothing until the config turns it on", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* eventUnder({}), { ran: false, codes: [] });
			// The control: the same check runs and reports once the config sets a level.
			assert.deepStrictEqual(yield* eventUnder({ fz: { gate: "warn" } }), { ran: true, codes: ["warning"] });
		}),
	);
});

describe("a plugin's overrides and rule settings", () => {
	const recipes = fixtureBuiltin(
		"recipes",
		{},
		{
			overrides: { gen: { files: ["okf/gen/**"], lint: { broken_links: "off" } } },
			markdown: { rules: { "line-length": { max: 100 } } },
		},
	);

	/** What a project that writes `file` resolves to: `DEFAULTS < profile < file`. */
	const mergedWith = (file: OkfitConfig) =>
		Effect.gen(function* () {
			const profile = Option.getOrThrow(yield* resolvedProfile("recipes"));
			return OkfitConfig.merge(OkfitConfig.merge(OkfitConfig.DEFAULTS, profile.config), file);
		}).pipe(Effect.provide(resolverOver([recipes])));

	const brokenLinksAt = (config: OkfitConfig, path: string) =>
		OkfitConfig.severityFor(config, "broken-links", undefined, { path, kind: "concept" });

	it.effect("reach the merged config, and beat the project's [lint] for the files they select", () =>
		Effect.gen(function* () {
			const config = yield* mergedWith({ lint: { broken_links: "error" }, extensions: {} });
			assert.strictEqual(brokenLinksAt(config, "okf/gen/a.md"), "off");
			assert.strictEqual(brokenLinksAt(config, "okf/a.md"), "error");
			assert.deepStrictEqual(config.markdown, { rules: { "line-length": { max: 100 } } });
		}),
	);

	it.effect("give way to the project's override with the same id, which keeps the profile's files", () =>
		Effect.gen(function* () {
			const config = yield* mergedWith({ overrides: { gen: { lint: { broken_links: "error" } } }, extensions: {} });
			assert.strictEqual(brokenLinksAt(config, "okf/gen/a.md"), "error");
			assert.strictEqual(brokenLinksAt(config, "okf/a.md"), "warning");
			assert.deepStrictEqual(config.overrides?.gen?.files, ["okf/gen/**"]);
		}),
	);
});
