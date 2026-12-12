import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import type { AnyCheck, Diagnostic } from "@okfit/core";
import { Bundle, CoreChecks, LINT_CODE_ORDER, LintCode, OkfitConfig, isLintCode, loadTimeLint } from "@okfit/core";
import { Provenance, Trust } from "@okfit/profiles";
import { Effect, Layer, Path } from "effect";
import { ENGINE_CHECKS, EngineChecks } from "../../src/checks/engineChecks.js";
import { BUILTIN_CHECKS, PRODUCER_ORDER, placeByProducer, rankOf } from "../../src/checks/registry.js";
import {
	BUNDLE_TREE,
	INTERLEAVED_TREE,
	PUBLICATIONS_TREE,
	REFERENCES_TREE,
	STATE_TREE,
} from "../fixtures/engine/codes.js";
import { finding } from "../utils/checks.js";

describe("the registry", () => {
	it("registers the load-time checks, then core's checks in lint code order, then provenance's two checks, then `verified-drift`, then the engine's four; every code of the first ones is a lint code the producer order places", () => {
		assert.deepStrictEqual(BUILTIN_CHECKS, [
			CoreChecks.loadWalk,
			CoreChecks.loadDocument,
			CoreChecks.configUnknownKey,
			CoreChecks.configOkfVersionStale,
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
			CoreChecks.actorEmailConfig,
			CoreChecks.actorEmailDocument,
			CoreChecks.verifiedActorUnknown,
			CoreChecks.footnoteSourceUnknown,
			CoreChecks.footnoteUndefined,
			CoreChecks.brokenLinks,
			CoreChecks.supersededByOrphan,
			CoreChecks.supersededByUnresolved,
			CoreChecks.missingIndex,
			CoreChecks.stale,
			Provenance.bodyCheck,
			Provenance.gitCheck,
			Trust.check,
			EngineChecks.resources,
			EngineChecks.untracked,
			EngineChecks.surfaces,
			EngineChecks.references,
		]);
		// The engine's four and `verified-drift` are listed by no producer order: their codes share the last rank, so a check's
		// findings keep the order it gave them in and the checks follow in registration order, as the coarse step ran the lints.
		const engineOwn = new Set<AnyCheck>([Trust.check, ...ENGINE_CHECKS]);
		for (const check of BUILTIN_CHECKS) {
			for (const code of check.codes) {
				if (engineOwn.has(check)) assert.strictEqual(rankOf(code), PRODUCER_ORDER.length, code);
				else assert.isBelow(rankOf(code), PRODUCER_ORDER.length, code);
			}
		}
		// Every code a core rule reports is a code of a registered check, so the coarse step holds none of them.
		const registered = new Set(BUILTIN_CHECKS.flatMap((check) => check.codes));
		for (const code of LINT_CODE_ORDER) assert.isTrue(registered.has(code), code);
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

	describe("the load-time group", () => {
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
		const loadCodes = new Set<string>([...CoreChecks.loadWalk.codes, ...CoreChecks.loadDocument.codes]);

		it("ranks every load-time code ahead of every producer, all alike, so a file's load findings keep the load's order", () => {
			for (const code of loadCodes) assert.isBelow(rankOf(code), 0, code);
			assert.strictEqual(new Set([...loadCodes].map(rankOf)).size, 1);
			assert.isBelow(rankOf("walk-unreadable"), rankOf(PRODUCER_ORDER[0] as string));
			// A code of no producer still goes last.
			assert.strictEqual(rankOf("reference-missing"), PRODUCER_ORDER.length);
		});

		it.effect(
			"every lint-coded load diagnostic of every parity project is a code of a load-time check, and the coarse step can leave them all out",
			() =>
				Effect.gen(function* () {
					let total = 0;
					const registered = new Set(BUILTIN_CHECKS.flatMap((check) => check.codes));
					for (const [name, project] of Object.entries(trees)) {
						const bundle = yield* loaded(project.committed);
						const everything = loadTimeLint(bundle, (code: LintCode) =>
							OkfitConfig.severityFor(OkfitConfig.DEFAULTS, code),
						);
						for (const entry of everything) assert.isTrue(loadCodes.has(entry.code), `${name} ${entry.code}`);
						// The group the coarse step would give with every registered code left out is empty.
						const skip = new Set([...registered].filter((code): code is LintCode => isLintCode(code)));
						assert.deepStrictEqual(
							loadTimeLint(bundle, () => "warning", skip),
							[],
							name,
						);
						total += everything.length;
					}
					// Non-vacuity: the fixtures do carry load-time findings.
					assert.isAbove(total, 0);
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

		it("places them after the load-time findings a lint still holds (a registry without the load-time checks), whatever else it holds", () => {
			const coarse = [
				at("value-malformed"),
				at("frontmatter-missing"),
				at("superseded-by-orphan"),
				at("verified-drift"),
			];
			// Nothing listed comes before them: they still follow the two findings the load gave.
			assert.deepStrictEqual(codes(placeByProducer(coarse, [at("broken-links")])), [
				"value-malformed",
				"frontmatter-missing",
				"broken-links",
				"superseded-by-orphan",
				"verified-drift",
			]);
			// A lint of load-time findings and later producers only: they go before the later producers.
			const later = [at("value-malformed"), at("verified-drift")];
			assert.deepStrictEqual(codes(placeByProducer(later, [at("broken-links")])), [
				"value-malformed",
				"broken-links",
				"verified-drift",
			]);
			// A lint that is all load-time findings.
			const only = [at("value-malformed")];
			assert.deepStrictEqual(codes(placeByProducer(only, [at("broken-links")])), ["value-malformed", "broken-links"]);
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
