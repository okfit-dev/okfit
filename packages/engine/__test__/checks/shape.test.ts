import { assert, describe, it } from "@effect/vitest";
import { LINT_CODE_ORDER, OkfitConfig } from "@okfit/core";
import { Effect, Option, Schema } from "effect";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { loadProfile } from "../../src/profiles/load.js";
import { UNTRUSTED_LINE_CAP, untrustedLine } from "../../src/render/plainLine.js";
import type { RenderedDiagnostic } from "../../src/render/sort.js";
import type { DiagnosticsByFile } from "../../src/session/diff.js";
import { SHAPE_CONFIG_TYPES, SHAPE_DOCUMENTS, SHAPE_OTHER_DOCUMENTS, SHAPE_OTHER_TYPES } from "../fixtures/shapes.js";
import { ROOT, sessionConfig } from "../utils/bundle.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt, opened } from "../utils/engine.js";
import { probe } from "../utils/profiles.js";

// The `shape` check as the engine runs it: each code at its range with its message, a severity, `shape = false`, a
// document with no title, a second bundle with shapes of its own, and which documents a change reruns the check for.

const OTHER = "/repo/other";
const SEED = {
	...Object.fromEntries(Object.entries(SHAPE_DOCUMENTS).map(([file, text]) => [`${ROOT}/${file}`, text])),
	...Object.fromEntries(Object.entries(SHAPE_OTHER_DOCUMENTS).map(([file, text]) => [`${OTHER}/${file}`, text])),
};

const configOf = (types: NonNullable<OkfitConfig["types"]>, lint: OkfitConfig["lint"] = {}): OkfitConfig => ({
	...sessionConfig(lint),
	types,
});

/** A finding as a table states it: where it sits, its code, severity and message, and the text its range covers. */
const brief = (text: string, diagnostic: RenderedDiagnostic) => {
	const { range } = diagnostic;
	return {
		code: diagnostic.code,
		severity: diagnostic.severity,
		message: diagnostic.message,
		at:
			range === undefined
				? "none"
				: `${text.slice(range.offset, range.offset + range.length)} @${range.line}:${range.character}`,
	};
};

const shapeFindings = (files: DiagnosticsByFile, root = ROOT) =>
	Object.fromEntries(
		[...files.entries()]
			.map(([file, found]) => {
				const source = SEED[`${root}/${file}` as keyof typeof SEED] ?? "";
				return [
					file,
					found.filter((entry) => entry.code.startsWith("shape-")).map((entry) => brief(source, entry)),
				] as const;
			})
			.filter(([, found]) => found.length > 0),
	);

const started = (types = SHAPE_CONFIG_TYPES(), lint: OkfitConfig["lint"] = {}) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: configOf(types, lint) }))]);
		const first = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return { engine, first, files: yield* engine.bundleDiagnostics(ROOT) };
	});

const runs = (outcome: EventOutcome, id = "shape"): ReadonlyArray<string> =>
	outcome.checkRuns
		.filter((run) => run.id === id)
		.map(({ file }) => file ?? "")
		.sort();

const at = (engine: EngineShape, changes: Parameters<typeof eventOf>[0]) =>
	engine.dispatch(eventOf(changes, { validate: [ROOT], tier: "edit" }));

const ALL_FILES = Object.keys(SHAPE_DOCUMENTS).sort();

/** What `config-unknown-key` says for a config decoded from `raw` and merged over the session's, as a project resolves one. */
const unknownKeysOf = (raw: Record<string, unknown>) =>
	Effect.gen(function* () {
		const config = OkfitConfig.merge(sessionConfig(), Schema.decodeUnknownSync(OkfitConfig)(raw));
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config }))]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		const files = yield* engine.bundleDiagnostics(ROOT);
		return [...files.values()].flat().filter((entry) => entry.code === "config-unknown-key");
	}).pipe(Effect.provide(enginePlatform(SEED)));

const section = (extra: Record<string, unknown>) => ({
	Decision: { shape: { sections: { context: { heading: "Context", ...extra } } } },
});

describe("a typo in a shape table is a config-unknown-key", () => {
	it.effect("a misspelt key of a section names its dotted path, once", () =>
		Effect.gen(function* () {
			const found = yield* unknownKeysOf({ types: section({ requried: false }) });
			assert.deepStrictEqual(
				found.map((entry) => [entry.severity, entry.message]),
				[["warning", 'Unknown config key "types.Decision.shape.sections.context.requried"']],
			);
		}),
	);

	it.effect("a misspelt table and a misspelt alias key are reported, with the top-level keys first", () =>
		Effect.gen(function* () {
			const found = yield* unknownKeysOf({
				"x-top": 1,
				types: {
					Decision: { shape: { section: { context: { heading: "Context" } } } },
					Runbook: { shape: { sections: { steps: { heading: "Steps", alises: ["Do"] } } } },
				},
			});
			assert.deepStrictEqual(
				found.map((entry) => entry.message),
				[
					'Unknown config key "x-top"',
					'Unknown config key "types.Decision.shape.section"',
					'Unknown config key "types.Runbook.shape.sections.steps.alises"',
				],
			);
		}),
	);

	it.effect("a correct shape, and `shape = false`, report nothing (control: the same config with the typo does)", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* unknownKeysOf({ types: section({ required: false }) }), []);
			assert.deepStrictEqual(yield* unknownKeysOf({ types: { Decision: { shape: false } } }), []);
			assert.lengthOf(yield* unknownKeysOf({ types: section({ required: false, requried: true }) }), 1);
		}),
	);
});

describe("ranges over the file's own text", () => {
	// A byte order mark is dropped by the read and CRLF line ends stay; the frontmatter is part of what offsets count.
	const BOM = String.fromCodePoint(0xfeff);
	const FILE =
		BOM +
		"---\ntype: Runbook\ntitle: T\n---\n\n# Deploy\n\nProse.\n\n## Trigger\n\nA tag.\n\n### Steps\n\n1. Do it.\n\n## Observable end state\n\nSee [one](https://example.com/one) and [two](https://example.com/two).\n";

	for (const [name, text] of [
		["LF", FILE],
		["CRLF", FILE.replaceAll("\n", "\r\n")],
	] as const) {
		it.effect(`a finding is at the heading's line and character of a file with a BOM and frontmatter: ${name}`, () =>
			Effect.gen(function* () {
				const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
				yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: configOf(SHAPE_CONFIG_TYPES()) }))]);
				yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
				const files = yield* engine.bundleDiagnostics(ROOT);
				const found = (files.get("bom.md") ?? []).filter((entry) => entry.code.startsWith("shape-"));
				assert.deepStrictEqual(
					found.map((entry) => [entry.code, entry.message, entry.range?.line, entry.range?.character]),
					// `# Deploy` is the sixth line (index 5) once the BOM is gone and the frontmatter counted; a heading at depth 3 is named.
					[["shape-section-missing", 'Type "Runbook" requires a section "Steps" (found at depth 3)', 5, 0]],
				);
				// The offset is over the text the loader parsed, which has no BOM.
				const range = found[0]?.range;
				const parsed = text.slice(1);
				assert.strictEqual(parsed.slice(range?.offset, (range?.offset ?? 0) + (range?.length ?? 0)), "# Deploy");
			}).pipe(Effect.provide(enginePlatform({ [`${ROOT}/bom.md`]: text }))),
		);
	}
});

describe("a hostile heading in a message", () => {
	// A heading is text from another repository. The check puts it into a message as the document wrote it; the front
	// ends clean a message where they print it (`untrustedLine`, the CLI's renderer), so the raw form is what is pinned here.
	const RLO = String.fromCodePoint(0x202e);
	const HEADING = `He said "hi"${RLO}${"x".repeat(300)}`;
	const text = `---\ntype: Glossary\ntitle: G\n---\n\n# G\n\nLead.\n\n## ${HEADING}\n\nBody.\n`;

	it.effect("passes through the check raw, and the edge's plain line cleans it", () =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: configOf(SHAPE_CONFIG_TYPES()) }))]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			const [found] = ((yield* engine.bundleDiagnostics(ROOT)).get("hostile.md") ?? []).filter(
				(entry) => entry.code === "shape-section-unexpected",
			);
			// Raw at the check: the quote, the override character and all 300 characters are in the message.
			assert.strictEqual(found?.message, `Type "Glossary" does not declare a section "${HEADING}"`);
			// Cleaned at the edge: no override character, the quote stays, and the line is within the cap.
			const cleaned = untrustedLine(found?.message ?? "");
			assert.isFalse(cleaned.includes(RLO));
			assert.isTrue(cleaned.includes('"hi"'));
			assert.isAtMost(cleaned.length, UNTRUSTED_LINE_CAP);
		}).pipe(Effect.provide(enginePlatform({ [`${ROOT}/hostile.md`]: text }))),
	);
});

describe("a type named like a member of Object", () => {
	const named = (type: string) => `---\ntype: ${type}\ntitle: ${type}\n---\n\n# ${type}\n\nBody.\n`;
	const seed = Object.fromEntries(
		["constructor", "__proto__", "toString", "hasOwnProperty"].map((type) => [`${ROOT}/${type}.md`, named(type)]),
	);
	// `__proto__` in an object literal sets the prototype: only `fromEntries` makes it a key, as a parsed config does.
	const wanted = { sections: { summary: { heading: "Summary" } } };
	const types = Object.fromEntries(
		["constructor", "__proto__"].map((type) => [type, { shape: wanted }]),
	) as unknown as NonNullable<OkfitConfig["types"]>;

	it.effect("a shape is found for the types that declare one and for no other, whatever the name", () =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: configOf(types) }))]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			const files = yield* engine.bundleDiagnostics(ROOT);
			const shaped = (file: string) =>
				(files.get(file) ?? []).filter((entry) => entry.code.startsWith("shape-")).map((entry) => entry.message);
			assert.deepStrictEqual(shaped("constructor.md"), ['Type "constructor" requires a section "Summary"']);
			assert.deepStrictEqual(shaped("__proto__.md"), ['Type "__proto__" requires a section "Summary"']);
			// Control: a type that declares none, named like an inherited member, is not given one.
			assert.deepStrictEqual(shaped("toString.md"), []);
			assert.deepStrictEqual(shaped("hasOwnProperty.md"), []);
		}).pipe(Effect.provide(enginePlatform(seed))),
	);
});

describe("the shape check is registered", () => {
	it("is one memoized document-scope core check, with its six codes after every older one in the report order", () => {
		const check = BUILTIN_CHECKS.find((entry) => entry.id === "shape");
		assert.strictEqual(check?.kind, "memoized");
		assert.strictEqual(check?.scope, "document");
		assert.strictEqual(check?.status, "implemented");
		assert.strictEqual(check?.source, "core.lint");
		assert.deepStrictEqual(check?.codes, [
			"shape-section-missing",
			"shape-section-order",
			"shape-section-content",
			"shape-section-unexpected",
			"shape-section-duplicate",
			"shape-lead-missing",
		]);
		const words = BUILTIN_CHECKS.find((entry) => entry.id === "shape-words");
		assert.strictEqual(words?.status, "implemented");
		assert.deepStrictEqual(words?.codes, ["shape-section-words"]);
		assert.deepStrictEqual(LINT_CODE_ORDER.slice(-13), [
			...(check?.codes ?? []),
			"shape-section-words",
			"style-avoid",
			"style-sentence-length",
			"hard-wrapped-paragraph",
			"cited-concept-missing",
			"suppression-unused",
			"suppression-invalid",
		]);
	});
});

describe("each code, through the engine, at its range and with its message", () => {
	it.effect("every finding of the fixture bundle", () =>
		Effect.gen(function* () {
			const { files } = yield* started();
			assert.deepStrictEqual(shapeFindings(files), SHAPE_EXPECTED);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a document of a type with no shape, and one whose shape is false, report nothing", () =>
		Effect.gen(function* () {
			const { files } = yield* started();
			for (const file of ["note.md", "fixture.md", "runbook-ok.md"])
				assert.deepStrictEqual(shapeFindings(files)[file], undefined, file);
			// Control: the same shape on a type that declares it would have found the two missing sections.
			const control = yield* started({ ...SHAPE_CONFIG_TYPES(), Fixture: SHAPE_CONFIG_TYPES().Runbook ?? {} });
			assert.lengthOf(shapeFindings(control.files)["fixture.md"] ?? [], 3);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a draft is not exempt", () =>
		Effect.gen(function* () {
			const { files } = yield* started();
			assert.lengthOf(shapeFindings(files)["runbook-draft.md"] ?? [], 1);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a document with no title gets its findings on the frontmatter block: the check gives them no range", () =>
		Effect.gen(function* () {
			const { files } = yield* started();
			const found = shapeFindings(files);
			assert.deepStrictEqual(
				found["runbook-no-title.md"]?.map((entry) => [entry.code, entry.at]),
				[["shape-section-missing", FRONTMATTER_OF("Runbook")]],
			);
			assert.deepStrictEqual(
				found["glossary-no-title.md"]?.map((entry) => [entry.code, entry.at]),
				[["shape-lead-missing", FRONTMATTER_OF("Glossary")]],
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

describe("severity and switching a shape off", () => {
	it.effect("a code set to off is silenced and the others are not", () =>
		Effect.gen(function* () {
			const { files } = yield* started(SHAPE_CONFIG_TYPES(), { shape_section_order: "off" });
			const found = Object.values(shapeFindings(files)).flat();
			assert.isFalse(found.some((entry) => entry.code === "shape-section-order"));
			const codes = new Set(found.map((entry) => entry.code));
			assert.deepStrictEqual([...codes].sort(), [
				"shape-lead-missing",
				"shape-section-content",
				"shape-section-duplicate",
				"shape-section-missing",
				"shape-section-unexpected",
			]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a severity key sets that code's severity", () =>
		Effect.gen(function* () {
			const { files } = yield* started(SHAPE_CONFIG_TYPES(), {
				shape_section_missing: "error",
				shape_lead_missing: "info",
			});
			const found = Object.values(shapeFindings(files)).flat();
			const severities = (code: string) => [
				...new Set(found.filter((entry) => entry.code === code).map((entry) => entry.severity)),
			];
			assert.deepStrictEqual(severities("shape-section-missing"), ["error"]);
			assert.deepStrictEqual(severities("shape-lead-missing"), ["info"]);
			// Core's default for a code the config does not name.
			assert.deepStrictEqual(severities("shape-section-order"), ["info"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("shape = false on a type silences that type and no other", () =>
		Effect.gen(function* () {
			const { files } = yield* started({ ...SHAPE_CONFIG_TYPES(), Runbook: { shape: false } });
			const found = shapeFindings(files);
			assert.isFalse(Object.keys(found).some((file) => file.startsWith("runbook")));
			assert.isTrue(Object.keys(found).some((file) => file.startsWith("glossary")));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

describe("the shape check is core's", () => {
	// The profile has a check of its own beside the shape its manifest declares. `ran` is the control: the same profile's
	// check reports then, so its silence in the other two is the withheld code and not a check that never reports.
	for (const code of ["ran", "disallowed", "untrusted"] as const) {
		it.effect(`reports a shape a profile's manifest declares while the profile's code is: ${code}`, () =>
			Effect.gen(function* () {
				const { manifest, register } = probe();
				const profile = yield* loadProfile({
					origin: "builtin",
					manifest: {
						...manifest,
						types: { Runbook: { shape: { sections: { rollback: { heading: "Rollback" } } } } },
					},
					register,
					codeWithheld: code === "ran" ? undefined : code,
				});
				assert.strictEqual(profile.code, code);
				const config = OkfitConfig.merge(sessionConfig(), profile.config);
				const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
				yield* committing(engine, [givenBundle(inputsAt(ROOT, { config, profile: Option.some(profile) }))]);
				yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
				const found = (yield* engine.bundleDiagnostics(ROOT)).get("runbook-ok.md") ?? [];
				assert.deepStrictEqual(
					found.filter((entry) => entry.code.startsWith("shape-")).map((entry) => entry.message),
					['Type "Runbook" requires a section "Rollback"'],
				);
				assert.lengthOf(
					found.filter((entry) => entry.code === "probe/late"),
					code === "ran" ? 1 : 0,
				);
			}).pipe(Effect.provide(enginePlatform(SEED))),
		);
	}
});

describe("a mounted bundle uses its own shapes", () => {
	it.effect("two bundles of one engine, each against its own config", () =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [
				givenBundle(inputsAt(ROOT, { config: configOf(SHAPE_CONFIG_TYPES()) })),
				givenBundle(inputsAt(OTHER, { config: configOf(SHAPE_OTHER_TYPES()) })),
			]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT, OTHER], tier: "full" }));
			const own = shapeFindings(yield* engine.bundleDiagnostics(ROOT));
			const other = shapeFindings(yield* engine.bundleDiagnostics(OTHER), OTHER);
			// The consumer's Runbook shape does not reach the other bundle: its Runbook has no Rollback and the other's shape wants one.
			assert.deepStrictEqual(other, {
				"runbook.md": [
					{
						code: "shape-section-missing",
						severity: "warning",
						message: 'Type "Runbook" requires a section "Rollback"',
						at: "# Other runbook @5:0",
					},
				],
			});
			// And the other bundle's shape does not reach the consumer's documents.
			assert.isFalse(
				Object.values(own)
					.flat()
					.some((entry) => entry.message.includes("Rollback")),
			);
			// A Glossary the consumer's shape would report (no lead, an extra section) is silent where the type has no shape.
			assert.isUndefined(other["glossary.md"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

describe("what a change reruns the shape check for", () => {
	it.effect("the first full event runs it once for every document", () =>
		Effect.gen(function* () {
			const { first } = yield* started();
			assert.deepStrictEqual(runs(first), ALL_FILES);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect(
		"a prose edit of one document reruns the check for that document only (S10: the outline carries ranges)",
		() =>
			Effect.gen(function* () {
				const { engine } = yield* started();
				const text = SHAPE_DOCUMENTS["runbook-ok.md"] ?? "";
				const outcome = yield* at(engine, [opened(`${ROOT}/runbook-ok.md`, text.replace("Prose.", "More prose."))]);
				assert.deepStrictEqual(runs(outcome), ["runbook-ok.md"]);
			}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("prose edited in an earlier section moves the range of a later heading's finding", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const file = "runbook-order.md";
			const text = SHAPE_DOCUMENTS[file] ?? "";
			const rangeOf = (source: string) =>
				Effect.gen(function* () {
					const found = (yield* engine.bundleDiagnostics(ROOT))
						.get(file)
						?.find((entry) => entry.code === "shape-section-order");
					const range = found?.range;
					return range === undefined ? undefined : source.slice(range.offset, range.offset + range.length);
				});
			assert.strictEqual(yield* rangeOf(text), "## Trigger");
			const before = (yield* engine.bundleDiagnostics(ROOT))
				.get(file)
				?.find((entry) => entry.code === "shape-section-order");
			// The prose of Steps, which comes before the heading the finding is about, grows by two lines.
			const edited = text.replace(
				"1. Do it.",
				"1. Do it, and say so.\n2. Then check that it held.\n3. Then tell someone.",
			);
			const outcome = yield* at(engine, [opened(`${ROOT}/${file}`, edited)]);
			assert.deepStrictEqual(runs(outcome), [file]);
			assert.strictEqual(yield* rangeOf(edited), "## Trigger");
			const after = (yield* engine.bundleDiagnostics(ROOT))
				.get(file)
				?.find((entry) => entry.code === "shape-section-order");
			assert.isAbove(after?.range?.offset ?? 0, before?.range?.offset ?? Number.POSITIVE_INFINITY);
			assert.isAbove(after?.range?.line ?? 0, before?.range?.line ?? Number.POSITIVE_INFINITY);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit that moves a heading moves the range of its finding, never a stale one", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const file = "runbook-missing.md";
			const text = SHAPE_DOCUMENTS[file] ?? "";
			const moved = `${text.replace("# Runbook missing", "A new paragraph before the title.\n\n# Runbook missing")}`;
			yield* at(engine, [opened(`${ROOT}/${file}`, moved)]);
			const found = (yield* engine.bundleDiagnostics(ROOT))
				.get(file)
				?.filter((entry) => entry.code === "shape-section-missing");
			const range = found?.[0]?.range;
			assert.strictEqual(
				range === undefined ? undefined : moved.slice(range.offset, range.offset + range.length),
				"# Runbook missing",
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit of one type's shape reruns the check for every document of the bundle (S11)", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const types = SHAPE_CONFIG_TYPES();
			const runbook = types.Runbook?.shape;
			if (typeof runbook !== "object") return assert.fail("the fixture's Runbook has a shape table");
			const edited = { ...runbook, extra_sections: "forbid" as const };
			const outcome = yield* engine.dispatch(
				eventOf([givenBundle(inputsAt(ROOT, { config: configOf({ ...types, Runbook: { shape: edited } }) }))], {
					validate: [ROOT],
					tier: "edit",
				}),
			);
			assert.deepStrictEqual(runs(outcome), ALL_FILES);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a config edit that is no shape's, and a config rebuilt from the same declarations, rerun nothing", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const types = SHAPE_CONFIG_TYPES();
			const unrelated = yield* engine.dispatch(
				eventOf([givenBundle(inputsAt(ROOT, { config: { ...configOf(types), bundle: { path: "elsewhere" } } }))], {
					validate: [ROOT],
					tier: "edit",
				}),
			);
			assert.deepStrictEqual(runs(unrelated), []);
			const rebuilt = yield* engine.dispatch(
				eventOf(
					[
						givenBundle(
							inputsAt(ROOT, { config: { ...configOf(structuredClone(types)), bundle: { path: "elsewhere" } } }),
						),
					],
					{
						validate: [ROOT],
						tier: "edit",
					},
				),
			);
			assert.deepStrictEqual(runs(rebuilt), []);
			// A non-shape edit of a type that has a shape moves the type rules and not the shape check.
			const required = yield* engine.dispatch(
				eventOf(
					[
						givenBundle(
							inputsAt(ROOT, {
								config: {
									...configOf({ ...types, Runbook: { ...types.Runbook, required: ["title"] } }),
									bundle: { path: "elsewhere" },
								},
							}),
						),
					],
					{ validate: [ROOT], tier: "edit" },
				),
			);
			assert.deepStrictEqual(runs(required), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a change of a shape code's severity reruns the check for every document", () =>
		Effect.gen(function* () {
			const { engine } = yield* started();
			const outcome = yield* engine.dispatch(
				eventOf(
					[givenBundle(inputsAt(ROOT, { config: configOf(SHAPE_CONFIG_TYPES(), { shape_section_order: "warn" }) }))],
					{
						validate: [ROOT],
						tier: "edit",
					},
				),
			);
			assert.deepStrictEqual(runs(outcome), ALL_FILES);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

/**
 * What the fixture bundle reports, by file, in the order of a file's findings in the report: by range. A finding the check
 * gives no range (a document with no title) is placed on the frontmatter block, as every range-less finding is.
 */
const FRONTMATTER_OF = (type: string): string => `---\ntype: ${type}\ntitle: ${type}\n--- @0:0`;

const found = (code: string, severity: "error" | "warning" | "info", message: string, at: string) => ({
	code,
	severity,
	message,
	at,
});

const SHAPE_EXPECTED = {
	"runbook-missing.md": [
		found("shape-section-missing", "warning", 'Type "Runbook" requires a section "Steps"', "# Runbook missing @5:0"),
	],
	"runbook-order.md": [
		found("shape-section-order", "info", 'Section "Trigger" should come before "Steps"', "## Trigger @11:0"),
	],
	"runbook-content.md": [
		found("shape-section-content", "warning", 'Section "Trigger" is empty', "## Trigger @7:0"),
		found("shape-section-content", "warning", 'Section "Steps" must contain a numbered list', "## Steps @9:0"),
		found(
			"shape-section-content",
			"warning",
			'Section "Observable end state" must contain at least 2 links (it has 1)',
			"## Observable end state @13:0",
		),
	],
	"runbook-empty-steps.md": [
		found(
			"shape-section-content",
			"warning",
			'Section "Steps" is empty and must contain a numbered list',
			"## Steps @11:0",
		),
	],
	"runbook-duplicate.md": [
		found("shape-section-duplicate", "warning", 'Section "Trigger" appears more than once', "## Trigger @11:0"),
	],
	"runbook-draft.md": [
		found("shape-section-missing", "warning", 'Type "Runbook" requires a section "Steps"', "# Runbook draft @6:0"),
	],
	"runbook-no-title.md": [
		found(
			"shape-section-missing",
			"warning",
			'Type "Runbook" requires a section "Observable end state"',
			FRONTMATTER_OF("Runbook"),
		),
	],
	"glossary-notes.md": [
		found("shape-lead-missing", "warning", 'Type "Glossary" requires text under the title', "# Glossary notes @5:0"),
		found("shape-section-unexpected", "info", 'Type "Glossary" does not declare a section "Notes"', "## Notes @7:0"),
	],
	"glossary-no-title.md": [
		found("shape-lead-missing", "warning", 'Type "Glossary" requires text under the title', FRONTMATTER_OF("Glossary")),
	],
};
