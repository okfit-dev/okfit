import { assert, describe, it } from "@effect/vitest";
import type { AnyCheck } from "@okfit/core";
import { Facts, OkfitConfig } from "@okfit/core";
import { Effect, Option } from "effect";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { LoadedProfile } from "../../src/profiles/load.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, probe } from "../utils/checks.js";
import {
	NO_GIT_CHECKS,
	closed,
	committing,
	edited,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	opened,
} from "../utils/engine.js";

// An override's severity, per file, through the engine: which findings it changes, which runs it spares, and what makes a
// stored result stale.

const BROKEN = moduleConcept("X", "See [gone](gone.md).");
const SEED = { [`${ROOT}/a.md`]: BROKEN, [`${ROOT}/gen/b.md`]: BROKEN };

const configOf = (overrides: OkfitConfig["overrides"], lint: OkfitConfig["lint"] = {}): OkfitConfig => ({
	...sessionConfig(lint),
	...(overrides === undefined ? {} : { overrides }),
});

/** An engine with the root given under `config` and validated once, on the `full` tier. */
const started = (
	config: OkfitConfig,
	options: { readonly checks?: ReadonlyArray<AnyCheck>; readonly projectRoot?: string } = {},
) =>
	Effect.gen(function* () {
		const { checks, projectRoot = "/repo" } = options;
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, checks === undefined ? {} : { checks });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config, projectRoot }))]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return engine;
	});

/** The root's findings of `code`, each as its file and severity. */
const found = (engine: EngineShape, code: string) =>
	Effect.map(engine.bundleDiagnostics(ROOT), (files) =>
		[...files.values()]
			.flat()
			.filter((entry) => entry.code === code)
			.map((entry) => `${entry.file} ${entry.severity}`)
			.sort(),
	);

describe("an override, through the engine", () => {
	it.effect("silences a code under a path and nowhere else", () =>
		Effect.gen(function* () {
			const engine = yield* started(configOf({ gen: { files: ["okf/gen/**"], lint: { broken_links: "off" } } }));
			assert.deepStrictEqual(yield* found(engine, "broken-links"), ["a.md warning"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("runs a check that [lint] switches off, for the files that switch it on", () =>
		Effect.gen(function* () {
			const engine = yield* started(
				configOf({ gen: { files: ["okf/gen/**"], lint: { broken_links: "error" } } }, { broken_links: "off" }),
			);
			assert.deepStrictEqual(yield* found(engine, "broken-links"), ["gen/b.md error"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("does not run a document check where every code of it is off", () =>
		Effect.gen(function* () {
			const lines = probe({
				id: "p",
				code: "broken-links",
				scope: "document",
				reads: { document: Facts.Document },
			});
			yield* started(configOf({ gen: { files: ["okf/gen/**"], lint: { broken_links: "off" } } }), {
				checks: [lines.check],
			});
			assert.deepStrictEqual(lines.runs, ["a.md"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("tells a document run the codes that are off at its file, and a bundle run those off everywhere", () =>
		Effect.gen(function* () {
			const both = { code: "broken-links", alsoCodes: ["status-missing"], reads: {} } as const;
			const perDocument = probe({ id: "document", scope: "document", ...both });
			const perBundle = probe({ id: "bundle", scope: "bundle", ...both });
			yield* started(
				configOf(
					{ gen: { files: ["okf/gen/**"], lint: { broken_links: "off", status_missing: "warn" } } },
					{ broken_links: "warn", status_missing: "off" },
				),
				{ checks: [perDocument.check, perBundle.check] },
			);
			assert.deepStrictEqual(perDocument.runs, ["a.md", "gen/b.md"]);
			assert.deepStrictEqual(perDocument.offs, [["status-missing"], ["broken-links"]]);
			assert.deepStrictEqual(perBundle.offs, [[]]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("reports a failed document run at the severity its file has", () =>
		Effect.gen(function* () {
			const fails = probe({
				id: "p",
				code: "broken-links",
				scope: "document",
				reads: {},
				failWith: () => new Error("no"),
			});
			const engine = yield* started(configOf({ gen: { files: ["okf/gen/**"], lint: { broken_links: "info" } } }), {
				checks: [fails.check],
			});
			assert.deepStrictEqual(yield* found(engine, "broken-links"), ["a.md warning", "gen/b.md info"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("reports a bundle check's own failure as an error when only an override turns its code on", () =>
		Effect.gen(function* () {
			const fails = probe({
				id: "p",
				code: "broken-links",
				scope: "bundle",
				reads: {},
				failWith: () => new Error("no"),
			});
			const run = (level: "off" | "info") =>
				Effect.flatMap(
					started(
						configOf({ gen: { files: ["okf/gen/**"], lint: { broken_links: "warn" } } }, { broken_links: level }),
						{
							checks: [fails.check],
						},
					),
					(engine) => found(engine, "broken-links"),
				);
			// The failure is about no file, and the base level there is `off`: it is told all the same, not hidden.
			assert.deepStrictEqual(yield* run("off"), [" error"]);
			// Control: a base level that reports is the one it takes.
			assert.deepStrictEqual(yield* run("info"), [" info"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("applies to a bundle check's finding by its path, a missing file's included", () =>
		Effect.gen(function* () {
			const engine = yield* started(
				configOf(
					{ gen: { files: ["okf/gen/**"], kinds: ["index"], lint: { missing_index: "off" } } },
					{ missing_index: "warn" },
				),
			);
			assert.deepStrictEqual(yield* found(engine, "missing-index"), ["index.md warning"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("never applies to a finding about no file", () =>
		Effect.gen(function* () {
			const about = probe({
				id: "p",
				code: "broken-links",
				scope: "bundle",
				reads: {},
				give: () => [finding("", "broken-links", "x")],
			});
			const engine = yield* started(configOf({ all: { files: ["**"], lint: { broken_links: "off" } } }), {
				checks: [about.check],
			});
			assert.deepStrictEqual(yield* found(engine, "broken-links"), [" warning"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("reads paths from the project root, which for a mounted bundle is the bundle", () =>
		Effect.gen(function* () {
			const engine = yield* started(configOf({ gen: { files: ["gen/**"], lint: { broken_links: "off" } } }), {
				projectRoot: ROOT,
			});
			assert.deepStrictEqual(yield* found(engine, "broken-links"), ["a.md warning"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("reads paths from the bundle when there is no project root, or the bundle is outside it", () =>
		Effect.gen(function* () {
			for (const projectRoot of ["", "/elsewhere"]) {
				const engine = yield* started(
					configOf({ gen: { files: ["gen/**", "okf/a.md"], lint: { broken_links: "off" } } }),
					{ projectRoot },
				);
				assert.deepStrictEqual(yield* found(engine, "broken-links"), ["a.md warning"], projectRoot);
			}
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("reports a glob that matches nothing, but for one of the files the project lints outside the bundle", () =>
		Effect.gen(function* () {
			const config = configOf({ gen: { files: ["docs/**", "okf/nowhere/**"], lint: { broken_links: "off" } } });
			for (const [markdown, unmatched] of [
				[undefined, 2],
				[{ files: ["docs/**"] }, 1],
			] as const) {
				const engine = yield* started(markdown === undefined ? config : { ...config, markdown });
				assert.lengthOf(yield* found(engine, "override-unmatched"), unmatched);
			}
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("follows a file that stops being a concept, though the check read nothing that moved", () =>
		Effect.gen(function* () {
			const about = probe({
				id: "p",
				code: "broken-links",
				scope: "bundle",
				reads: {},
				give: () => [finding("a.md", "broken-links", "x")],
			});
			const engine = yield* started(configOf({ c: { kinds: ["concept"], lint: { broken_links: "off" } } }), {
				checks: [about.check],
			});
			assert.deepStrictEqual(yield* found(engine, "broken-links"), []);
			yield* engine.dispatch(eventOf([edited(`${ROOT}/a.md`, "# Plain\n")], { validate: [ROOT], tier: "edit" }));
			assert.deepStrictEqual(yield* found(engine, "broken-links"), ["a.md warning"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("follows a file that stops being a concept under a kinds override added after the check first ran", () =>
		Effect.gen(function* () {
			const about = probe({
				id: "p",
				code: "broken-links",
				scope: "bundle",
				reads: {},
				give: () => [finding("a.md", "broken-links", "x")],
			});
			const engine = yield* started(configOf(undefined), { checks: [about.check] });
			assert.deepStrictEqual(yield* found(engine, "broken-links"), ["a.md warning"]);
			const config = configOf({ c: { kinds: ["concept"], lint: { broken_links: "off" } } });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config }))]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "edit" }));
			assert.deepStrictEqual(yield* found(engine, "broken-links"), []);
			yield* engine.dispatch(eventOf([edited(`${ROOT}/a.md`, "# Plain\n")], { validate: [ROOT], tier: "edit" }));
			assert.deepStrictEqual(yield* found(engine, "broken-links"), ["a.md warning"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("reruns only the checks of a code whose overrides moved", () =>
		Effect.gen(function* () {
			const gen = { files: ["okf/gen/**"], lint: { broken_links: "off" } } as const;
			const engine = yield* started(configOf({ gen }));
			const regive = (overrides: OkfitConfig["overrides"]) =>
				Effect.gen(function* () {
					// One `edit` event: a `full` one moves the disk's revision, which the checks that read the disk are owed for.
					const regiven = givenBundle(inputsAt(ROOT, { config: configOf(overrides) }));
					const outcome = yield* engine.dispatch(eventOf([regiven], { validate: [ROOT], tier: "edit" }));
					return [...new Set(outcome.checkRuns.map((run) => run.id))].filter((id) => id !== "override-unmatched");
				});
			assert.deepStrictEqual(yield* regive({ gen: { ...gen, files: [...gen.files] } }), []);
			assert.deepStrictEqual(yield* regive({ gen: { ...gen, files: ["okf/a.md"] } }), ["broken-links"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

describe("override-unmatched, through the engine", () => {
	const CODE = "override-unmatched";
	const GONE = { gone: { files: ["okf/gone/**"], lint: { broken_links: "off" } } } as const;

	/** A profile whose manifest holds these overrides. */
	const profileWith = (overrides: OkfitConfig["overrides"]): Option.Option<LoadedProfile> =>
		Option.some({
			name: "recipes",
			origin: "path",
			manifest: {
				profile: { name: "recipes", contract: 1 },
				...(overrides === undefined ? {} : { overrides }),
			},
			config: { extensions: {}, ...(overrides === undefined ? {} : { overrides }) },
			checks: [],
			code: "none",
		});

	/** The messages of the code for a root given `profile` and its overrides merged under those of `file`. */
	const messagesUnder = (profile: OkfitConfig["overrides"], file: OkfitConfig["overrides"]) =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			const config = OkfitConfig.merge(configOf(profile), {
				extensions: {},
				...(file === undefined ? {} : { overrides: file }),
			});
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config, profile: profileWith(profile) }))]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			return [...(yield* engine.bundleDiagnostics(ROOT)).values()]
				.flat()
				.filter((entry) => entry.code === CODE)
				.map((entry) => entry.message);
		}).pipe(Effect.provide(enginePlatform(SEED)));

	it.effect("warns about a dead glob, about no file, until a file of it appears", () =>
		Effect.gen(function* () {
			const engine = yield* started(configOf(GONE));
			assert.deepStrictEqual(yield* found(engine, CODE), [" warning"]);
			const text = moduleConcept("X");
			yield* engine.dispatch(eventOf([opened(`${ROOT}/gone/x.md`, text)], { validate: [ROOT], tier: "edit" }));
			assert.deepStrictEqual(yield* found(engine, CODE), []);
			yield* engine.dispatch(eventOf([closed(`${ROOT}/gone/x.md`)], { validate: [ROOT], tier: "edit" }));
			assert.deepStrictEqual(yield* found(engine, CODE), [" warning"]);
			// The walk finds an open document only in a directory the disk has, so a hidden file holds this one.
		}).pipe(Effect.provide(enginePlatform({ ...SEED, [`${ROOT}/gone/.keep`]: "" }))),
	);

	it.effect("does not rerun for an edit of a document's text", () =>
		Effect.gen(function* () {
			const engine = yield* started(configOf(GONE));
			const change = edited(`${ROOT}/a.md`, moduleConcept("X", "Other text."));
			const outcome = yield* engine.dispatch(eventOf([change], { validate: [ROOT], tier: "edit" }));
			const ran = outcome.checkRuns.map((run) => run.id);
			assert.include(ran, "broken-links");
			assert.notInclude(ran, CODE);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("takes its severity from [lint]", () =>
		Effect.gen(function* () {
			const engine = yield* started(configOf(GONE, { override_unmatched: "off" }));
			assert.deepStrictEqual(yield* found(engine, CODE), []);
			const raised = yield* started(configOf(GONE, { override_unmatched: "error" }));
			assert.deepStrictEqual(yield* found(raised, CODE), [" error"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("is silent about an override only the profile wrote, and not once the project sets its files", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* messagesUnder(GONE, undefined), []);
			assert.deepStrictEqual(yield* messagesUnder(GONE, { gone: { lint: { broken_links: "error" } } }), []);
			// The dead glob is still the profile's when the project adds kinds to it, or writes the same files again.
			assert.deepStrictEqual(yield* messagesUnder(GONE, { gone: { kinds: ["concept"] } }), []);
			assert.deepStrictEqual(yield* messagesUnder(GONE, { gone: { files: [...GONE.gone.files] } }), []);
			const own = yield* messagesUnder(GONE, { gone: { files: ["okf/absent/**"] } });
			assert.lengthOf(own, 1);
			assert.include(own[0], '"okf/absent/**"');
		}),
	);

	it.effect("reports a project's override that selects nothing, whatever its id and with a profile loaded", () =>
		Effect.gen(function* () {
			// From entries: in a literal, TypeScript reads the key as the object's own constructor.
			const own = yield* messagesUnder(
				GONE,
				Object.fromEntries([["constructor", { lint: { broken_links: "off" as const } }]]),
			);
			assert.lengthOf(own, 1);
			assert.include(own[0], "[overrides.constructor]");
		}),
	);

	it.effect("judges a mounted bundle's own globs against that bundle", () =>
		Effect.gen(function* () {
			const engine = yield* started(
				configOf({ gen: { files: ["gen/**", "okf/gen/**"], lint: { broken_links: "off" } } }),
				{ projectRoot: ROOT },
			);
			const messages = [...(yield* engine.bundleDiagnostics(ROOT)).values()]
				.flat()
				.filter((entry) => entry.code === CODE)
				.map((entry) => entry.message);
			assert.lengthOf(messages, 1);
			assert.include(messages[0], '"okf/gen/**"');
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
