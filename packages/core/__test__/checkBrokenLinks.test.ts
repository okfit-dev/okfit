import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { LoadedBundle } from "../src/Bundle.js";
import { Bundle } from "../src/Bundle.js";
import { CoreChecks } from "../src/CoreChecks.js";
import { Diagnostic } from "../src/Diagnostic.js";
import { Graph } from "../src/Graph.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { CHECK_NOW, brokenLinksOverConcepts } from "./utils/checkRun.js";
import { MOUNT, OKF_BUNDLES, badBundleAtRootPlatform, okfBundleAtRootPlatform } from "./utils/fixtures.js";
import {
	BROKEN_ROOT,
	BrokenPlatform,
	DOTTED_ROOT,
	DottedPlatform,
	ESCAPE_ROOT,
	EscapePlatform,
	REPEAT_ROOT,
	RepeatPlatform,
} from "./utils/graphSeeds.js";
import { lintOf } from "./utils/lintChecks.js";
import { platformFor } from "./utils/lintFixtures.js";

const config = OkfitConfig.DEFAULTS;
const ruleSeverity = OkfitConfig.severityFor(config, "broken-links");

const order = (diagnostics: ReadonlyArray<Diagnostic>): ReadonlyArray<Diagnostic> =>
	[...diagnostics].sort(
		(a, b) =>
			a.file.localeCompare(b.file) ||
			(a.range?.offset ?? -1) - (b.range?.offset ?? -1) ||
			a.message.localeCompare(b.message),
	);

const rule = (bundle: LoadedBundle) => order(lintOf(bundle, config).filter((entry) => entry.code === "broken-links"));

const check = (bundle: LoadedBundle) =>
	brokenLinksOverConcepts(bundle).pipe(
		Effect.map((found) =>
			order(
				found.map((entry) => {
					assert.strictEqual(entry.severity, "error");
					return Diagnostic.make({ ...entry, severity: ruleSeverity === "off" ? "error" : ruleSeverity });
				}),
			),
		),
	);

const lintPlatform = platformFor("lint/bundle", "/repo/bundle");
const anchorsPlatform = platformFor("lint/anchors-bundle", "/repo/anchors-bundle");

const sameAsRule = (bundle: LoadedBundle, minimum: number) =>
	Effect.gen(function* () {
		const expected = rule(bundle);
		assert.isAtLeast(expected.length, minimum);
		assert.deepStrictEqual(yield* check(bundle), expected);
	});

describe("the broken-links check", () => {
	it.effect("per-document findings equal the broken-links rule (anchors)", () =>
		Effect.gen(function* () {
			yield* sameAsRule(yield* Bundle.load({ root: "/repo/anchors-bundle" }), 3);
		}).pipe(Effect.provide(anchorsPlatform)),
	);

	it.effect("per-document findings equal the broken-links rule (lint bundle)", () =>
		Effect.gen(function* () {
			yield* sameAsRule(yield* Bundle.load({ root: "/repo/bundle" }), 0);
		}).pipe(Effect.provide(lintPlatform)),
	);

	it.effect("per-document findings equal the broken-links rule (broken)", () =>
		Effect.gen(function* () {
			yield* sameAsRule(yield* Bundle.load({ root: BROKEN_ROOT }), 4);
		}).pipe(Effect.provide(BrokenPlatform)),
	);

	it.effect("per-document findings equal the broken-links rule (escape)", () =>
		Effect.gen(function* () {
			yield* sameAsRule(yield* Bundle.load({ root: ESCAPE_ROOT }), 1);
		}).pipe(Effect.provide(EscapePlatform)),
	);

	it.effect("per-document findings equal the broken-links rule (repeat)", () =>
		Effect.gen(function* () {
			yield* sameAsRule(yield* Bundle.load({ root: REPEAT_ROOT }), 0);
		}).pipe(Effect.provide(RepeatPlatform)),
	);

	it.effect("a dotted bare link that names a concept is not dangling, as in the graph", () =>
		Effect.gen(function* () {
			const bundle = yield* Bundle.load({ root: DOTTED_ROOT });
			yield* sameAsRule(bundle, 0);
			assert.deepStrictEqual(yield* brokenLinksOverConcepts(bundle), []);
		}).pipe(Effect.provide(DottedPlatform)),
	);

	it.effect("per-document findings equal the broken-links rule (bad/broken-link)", () =>
		Effect.gen(function* () {
			yield* sameAsRule(yield* Bundle.load({ root: MOUNT }), 1);
		}).pipe(Effect.provide(badBundleAtRootPlatform("broken-link"))),
	);

	for (const name of OKF_BUNDLES) {
		it.effect(`per-document findings equal the broken-links rule (${name})`, () =>
			Effect.gen(function* () {
				yield* sameAsRule(yield* Bundle.load({ root: MOUNT }), 0);
			}).pipe(Effect.provide(okfBundleAtRootPlatform(name))),
		);
	}

	it.effect("a file that is not a concept yields nothing", () =>
		Effect.gen(function* () {
			const bundle = yield* Bundle.load({ root: BROKEN_ROOT });
			const parsed = Bundle.parseFile("notes/nofm.md", "# No frontmatter\n\n[gone](gone.md)\n");
			assert.isUndefined(parsed.concept);
			const found = yield* CoreChecks.brokenLinks.run({
				root: bundle.root,
				file: "notes/nofm.md",
				values: { document: parsed, targets: Graph.linkTargets(bundle) },
				now: CHECK_NOW,
			});
			assert.deepStrictEqual(found, []);
		}).pipe(Effect.provide(BrokenPlatform)),
	);

	it("is the document-scope, memoized core.lint check over the document and the link targets", () => {
		const { brokenLinks } = CoreChecks;
		assert.deepStrictEqual(
			[brokenLinks.id, brokenLinks.codes, brokenLinks.source, brokenLinks.scope, brokenLinks.status, brokenLinks.kind],
			["broken-links", ["broken-links"], "core.lint", "document", "implemented", "memoized"],
		);
		assert.deepStrictEqual(Object.keys(brokenLinks.reads), ["document", "targets"]);
	});
});
