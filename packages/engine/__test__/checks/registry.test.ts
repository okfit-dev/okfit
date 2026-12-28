import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import type { AnyCheck, CheckStatus } from "@okfit/core";
import {
	Bundle,
	CORE_CODE_NAMESPACES,
	CoreChecks,
	LINT_CODE_ORDER,
	LintCode,
	OkfitConfig,
	coreNamespaceOf,
	isLintCode,
	loadTimeLint,
} from "@okfit/core";
import { Provenance, Trust } from "@okfit/profiles";
import { Effect, Layer, Path } from "effect";
import { ENGINE_CHECKS, EngineChecks } from "../../src/checks/engineChecks.js";
import { BUILTIN_CHECKS, PRODUCER_ORDER, rankOf, withoutDisabled } from "../../src/checks/registry.js";
import {
	BUNDLE_TREE,
	INTERLEAVED_TREE,
	PUBLICATIONS_TREE,
	REFERENCES_TREE,
	STATE_TREE,
} from "../fixtures/engine/codes.js";
import { probe } from "../utils/checks.js";

describe("the registry", () => {
	it("registers the load-time checks, then core's checks in lint code order, then provenance's two checks, then `verified-drift`, then the engine's six, then `markdown`; every code of the first ones is a lint code the producer order places", () => {
		assert.deepStrictEqual(BUILTIN_CHECKS, [
			CoreChecks.loadWalk,
			CoreChecks.loadDocument,
			CoreChecks.configUnknownKey,
			CoreChecks.configOkfVersionStale,
			CoreChecks.overrideUnmatched,
			CoreChecks.scaffoldInvalid,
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
			CoreChecks.pathHiddenCharacter,
			CoreChecks.stale,
			CoreChecks.shape,
			CoreChecks.shapeWords,
			CoreChecks.styleAvoid,
			CoreChecks.styleSentenceLength,
			CoreChecks.hardWrappedParagraph,
			CoreChecks.citedConceptMissing,
			CoreChecks.suppressions,
			Provenance.bodyCheck,
			Provenance.gitCheck,
			Trust.check,
			EngineChecks.resources,
			EngineChecks.untracked,
			EngineChecks.surfaces,
			EngineChecks.references,
			EngineChecks.citedCode,
			EngineChecks.secrets,
			CoreChecks.markdown,
		]);
		// The engine's five, `verified-drift` and `markdown` are listed by no producer order: they follow it, each at the place of its own
		// check, so a check's findings keep the order it gave them in and the checks follow in registration order.
		const engineOwn = new Set<AnyCheck>([Trust.check, ...ENGINE_CHECKS, CoreChecks.markdown]);
		for (const check of BUILTIN_CHECKS) {
			for (const code of check.codes) {
				if (engineOwn.has(check)) assert.isAtLeast(rankOf(code, check.id), PRODUCER_ORDER.length, code);
				else assert.isBelow(rankOf(code, check.id), PRODUCER_ORDER.length, code);
			}
		}
		// Every code a core rule reports is a code of a registered check.
		const registered = new Set(BUILTIN_CHECKS.flatMap((check) => check.codes));
		for (const code of LINT_CODE_ORDER) assert.isTrue(registered.has(code), code);
		// The registered checks follow the producer order of their codes.
		const ranks = BUILTIN_CHECKS.flatMap((check) => check.codes.map((code) => rankOf(code, check.id)));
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
		assert.strictEqual(rankOf("stale"), LINT_CODE_ORDER.indexOf("stale"));
		// `override-unmatched` sits with the config's other two and moves no older code past another.
		assert.strictEqual(rankOf("override-unmatched"), rankOf("config-okf-version-stale") + 1);
		assert.strictEqual(rankOf("scaffold-invalid"), rankOf("override-unmatched") + 1);
		// The shape codes follow every older one.
		assert.strictEqual(rankOf("shape-section-missing"), rankOf("stale") + 1);
		// What is said about the comments follows what they were judged by.
		assert.deepStrictEqual(LINT_CODE_ORDER.slice(-7), [
			"shape-section-words",
			"style-avoid",
			"style-sentence-length",
			"hard-wrapped-paragraph",
			"cited-concept-missing",
			"suppression-unused",
			"suppression-invalid",
		]);
	});

	it("places a core-owned family after every other finding, in the families' own order, so a new one moves nothing", () => {
		const last = rankOf("resource-outside-project", "no-such-check");
		// The rank of a code no list names is what it was before there were families.
		assert.strictEqual(last, rankOf("recipes/missing-photo", "recipes/photos"));
		assert.deepStrictEqual(
			CORE_CODE_NAMESPACES.map(({ name }) => rankOf(`${name}/any-rule`)),
			CORE_CODE_NAMESPACES.map((_, at) => last + 1 + at),
		);
		assert.strictEqual(rankOf("markdown/line-length", "any"), rankOf("markdown/no-inline-html"));
		// Control: a malformed code is of no family.
		assert.strictEqual(rankOf("markdown/MD013"), last);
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
			assert.strictEqual(new Set([...loadCodes].map((code) => rankOf(code))).size, 1);
			assert.isBelow(rankOf("walk-unreadable"), rankOf(PRODUCER_ORDER[0] as string));
			// A code of no producer still goes last, after the trailing checks.
			assert.isAbove(rankOf("reference-missing"), rankOf("reference-missing", "references"));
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
						// Every code the load gave is one a registered check declares, so no finding is left to the load alone.
						assert.deepStrictEqual(
							loadTimeLint(bundle, () => "warning").filter((entry) => !registered.has(entry.code)),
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

	describe("the trailing checks", () => {
		it("rank the lints that follow core's in the order the report gave them: trust, resources, untracked, surfaces, references, cited-code, secrets", () => {
			const ranked = [
				rankOf("generated-at-drift", "generated-at-drift-git"),
				rankOf("verified-drift", "verified-drift"),
				rankOf("source-resource-missing", "resources"),
				rankOf("resource-ignored", "untracked"),
				rankOf("surface-unmatched", "surfaces"),
				rankOf("reference-missing", "references"),
				rankOf("resource-changed", "cited-code"),
				rankOf("secret-detected", "secrets"),
				rankOf("markdown/no-bare-urls", "markdown"),
			];
			assert.deepStrictEqual(
				ranked,
				[...ranked].sort((a, b) => a - b),
			);
			assert.strictEqual(new Set(ranked).size, ranked.length);
		});

		it("rank a code two checks report by the check that reported it", () => {
			assert.isBelow(rankOf("resource-outside-project", "resources"), rankOf("resource-ignored", "untracked"));
			assert.isAbove(rankOf("resource-outside-project", "surfaces"), rankOf("resource-ignored", "untracked"));
		});

		it("place no check of a profile: its findings are the profile's, not core's lint", () => {
			assert.strictEqual(
				rankOf("resource-outside-project", "software-project/publications"),
				rankOf("resource-outside-project", "no-such-check"),
			);
		});
	});

	describe("each lint code and the checks that cover it", () => {
		/** Every check core and the engine run for a root under any profile: a profile's own checks declare profile codes, never a lint code. */
		const declared = BUILTIN_CHECKS;
		const checksOf = (code: string) => declared.filter((check) => check.codes.includes(code)).map((check) => check.id);

		it("every lint code is the code of a check, bar the fourteen findings the set and the config layer make", () => {
			// `config-misplaced-key`, `bundle-config-invalid`, `profile-unloadable`, `profile-contract-unsupported` and
			// `profile-code-skipped` are what a config file's read finds, as the four about declared plugins and the two about a module of markdown rules are, and `config-local-tracked`, `private-concept-named` and `checkout-unsettled` are the set step's: findings of the front end's own, which no check of a bundle owns.
			const uncovered = LintCode.literals.filter((code) => checksOf(code).length === 0);
			assert.deepStrictEqual(
				uncovered,
				[
					"config-misplaced-key",
					"config-local-tracked",
					"private-concept-named",
					"checkout-unsettled",
					"bundle-config-invalid",
					"profile-unloadable",
					"profile-contract-unsupported",
					"profile-code-skipped",
					"plugin-unloadable",
					"plugin-contract-unsupported",
					"plugin-not-loaded",
					"plugin-definition-clash",
					"markdown-rules-unloadable",
					"markdown-rules-skipped",
				],
				"a new lint code needs a check that declares it, or an entry in this exception list",
			);
			// Control: the lookup finds a check for a code that has one, and the check names the code back.
			assert.deepStrictEqual(checksOf("stale"), ["stale"]);
		});

		it("every code a check declares is a lint code or a family's, and only these three are the code of two checks", () => {
			for (const check of declared)
				for (const code of check.codes)
					assert.isTrue(isLintCode(code) || coreNamespaceOf(code)?.source === check.source, `${check.id} ${code}`);
			const shared = LintCode.literals
				.map((code) => [code, checksOf(code)] as const)
				.filter(([, ids]) => ids.length > 1)
				.toSorted(([a], [b]) => (a < b ? -1 : 1));
			// Two halves of one lint (the concept's and the config's, the body digest and the git history), and a code two
			// lints of the engine both report.
			assert.deepStrictEqual(
				shared,
				[
					["actor-email", ["actor-email-config", "actor-email-document"]],
					["generated-at-drift", ["generated-at-drift-body", "generated-at-drift-git"]],
					["resource-outside-project", ["resources", "surfaces"]],
				],
				"a lint code that two checks declare needs an entry in this list, with the reason it is split",
			);
		});
	});

	it("marks a check a front end switched off, and leaves one that does not run anyway as it is", () => {
		const of = (id: string, status: CheckStatus) =>
			probe({ id, code: "broken-links", scope: "bundle", reads: {}, status }).check;
		const gone = { unavailable: "no scanner" };
		const checks = [of("on", "implemented"), of("later", "planned"), of("gone", gone), of("kept", "implemented")];
		assert.deepStrictEqual(
			withoutDisabled(checks, new Set(["on", "later", "gone"])).map((check) => check.status),
			["disabled-by-front-end", "planned", gone, "implemented"],
		);
		assert.strictEqual(withoutDisabled(checks, new Set()), checks);
	});
});
