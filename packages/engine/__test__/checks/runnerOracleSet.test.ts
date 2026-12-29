import { assert, describe, it } from "@effect/vitest";
import type { ActorPattern, AnyCheck, OkfitConfig } from "@okfit/core";
import { Facts } from "@okfit/core";
import { DateTime, Effect, Option } from "effect";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import type { EngineExtra, EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EngineChange, EventOutcome } from "../../src/engine/events.js";
import type { LoadedProfile } from "../../src/plugins/compose.js";
import { moduleConcept, sessionConfig } from "../utils/bundle.js";
import { finding, probe } from "../utils/checks.js";
import {
	NOW,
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
import { softwareProject } from "../utils/profiles.js";
import { makeScanRunner } from "../utils/scanRunner.js";
import { testDepth } from "../utils/testDepth.js";

// `runnerOracle.test.ts` holds the runner to the scan over one root and a change of lint severities. This holds it to the
// scan over two roots that an event validates in turn (both, one, or neither), where the config of a root is given again
// to any of several projections (types, actors, the bundle table, the version, lint severities, overrides), the project root and
// the profile change with it (a change of the registry), and the probe checks read every config projection, the walk,
// the declared version, the superseded target, the clock and the whole bundle. A root whose inputs moved in an event that
// did not validate it must still be owed its reruns on its next event, which a runner that marked dirty pairs only for the
// root being synced would miss. A failure names its seed, which replays it at either depth.
//
// No step removes a root: with two roots that crashes both runners identically, a fault outside what this test compares.

const random = (seed: number) => () => {
	seed = (seed * 1664525 + 1013904223) % 4294967296;
	return seed / 4294967296;
};

/** How many seeds each depth walks, counting up from 1, so a sample is the first seeds of the full run. */
const SEEDS = { sample: 8, full: 80 } as const;
const TIMEOUTS = { sample: 120_000, full: 600_000 } as const;
const STEPS = 36;
const DEPTH = testDepth();

const A = "/repo/okf";
const B = "/repo/okf2";
const ROOTS = [A, B];
const PROJECTS = ["/repo", "/repo2"];
const DISK = ["d0.md", "d1.md", "d2.md"];
const EXTRA = "e0.md";
const all = [...DISK, EXTRA];
const at = (root: string, file: string) => `${root}/${file}`;

/** The text of document `file` in variant `variant`: prose, a heading, a link, a superseded document, another type. */
const textOf = (file: string, variant: number): string => {
	const title = file.replace(".md", "").toUpperCase();
	const target = all[variant % all.length] ?? file;
	if (variant % 7 === 6) return "# Plain\n";
	switch (variant % 6) {
		case 0:
			return moduleConcept(title, "Plain prose.");
		case 1:
			return moduleConcept(title, `## Heading ${variant}\n\nText.`);
		case 2:
			return moduleConcept(title, `See [there](${target}#heading-${variant}).`);
		case 3:
			return `---\ntype: Module\ntitle: ${title}\nstatus: deprecated\nsuperseded_by: ${target}\n---\n\n# ${title}\n\nGone.\n`;
		case 4:
			return `---\ntype: Other\ntitle: ${title}\n---\n\n# ${title}\n\nOther type.\n`;
		default:
			return moduleConcept(title, `See [broken](missing-${variant}.md).`);
	}
};

const json = (value: unknown) =>
	JSON.stringify(value, (_key, item) => (item instanceof Map || item instanceof Set ? [...item] : item));

/** The built-in checks that need no git, and a probe check for each fact a config change or a profile swap moves. */
const checksOf = (): ReadonlyArray<AnyCheck> => [
	...BUILTIN_CHECKS.filter((check) => !(check.requires ?? []).includes("git")),
	probe({
		id: "p-types",
		code: "field-value-unknown",
		scope: "document",
		reads: { rules: Facts.TypeRules, document: Facts.Document },
		give: ({ file, values }) => [finding(file ?? "", "field-value-unknown", `types ${json(values.rules)}`)],
	}).check,
	probe({
		id: "p-actors",
		code: "status-missing",
		scope: "bundle",
		reads: { actors: Facts.Actors },
		give: ({ values }) => [finding("", "status-missing", `actors ${json(values.actors)}`)],
	}).check,
	probe({
		id: "p-cfg",
		code: "unknown-type",
		scope: "bundle",
		reads: { config: Facts.ConfigFile },
		give: ({ values }) => [finding("", "unknown-type", `cfg ${json(values.config)}`)],
	}).check,
	probe({
		id: "p-nonc",
		code: "required-key-missing",
		scope: "document",
		reads: { nonConcepts: Facts.NonConcepts },
		give: ({ file, values }) => [finding(file ?? "", "required-key-missing", `nonc ${json(values.nonConcepts)}`)],
	}).check,
	probe({
		id: "p-else",
		code: "broken-links",
		scope: "document",
		reads: {},
		give: ({ file }) => [finding(file === "d0.md" ? "" : "d0.md", "broken-links", `from ${file}`)],
	}).check,
	probe({
		id: "p-walk",
		code: "computation-missing",
		scope: "bundle",
		reads: { walk: Facts.Walk, declared: Facts.DeclaredVersion },
		give: ({ values }) => [finding("", "computation-missing", `walk ${json(values.walk)} ${json(values.declared)}`)],
	}).check,
	probe({
		id: "p-sup",
		code: "verified-actor-unknown",
		scope: "document",
		reads: { target: Facts.SupersededByTarget },
		give: ({ file, values }) => [finding(file ?? "", "verified-actor-unknown", `sup ${json(values.target)}`)],
	}).check,
	probe({
		id: "p-bundle",
		code: "footnote-undefined",
		scope: "bundle",
		reads: { bundle: Facts.Bundle },
		give: ({ values }) => [
			finding(
				"",
				"footnote-undefined",
				`bundle ${(values.bundle as { concepts: Map<unknown, unknown> }).concepts.size}`,
			),
		],
	}).check,
	probe({
		id: "p-now",
		code: "footnote-source-unknown",
		scope: "document",
		reads: { now: Facts.Now, document: Facts.Document },
		give: ({ file, values }) => [finding(file ?? "", "footnote-source-unknown", `now ${String(values.now)}`)],
	}).check,
];

/** What a regive of a root's config can change on top of the session config. */
const CONFIGS: ReadonlyArray<Partial<OkfitConfig>> = [
	{},
	{ types: { Module: {}, Other: {} } },
	{ actors: { humans: ["human:a" as ActorPattern] } },
	{ bundle: { path: "okf", profile: "none", non_concepts: ["**/README.md"] } },
	{ okf_version: "0.3" },
	{ lint: { field_value_unknown: "off" } },
	{ lint: { status_missing: "warn", broken_links: "off" } },
	{ lint: { unknown_type: "off", required_key_missing: "off", footnote_undefined: "off" } },
	{
		overrides: {
			o: { files: ["okf/d0.md", "okf2/d1.md"], lint: { required_key_missing: "info", status_missing: "info" } },
		},
	},
	{
		overrides: {
			o: { files: ["**/d1.md"], kinds: ["concept"], lint: { required_key_missing: "off", broken_links: "off" } },
		},
	},
	{ overrides: { o: { kinds: ["bundle-file"], lint: { required_key_missing: "warn", unknown_type: "off" } } } },
];
const configOf = (index: number): OkfitConfig => {
	const extra = CONFIGS[index] ?? {};
	const base = sessionConfig();
	return { ...base, ...extra, lint: { ...base.lint, ...extra.lint } };
};

type Validate = ReadonlyArray<string>;
type Step =
	| {
			readonly kind: "edit";
			readonly root: string;
			readonly file: string;
			readonly variant: number;
			readonly validate: Validate;
	  }
	| { readonly kind: "full"; readonly validate: Validate; readonly refresh: boolean }
	| { readonly kind: "add"; readonly root: string }
	| { readonly kind: "close"; readonly root: string }
	| {
			readonly kind: "regive";
			readonly root: string;
			readonly config: number;
			readonly profile: boolean;
			readonly project: number;
			readonly validate: Validate | "none";
			readonly tier: "edit" | "full";
	  }
	| { readonly kind: "later" };

/** What each engine is dispatched, from the seed. The same steps go to both. */
const stepsOf = (seed: number): ReadonlyArray<Step> => {
	const next = random(seed);
	const pick = <A>(list: ReadonlyArray<A>): A => list[Math.floor(next() * list.length)] as A;
	const open = new Set<string>();
	const steps: Array<Step> = [];
	const anyRoots = (): Validate => (next() < 0.5 ? [pick(ROOTS)] : next() < 0.5 ? ROOTS : []);
	for (let index = 0; index < STEPS; index++) {
		const roll = next();
		if (roll < 0.4) {
			// An edit usually validates its own root, sometimes another or none (a buffer that is not validated).
			const root = pick(ROOTS);
			const validate = next() < 0.7 ? [root] : anyRoots();
			steps.push({ kind: "edit", root, file: pick(all), variant: Math.floor(next() * 36), validate });
		} else if (roll < 0.5) steps.push({ kind: "full", validate: anyRoots(), refresh: next() < 0.2 });
		else if (roll < 0.58) {
			const root = pick(ROOTS);
			if (open.has(root)) continue;
			open.add(root);
			steps.push({ kind: "add", root });
		} else if (roll < 0.64) {
			if (open.size === 0) continue;
			const root = pick([...open]);
			open.delete(root);
			steps.push({ kind: "close", root });
		} else if (roll < 0.9)
			steps.push({
				kind: "regive",
				root: pick(ROOTS),
				config: Math.floor(next() * CONFIGS.length),
				profile: next() < 0.4,
				project: Math.floor(next() * PROJECTS.length),
				validate: next() < 0.4 ? "none" : anyRoots(),
				tier: next() < 0.8 ? "edit" : "full",
			});
		else steps.push({ kind: "later" });
	}
	return steps;
};

const disk = Object.fromEntries(ROOTS.flatMap((root) => DISK.map((file) => [at(root, file), textOf(file, 0)])));

const pinChange = (
	software: LoadedProfile,
	root: string,
	config: number,
	profile: boolean,
	project: number,
): EngineChange =>
	givenBundle(
		inputsAt(root, {
			config: configOf(config),
			profile: profile ? Option.some(software) : Option.none(),
			projectRoot: PROJECTS[project] as string,
		}),
	);

const build = (extra: EngineExtra, software: LoadedProfile) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: checksOf(), ...extra });
		yield* committing(engine, [pinChange(software, A, 0, false, 0), pinChange(software, B, 1, true, 0)]);
		yield* engine.dispatch(eventOf([], { validate: ROOTS, tier: "full" }));
		return engine;
	}).pipe(Effect.provide(enginePlatform(disk)));

interface Seen {
	readonly runs: ReadonlyArray<string>;
	readonly report: ReadonlyArray<string>;
}

const seenOf = (outcome: EventOutcome): Seen => ({
	runs: outcome.checkRuns.map(
		({ id, root, file, refresh, reason }) => `${id}|${root}|${file ?? ""}|${refresh}|${reason ?? ""}`,
	),
	report: [...outcome.bundles].flatMap(([root, bundle]) =>
		bundle._tag === "Validated"
			? [...bundle.current].map(
					([file, found]) => `${root} ${file}: ${found.map((entry) => JSON.stringify(entry)).join(" ; ")}`,
				)
			: [`${root} ${bundle._tag}`],
	),
});

const apply = (engine: EngineShape, software: LoadedProfile, step: Step, minutes: number) =>
	Effect.gen(function* () {
		const now = DateTime.add(NOW, { minutes });
		const dispatch = (
			changes: ReadonlyArray<EngineChange>,
			tier: "edit" | "full",
			validate: Validate | "none",
			refresh = false,
		) => engine.dispatch({ ...eventOf(changes, { validate, tier }), now, refresh });
		switch (step.kind) {
			case "edit":
				return seenOf(
					yield* dispatch([edited(at(step.root, step.file), textOf(step.file, step.variant))], "edit", step.validate),
				);
			case "full":
				return seenOf(yield* dispatch([], "full", step.validate, step.refresh));
			case "add":
				return seenOf(yield* dispatch([opened(at(step.root, EXTRA), textOf(EXTRA, 0))], "edit", [step.root]));
			case "close":
				return seenOf(yield* dispatch([closed(at(step.root, EXTRA))], "edit", [step.root]));
			case "regive":
				return seenOf(
					yield* dispatch(
						[pinChange(software, step.root, step.config, step.profile, step.project)],
						step.tier,
						step.validate,
					),
				);
			case "later":
				return seenOf(yield* dispatch([], "full", ROOTS));
		}
	});

describe("the runner against the scan over two roots and a changing registry", () => {
	it.effect(
		`gives the scan's runs and report over random events (${SEEDS[DEPTH]} seeds)`,
		() =>
			Effect.gen(function* () {
				let compared = 0;
				const software = yield* softwareProject;
				for (let seed = 1; seed <= SEEDS[DEPTH]; seed++) {
					const real = yield* build({}, software);
					const scan = yield* build({ runner: makeScanRunner }, software);
					let minutes = 0;
					let index = 0;
					for (const step of stepsOf(seed)) {
						if (step.kind === "later") minutes += 45;
						const ours = yield* apply(real, software, step, minutes);
						const theirs = yield* apply(scan, software, step, minutes);
						const where = `seed ${seed} step ${index++} ${JSON.stringify(step)}`;
						assert.deepStrictEqual(ours.runs, theirs.runs, `runs, ${where}`);
						assert.deepStrictEqual(ours.report, theirs.report, `report, ${where}`);
						compared += ours.runs.length;
					}
					// The end state of both roots, on a full event, must agree as well: a pair left owed shows here.
					const last = { kind: "full", validate: ROOTS, refresh: false } as const;
					const ours = yield* apply(real, software, last, minutes);
					const theirs = yield* apply(scan, software, last, minutes);
					assert.deepStrictEqual(ours.runs, theirs.runs, `final runs, seed ${seed}`);
					assert.deepStrictEqual(ours.report, theirs.report, `final report, seed ${seed}`);
				}
				// Control: the walk ran checks, so equal lists are not equal for being empty.
				assert.isAbove(compared, SEEDS[DEPTH] * 20);
			}),
		TIMEOUTS[DEPTH],
	);
});
