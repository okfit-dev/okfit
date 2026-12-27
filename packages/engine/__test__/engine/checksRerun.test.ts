import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig } from "@okfit/core";
import { ActorPattern } from "@okfit/core";
import { DateTime, Effect, Option, Schema } from "effect";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { PUBLISHED_TREE } from "../fixtures/profileChecks.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { NOW, NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";
import { occurrences } from "../utils/occurrences.js";
import { softwareProject } from "../utils/profiles.js";

// The per-document core checks as the engine runs them: what each kind of change reruns, as exact `id\0file` sets.

const A = `${ROOT}/a.md`;
const B = `${ROOT}/b.md`;
const NEVER = "2026-09-01T00:00:00Z";

/** `a.md` is due stale in October; `b.md` has no `stale_after`. */
const SEED = {
	[A]: `---\ntype: Module\ntitle: A\nstale_after: 2026-10-02T00:00:00Z\n---\n\n# A\n\nSee [B](b.md).\n`,
	[B]: moduleConcept("B"),
};

/** Every per-document core check registered, but `broken-links`, with its code on: the ports of this task. */
const PORTED = [
	"unknown-type",
	"required-key-missing",
	"field-value-unknown",
	"require-verified-unmet",
	"verified-before-change",
	"status-missing",
	"non-concept-unlisted",
	"generated-missing",
	"computation-missing",
	"generated-at-future",
	"actor-prefix-unknown",
	"verified-actor-unknown",
	"footnote-source-unknown",
	"footnote-undefined",
	"superseded-by-orphan",
	"superseded-by-unresolved",
	"stale",
];

/**
 * The other checks that run for every document: the load findings, `actor-email`'s concept half, profiles'
 * `verified-drift`, core's `shape` and `markdown` (one of its rules is on where nothing sets it). `suppressions` reads the comments of a file alone, so it runs once and an edit of prose
 * leaves it.
 */
const ALSO_PER_DOCUMENT = [
	"load-document",
	"actor-email-document",
	"verified-drift",
	"shape",
	"shape-words",
	"markdown",
];

/** The engine's own lints that ask the disk, so a `full` event runs them again. */
const ENGINE_ON_DISK = ["resources", "surfaces", "references"];

/**
 * The engine's own lints that run for every document: `untracked` is left out (these engines switch it off, as the language
 * server does). `resources` and `surfaces` read the document and ask the disk, which a `full` event reads again; `references`
 * reads the set's context, which no bundle here has, so it runs and finds nothing. `secrets`
 * reads the text, and no scanner is provided here.
 */
const ENGINE_PER_DOCUMENT = [...ENGINE_ON_DISK, "secrets"];

/** Reads the files a document cites, so it runs on a `full` event only, whatever a keystroke changed. */
const FULL_ONLY = ["cited-code"];

/** The ones that run once for the bundle: the walk's findings, the config's three, `scaffold-invalid`, `path-hidden-character` and `actor-email`'s config half. `missing-index` is off in the session config. */
const PER_BUNDLE = [
	"load-walk",
	"config-unknown-key",
	"config-okf-version-stale",
	"override-unmatched",
	"scaffold-invalid",
	"path-hidden-character",
	"actor-email-config",
];

/** Every code on, so no check is left out of a run for want of a severity. */
const config = (over: Partial<OkfitConfig> = {}): OkfitConfig => ({
	...sessionConfig({ stale: "warn", status_missing: "warn", generated_missing: "warn" }),
	...over,
});

const runs = (outcome: EventOutcome): ReadonlyArray<string> =>
	outcome.checkRuns.map(({ id, file }) => `${id}\0${file ?? ""}`).sort();

const expectedRuns = (ids: ReadonlyArray<string>, files: ReadonlyArray<string>): ReadonlyArray<string> =>
	ids.flatMap((id) => files.map((file) => `${id}\0${file}`)).sort();

const at = (
	engine: EngineShape,
	tier: "edit" | "full",
	changes: Parameters<typeof eventOf>[0] = [],
	now: DateTime.Utc = NOW,
) => engine.dispatch({ ...eventOf(changes, { validate: [ROOT], tier }), now });

const started = () =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: config() }))]);
		const first = yield* at(engine, "full");
		return { engine, first };
	});

const withConfig = (over: Partial<OkfitConfig>) => givenBundle(inputsAt(ROOT, { config: config(over) }));

describe("the per-document core checks, as the engine runs them", () => {
	it("registers every port of this task, each once, as a memoized document-scope check", () => {
		for (const id of PORTED) {
			const found = BUILTIN_CHECKS.filter((check) => check.id === id);
			assert.strictEqual(found.length, 1, id);
			assert.strictEqual(found[0]?.kind, "memoized", id);
			assert.strictEqual(found[0]?.scope, "document", id);
			assert.deepStrictEqual(found[0]?.codes, [id]);
		}
		// `actor-email` is registered with both halves, so the coarse rule is gone: the document's and the config's.
		const halves = BUILTIN_CHECKS.filter((check) => check.codes.includes("actor-email"));
		assert.deepStrictEqual(
			halves.map((check) => [check.id, check.scope]),
			[
				["actor-email-config", "bundle"],
				["actor-email-document", "document"],
			],
		);
	});

	it.effect("the first full event runs every ported check once for every document", () =>
		Effect.gen(function* () {
			const { first } = yield* started();
			const ran = runs(first);
			assert.deepStrictEqual(
				ran.filter((entry) => !entry.startsWith("broken-links\0")),
				[
					...expectedRuns(
						[...PORTED, ...ALSO_PER_DOCUMENT, "suppressions", ...ENGINE_PER_DOCUMENT, ...FULL_ONLY],
						["a.md", "b.md"],
					),
					...expectedRuns(PER_BUNDLE, [""]),
				].sort(),
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a prose-only edit to one concept reruns that document's checks and no other document's", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const outcome = yield* at(engine, "edit", [
				{ _tag: "DocumentOpened", path: A, text: SEED[A].replace("See [B]", "More prose. See [B]") },
			]);
			assert.deepStrictEqual(
				runs(outcome),
				expectedRuns([...PORTED, ...ALSO_PER_DOCUMENT, ...ENGINE_PER_DOCUMENT, "broken-links"], ["a.md"]),
			);
			// Control: the same event on the other document runs its checks and not the first's.
			const other = yield* at(engine, "edit", [
				{ _tag: "DocumentOpened", path: B, text: moduleConcept("B", "Other prose.") },
			]);
			assert.deepStrictEqual(
				runs(other),
				expectedRuns([...PORTED, ...ALSO_PER_DOCUMENT, ...ENGINE_PER_DOCUMENT, "broken-links"], ["b.md"]),
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit to a types entry reruns the checks that read TypeRules, for every document, and no others", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const outcome = yield* at(engine, "edit", [withConfig({ types: { Module: { required: ["title"] } } })]);
			assert.deepStrictEqual(
				runs(outcome),
				[
					...expectedRuns(
						["unknown-type", "required-key-missing", "field-value-unknown", "require-verified-unmet", "references"],
						["a.md", "b.md"],
					),
					// A required key is an option of the type's derived scaffold, so the fact `scaffold-invalid` reads changes too.
					...expectedRuns(["scaffold-invalid"], [""]),
				].sort(),
			);
			// A key none of them read reruns none of them.
			const unrelated = yield* at(engine, "edit", [
				withConfig({ types: { Module: { required: ["title"] } }, bundle: { path: "elsewhere" } }),
			]);
			assert.deepStrictEqual(runs(unrelated), []);
			// The stated `okf_version` is read by the two checks of the config file, and by no other.
			const stated = yield* at(engine, "edit", [
				withConfig({ types: { Module: { required: ["title"] } }, bundle: { path: "elsewhere" }, okf_version: "0.3" }),
			]);
			assert.deepStrictEqual(runs(stated), expectedRuns(["config-unknown-key", "config-okf-version-stale"], [""]));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit to the actors table reruns the checks that read Actors, for every document", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const outcome = yield* at(engine, "edit", [
				withConfig({ actors: { humans: [Schema.decodeSync(ActorPattern)("human:alice")] } }),
			]);
			assert.deepStrictEqual(
				runs(outcome),
				[
					...expectedRuns(["generated-missing", "verified-actor-unknown", "verified-drift"], ["a.md", "b.md"]),
					...expectedRuns(["actor-email-config"], [""]),
				].sort(),
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect(
		"the clock: a keystroke does not rerun stale and generated-at-future, a later full event does (and the disk checks)",
		() =>
			Effect.gen(function* () {
				const { engine, first } = yield* started();
				const stale = (outcome: EventOutcome) =>
					Option.fromNullishOr(outcome.bundles.get(ROOT)).pipe(
						Option.flatMap((bundle) => (bundle._tag === "Validated" ? Option.some(bundle.current) : Option.none())),
						Option.map((byFile) => (byFile.get("a.md") ?? []).filter(({ code }) => code === "stale")),
					);
				assert.deepStrictEqual(Option.getOrThrow(stale(first)), []);
				const later = DateTime.makeUnsafe("2026-10-05T00:00:00Z");
				// A keystroke at a later clock: the clock is the last full event's, so nothing reads it again.
				const typed = yield* at(engine, "edit", [], later);
				assert.deepStrictEqual(runs(typed), []);
				// A full event that moves the clock reruns the two checks that read it, for every document, and no others.
				const moved = yield* at(engine, "full", [], later);
				assert.deepStrictEqual(
					runs(moved),
					expectedRuns(["stale", "generated-at-future", ...ENGINE_ON_DISK, ...FULL_ONLY], ["a.md", "b.md"]),
				);
				const files = yield* engine.bundleDiagnostics(ROOT);
				assert.deepStrictEqual(
					(files.get("a.md") ?? []).map(({ code }) => code),
					["status-missing", "stale"],
				);
				assert.deepStrictEqual(
					(files.get("b.md") ?? []).map(({ code }) => code),
					["status-missing"],
				);
				// And a keystroke after it keeps the finding.
				assert.deepStrictEqual(runs(yield* at(engine, "edit", [], DateTime.makeUnsafe(NEVER))), []);
				assert.deepStrictEqual(
					((yield* engine.bundleDiagnostics(ROOT)).get("a.md") ?? []).map(({ code }) => code),
					["status-missing", "stale"],
				);
			}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect(
		"an event that validates nothing leaves the clock to the first event that does (the language server's first event)",
		() =>
			Effect.gen(function* () {
				const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
				// The window engine's first event: an `edit`-tier commit that validates nothing, at the epoch it has no time for.
				yield* engine.dispatch({
					...eventOf([givenBundle(inputsAt(ROOT, { config: config() }))], { validate: "none", tier: "edit" }),
					now: DateTime.makeUnsafe(0),
				});
				// The first validation is an edit, before any full event: it runs at the real time.
				const later = DateTime.makeUnsafe("2026-10-05T00:00:00Z");
				yield* at(engine, "edit", [], later);
				const codes = ((yield* engine.bundleDiagnostics(ROOT)).get("a.md") ?? []).map(({ code }) => code);
				assert.strictEqual(occurrences(codes, "stale"), 1, "stale");
				assert.notInclude(codes, "generated-at-future");
			}).pipe(
				Effect.provide(
					enginePlatform({
						...SEED,
						[A]: SEED[A].replace("---\n\n", "generated:\n  by: claude/4\n  at: 2026-09-30T00:00:00Z\n---\n\n"),
					}),
				),
			),
	);

	it.effect(
		"a keystroke in a language-server session reruns the document's checks and the bundle checks that read Facts.Bundle, and nothing else",
		() =>
			Effect.gen(function* () {
				// The session as the language server builds it: `disabledChecks` leaves `untracked` and the tracked-local finding to a
				// save-time validate, and a keystroke is the `edit` tier. software-project adds the bundle-scope `project` and `publications`, both of which read the bundle.
				const software = yield* softwareProject;
				const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
				yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: config(), profile: Option.some(software) }))]);
				yield* at(engine, "full");
				const outcome = yield* at(engine, "edit", [
					{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "More prose.") },
				]);
				assert.deepStrictEqual(
					runs(outcome),
					[
						...expectedRuns([...PORTED, ...ALSO_PER_DOCUMENT, ...ENGINE_PER_DOCUMENT, "broken-links"], ["a.md"]),
						...expectedRuns(["software-project/project", "software-project/publications"], [""]),
					].sort(),
				);
				// Control: no git check ran, the disabled one included, and a bundle check that reads no bundle did not rerun.
				for (const id of ["untracked", "generated-at-drift-git", "missing-index", "load-walk"])
					assert.isFalse(
						runs(outcome).some((entry) => entry.startsWith(`${id}\0`)),
						id,
					);
			}).pipe(Effect.provide(enginePlatform(PUBLISHED_TREE))),
	);
});

// What each fact a core check reads reruns, when only that fact moves: the three checks whose reads are not the document's own text.
describe("the checks that read one narrow fact rerun when that fact moves, and only then", () => {
	const INDEX = `${ROOT}/index.md`;
	const C = `${ROOT}/c.md`;
	const rootIndex = (declared: string | undefined) =>
		declared === undefined ? "# Index\n" : `---\nokf_version: "${declared}"\n---\n\n# Index\n`;
	/** An Attested Computation whose Computation section is prose with no fence: silent under 0.2, a finding under a declared 0.3. */
	const COMPUTATION =
		"---\ntype: Attested Computation\ntitle: C\nruntime: bigquery\n---\n\n# Computation\n\nSELECT 1\n";
	const codesOf = (engine: EngineShape, file: string) =>
		Effect.map(engine.bundleDiagnostics(ROOT), (files) => (files.get(file) ?? []).map(({ code }) => code));

	it.effect(
		"a change to the declared OKF version reruns computation-missing for every concept, and the config check that reads it",
		() =>
			Effect.gen(function* () {
				const { engine } = yield* started();
				assert.notInclude(yield* codesOf(engine, "c.md"), "computation-missing");
				const outcome = yield* at(engine, "edit", [{ _tag: "DocumentOpened", path: INDEX, text: rootIndex("0.3") }]);
				const ran = runs(outcome);
				for (const file of ["a.md", "b.md", "c.md"])
					assert.strictEqual(
						occurrences(ran, `computation-missing\0${file}`),
						1,
						`computation-missing reran once for ${file}`,
					);
				assert.strictEqual(occurrences(ran, "config-okf-version-stale\0"), 1);
				// The finding is the check's: the declared 0.3 reading flags a prose-only section.
				assert.strictEqual(occurrences(yield* codesOf(engine, "c.md"), "computation-missing"), 1);
				// Control: a prose edit to the index that leaves the declaration alone reruns neither.
				const prose = yield* at(engine, "edit", [
					{ _tag: "DocumentOpened", path: INDEX, text: `${rootIndex("0.3")}\nMore prose.\n` },
				]);
				// (index.md's own checks rerun: its text changed. No other concept's does, and neither does the config's.)
				const others = runs(prose).filter((entry) => !entry.endsWith("\0index.md"));
				assert.deepStrictEqual(others, []);
			}).pipe(Effect.provide(enginePlatform({ ...SEED, [INDEX]: rootIndex(undefined), [C]: COMPUTATION }))),
	);

	it.effect(
		"a change to the non_concepts globs reruns non-concept-unlisted for every document, and no other check",
		() =>
			Effect.gen(function* () {
				const { engine } = yield* started();
				const outcome = yield* at(engine, "edit", [withConfig({ bundle: { non_concepts: ["NOTES.md"] } })]);
				const ran = runs(outcome);
				assert.deepStrictEqual(
					ran.filter((entry) => !entry.startsWith("non-concept-unlisted\0")),
					[],
				);
				for (const file of ["a.md", "b.md", "NOTES.md", "OTHER.md"])
					assert.strictEqual(occurrences(ran, `non-concept-unlisted\0${file}`), 1, file);
				// Control: the listed file is silent, and an unlisted typeless one is the finding.
				const files = yield* engine.bundleDiagnostics(ROOT);
				const unlisted = (file: string) =>
					(files.get(file) ?? []).map(({ code }) => code).filter((code) => code === "non-concept-unlisted");
				assert.deepStrictEqual(unlisted("NOTES.md"), []);
				assert.deepStrictEqual(unlisted("OTHER.md"), ["non-concept-unlisted"]);
			}).pipe(
				Effect.provide(
					enginePlatform({ ...SEED, [`${ROOT}/NOTES.md`]: "# Notes\n", [`${ROOT}/OTHER.md`]: "# Other\n" }),
				),
			),
	);

	it.effect(
		"a path change reruns superseded-by-unresolved for the new concept and a document naming it, and a prose edit does not",
		() =>
			Effect.gen(function* () {
				const { engine } = yield* started();
				const unresolved = (file: string) =>
					Effect.map(codesOf(engine, file), (codes) => codes.filter((code) => code === "superseded-by-unresolved"));
				assert.deepStrictEqual(yield* unresolved("old.md"), ["superseded-by-unresolved"]);
				// A prose edit keeps every path and heading where it was: only the edited document's own run repeats.
				const prose = yield* at(engine, "edit", [
					{ _tag: "DocumentOpened", path: B, text: moduleConcept("B", "Other prose.") },
				]);
				assert.deepStrictEqual(
					runs(prose).filter((entry) => entry.startsWith("superseded-by-unresolved\0")),
					["superseded-by-unresolved\0b.md"],
				);
				// A path the bundle did not have appears. The check reads its own document's resolution, not the link targets
				// (`narrowing.test.ts`), so `old.md`'s replacement did not move and it is not owed a run.
				const added = yield* at(engine, "edit", [
					{ _tag: "DocumentOpened", path: `${ROOT}/new.md`, text: moduleConcept("New") },
				]);
				// `pointer.md` names the new path as its replacement, so what it resolves to moved from missing to a concept: it is
				// owed a run too, and a narrowing that skipped a document that reads the moved path would show here.
				assert.deepStrictEqual(
					runs(added).filter((entry) => entry.startsWith("superseded-by-unresolved\0")),
					["superseded-by-unresolved\0new.md", "superseded-by-unresolved\0pointer.md"],
				);
				// The replacement is still the asset, so the finding stands, once.
				assert.deepStrictEqual(yield* unresolved("old.md"), ["superseded-by-unresolved"]);
			}).pipe(
				Effect.provide(
					enginePlatform({
						...SEED,
						[`${ROOT}/old.md`]:
							"---\ntype: Module\ntitle: Old\nstatus: deprecated\nsuperseded_by: logo.png\n---\n\n# Old\n",
						[`${ROOT}/logo.png`]: "",
						[`${ROOT}/pointer.md`]:
							"---\ntype: Module\ntitle: Pointer\nstatus: deprecated\nsuperseded_by: new.md\n---\n\n# Pointer\n",
					}),
				),
			),
	);
});
