import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import type { Diagnostic } from "@okfit/core";
import { Bundle, CoreChecks, LINT_CODE_ORDER, LintCode, OkfitConfig, isLintCode, loadTimeLint } from "@okfit/core";
import { Provenance } from "@okfit/profiles";
import { Effect, Layer, Path } from "effect";
import { BUILTIN_CHECKS, PRODUCER_ORDER, loadTimeCount, placeByProducer, rankOf } from "../../src/checks/registry.js";
import {
	BUNDLE_TREE,
	INTERLEAVED_TREE,
	PUBLICATIONS_TREE,
	REFERENCES_TREE,
	STATE_TREE,
} from "../fixtures/engine/codes.js";
import { finding } from "../utils/checks.js";

describe("the registry", () => {
	it("registers core's per-document checks in lint code order, then provenance's two checks; every code they list is a lint code the producer order places", () => {
		assert.deepStrictEqual(BUILTIN_CHECKS, [
			CoreChecks.unknownType,
			CoreChecks.requiredKeyMissing,
			CoreChecks.fieldValueUnknown,
			CoreChecks.requireVerifiedUnmet,
			CoreChecks.verifiedBeforeChange,
			CoreChecks.statusMissing,
			CoreChecks.nonConceptUnlisted,
			CoreChecks.generatedMissing,
			CoreChecks.computationMissing,
			CoreChecks.generatedAtFuture,
			CoreChecks.actorPrefixUnknown,
			CoreChecks.verifiedActorUnknown,
			CoreChecks.footnoteSourceUnknown,
			CoreChecks.footnoteUndefined,
			CoreChecks.brokenLinks,
			CoreChecks.supersededByOrphan,
			CoreChecks.supersededByUnresolved,
			CoreChecks.stale,
			Provenance.bodyCheck,
			Provenance.gitCheck,
		]);
		for (const check of BUILTIN_CHECKS) {
			for (const code of check.codes) assert.isBelow(rankOf(code), PRODUCER_ORDER.length, code);
		}
		// The registered checks follow the producer order of their codes.
		const ranks = BUILTIN_CHECKS.flatMap((check) => check.codes.map(rankOf));
		assert.deepStrictEqual(
			ranks,
			[...ranks].sort((a, b) => a - b),
		);
	});

	it("the producer order lists each code once, and every one is a lint code", () => {
		assert.strictEqual(new Set(PRODUCER_ORDER).size, PRODUCER_ORDER.length);
		for (const code of PRODUCER_ORDER) assert.isTrue(isLintCode(code), code);
		// The rules run in this order and the provenance lint follows them.
		assert.strictEqual(PRODUCER_ORDER[0], "config-unknown-key");
		assert.strictEqual(PRODUCER_ORDER.at(-1), "generated-at-drift");
		assert.isBelow(rankOf("footnote-undefined"), rankOf("broken-links"));
		assert.isBelow(rankOf("broken-links"), rankOf("superseded-by-orphan"));
	});

	it("the producer order is core's lint code order, then generated-at-drift", () => {
		assert.deepStrictEqual(PRODUCER_ORDER, [...LINT_CODE_ORDER, "generated-at-drift"]);
		// Control: the order names real codes, and a code of no check is still placed.
		assert.isTrue(LINT_CODE_ORDER.every((code) => LintCode.literals.includes(code)));
		assert.strictEqual(rankOf("stale"), LINT_CODE_ORDER.length - 1);
	});

	describe("loadTimeCount", () => {
		// The bundle of each parity project (`okf/` of the fixture tree), loaded from memory.
		const trees = { BUNDLE_TREE, STATE_TREE, PUBLICATIONS_TREE, REFERENCES_TREE, INTERLEAVED_TREE };
		const loaded = (tree: Readonly<Record<string, string>>) => {
			const seed = Object.fromEntries(
				Object.entries(tree)
					.filter(([path]) => path.startsWith("okf/"))
					.map(([path, text]) => [`/repo/${path}`, text]),
			);
			return Bundle.load({ root: "/repo/okf" }).pipe(
				Effect.provide(Layer.mergeAll(MemoryFileSystem.layerWith(seed), Path.layer)),
			);
		};
		const configs = [
			OkfitConfig.DEFAULTS,
			{ ...OkfitConfig.DEFAULTS, lint: { frontmatter_missing: "off", legacy_timestamp: "error" } } as OkfitConfig,
		];

		it.effect(
			"equals the length of loadTimeLint, and of the load-coded entries not turned off, on every parity project",
			() =>
				Effect.gen(function* () {
					let total = 0;
					for (const [name, project] of Object.entries(trees)) {
						const bundle = yield* loaded(project.committed);
						for (const config of configs) {
							const severity = (code: LintCode) => OkfitConfig.severityFor(config, code);
							const count = loadTimeCount(bundle, config);
							assert.strictEqual(count, loadTimeLint(bundle, severity).length, name);
							assert.strictEqual(
								count,
								bundle.diagnostics.filter((entry) => isLintCode(entry.code) && severity(entry.code) !== "off").length,
								name,
							);
							total += count;
						}
					}
					// Non-vacuity: the fixtures do carry load-time findings, and turning codes off does drop some.
					assert.isAbove(total, 0);
					const bundle = yield* loaded(BUNDLE_TREE.committed);
					assert.isBelow(loadTimeCount(bundle, configs[1] as OkfitConfig), loadTimeCount(bundle, OkfitConfig.DEFAULTS));
				}),
		);
	});

	describe("placeByProducer", () => {
		const at = (code: Diagnostic["code"]) => finding("x.md", code, code);
		const codes = (list: ReadonlyArray<Diagnostic>) => list.map(({ code }) => code);

		it("puts a check's findings after the last coarse finding that ranks no later, among unlisted ones too", () => {
			const coarse = [
				at("frontmatter-missing"),
				at("unknown-type"),
				at("footnote-undefined"),
				at("superseded-by-orphan"),
				at("resource-ignored"),
			];
			const placed = placeByProducer(coarse, [at("broken-links"), at("broken-links")]);
			assert.deepStrictEqual(codes(placed), [
				"frontmatter-missing",
				"unknown-type",
				"footnote-undefined",
				"broken-links",
				"broken-links",
				"superseded-by-orphan",
				"resource-ignored",
			]);
		});

		it("puts them first when nothing ranks before them, and returns the lint itself when there is nothing to place", () => {
			const coarse = [at("missing-index"), at("stale")];
			assert.deepStrictEqual(codes(placeByProducer(coarse, [at("broken-links")])), [
				"broken-links",
				"missing-index",
				"stale",
			]);
			assert.strictEqual(placeByProducer(coarse, []), coarse);
		});

		it("places them after the leading load-time findings, whatever else the lint holds", () => {
			const coarse = [
				at("value-malformed"),
				at("frontmatter-missing"),
				at("superseded-by-orphan"),
				at("verified-drift"),
			];
			// Nothing listed comes before them: they still follow the two findings the load gave.
			assert.deepStrictEqual(codes(placeByProducer(coarse, [at("broken-links")], 2)), [
				"value-malformed",
				"frontmatter-missing",
				"broken-links",
				"superseded-by-orphan",
				"verified-drift",
			]);
			// A lint of load-time findings and later producers only: they go before the later producers.
			const later = [at("value-malformed"), at("verified-drift")];
			assert.deepStrictEqual(codes(placeByProducer(later, [at("broken-links")], 1)), [
				"value-malformed",
				"broken-links",
				"verified-drift",
			]);
			// A lint that is all load-time findings.
			const only = [at("value-malformed")];
			assert.deepStrictEqual(codes(placeByProducer(only, [at("broken-links")], 1)), [
				"value-malformed",
				"broken-links",
			]);
		});

		it("keeps the findings of one slot in the order given, and lets a code that is not listed go last", () => {
			const coarse = [at("unknown-type"), at("stale")];
			const placed = placeByProducer(coarse, [at("verified-drift"), at("actor-email"), at("footnote-undefined")]);
			assert.deepStrictEqual(codes(placed), [
				"unknown-type",
				"actor-email",
				"footnote-undefined",
				"stale",
				"verified-drift",
			]);
		});
	});
});
