import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { MarkdownDocument, MarkdownParseOptions } from "@effected/markdown";
import {
	Actor,
	ActorPattern,
	Concept,
	ConceptId,
	Diagnostic,
	DiagnosticRange,
	Facts,
	LoadedBundle,
	LoadedConcept,
	OkfitConfig,
} from "@okfit/core";
import { DateTime, Effect, Layer, Option, Result, Schema } from "effect";
import { Digest } from "effect/crypto";
import { Derivation } from "../../src/provenance/Derivation.js";
import { Trust } from "../../src/provenance/Trust.js";
import { parsedOf } from "../utils/provenanceChecks.js";

const FRONTMATTER_OPTIONS = MarkdownParseOptions.make({ frontmatter: true });
const AT = "2026-03-01T00:00:00Z";
const LATER = "2026-04-01T00:00:00Z";
const NOW = DateTime.makeUnsafe("2026-06-01T00:00:00Z");
const BODY = "\nBody.\n";

/** NodeCrypto's `Digest` with every member replaced by a defect: any hashing attempt fails the test. */
const noHashing = Layer.effect(
	Digest.Digest,
	Effect.map(Digest.Digest, (real) => ({
		...real,
		digest: () => Effect.die("hashed"),
		digestHex: () => Effect.die("hashed"),
	})),
).pipe(Layer.provide(NodeCrypto.layerDigest));

const decode = Schema.decodeUnknownSync(Concept);

/** Builds a loaded concept; flow YAML (`JSON.stringify` per value) is valid YAML. */
const concept = (
	fm: Record<string, unknown>,
	body = BODY,
	path = "note.md",
	rawExtra: Record<string, bigint> = {},
): LoadedConcept => {
	const yaml = [
		...Object.entries(fm).map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
		...Object.entries(rawExtra).map(([key, value]) => `${key}: ${value.toString()}`),
	].join("\n");
	const source = `---\n${yaml}\n---${body}`;
	// The loader keeps a status outside the vocabulary in `raw` only, never in the typed field (OKF 0.3 5.4).
	const { status, "x-okfit-integrity": bound, ...rest } = fm;
	const typedRest = bound === undefined ? rest : { ...rest, integrity: bound };
	const typed =
		status === "draft" || status === "stable" || status === "deprecated" ? { ...typedRest, status } : typedRest;
	return LoadedConcept.make({
		id: Option.getOrThrow(ConceptId.normalize(path)),
		path,
		frontmatter: decode({ ...typed, extensions: {}, raw: { ...fm, ...rawExtra } }),
		document: Result.getOrThrow(MarkdownDocument.parseResult(source, FRONTMATTER_OPTIONS)),
		computationBody: Option.none(),
	});
};

const bundleOf = (...concepts: ReadonlyArray<LoadedConcept>): LoadedBundle =>
	LoadedBundle.make({
		root: "/okf",
		files: concepts.map((c) => c.path),
		directories: [""],
		concepts: new Map(concepts.map((c) => [c.id, c])),
		indexes: new Map(),
		logs: new Map(),
		diagnostics: [],
	});

const digestOf = (c: LoadedConcept) => Derivation.contentDigest(c.frontmatter.raw, c.document.source);

/** A concept bound to its own current content by `human:spencer` at `AT`. */
const bound = (extra: Record<string, unknown> = {}, body = BODY) =>
	Effect.gen(function* () {
		const base = { type: "Decision", verified: [{ by: "human:spencer", at: AT }], ...extra };
		const content = yield* digestOf(concept(base, body));
		return {
			base,
			content,
			concept: concept({ ...base, "x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content } } }, body),
		};
	});

describe("Trust.signal", () => {
	it.effect("no human entry -> none", () =>
		Effect.gen(function* () {
			const c = concept({ type: "Decision", verified: [{ by: "process:nightly", at: AT }] });
			const signal = yield* Trust.signal(c, OkfitConfig.DEFAULTS, NOW);
			assert.deepStrictEqual(signal, {
				tier: "machine-confirmed",
				integrity: "none",
				stale: false,
				staleness: "unknown",
			});
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("bound and unchanged -> current", () =>
		Effect.gen(function* () {
			const base = { type: "Decision", verified: [{ by: "human:spencer", at: AT }] };
			const probe = concept(base);
			const content = yield* Derivation.contentDigest(probe.frontmatter.raw, probe.document.source);
			const boundConcept = concept({
				...base,
				"x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content } },
			});
			const signal = yield* Trust.signal(boundConcept, OkfitConfig.DEFAULTS, NOW);
			assert.deepStrictEqual(signal, {
				tier: "human-reviewed",
				integrity: "current",
				stale: false,
				staleness: "unknown",
			});
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("legacy entry without integrity -> drifted/unbound", () =>
		Effect.gen(function* () {
			const c = concept({ type: "Decision", verified: [{ by: "human:spencer", at: AT }] });
			const signal = yield* Trust.signal(c, OkfitConfig.DEFAULTS, NOW);
			assert.deepStrictEqual(signal, {
				tier: "human-reviewed",
				integrity: "drifted",
				drift: { reason: "unbound" },
				stale: false,
				staleness: "unknown",
			});
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("body edited and generated later than the binding -> drifted/verified-before-change, editor named", () =>
		Effect.gen(function* () {
			const { base, content } = yield* bound();
			const edited = concept(
				{
					...base,
					generated: { by: "agent/x", at: LATER },
					"x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content } },
				},
				"\nA different body.\n",
			);
			const signal = yield* Trust.signal(edited, OkfitConfig.DEFAULTS, NOW);
			assert.deepStrictEqual<unknown>(signal, {
				tier: "unverified", // generated.at (LATER) is after the verification: history under OKF 0.3 §5.3
				integrity: "drifted",
				drift: { reason: "verified-before-change", editedBy: "agent/x", editedAt: LATER },
				stale: false,
				staleness: "unknown",
			});
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("body edited without a later generated -> content-changed with no editor", () =>
		Effect.gen(function* () {
			const { base, content } = yield* bound();
			const edited = concept(
				{ ...base, "x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content } } },
				"\nA different body.\n",
			);
			const signal = yield* Trust.signal(edited, OkfitConfig.DEFAULTS, NOW);
			assert.deepStrictEqual(signal.drift, { reason: "content-changed" });
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("later human entry not named by binding -> drifted/entry-superseded", () =>
		Effect.gen(function* () {
			const { content } = yield* bound();
			const c = concept({
				type: "Decision",
				verified: [
					{ by: "human:spencer", at: AT },
					{ by: "human:ada", at: LATER },
				],
				"x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content } },
			});
			const signal = yield* Trust.signal(c, OkfitConfig.DEFAULTS, NOW);
			assert.strictEqual(signal.integrity, "drifted");
			assert.deepStrictEqual(signal.drift, { reason: "entry-superseded" });
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("machine entry after the bound human entry stays current", () =>
		Effect.gen(function* () {
			const base = {
				type: "Decision",
				verified: [
					{ by: "human:spencer", at: AT },
					{ by: "process:nightly", at: LATER },
				],
			};
			const content = yield* digestOf(concept(base));
			const c = concept({ ...base, "x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content } } });
			const signal = yield* Trust.signal(c, OkfitConfig.DEFAULTS, NOW);
			assert.strictEqual(signal.integrity, "current");
			assert.strictEqual(signal.tier, "human-reviewed");
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("status and stale_after changes stay current", () =>
		Effect.gen(function* () {
			const { content } = yield* bound();
			const c = concept({
				type: "Decision",
				status: "draft",
				stale_after: "2030-01-01T00:00:00Z",
				verified: [{ by: "human:spencer", at: AT }],
				"x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content } },
			});
			const signal = yield* Trust.signal(c, OkfitConfig.DEFAULTS, NOW);
			assert.strictEqual(signal.integrity, "current");
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("an unreadable stale_after is staleness malformed and never stale (OKF 0.3 section 5.5)", () =>
		Effect.gen(function* () {
			const base = concept({ type: "Note" });
			const unreadable = LoadedConcept.make({
				id: base.id,
				path: base.path,
				frontmatter: Concept.make({ type: "Note", extensions: {}, raw: { type: "Note", stale_after: "next tuesday" } }),
				document: base.document,
				computationBody: Option.none(),
			});
			const bad = yield* Trust.signal(unreadable, OkfitConfig.DEFAULTS, NOW);
			assert.strictEqual(bad.staleness, "malformed");
			assert.isFalse(bad.stale);
			// control: a readable past stale_after is stale
			const past = yield* Trust.signal(
				concept({ type: "Note", stale_after: "2026-01-01T00:00:00Z" }),
				OkfitConfig.DEFAULTS,
				NOW,
			);
			assert.strictEqual(past.staleness, "stale");
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("stale flag follows stale_after vs now", () =>
		Effect.gen(function* () {
			const past = concept({ type: "Note", stale_after: "2026-01-01T00:00:00Z" });
			const future = concept({ type: "Note", stale_after: "2027-01-01T00:00:00Z" });
			const none = concept({ type: "Note" });
			assert.isTrue((yield* Trust.signal(past, OkfitConfig.DEFAULTS, NOW)).stale);
			assert.isFalse((yield* Trust.signal(future, OkfitConfig.DEFAULTS, NOW)).stale);
			assert.isFalse((yield* Trust.signal(none, OkfitConfig.DEFAULTS, NOW)).stale);
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);
});

describe("Trust.signals", () => {
	it.effect("maps every concept id to its signal", () =>
		Effect.gen(function* () {
			const a = concept({ type: "Note" }, BODY, "a.md");
			const b = concept({ type: "Decision", verified: [{ by: "human:spencer", at: AT }] }, BODY, "b.md");
			const signals = yield* Trust.signals(bundleOf(a, b), OkfitConfig.DEFAULTS, NOW);
			assert.strictEqual(signals.size, 2);
			assert.strictEqual(signals.get(a.id)?.integrity, "none");
			assert.strictEqual(signals.get(b.id)?.integrity, "drifted");
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);
});

/** The check as the engine runs it: once per document, with the config's actors, the findings in bundle order. */
const runCheck = (bundle: LoadedBundle, actors: OkfitConfig["actors"] = undefined) =>
	Effect.gen(function* () {
		const found: Array<Diagnostic> = [];
		for (const [, c] of bundle.concepts) {
			found.push(
				...(yield* Trust.check.run({
					root: bundle.root,
					file: c.path,
					values: { document: parsedOf(c), actors },
					now: NOW,
				})),
			);
		}
		return found as ReadonlyArray<Diagnostic>;
	});

/**
 * What `verified-drift` gives over a bundle, as the engine runs it: the check once per document, judged against the
 * config's actors, each finding at the severity the config gives the code (the runner's re-severity); nothing when that
 * is `off`. Tests of the lint ask it what `Trust.lint` once answered.
 */
const trustLint = (bundle: LoadedBundle, config: OkfitConfig, _now?: DateTime.Utc) =>
	Effect.gen(function* () {
		const severity = OkfitConfig.severityFor(config, "verified-drift");
		if (severity === "off") return [] as Array<Diagnostic>;
		const found = yield* runCheck(bundle, config.actors);
		return found.map((entry) => (entry.severity === severity ? entry : Diagnostic.make({ ...entry, severity })));
	});

describe("verified-drift over a bundle", () => {
	it.effect("emits verified-drift warning for drifted, nothing for current/none", () =>
		Effect.gen(function* () {
			const { concept: current } = yield* bound();
			const drifted = concept({ type: "Decision", verified: [{ by: "human:spencer", at: AT }] }, BODY, "drifted.md");
			const none = concept({ type: "Note" }, BODY, "none.md");
			const diagnostics = yield* trustLint(bundleOf(current, drifted, none), OkfitConfig.DEFAULTS, NOW);
			assert.strictEqual(diagnostics.length, 1);
			assert.strictEqual(diagnostics[0]?.code, "verified-drift");
			assert.strictEqual(diagnostics[0]?.severity, "warning");
			assert.strictEqual(diagnostics[0]?.file, "drifted.md");
			assert.isDefined(diagnostics[0]?.range);
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("verified-before-change is not a verified-drift finding; content-changed beside it is (R31)", () =>
		Effect.gen(function* () {
			const generatedAt = "2026-03-01T00:00:42Z";
			const generated = { by: "agent:claude", at: generatedAt };
			const base = { type: "Decision", verified: [{ by: "human:spencer", at: AT }], generated };
			// bound at AT, but generated.at is 42 seconds later: verified before the last change
			const content = yield* digestOf(concept(base));
			const before = concept(
				{ ...base, "x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content } } },
				BODY,
				"before.md",
			);
			// bound at AT with a stale digest and no later generated.at: content-changed
			const changed = concept(
				{
					type: "Decision",
					verified: [{ by: "human:spencer", at: AT }],
					"x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content: "ffffffffffffffff" } },
				},
				BODY,
				"changed.md",
			);
			const signal = yield* Trust.signal(before, OkfitConfig.DEFAULTS, NOW);
			assert.strictEqual(signal.drift?.reason, "verified-before-change");
			const diagnostics = yield* trustLint(bundleOf(before, changed), OkfitConfig.DEFAULTS, NOW);
			assert.deepStrictEqual(
				diagnostics.map((d) => [d.code, d.file]),
				[["verified-drift", "changed.md"]],
			);
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("a drifted draft or deprecated concept lints nothing while its signal still says drifted", () =>
		Effect.gen(function* () {
			const draft = concept(
				{ type: "Decision", status: "draft", verified: [{ by: "human:spencer", at: AT }] },
				BODY,
				"draft.md",
			);
			const deprecated = concept(
				{ type: "Decision", status: "deprecated", verified: [{ by: "human:spencer", at: AT }] },
				BODY,
				"deprecated.md",
			);
			for (const c of [draft, deprecated]) {
				assert.strictEqual((yield* Trust.signal(c, OkfitConfig.DEFAULTS, NOW)).integrity, "drifted");
			}
			assert.deepStrictEqual(yield* trustLint(bundleOf(draft, deprecated), OkfitConfig.DEFAULTS, NOW), []);
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect('a drifted concept with a status outside the vocabulary lints nothing; stable and "" still warn', () =>
		Effect.gen(function* () {
			const verified = [{ by: "human:spencer", at: AT }];
			const archived = concept({ type: "Decision", status: "archived", verified }, BODY, "archived.md");
			const numeric = concept({ type: "Decision", status: 5, verified }, BODY, "numeric.md");
			const stable = concept({ type: "Decision", status: "stable", verified }, BODY, "stable.md");
			const empty = concept({ type: "Decision", status: "", verified }, BODY, "empty.md");
			for (const c of [archived, numeric]) {
				assert.strictEqual((yield* Trust.signal(c, OkfitConfig.DEFAULTS, NOW)).integrity, "drifted");
			}
			assert.deepStrictEqual(yield* trustLint(bundleOf(archived, numeric), OkfitConfig.DEFAULTS, NOW), []);
			const control = yield* trustLint(bundleOf(archived, numeric, stable, empty), OkfitConfig.DEFAULTS, NOW);
			assert.deepStrictEqual(
				control.map((diagnostic) => diagnostic.file),
				["stable.md", "empty.md"],
			);
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("a drifted stable concept still warns, with explicit and absent status", () =>
		Effect.gen(function* () {
			const explicit = concept(
				{ type: "Decision", status: "stable", verified: [{ by: "human:spencer", at: AT }] },
				BODY,
				"explicit.md",
			);
			const absent = concept({ type: "Decision", verified: [{ by: "human:spencer", at: AT }] }, BODY, "absent.md");
			const diagnostics = yield* trustLint(bundleOf(explicit, absent), OkfitConfig.DEFAULTS, NOW);
			assert.deepStrictEqual(diagnostics.map((d) => d.file).sort(), ["absent.md", "explicit.md"]);
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("a bigint frontmatter value (an integer beyond 2^53) lints instead of defecting", () =>
		Effect.gen(function* () {
			const fm = { type: "Decision", verified: [{ by: "human:spencer", at: AT }] };
			const rawExtra = { ticket: 123456789012345678901n };
			const content = yield* digestOf(concept(fm, BODY, "big.md", rawExtra));
			const current = concept(
				{ ...fm, "x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content } } },
				BODY,
				"big.md",
				rawExtra,
			);
			assert.strictEqual((yield* Trust.signal(current, OkfitConfig.DEFAULTS, NOW)).integrity, "current");
			const changed = concept(
				{ ...fm, "x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content } } },
				BODY,
				"big.md",
				{ ticket: 123456789012345678902n },
			);
			const diagnostics = yield* trustLint(bundleOf(current, changed), OkfitConfig.DEFAULTS, NOW);
			assert.strictEqual(diagnostics.length, 1);
			assert.include(diagnostics[0]?.message ?? "", "content changed since");
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect(
		"a bound concept whose content cannot be hashed is drifted/content-unhashable, ranged at the value (okfit#327)",
		() =>
			Effect.gen(function* () {
				const binding = { by: "human:spencer", at: AT, content: "0123456789abcdef" };
				const broken = concept(
					{
						type: "Decision",
						title: "x\ud800",
						verified: [{ by: "human:spencer", at: AT }],
						"x-okfit-integrity": { verified: binding },
					},
					BODY,
					"broken.md",
				);
				const result = yield* Trust.signal(broken, OkfitConfig.DEFAULTS, NOW);
				assert.strictEqual(result.integrity, "drifted");
				assert.strictEqual(result.drift?.reason, "content-unhashable");
				assert.deepStrictEqual(result.drift?.unhashable?.path, ["title"]);
				const [diagnostic] = yield* trustLint(bundleOf(broken), OkfitConfig.DEFAULTS, NOW);
				assert.strictEqual(diagnostic?.code, "verified-drift");
				assert.include(diagnostic?.message ?? "", "title cannot be hashed");
				assert.deepStrictEqual(diagnostic?.range, DiagnosticRange.forFrontmatterPath(broken.document, ["title"]));
			}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("an unbound drift ranges at the latest human verified entry, not the whole key", () =>
		Effect.gen(function* () {
			const c = concept({
				type: "Decision",
				verified: [
					{ by: "human:ada", at: AT },
					{ by: "human:spencer", at: LATER },
					{ by: "process:nightly", at: LATER },
				],
			});
			const [diagnostic] = yield* trustLint(bundleOf(c), OkfitConfig.DEFAULTS, NOW);
			const entry = DiagnosticRange.forFrontmatterPath(c.document, ["verified", 1]);
			assert.isDefined(entry);
			assert.deepStrictEqual(diagnostic?.range, entry);
			assert.notDeepEqual(diagnostic?.range, DiagnosticRange.forFrontmatterPath(c.document, ["verified"]));
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("an unlisted binding is verified-drift with an actor-not-allowed message", () =>
		Effect.gen(function* () {
			// Binding needs a real digest; the lint itself must then skip hashing.
			const { concept: c } = yield* bound().pipe(Effect.provide(NodeCrypto.layerDigest));
			const config: OkfitConfig = {
				actors: { humans: [Schema.decodeSync(ActorPattern)("human:ada")] },
				extensions: {},
			};
			const [diagnostic] = yield* trustLint(bundleOf(c), config, NOW).pipe(Effect.provide(noHashing));
			assert.strictEqual(diagnostic?.code, "verified-drift");
			assert.match(diagnostic?.message ?? "", /human:spencer.*not in \[actors\]\.humans/);
		}),
	);

	it.effect("a later generated is not reported here (core owns it); a plain content change names its reason", () =>
		Effect.gen(function* () {
			const { base, content } = yield* bound();
			const edited = concept(
				{
					...base,
					generated: { by: "agent/x", at: LATER },
					"x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content } },
				},
				"\nA different body.\n",
			);
			assert.deepStrictEqual(yield* trustLint(bundleOf(edited), OkfitConfig.DEFAULTS, NOW), []);
			// control: the same edit without a later generated is a plain content change
			const plain = concept(
				{ ...base, "x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content } } },
				"\nA different body.\n",
			);
			const [changed] = yield* trustLint(bundleOf(plain), OkfitConfig.DEFAULTS, NOW);
			assert.include(changed?.message ?? "", "content changed since human:spencer verified it at");
			assert.include(changed?.message ?? "", "re-run okfit verify");

			const legacy = concept({ type: "Decision", verified: [{ by: "human:spencer", at: AT }] });
			const [unbound] = yield* trustLint(bundleOf(legacy), OkfitConfig.DEFAULTS, NOW);
			assert.include(unbound?.message ?? "", "no x-okfit-integrity.verified binding records what was verified");
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);
});

describe("Trust.evaluate (pure: no Digest provided)", () => {
	const at = DateTime.makeUnsafe(AT);
	const later = DateTime.makeUnsafe(LATER);
	const actor = Schema.decodeSync(Actor);
	const human = (name: string, when: DateTime.Utc) => ({ by: actor(`human:${name}`), at: when });
	const binding = (content: string) => ({ by: actor("human:spencer"), at, content });
	const base: Parameters<typeof Trust.evaluate>[0] = {
		verified: [human("spencer", at)],
		binding: binding("abc"),
		generated: undefined,
		humans: [],
	};

	it("a binding older than generated.at is drifted, needs no digest, and is not linted as verified-drift (R2)", () => {
		const agent = actor("agent:claude");
		const input = {
			verified: [human("ada", at)],
			binding: { by: actor("human:ada"), at, content: "aaaaaaaaaaaaaaaa" },
			generated: { by: agent, at: DateTime.makeUnsafe("2026-03-01T00:00:42Z") },
			humans: [],
		};
		assert.isFalse(Trust.needsDigest(input));
		assert.deepStrictEqual(Trust.evaluate(input, undefined), {
			integrity: "drifted",
			drift: { reason: "verified-before-change", editedBy: agent, editedAt: "2026-03-01T00:00:42Z" },
		});
		// control: the same binding at generated.at exactly is decided by the digest
		const equal = { ...input, generated: { by: agent, at } };
		assert.isTrue(Trust.needsDigest(equal));
		assert.deepStrictEqual(Trust.evaluate(equal, "aaaaaaaaaaaaaaaa"), { integrity: "current" });
		// control: no generated.at at all is decided by the digest
		const noAt = { ...input, generated: { by: agent } };
		assert.isTrue(Trust.needsDigest(noAt));
		assert.deepStrictEqual(Trust.evaluate(noAt, "aaaaaaaaaaaaaaaa"), { integrity: "current" });
	});

	it("actor-not-allowed and entry-superseded outrank verified-before-change when generated.at is later", () => {
		const generated = { by: actor("agent:claude"), at: DateTime.makeUnsafe("2026-03-01T00:00:42Z") };
		const plain = { ...base, binding: binding("abc"), generated };
		// control: nothing else wrong, so the later generated.at decides
		assert.strictEqual(Trust.evaluate(plain, undefined).drift?.reason, "verified-before-change");
		const notAllowed = { ...plain, humans: ["human:ada"] };
		assert.deepStrictEqual(Trust.evaluate(notAllowed, undefined), {
			integrity: "drifted",
			drift: { reason: "actor-not-allowed" },
		});
		const superseded = { ...plain, verified: [human("spencer", at), human("spencer", later)] };
		assert.deepStrictEqual(Trust.evaluate(superseded, undefined), {
			integrity: "drifted",
			drift: { reason: "entry-superseded" },
		});
	});

	it("a binding whose actor fails a non-empty allow-list -> drifted/actor-not-allowed, no digest needed", () => {
		const input = { ...base, humans: ["human:ada"] };
		assert.isFalse(Trust.needsDigest(input));
		assert.deepStrictEqual(Trust.evaluate(input, undefined), {
			integrity: "drifted",
			drift: { reason: "actor-not-allowed" },
		});
	});
	it("an allow-list the binding matches (glob, case) leaves the decision to the digest", () => {
		for (const humans of [["human:spen*"], ["human:SPENCER"], []]) {
			const input = { ...base, humans };
			assert.isTrue(Trust.needsDigest(input));
			assert.deepStrictEqual(Trust.evaluate(input, "abc"), { integrity: "current" });
		}
	});
	it("unbound and entry-superseded still win over actor-not-allowed", () => {
		assert.strictEqual(
			Trust.evaluate({ ...base, binding: undefined, humans: ["human:ada"] }, undefined).drift?.reason,
			"unbound",
		);
		assert.strictEqual(
			Trust.evaluate(
				{ ...base, verified: [human("spencer", at), human("ada", later)], humans: ["human:ada"] },
				undefined,
			).drift?.reason,
			"entry-superseded",
		);
	});

	it("no human entry -> none", () => {
		const input = { ...base, verified: [{ by: actor("process:nightly"), at }] };
		assert.deepStrictEqual(Trust.evaluate(input, undefined), { integrity: "none" });
		assert.isFalse(Trust.needsDigest(input));
	});

	it("no binding -> drifted/unbound", () => {
		const input = { ...base, binding: undefined };
		assert.deepStrictEqual(Trust.evaluate(input, undefined), { integrity: "drifted", drift: { reason: "unbound" } });
		assert.isFalse(Trust.needsDigest(input));
	});

	it("the binding names an older entry -> drifted/entry-superseded", () => {
		const input = { ...base, verified: [human("spencer", at), human("ada", later)] };
		assert.deepStrictEqual(Trust.evaluate(input, undefined), {
			integrity: "drifted",
			drift: { reason: "entry-superseded" },
		});
		assert.isFalse(Trust.needsDigest(input));
	});

	it("digest equal -> current; digest differs -> content-changed", () => {
		assert.isTrue(Trust.needsDigest(base));
		assert.deepStrictEqual(Trust.evaluate(base, "abc"), { integrity: "current" });
		assert.deepStrictEqual(Trust.evaluate(base, "xyz"), {
			integrity: "drifted",
			drift: { reason: "content-changed" },
		});
	});

	it("editedBy/editedAt ride only on verified-before-change; content-changed never carries them", () => {
		const after = { ...base, generated: { by: actor("agent/x"), at: later } };
		assert.deepStrictEqual<unknown>(Trust.evaluate(after, "xyz"), {
			integrity: "drifted",
			drift: { reason: "verified-before-change", editedBy: "agent/x", editedAt: LATER },
		});
		const before = { ...base, generated: { by: actor("agent/x"), at: DateTime.makeUnsafe("2026-01-01T00:00:00Z") } };
		assert.deepStrictEqual(Trust.evaluate(before, "xyz").drift, { reason: "content-changed" });
	});

	it("a bound entry evaluated without a digest is a programming error", () => {
		assert.throws(() => Trust.evaluate(base, undefined));
	});
});

describe("Trust.signal parity with evaluate", () => {
	it.effect("signal equals { tier, stale, staleness, ...evaluate(inputOf, digest) } for every fixture", () =>
		Effect.gen(function* () {
			const { concept: current } = yield* bound();
			const fixtures = [
				concept({ type: "Note" }),
				concept({ type: "Decision", verified: [{ by: "process:nightly", at: AT }] }),
				concept({ type: "Decision", verified: [{ by: "human:spencer", at: AT }] }),
				current,
				concept({ ...current.frontmatter.raw, generated: { by: "agent/x", at: LATER } }, "\nChanged.\n"),
			];
			for (const c of fixtures) {
				const input = Trust.inputOf(c, OkfitConfig.DEFAULTS);
				const digest = Trust.needsDigest(input) ? yield* digestOf(c) : undefined;
				const got = yield* Trust.signal(c, OkfitConfig.DEFAULTS, NOW);
				const expected = {
					tier: got.tier,
					stale: got.stale,
					staleness: got.staleness,
					...Trust.evaluate(input, digest),
				};
				assert.deepStrictEqual<unknown>(got, expected);
			}
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);
});

describe("Trust.parts and Trust.withClock", () => {
	const humans = ["human:spencer"];

	it.effect("withClock(parts) is Trust.signal for every integrity state, key order included", () =>
		Effect.gen(function* () {
			const { concept: current } = yield* bound();
			const { concept: superseded } = yield* bound({ verified: [{ by: "human:other", at: AT }] });
			const refused = concept({
				type: "Decision",
				verified: [{ by: "human:other", at: AT }],
				"x-okfit-integrity": { verified: { by: "human:other", at: AT, content: "0123456789abcdef" } },
			});
			const unhashable = concept({
				type: "Decision",
				title: "x\ud800",
				verified: [{ by: "human:spencer", at: AT }],
				"x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content: "0123456789abcdef" } },
			});
			const fixtures = [
				concept({ type: "Note" }),
				concept({ type: "Decision", verified: [{ by: "human:spencer", at: AT }] }),
				current,
				superseded,
				refused,
				concept({ ...current.frontmatter.raw, generated: { by: "agent/x", at: LATER } }, "\nChanged.\n"),
				concept({ ...current.frontmatter.raw }, "\nChanged.\n"),
				unhashable,
			];
			const states = new Set<string>();
			for (const c of fixtures) {
				const needed = Trust.needsDigest(Trust.inputWith(c, humans));
				const parts = Trust.parts(c, humans, needed ? yield* Trust.contentDigest(c) : undefined);
				const got = Trust.withClock(c, parts, NOW);
				const expected = yield* Trust.signal(
					c,
					{ ...OkfitConfig.DEFAULTS, actors: { humans: humans as Array<never> } },
					NOW,
				);
				assert.deepStrictEqual<unknown>(got, expected);
				assert.deepStrictEqual(Object.keys(got), Object.keys(expected));
				states.add(`${got.integrity}/${got.drift?.reason ?? ""}`);
			}
			// Positive control: the fixtures reach every branch of the decision this test compares.
			assert.includeMembers(
				[...states],
				[
					"none/",
					"current/",
					"drifted/unbound",
					"drifted/content-changed",
					"drifted/content-unhashable",
					"drifted/actor-not-allowed",
				],
			);
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect(
		"parts throws for a bound verification given no digest, and needs none for a concept that is not bound",
		() =>
			Effect.gen(function* () {
				const { concept: current } = yield* bound();
				assert.isTrue(Trust.needsDigest(Trust.inputWith(current, humans)));
				assert.throws(() => Trust.parts(current, humans, undefined), /needs a content digest/);
				const plain = concept({ type: "Note" });
				assert.deepStrictEqual(Trust.parts(plain, humans, undefined), {
					tier: Trust.parts(plain, humans, undefined).tier,
					integrity: "none",
				});
			}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("contentDigest is the digest a binding records, and a failure when the content cannot be hashed", () =>
		Effect.gen(function* () {
			const { concept: current, content } = yield* bound();
			assert.deepStrictEqual(yield* Trust.contentDigest(current), Result.succeed(content));
			const broken = yield* Trust.contentDigest(concept({ type: "Decision", title: "x\ud800" }));
			assert.isTrue(Result.isFailure(broken));
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);
});

describe("Trust.check", () => {
	it("is one memoized document check of verified-drift that reads the document and the actors, and needs no outside state", () => {
		const { check } = Trust;
		assert.deepStrictEqual(
			[check.id, check.kind, check.scope, check.codes, check.status, check.refresh, check.requires],
			["verified-drift", "memoized", "document", ["verified-drift"], "implemented", undefined, undefined],
		);
		assert.deepStrictEqual(check.reads, { document: Facts.Document, actors: Facts.Actors });
	});

	it.effect("reports exactly the drifted concepts of every kind, in bundle order", () =>
		Effect.gen(function* () {
			const { concept: current } = yield* bound();
			const drifted = concept({ type: "Decision", verified: [{ by: "human:spencer", at: AT }] }, BODY, "drifted.md");
			const none = concept({ type: "Note" }, BODY, "none.md");
			const draft = concept(
				{ type: "Decision", status: "draft", verified: [{ by: "human:spencer", at: AT }] },
				BODY,
				"draft.md",
			);
			const unknown = concept(
				{ type: "Decision", status: "paused", verified: [{ by: "human:spencer", at: AT }] },
				BODY,
				"unknown.md",
			);
			const before = concept(
				{
					type: "Decision",
					verified: [{ by: "human:spencer", at: AT }],
					generated: { by: "agent:claude", at: "2026-03-01T00:00:42Z" },
					"x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content: "ffffffffffffffff" } },
				},
				BODY,
				"before.md",
			);
			const changed = concept(
				{
					type: "Decision",
					verified: [{ by: "human:spencer", at: AT }],
					"x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content: "ffffffffffffffff" } },
				},
				BODY,
				"changed.md",
			);
			const broken = concept(
				{
					type: "Decision",
					title: "x\ud800",
					verified: [{ by: "human:spencer", at: AT }],
					"x-okfit-integrity": { verified: { by: "human:spencer", at: AT, content: "0123456789abcdef" } },
				},
				BODY,
				"broken.md",
			);
			const bundle = bundleOf(current, drifted, none, draft, unknown, before, changed, broken);
			const found = yield* runCheck(bundle);
			// control: the fixtures drift, so the list is not empty; a held binding, a concept with no verification, a draft, an
			// unknown status and a verification before the change are not findings
			assert.deepStrictEqual(
				found.map(({ file }) => file),
				["drifted.md", "changed.md", "broken.md"],
			);
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("judges a binding against the actors it reads", () =>
		Effect.gen(function* () {
			const { concept: c } = yield* bound();
			const actors: OkfitConfig["actors"] = { humans: [Schema.decodeSync(ActorPattern)("human:ada")] };
			const bundle = bundleOf(c);
			// control: with no allow-list the binding holds
			assert.deepStrictEqual(yield* runCheck(bundle), []);
			const [found] = yield* runCheck(bundle, actors);
			assert.strictEqual(found?.code, "verified-drift");
			assert.match(found?.message ?? "", /human:spencer.*not in \[actors\]\.humans/);
		}).pipe(Effect.provide(NodeCrypto.layerDigest)),
	);

	it.effect("hashes nothing for a concept that is not bound, and reads no clock", () =>
		Effect.gen(function* () {
			const drifted = concept({ type: "Decision", verified: [{ by: "human:spencer", at: AT }] }, BODY, "drifted.md");
			const [found] = yield* runCheck(bundleOf(drifted));
			assert.strictEqual(found?.code, "verified-drift");
			assert.notProperty(Trust.check.reads, "now");
		}).pipe(Effect.provide(noHashing)),
	);
});
