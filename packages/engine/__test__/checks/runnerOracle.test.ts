import { assert, describe, it } from "@effect/vitest";
import { FactGraph } from "@effected/facts";
import type { AnyCheck, MarkdownFile, MarkdownSettings, OkfitConfig } from "@okfit/core";
import { Diagnostic, Facts } from "@okfit/core";
import { Context, DateTime, Duration, Effect, Option } from "effect";
import { EngineFacts } from "../../src/checks/engineFacts.js";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import { makeRunner } from "../../src/checks/runner.js";
import { makeDocuments } from "../../src/engine/documents.js";
import type { EngineExtra, EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EngineChange, EventOutcome } from "../../src/engine/events.js";
import type { LoadedProfile } from "../../src/plugins/compose.js";
import type { ReferenceContext } from "../../src/validate/references.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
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
	stepInputs,
	validatedOf,
} from "../utils/engine.js";
import { gatedProfile } from "../utils/profiles.js";
import { makeScanRunner } from "../utils/scanRunner.js";
import { testDepth } from "../utils/testDepth.js";

// The runner decides what is owed from the facts that moved; this fuzz holds it to what the scan it replaced decided. The
// scan (`utils/scanRunner.ts`: every check asked for every document on every event, every stored result walked to assemble
// the report) is built into a second engine, and the same random events, edits, `full` events, refresh requests, documents
// that come and go and changes of config, go to both. After each event the checks each one ran, and the diagnostics each
// one reports, must be the same. A failure names its seed, which replays it at either depth.

const random = (seed: number) => () => {
	seed = (seed * 1664525 + 1013904223) % 4294967296;
	return seed / 4294967296;
};

/** How many seeds each depth walks, counting up from 1, so a sample is the first seeds of the full run. */
const SEEDS = { sample: 8, full: 60 } as const;
const TIMEOUTS = { sample: 120_000, full: 600_000 } as const;
const STEPS = 28;
const DEPTH = testDepth();

/** A file that is never a concept, whatever is written to it. */
const PLAIN_FILE = "n0.md";
const DISK = ["d0.md", "d1.md", "d2.md", "d3.md", PLAIN_FILE];
const EXTRA = ["e0.md", "e1.md"];
const all = [...DISK, ...EXTRA];
const at = (file: string) => `${ROOT}/${file}`;

/** The text of document `file` in variant `variant`: prose, a marker some check reacts to, a heading, a link. */
const textOf = (file: string, variant: number, others: ReadonlyArray<string>): string => {
	if (file === PLAIN_FILE) return `# Notes\n\n${"Plain. ".repeat(variant)}\n`;
	const title = file.replace(".md", "").toUpperCase();
	const target = others[variant % others.length] ?? file;
	switch (variant % 10) {
		case 0:
			return moduleConcept(title, "Plain prose.");
		case 1:
			return moduleConcept(title, "TODO: write this.");
		case 2:
			return moduleConcept(title, "FAIL this one.");
		case 3:
			return moduleConcept(title, `## Heading ${variant}\n\nText.`);
		case 4:
			return moduleConcept(title, `See [there](${target}#heading-${variant}).`);
		case 5:
			return moduleConcept(title, `See [broken](missing-${variant}.md).`);
		case 6:
			return moduleConcept(title, `## Heading ${variant}\n\nSee [there](${target}).`);
		case 7:
			return `---\ntype: Module\ntitle: ${title}\nresource: shared:x.md\n---\n\n# ${title}\n\nCites one.\n`;
		case 8:
			return `---\ntype: Module\ntitle: ${title}\nresource: other:y.md\nsources:\n  - resource: shared:z.md\n---\n\n# ${title}\n\nCites two.\n`;
		default:
			return `---\ntype: Module\ntitle: ${title}\nstatus: deprecated\nsuperseded_by: ${target}\n---\n\n# ${title}\n\nGone.\n`;
	}
};

const sourceOf = (values: Readonly<Record<string, unknown>>): string =>
	(values.document as { readonly concept?: { readonly document: { readonly source: string } } } | undefined)?.concept
		?.document.source ?? "";

/** The built-in checks that need no git, and fixtures of each kind the runner tells apart, fresh for each engine. */
const checksOf = (): ReadonlyArray<AnyCheck> => [
	...BUILTIN_CHECKS.filter((check) => !(check.requires ?? []).includes("git")),
	probe({
		id: "fz-text",
		code: "field-value-unknown",
		scope: "document",
		reads: { document: Facts.Document },
		give: ({ file, values }) =>
			sourceOf(values).includes("TODO") ? [finding(file ?? "", "field-value-unknown", "a todo")] : [],
	}).check,
	probe({
		id: "fz-links",
		code: "status-missing",
		alsoCodes: ["actor-email"],
		scope: "document",
		reads: { document: Facts.Document, targets: Facts.LinkTargets },
		give: ({ file, values }) => [
			finding(
				file ?? "",
				"status-missing",
				`len ${sourceOf(values).length % 5} of ${String(values.targets).length % 3}`,
			),
		],
	}).check,
	probe({
		id: "fz-markdown",
		code: "footnote-source-unknown",
		scope: "document",
		reads: { markdown: Facts.Markdown },
		give: ({ file, values }) => {
			const held = values.markdown as MarkdownFile | undefined;
			return [
				finding(file ?? "", "footnote-source-unknown", `text ${held?.text.length} of ${held?.document?.source.length}`),
			];
		},
	}).check,
	probe({
		id: "fz-settings",
		code: "footnote-undefined",
		scope: "document",
		reads: { settings: Facts.MarkdownSettings },
		give: ({ file, values }) => [
			finding(
				file ?? "",
				"footnote-undefined",
				JSON.stringify(
					[...(values.settings as MarkdownSettings)].map(([rule, own]) => [rule, Object.entries(own).sort()]).sort(),
				),
			),
		],
	}).check,
	// Its findings are about other files than the one it runs for: another document, one that is not there, and none.
	probe({
		id: "fz-elsewhere",
		code: "broken-links",
		alsoCodes: ["field-value-unknown"],
		scope: "document",
		reads: { document: Facts.Document },
		give: ({ file, values }) => {
			const size = sourceOf(values).length;
			return [
				finding(DISK[size % DISK.length] ?? "", "broken-links", `from ${file}`),
				finding(size % 2 === 0 ? "" : "e0.md", "field-value-unknown", `from ${file}`),
			];
		},
	}).check,
	probe({
		id: "fz-layout",
		code: "unknown-type",
		scope: "bundle",
		reads: { layout: Facts.Layout },
		give: ({ values }) => [finding("", "unknown-type", `layout ${JSON.stringify(values.layout).length}`)],
	}).check,
	probe({
		id: "fz-fails",
		code: "required-key-missing",
		scope: "document",
		reads: { document: Facts.Document },
		give: ({ file, values }) => {
			if (sourceOf(values).includes("FAIL")) throw new Error(`fails for ${file ?? ""}`);
			return [];
		},
	}).check,
	probe({
		id: "fz-opaque",
		code: "computation-missing",
		scope: "document",
		kind: "opaque",
		reads: { document: Facts.Document },
		give: ({ file, values }) =>
			sourceOf(values).includes("TODO") ? [finding(file ?? "", "computation-missing", "opaque todo")] : [],
	}).check,
	probe({
		id: "fz-aged",
		code: "verified-actor-unknown",
		scope: "bundle",
		kind: "opaque",
		reads: { bundle: Facts.Bundle },
		refresh: { maxAge: Duration.minutes(30) },
		give: () => [finding("", "verified-actor-unknown", "aged")],
	}).check,
];

const CONFIGS = [
	{},
	{ field_value_unknown: "off" },
	{ status_missing: "off", broken_links: "warn" },
	{ unknown_type: "off", required_key_missing: "off" },
	{ computation_missing: "off", verified_actor_unknown: "warn" },
	{ broken_links: "off", superseded_by_unresolved: "off" },
] as const;

/**
 * What an engine is given: the lint tables a `config` step cycles through (and the `[overrides]` beside each, index
 * for index), the profile, the types when they are not `sessionConfig()`'s, and the text an `edit` step writes when it is
 * not `textOf`'s.
 */
interface Setup {
	readonly configs: ReadonlyArray<OkfitConfig["lint"]>;
	readonly profile: Option.Option<LoadedProfile>;
	readonly types?: OkfitConfig["types"];
	readonly overrides?: ReadonlyArray<OkfitConfig["overrides"]>;
	readonly markdown?: OkfitConfig["markdown"];
	readonly text?: typeof textOf;
}

/** The config `setup` gives at the place `index` of its cycle; the empty lint table with no override when there is none. */
const configOf = (setup: Setup, index?: number): OkfitConfig => {
	const overrides = index === undefined ? undefined : setup.overrides?.[index];
	return {
		...sessionConfig(index === undefined ? {} : setup.configs[index]),
		...(setup.types === undefined ? {} : { types: setup.types }),
		...(overrides === undefined ? {} : { overrides }),
		...(setup.markdown === undefined ? {} : { markdown: setup.markdown }),
	};
};

const PLAIN: Setup = { configs: CONFIGS, profile: Option.none() };

type Step =
	| { readonly kind: "edit"; readonly file: string; readonly variant: number }
	| { readonly kind: "full"; readonly refresh: boolean }
	| { readonly kind: "add"; readonly file: string }
	| { readonly kind: "close"; readonly file: string }
	| { readonly kind: "config"; readonly at: number }
	| { readonly kind: "later" };

const describeStep = (step: Step): string => JSON.stringify(step);

/** What each engine is dispatched, from the seed. The same steps go to both. */
const stepsOf = (seed: number, configCount: number): ReadonlyArray<Step> => {
	const next = random(seed);
	const pick = <A>(list: ReadonlyArray<A>): A => list[Math.floor(next() * list.length)] as A;
	const open = new Set<string>();
	const steps: Array<Step> = [];
	for (let index = 0; index < STEPS; index++) {
		const roll = next();
		if (roll < 0.45) steps.push({ kind: "edit", file: pick([...DISK, ...open]), variant: Math.floor(next() * 64) });
		else if (roll < 0.58) steps.push({ kind: "full", refresh: next() < 0.3 });
		else if (roll < 0.7) {
			const closedOnes = EXTRA.filter((file) => !open.has(file));
			if (closedOnes.length === 0) continue;
			const file = pick(closedOnes);
			open.add(file);
			steps.push({ kind: "add", file });
		} else if (roll < 0.8) {
			if (open.size === 0) continue;
			const file = pick([...open]);
			open.delete(file);
			steps.push({ kind: "close", file });
		} else if (roll < 0.93) steps.push({ kind: "config", at: Math.floor(next() * configCount) });
		else steps.push({ kind: "later" });
	}
	return steps;
};

const disk = Object.fromEntries(DISK.map((file) => [at(file), textOf(file, 0, DISK)]));

const build = (extra: EngineExtra, setup: Setup) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: checksOf(), ...extra });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: configOf(setup), profile: setup.profile }))]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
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
	report: [...validatedOf(outcome.bundles.get(ROOT)).current].map(
		([file, found]) => `${file}: ${found.map((entry) => JSON.stringify(entry)).join(" ; ")}`,
	),
});

const apply = (engine: EngineShape, setup: Setup, step: Step, minutes: number) =>
	Effect.gen(function* () {
		const now = DateTime.add(NOW, { minutes });
		const dispatch = (changes: ReadonlyArray<EngineChange>, tier: "edit" | "full", refresh = false) =>
			engine.dispatch({ ...eventOf(changes, { validate: [ROOT], tier }), now, refresh });
		switch (step.kind) {
			case "edit":
				return seenOf(
					yield* dispatch([edited(at(step.file), (setup.text ?? textOf)(step.file, step.variant, all))], "edit"),
				);
			case "full":
				return seenOf(yield* dispatch([], "full", step.refresh));
			case "add":
				return seenOf(yield* dispatch([opened(at(step.file), textOf(step.file, 0, all))], "edit"));
			case "close":
				return seenOf(yield* dispatch([closed(at(step.file))], "edit"));
			case "config":
				yield* committing(engine, [
					givenBundle(inputsAt(ROOT, { config: configOf(setup, step.at), profile: setup.profile })),
				]);
				return seenOf(yield* dispatch([], "edit"));
			case "later":
				return seenOf(yield* dispatch([], "full"));
		}
	});

/**
 * Walks `SEEDS` seeds of random steps through the runner and the scan, and says how many runs and findings it saw. `plain` is how
 * often the reader of `Facts.Markdown` ran for the file that is no concept, and `partial` how many config steps ran the
 * check named `mark` for some documents and not for all.
 */
const compareOver = (setup: Setup, mark: string) =>
	Effect.gen(function* () {
		let compared = 0;
		let marked = 0;
		let found = 0;
		let plain = 0;
		let partial = 0;
		for (let seed = 1; seed <= SEEDS[DEPTH]; seed++) {
			const real = yield* build({}, setup);
			const scan = yield* build({ runner: makeScanRunner }, setup);
			let minutes = 0;
			let index = 0;
			for (const step of stepsOf(seed, setup.configs.length)) {
				if (step.kind === "later") minutes += 45;
				const ours = yield* apply(real, setup, step, minutes);
				const theirs = yield* apply(scan, setup, step, minutes);
				const where = `seed ${seed} step ${index++} ${describeStep(step)}`;
				assert.deepStrictEqual(ours.runs, theirs.runs, `runs, ${where}`);
				assert.deepStrictEqual(ours.report, theirs.report, `report, ${where}`);
				compared += ours.runs.length;
				const ran = ours.runs.filter((run) => run.startsWith(`${mark}|`)).length;
				marked += ran;
				if (step.kind === "config" && ran > 0 && ran < DISK.length) partial++;
				plain += ours.runs.filter((run) => run.startsWith(`fz-markdown|${ROOT}|${PLAIN_FILE}|`)).length;
				found += ours.report.filter((line) => line.includes(mark)).length;
			}
		}
		return { compared, marked, found, plain, partial };
	});

describe("the runner against the scan it replaced", () => {
	it.effect(
		`gives the scan's runs and report over random events (${SEEDS[DEPTH]} seeds)`,
		() =>
			Effect.gen(function* () {
				const { compared, plain } = yield* compareOver(PLAIN, "fz-text");
				// Control: the walk ran checks, so equal lists are not equal for being empty.
				assert.isAbove(compared, SEEDS[DEPTH] * 20);
				// The reader of the Markdown fact ran for the file that is no concept, as it was edited.
				assert.isAbove(plain, SEEDS[DEPTH]);
			}),
		TIMEOUTS[DEPTH],
	);

	// A profile's code is configured by its own `[lint.fz]` table and declared `off` by its manifest: a config step that
	// turns it on or off must start or stop its check, as the scan (which reads every severity afresh) does.
	it.effect(
		`gives the scan's runs and report when a config edit turns a profile's off-by-default code on and off (${SEEDS[DEPTH]} seeds)`,
		() =>
			Effect.gen(function* () {
				const profile = yield* gatedProfile;
				const setup: Setup = {
					profile: Option.some(profile),
					configs: [
						{},
						{ fz: { gate: "warn" } },
						{ fz: { gate: "off" } },
						{ fz: { gate: "error" } },
						{ fz: { gate: "info" } },
					],
				};
				const { compared, marked, found } = yield* compareOver(setup, "fz/gate");
				// Control: the profile's check ran, and reported, so equal lists are not equal for being empty.
				assert.isAbove(compared, SEEDS[DEPTH] * 20);
				assert.isAbove(marked, SEEDS[DEPTH]);
				assert.isAbove(found, SEEDS[DEPTH]);
			}),
		TIMEOUTS[DEPTH],
	);

	// The shape check reads the outline facts and the resolved shapes: its runs and findings must be the scan's as headings
	// come and go and its code is switched off and on.
	it.effect(
		`gives the scan's runs and report over a type that declares a shape (${SEEDS[DEPTH]} seeds)`,
		() =>
			Effect.gen(function* () {
				// `textOf` writes `## Heading N` for every N of an edit that ends in 3. With `Heading 3` alone the sampled seeds
				// never write the section, so no finding would ever clear.
				const aliases = [13, 23, 33, 43, 53, 63].map((variant) => `Heading ${variant}`);
				const setup: Setup = {
					profile: Option.none(),
					configs: [{}, { shape_section_missing: "off" }, { shape_section_missing: "error" }],
					types: { Module: { shape: { sections: { heading: { heading: "Heading 3", aliases } } } } },
				};
				const { compared, found } = yield* compareOver(setup, "shape-section-missing");
				// Control: the shape was missed, and reported, so equal lists are not equal for being empty.
				assert.isAbove(compared, SEEDS[DEPTH] * 20);
				assert.isAbove(found, SEEDS[DEPTH]);
			}),
		TIMEOUTS[DEPTH],
	);

	// An override gives a code a severity per file: by path, over a base that is off; by kind, where a document that stops
	// being a concept (every fourth variant is no concept) moves the severity of findings nothing else touched.
	it.effect(
		`gives the scan's runs and report as overrides come and go and files stop being concepts (${SEEDS[DEPTH]} seeds)`,
		() =>
			Effect.gen(function* () {
				const setup: Setup = {
					profile: Option.none(),
					configs: [{}, { broken_links: "off" }, {}, {}],
					overrides: [
						undefined,
						{ a: { files: ["okf/d0.md", "okf/e*.md"], lint: { broken_links: "error" } } },
						{ a: { kinds: ["concept"], lint: { broken_links: "off" } } },
						{ a: { kinds: ["bundle-file"], lint: { frontmatter_missing: "off", broken_links: "info" } } },
					],
					text: (file, variant, others) => (variant % 4 === 0 ? "# Plain\n" : textOf(file, variant, others)),
				};
				const { compared, marked, found } = yield* compareOver(setup, "broken-links");
				// Control: the check ran, and reported, so equal lists are not equal for being empty.
				assert.isAbove(compared, SEEDS[DEPTH] * 20);
				assert.isAbove(marked, SEEDS[DEPTH]);
				assert.isAbove(found, SEEDS[DEPTH]);
			}),
		TIMEOUTS[DEPTH],
	);

	// One override edited over and over: its level, its files, what it overlaps with and what it selects by, each step moving
	// the levels of some documents and leaving the rest where they were. A run the scan owes and the runner spares is a
	// missed rerun, and the other way round a run the levels did not ask for.
	it.effect(
		`gives the scan's runs and report as overrides are edited, by path and by kind (${SEEDS[DEPTH]} seeds)`,
		() =>
			Effect.gen(function* () {
				const lint = (level: "off" | "info" | "warn" | "error") => ({
					broken_links: level,
					field_value_unknown: level,
				});
				const some = ["okf/d0.md", "okf/d1.md", "okf/e0.md"];
				const setup: Setup = {
					profile: Option.none(),
					configs: [{}, {}, {}, {}, { broken_links: "info" }, {}, {}, { broken_links: "off" }, {}],
					overrides: [
						{ a: { files: some, lint: lint("info") } },
						{ a: { files: some, lint: lint("error") } },
						{ a: { files: ["okf/d1.md"], lint: lint("off") } },
						{
							a: { files: some, lint: lint("info") },
							b: { files: ["okf/d[1-3].md"], lint: { broken_links: "error" } },
						},
						{ a: { files: some, lint: lint("info") } },
						{ a: { files: some, kinds: ["concept"], lint: lint("error") } },
						{ a: { files: some, lint: lint("info") }, b: { kinds: ["bundle-file"], lint: lint("off") } },
						{ a: { files: ["**"], lint: lint("info") } },
						{ a: { files: ["okf/none/**"], lint: lint("off") } },
					],
					text: (file, variant, others) => (variant % 4 === 0 ? "# Plain\n" : textOf(file, variant, others)),
				};
				const { marked, found, partial } = yield* compareOver(setup, "broken-links");
				// Control: the check ran and reported, and edits of an override did rerun it for some documents and not others.
				assert.isAbove(marked, SEEDS[DEPTH]);
				assert.isAbove(found, SEEDS[DEPTH]);
				assert.isAbove(partial, SEEDS[DEPTH] / 2);
			}),
		TIMEOUTS[DEPTH],
	);

	// The settings of the markdown rules, by path and by kind: the reader of `Facts.MarkdownSettings` must see what a walk of
	// the config gives for each file, and rerun for the files where that changed.
	it.effect(
		`gives the scan's runs and report as the markdown settings of files are edited (${SEEDS[DEPTH]} seeds)`,
		() =>
			Effect.gen(function* () {
				const rules = (length: number, names: ReadonlyArray<string>) => ({
					rules: { line: { length }, names: { names } },
				});
				const some = ["okf/d0.md", "okf/e*.md"];
				const setup: Setup = {
					profile: Option.none(),
					configs: [{}, {}, {}, {}, {}, { footnote_undefined: "error" }, {}],
					markdown: { rules: { line: { length: 80, code: true } } },
					overrides: [
						undefined,
						{ a: { files: some, markdown: rules(1, ["a", "b"]) } },
						{ a: { files: some, markdown: rules(80, ["a"]) } },
						{
							a: { files: ["**"], markdown: rules(1, ["a"]) },
							b: { files: ["okf/d[01].md"], markdown: rules(2, ["b"]) },
						},
						{ a: { kinds: ["concept"], markdown: rules(3, []) }, b: { files: some, lint: { stale: "off" } } },
						{ a: { files: ["okf/d*.md"], kinds: ["bundle-file"], markdown: rules(4, ["c"]) } },
						{ a: { files: ["okf/none/**"], markdown: rules(5, ["d"]) } },
					],
					text: (file, variant, others) => (variant % 4 === 0 ? "# Plain\n" : textOf(file, variant, others)),
				};
				const { marked, partial } = yield* compareOver(setup, "fz-settings");
				// Control: the reader ran, and some edits reran it for some files and not others.
				assert.isAbove(marked, SEEDS[DEPTH]);
				assert.isAbove(partial, SEEDS[DEPTH] / 2);
			}),
		TIMEOUTS[DEPTH],
	);
});

const REFERENCE_ROOT = {
	name: "other",
	repo: "owner/other",
	path: "",
	local: Option.none<string>(),
	missing: false,
} as const;

const contextWith = (names: ReadonlyArray<string>): ReferenceContext => ({
	references: new Map(names.map((name) => [name, { ...REFERENCE_ROOT, name }])),
	loaded: new Map(),
	localOnly: new Set<string>(),
	declaredIn: "project",
});

describe("what the oracle's fuzz does not reach", () => {
	it.effect("a document that now cites another reference is owed a run when that reference moves, on an edit", () =>
		Effect.gen(function* () {
			for (const make of [makeRunner, makeScanRunner]) {
				const facts = FactGraph.make();
				const documents = makeDocuments(facts);
				const cites = probe({
					id: "cites",
					code: "field-value-unknown",
					scope: "document",
					reads: { cited: EngineFacts.CitedReferences },
				});
				const inputs = facts.source("inputs", Option.some(stepInputs(ROOT, { config: sessionConfig() })));
				const runner = make({
					facts,
					documents,
					checks: [cites.check],
					context: Context.empty() as never,
					inputsOf: () => inputs,
				});
				const citing = (name: string) => ({
					root: ROOT,
					files: ["a.md"],
					walk: [],
					entries: [
						{
							file: "a.md",
							text: `---\ntype: Module\ntitle: A\nresource: ${name}:x.md\n---\n\n# A\n`,
						},
					],
				});
				const event = { now: NOW, refresh: false };
				const owedOn = (tier: "edit" | "full") => runner.due(ROOT, tier, ["a.md"], event);
				const settle = (owed: ReturnType<typeof owedOn>) =>
					Effect.gen(function* () {
						facts.commit(yield* runner.run(owed, NOW));
						return owed.map(({ file }) => file);
					});
				facts.commit(documents.commitRead(ROOT, citing("shared")));
				assert.deepStrictEqual(yield* settle(owedOn("full")), ["a.md"], `first full, new ${make === makeRunner}`);
				// The document moves from citing one reference to citing another: owed, as its parse moved.
				facts.commit(documents.commitRead(ROOT, citing("other")));
				assert.deepStrictEqual(yield* settle(owedOn("edit")), ["a.md"], `after the edit, ${make === makeRunner}`);
				assert.deepStrictEqual(owedOn("edit"), [], "settled");
				// The reference it cites now resolves: owed through the node its new parse named.
				facts.commit([FactGraph.set(runner.references.get(ROOT), contextWith(["other"]))]);
				assert.deepStrictEqual(yield* settle(owedOn("edit")), ["a.md"], `reference moved, ${make === makeRunner}`);
				// A reference it does not cite moving leaves it.
				facts.commit([FactGraph.set(runner.references.get(ROOT), contextWith(["other", "shared"]))]);
				assert.deepStrictEqual(owedOn("edit"), []);
			}
		}),
	);

	it.effect("a file whose read is refused is no scope key until it holds a parse, on an edit", () =>
		Effect.gen(function* () {
			const facts = FactGraph.make();
			const documents = makeDocuments(facts);
			const perDocument = probe({
				id: "per-document",
				code: "field-value-unknown",
				scope: "document",
				reads: { document: Facts.Document },
			});
			const inputs = facts.source("inputs", Option.some(stepInputs(ROOT, { config: sessionConfig() })));
			const runner = makeRunner({
				facts,
				documents,
				checks: [perDocument.check],
				context: Context.empty() as never,
				inputsOf: () => inputs,
			});
			const refused = Diagnostic.make({ file: "a.md", code: "symlink-escape", severity: "error", message: "refused" });
			const read = (a: { readonly text: string } | { readonly refused: Diagnostic }) => ({
				root: ROOT,
				files: ["a.md", "b.md"],
				walk: [],
				entries: [
					{ file: "a.md", ...a },
					{ file: "b.md", text: moduleConcept("B") },
				],
			});
			const event = { now: NOW, refresh: false };
			const owedOn = (tier: "edit" | "full") => runner.due(ROOT, tier, ["a.md", "b.md"], event).map(({ file }) => file);
			facts.commit(documents.commitRead(ROOT, read({ refused })));
			const first = runner.due(ROOT, "full", ["a.md", "b.md"], event);
			assert.deepStrictEqual(
				first.map(({ file }) => file),
				["b.md"],
			);
			facts.commit(yield* runner.run(first, DateTime.nowUnsafe()));
			assert.deepStrictEqual(owedOn("edit"), []);
			// The read now succeeds: a.md holds a parse, so it is a scope key, and owed.
			facts.commit(documents.commitRead(ROOT, read({ text: moduleConcept("A") })));
			assert.deepStrictEqual(owedOn("edit"), ["a.md"]);
		}),
	);

	it.effect("a document that is edited while its check runs is owed the check again, on the next edit", () =>
		Effect.gen(function* () {
			for (const make of [makeRunner, makeScanRunner]) {
				const facts = FactGraph.make();
				const documents = makeDocuments(facts);
				const read = (body: string) => ({
					root: ROOT,
					files: ["a.md"],
					walk: [],
					entries: [{ file: "a.md", text: moduleConcept("A", body) }],
				});
				// The first run of the check is overtaken by an edit of the document it read, and by a call that takes in what moved
				// (another root's event does as much): the result it stores is of the old text.
				let overtaken = false;
				let asking: (() => unknown) | undefined;
				const racing = probe({
					id: "racing",
					code: "field-value-unknown",
					scope: "document",
					reads: { document: Facts.Document },
					effect: Effect.sync(() => {
						if (!overtaken) {
							overtaken = true;
							facts.commit(documents.commitRead(ROOT, read("Second.")));
							asking?.();
						}
						return [];
					}),
				});
				const inputs = facts.source("inputs", Option.some(stepInputs(ROOT, { config: sessionConfig() })));
				const runner = make({
					facts,
					documents,
					checks: [racing.check],
					context: Context.empty() as never,
					inputsOf: () => inputs,
				});
				asking = () => runner.diagnosticsOf(ROOT, "full");
				const event = { now: NOW, refresh: false };
				facts.commit(documents.commitRead(ROOT, read("First.")));
				const first = runner.due(ROOT, "full", ["a.md"], event);
				facts.commit(yield* runner.run(first, NOW));
				assert.deepStrictEqual(racing.runs, ["a.md"]);
				// The result was made from the text before the edit, so an edit event owes it again.
				const next = runner.due(ROOT, "edit", ["a.md"], event);
				assert.deepStrictEqual(
					next.map(({ file }) => file),
					["a.md"],
				);
			}
		}),
	);

	it.effect(
		"findings of one code in one document come in the order of the checks, whatever order they were stored in",
		() =>
			Effect.gen(function* () {
				for (const make of [makeRunner, makeScanRunner]) {
					const facts = FactGraph.make();
					const documents = makeDocuments(facts);
					const first = probe({
						id: "first",
						code: "field-value-unknown",
						scope: "document",
						reads: { document: Facts.Document },
						give: ({ file }) => [finding(file ?? "", "field-value-unknown", "from the first")],
					});
					const second = probe({
						id: "second",
						code: "field-value-unknown",
						scope: "document",
						reads: { document: Facts.Document },
						give: ({ file }) => [finding(file ?? "", "field-value-unknown", "from the second")],
					});
					const inputs = facts.source("inputs", Option.some(stepInputs(ROOT, { config: sessionConfig() })));
					const runner = make({
						facts,
						documents,
						checks: [first.check, second.check],
						context: Context.empty() as never,
						inputsOf: () => inputs,
					});
					facts.commit(
						documents.commitRead(ROOT, {
							root: ROOT,
							files: ["a.md"],
							walk: [],
							entries: [{ file: "a.md", text: moduleConcept("A") }],
						}),
					);
					const owed = runner.due(ROOT, "full", ["a.md"], { now: NOW, refresh: false });
					// The second check stores its result before the first does.
					facts.commit(
						yield* runner.run(
							owed.filter(({ check }) => check.id === "second"),
							NOW,
						),
					);
					facts.commit(
						yield* runner.run(
							owed.filter(({ check }) => check.id === "first"),
							NOW,
						),
					);
					assert.deepStrictEqual(
						runner.diagnosticsOf(ROOT, "full").map(({ message }) => message),
						["from the first", "from the second"],
					);
				}
			}),
	);
});
