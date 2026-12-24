import { assert, describe, it } from "@effect/vitest";
import type { Diagnostic } from "@okfit/core";
import { Effect, Option } from "effect";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { PARITY_SET_FILES, PARITY_SET_LOCAL_FILE } from "../fixtures/engine/set.js";
import { SINGLE_TREE } from "../fixtures/engine/single.js";
import { ROOT, moduleConcept } from "../utils/bundle.js";
import {
	NO_GIT_CHECKS,
	committing,
	directDiagnostics,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	validatedOf,
} from "../utils/engine.js";
import { realGitPlatform } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { engineReport, referenceReport, seedRepo } from "../utils/parity.js";

// `broken-links` as a registered check: the engine's report equals `runSet`'s over the parity fixtures, and over a bundle
// with every kind of finding the rule gives (a dangling link, an anchor that is gone, a self-anchor, a path field), the
// engine's report holds the rule's findings, finding for finding and in the same order (written out from what the rule gave).

const REPORT_NOW = "2026-10-01T00:00:00Z";
const FIXTURE_TIMEOUT = 60_000;

const withLinks = (title: string, frontmatter: string, body: string) =>
	`---\ntype: Module\ntitle: ${title}\n${frontmatter}---\n\n# ${title}\n\n${body}\n`;

/** Three concepts whose links break every way `broken-links` knows, in more than one document. */
const SEED = {
	[`${ROOT}/a.md`]: withLinks(
		"A",
		"",
		"[gone](gone.md) [no heading](b.md#nope) [self](#nowhere) [fine](b.md#intro) [gone again](other.md)",
	),
	[`${ROOT}/b.md`]: moduleConcept("B", "## Intro\n\n[self fine](#intro) [A](a.md#top)"),
	[`${ROOT}/c.md`]: withLinks(
		"C",
		"status: deprecated\nsuperseded_by: b.md#nope\n",
		"[x](missing.md) [y](a.md#zzz) [self](#c-nowhere)",
	),
};

/** One document with a finding of every kind, a plain file the load reports, and a later rule's finding. */
const ONE_DOCUMENT = {
	[`${ROOT}/a.md`]: withLinks(
		"A",
		"superseded_by: b.md\n",
		"[gone](gone.md) [no heading](b.md#nope) [self](#nowhere) [fine](b.md#intro)",
	),
	[`${ROOT}/b.md`]: moduleConcept("B", "## Intro\n\nText."),
	[`${ROOT}/plain.md`]: "# Plain\n",
};

/** What the rule gave over `SEED`, per file in the order it gave it: `code|severity|offset|message`. */
const EXPECTED_BY_FILE: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
	[
		"a.md",
		[
			'broken-links|warning|36|Link target "gone.md" does not exist in the bundle',
			'broken-links|warning|112|Link target "other.md" does not exist in the bundle',
			'broken-links|warning|52|Link target "b.md#nope" exists but has no heading "#nope"; its headings: #b, #intro',
			'broken-links|warning|76|Link target "#nowhere" exists but has no heading "#nowhere"; its headings: #a',
		],
	],
	["b.md", ['broken-links|warning|66|Link target "a.md#top" exists but has no heading "#top"; its headings: #a']],
	[
		"c.md",
		[
			'broken-links|warning|80|Link target "missing.md" does not exist in the bundle',
			'broken-links|warning|60|superseded_by "b.md#nope" exists but has no heading "#nope"; its headings: #b, #intro',
			'broken-links|warning|96|Link target "a.md#zzz" exists but has no heading "#zzz"; its headings: #a',
			'broken-links|warning|110|Link target "#c-nowhere" exists but has no heading "#c-nowhere"; its headings: #c',
		],
	],
]);

/** What the rule gave over `ONE_DOCUMENT`, the whole raw list: `file|code|severity|offset|message`. */
const EXPECTED_ONE_DOCUMENT: ReadonlyArray<string> = [
	"plain.md|frontmatter-missing|warning|-|no frontmatter, so this file is not a concept and is skipped",
	'a.md|broken-links|warning|56|Link target "gone.md" does not exist in the bundle',
	'a.md|broken-links|warning|72|Link target "b.md#nope" exists but has no heading "#nope"; its headings: #b, #intro',
	'a.md|broken-links|warning|96|Link target "#nowhere" exists but has no heading "#nowhere"; its headings: #a',
	"a.md|superseded-by-orphan|warning|41|superseded_by is set but status is not deprecated; it has a meaning only with status: deprecated",
];

/** The diagnostics grouped by file, each file's list in the order it was given. */
const byFile = (lint: ReadonlyArray<Diagnostic>) => {
	const grouped = new Map<string, Array<string>>();
	for (const { file, code, severity, message, range } of lint) {
		grouped.set(file, [...(grouped.get(file) ?? []), `${code}|${severity}|${range?.offset ?? "-"}|${message}`]);
	}
	return grouped;
};

describe("broken-links as a check", () => {
	it.effect(
		"the engine report with broken-links as a check equals runSet's: a single bundle",
		() =>
			withDir("okfit-checks-single-", (dir) =>
				Effect.gen(function* () {
					yield* seedRepo(dir, SINGLE_TREE);
					const engine = yield* engineReport(dir, { now: REPORT_NOW });
					const reference = yield* referenceReport(dir, { now: REPORT_NOW });
					assert.deepStrictEqual(engine, reference);
					// Non-vacuity: the finding the check gives is in the report.
					assert.include(JSON.stringify(engine), "broken-links");
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);

	it.effect(
		"the engine report with broken-links as a check equals runSet's: a set with mounted bundles",
		() =>
			withDir("okfit-checks-set-", (dir) =>
				Effect.gen(function* () {
					yield* seedRepo(dir, { ...PARITY_SET_FILES, ...PARITY_SET_LOCAL_FILE });
					const engine = yield* engineReport(dir, { now: REPORT_NOW });
					const reference = yield* referenceReport(dir, { now: REPORT_NOW });
					assert.deepStrictEqual(engine, reference);
					assert.include(JSON.stringify(engine), "broken-links");
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);

	it.effect("every kind of finding is the rule's, rendered and unrendered, over several documents", () =>
		Effect.gen(function* () {
			const inputs = inputsAt();
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [givenBundle(inputs)]);
			const outcome = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "edit" }));
			const served = Option.getOrThrow(yield* engine.result(ROOT)).report.lint;
			// Non-vacuity: the rule finds something in each document and of each kind.
			const rule = served.filter(({ code }) => code === "broken-links");
			assert.deepStrictEqual([...new Set(rule.map(({ file }) => file))].sort(), ["a.md", "b.md", "c.md"]);
			assert.isTrue(rule.some(({ message }) => message.includes("does not exist in the bundle")));
			assert.isTrue(rule.some(({ message }) => message.includes("has no heading")));
			assert.isTrue(rule.some(({ message }) => message.startsWith('Link target "#nowhere"')));
			assert.isTrue(rule.some(({ message }) => message.includes("superseded_by")));
			// The rendered report is the same as a one-batch `run`'s.
			assert.deepStrictEqual(validatedOf(outcome.bundles.get(ROOT)).current, yield* directDiagnostics(inputs, "edit"));
			// The report's own list holds the findings the rule gave, each document's in the rule's order, written out from what
			// the rule gave before the check replaced it (the stored parity reports pin the same findings, in a whole report).
			assert.deepStrictEqual(byFile(served), EXPECTED_BY_FILE);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect(
		"the raw lint of a bundle is the rule's in full where its order can be reproduced: findings of one document",
		() =>
			Effect.gen(function* () {
				const inputs = inputsAt();
				const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
				yield* committing(engine, [givenBundle(inputs)]);
				yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "edit" }));
				const served = Option.getOrThrow(yield* engine.result(ROOT)).report.lint;
				const codes = served.map(({ code }) => code);
				// Non-vacuity: a load-time finding leads, the rule's findings of the three kinds follow, a later rule closes.
				assert.strictEqual(codes[0], "frontmatter-missing");
				assert.strictEqual(codes.filter((code) => code === "broken-links").length, 3);
				assert.strictEqual(codes.at(-1), "superseded-by-orphan");
				assert.deepStrictEqual(
					served.map(
						({ file, code, severity, range, message }) =>
							`${file}|${code}|${severity}|${range?.offset ?? "-"}|${message}`,
					),
					EXPECTED_ONE_DOCUMENT,
				);
			}).pipe(Effect.provide(enginePlatform(ONE_DOCUMENT))),
	);
});
