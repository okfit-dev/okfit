import { assert, describe, it } from "@effect/vitest";
import type { Diagnostic } from "@okfit/core";
import { DateTime, Effect, Option } from "effect";
import { make as makePinned } from "../../src/engine/Engine.js";
import { PARITY_SET_FILES, PARITY_SET_LOCAL_FILE } from "../fixtures/engine/set.js";
import { SINGLE_TREE } from "../fixtures/engine/single.js";
import { ROOT, moduleConcept } from "../utils/bundle.js";
import {
	NOW,
	NO_GIT_CHECKS,
	coarseOf,
	committing,
	directDiagnostics,
	enginePlatform,
	eventOf,
	inputsAt,
	pinned,
	validatedOf,
} from "../utils/engine.js";
import { realGitPlatform } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { engineReport, referenceReport, seedRepo } from "../utils/parity.js";

// `broken-links` as a registered check: the engine's report equals `runSet`'s over the parity fixtures, and over a bundle
// with every kind of finding the rule gives (a dangling link, an anchor that is gone, a self-anchor, a path field), the
// engine's report equals what `run` gives with the rule in the coarse step, finding for finding and in the same order.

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

const NO_GIT = { projectRoot: "/repo", profile: Option.none() } as const;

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
			const engine = yield* makePinned({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [pinned(inputs)]);
			const outcome = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "edit" }));
			const direct = yield* coarseOf({
				...NO_GIT,
				root: ROOT,
				config: inputs.config,
				now: NOW,
				skipProvenance: true,
				skipUntracked: true,
			});
			// Non-vacuity: the rule finds something in each document and of each kind.
			const rule = direct.report.lint.filter(({ code }) => code === "broken-links");
			assert.deepStrictEqual([...new Set(rule.map(({ file }) => file))].sort(), ["a.md", "b.md", "c.md"]);
			assert.isTrue(rule.some(({ message }) => message.includes("does not exist in the bundle")));
			assert.isTrue(rule.some(({ message }) => message.includes("has no heading")));
			assert.isTrue(rule.some(({ message }) => message.startsWith('Link target "#nowhere"')));
			assert.isTrue(rule.some(({ message }) => message.includes("superseded_by")));
			// The rendered report is the same.
			assert.deepStrictEqual(validatedOf(outcome.bundles.get(ROOT)).current, yield* directDiagnostics(inputs, "edit"));
			// The report's own list holds the same findings, each document's in the rule's order. That is the most that holds
			// over several documents: the rule gave every document's dangling findings, then every document's anchors, and a
			// check gives one document's three kinds together. `render/sort.ts` sorts by file first, so the rendered report
			// above is the same; the whole raw list is compared below, over one document.
			const served = Option.getOrThrow(yield* engine.result(ROOT)).report.lint;
			assert.deepStrictEqual(byFile(served), byFile(direct.report.lint));
			assert.strictEqual(served.length, direct.report.lint.length);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect(
		"the raw lint of a bundle is the rule's in full where its order can be reproduced: findings of one document",
		() =>
			Effect.gen(function* () {
				const inputs = inputsAt();
				const engine = yield* makePinned({ disabledChecks: NO_GIT_CHECKS });
				yield* committing(engine, [pinned(inputs)]);
				yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "edit" }));
				const direct = yield* coarseOf({
					...NO_GIT,
					root: ROOT,
					config: inputs.config,
					now: NOW,
					skipProvenance: true,
					skipUntracked: true,
				});
				const served = Option.getOrThrow(yield* engine.result(ROOT)).report.lint;
				const codes = direct.report.lint.map(({ code }) => code);
				// Non-vacuity: a load-time finding leads, the rule's findings of the three kinds follow, a later rule closes.
				assert.strictEqual(codes[0], "frontmatter-missing");
				assert.strictEqual(codes.filter((code) => code === "broken-links").length, 3);
				assert.strictEqual(codes.at(-1), "superseded-by-orphan");
				assert.deepStrictEqual(served, direct.report.lint);
			}).pipe(Effect.provide(enginePlatform(ONE_DOCUMENT))),
	);

	it.effect("a run leaves out the codes the engine runs as checks", () =>
		Effect.gen(function* () {
			const inputs = inputsAt();
			const base = {
				...NO_GIT,
				root: ROOT,
				config: inputs.config,
				now: DateTime.makeUnsafe("2026-10-01T00:00:00Z"),
				skipProvenance: true,
				skipUntracked: true,
			};
			const whole = yield* coarseOf(base);
			const moved = yield* coarseOf({ ...base, moved: new Set(["broken-links"]) });
			assert.isAbove(whole.report.lint.filter(({ code }) => code === "broken-links").length, 0);
			assert.deepStrictEqual(
				moved.report.lint.filter(({ code }) => code === "broken-links"),
				[],
			);
			// Everything else is untouched.
			assert.deepStrictEqual(
				moved.report.lint,
				whole.report.lint.filter(({ code }) => code !== "broken-links"),
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
