import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { MarkdownDocument, MarkdownParseOptions } from "@effected/markdown";
import {
	Actor,
	Concept,
	ConceptId,
	Generated,
	Integrity,
	LoadedBundle,
	LoadedConcept,
	OkfitConfig,
	Timestamp,
} from "@okfit/core";
import { DateTime, Effect, Layer, Option, Result, Schema } from "effect";
import { Derivation } from "../../src/provenance/Derivation.js";
import { F4_ENTRIES, F4_LOG_ORDER, F4_TEXTS } from "../fixtures/history.js";
import { REL, ROOT, blobsOf, entriesOf } from "../utils/derivation.js";
import { factsWorld, noFacts, outsideFacts, provenanceLint } from "../utils/provenanceChecks.js";

const actor = Schema.decodeUnknownSync(Actor);
const HEAD_TEXT = F4_TEXTS.c6; // HEAD = c6: the topic commit is the winning body change (F4_EXPECTED_BODY_COMMIT_AT_HEAD)
const topic = F4_ENTRIES[F4_LOG_ORDER.indexOf("topic")]!;
const history = entriesOf(F4_ENTRIES);
const blobs = blobsOf(F4_ENTRIES);
const emptyDocument = Result.getOrThrow(MarkdownDocument.parseResult(""));
const FRONTMATTER_OPTIONS = MarkdownParseOptions.make({ frontmatter: true });
const conceptId = Option.getOrThrow(ConceptId.normalize(REL));

const conceptWith = (generated?: Generated, source?: string, integrity?: Integrity): LoadedConcept =>
	LoadedConcept.make({
		id: conceptId,
		path: REL,
		frontmatter: Concept.make({
			type: "Module",
			extensions: {},
			raw: {},
			...(generated === undefined ? {} : { generated }),
			...(integrity === undefined ? {} : { integrity }),
		}),
		document: source === undefined ? emptyDocument : Result.getOrThrow(MarkdownDocument.parseResult(source)),
		computationBody: Option.none(),
	});

const bundleOf = (concept: LoadedConcept): LoadedBundle =>
	LoadedBundle.make({
		root: ROOT,
		files: [concept.path],
		directories: [""],
		concepts: new Map([[concept.id, concept]]),
		indexes: new Map(),
		logs: new Map(),
		diagnostics: [],
	});

// `GitFacts` dies on any call, proving a scenario touches no git (`noFacts`); `Digest` is the one thing tier 1 needs.
const noFactsDigest = Layer.mergeAll(noFacts, NodeCrypto.layerDigest);
const outsideFactsDigest = Layer.mergeAll(outsideFacts, NodeCrypto.layerDigest);

describe("the provenance checks over a bundle", () => {
	it.effect("silent when generated.at already matches the derived instant", () =>
		Effect.gen(function* () {
			const generated = Generated.make({ by: actor("human:okfit-test"), at: DateTime.makeUnsafe(topic.authoredAt) });
			const result = yield* provenanceLint(bundleOf(conceptWith(generated, HEAD_TEXT)), OkfitConfig.DEFAULTS);
			assert.deepStrictEqual(result, []);
		}).pipe(Effect.provide(factsWorld({ worktree: HEAD_TEXT, head: Option.some(HEAD_TEXT), blobs, history }))),
	);

	it.effect("fires missing when generated is present but at is absent", () =>
		Effect.gen(function* () {
			const generated = Generated.make({ by: actor("human:okfit-test") });
			const result = yield* provenanceLint(bundleOf(conceptWith(generated, HEAD_TEXT)), OkfitConfig.DEFAULTS);
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0]?.code, "generated-at-drift");
			assert.strictEqual(result[0]?.severity, "warning");
			assert.strictEqual(result[0]?.file, REL);
			assert.isUndefined(result[0]?.range);
			assert.include(result[0]?.message ?? "", "generated.at is missing");
			assert.include(result[0]?.message ?? "", topic.sha.slice(0, 7));
		}).pipe(Effect.provide(factsWorld({ worktree: HEAD_TEXT, head: Option.some(HEAD_TEXT), blobs, history }))),
	);

	it.effect("fires drift with the recorded and derived instants and a 7-char sha", () =>
		Effect.gen(function* () {
			const generated = Generated.make({
				by: actor("human:okfit-test"),
				at: DateTime.makeUnsafe("2020-01-01T00:00:00Z"),
			});
			const result = yield* provenanceLint(bundleOf(conceptWith(generated, HEAD_TEXT)), OkfitConfig.DEFAULTS);
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0]?.code, "generated-at-drift");
			assert.include(
				result[0]?.message ?? "",
				`generated.at is ${Schema.encodeSync(Timestamp)(DateTime.makeUnsafe("2020-01-01T00:00:00Z"))}`,
			);
			assert.include(result[0]?.message ?? "", Schema.encodeSync(Timestamp)(DateTime.makeUnsafe(topic.authoredAt)));
			assert.include(result[0]?.message ?? "", `(${topic.sha.slice(0, 7)})`);
		}).pipe(Effect.provide(factsWorld({ worktree: HEAD_TEXT, head: Option.some(HEAD_TEXT), blobs, history }))),
	);

	it.effect("ranges tier 2's drift at generated.at's own value when the concept has real frontmatter", () =>
		Effect.gen(function* () {
			const generated = Generated.make({
				by: actor("human:okfit-test"),
				at: DateTime.makeUnsafe("2020-01-01T00:00:00Z"),
			});
			const concept = LoadedConcept.make({
				...conceptWith(generated),
				document: Result.getOrThrow(MarkdownDocument.parseResult(HEAD_TEXT, FRONTMATTER_OPTIONS)),
			});
			const result = yield* provenanceLint(bundleOf(concept), OkfitConfig.DEFAULTS);
			assert.strictEqual(result.length, 1);
			assert.isDefined(result[0]?.range);
			assert.strictEqual(
				HEAD_TEXT.slice(result[0]!.range!.offset, result[0]!.range!.offset + result[0]!.range!.length),
				"2026-03-01T08:00:00Z", // the document's own generated.at value (STAMP_THREE), not the recorded generated block above
			);
		}).pipe(Effect.provide(factsWorld({ worktree: HEAD_TEXT, head: Option.some(HEAD_TEXT), blobs, history }))),
	);

	describe("tier 1: generated.body_sha256 present (issue #19)", () => {
		const SOURCE = "---\ntype: Module\ntitle: Digested\n---\n\n# Digested\n\nBody text.\n";
		const OTHER_SOURCE = "---\ntype: Module\ntitle: Digested\n---\n\n# Digested\n\nA different body.\n";
		const digestOf = (source: string) => Effect.provide(Derivation.bodyDigest(source), NodeCrypto.layerDigest);

		it.effect(
			"is silent when the digest matches the current body, with no git call at all",
			() =>
				Effect.gen(function* () {
					const digest = yield* digestOf(SOURCE);
					const generated = Generated.make({
						by: actor("human:okfit-test"),
						at: DateTime.makeUnsafe("2020-01-01T00:00:00Z"), // deliberately stale; tier 1 never looks at `at`
						body_sha256: digest,
					});
					const result = yield* provenanceLint(bundleOf(conceptWith(generated, SOURCE)), OkfitConfig.DEFAULTS);
					assert.deepStrictEqual(result, []);
				}).pipe(Effect.provide(noFactsDigest)), // dies on any Git/GitHistory/FileSystem call, proving tier 1 never touches them
		);

		it.effect("reads x-okfit-integrity.generated.body: silent when current, no legacy digest needed", () =>
			Effect.gen(function* () {
				const digest = yield* digestOf(SOURCE);
				const generated = Generated.make({ by: actor("human:okfit-test") });
				const integrity = Integrity.make({ generated: { body: digest } });
				const result = yield* provenanceLint(bundleOf(conceptWith(generated, SOURCE, integrity)), OkfitConfig.DEFAULTS);
				assert.deepStrictEqual(result, []);
			}).pipe(Effect.provide(noFactsDigest)),
		);

		it.effect("reads a legacy 64-hex generated.body_sha256 by its 16-char prefix", () =>
			Effect.gen(function* () {
				const full = yield* Effect.provide(Derivation.digestFull(Derivation.body(SOURCE)), NodeCrypto.layerDigest);
				assert.lengthOf(full, 64);
				const generated = Generated.make({ by: actor("human:okfit-test"), body_sha256: full });
				const result = yield* provenanceLint(bundleOf(conceptWith(generated, SOURCE)), OkfitConfig.DEFAULTS);
				assert.deepStrictEqual(result, []);
			}).pipe(Effect.provide(noFactsDigest)),
		);

		it.effect(
			"a mismatched x-okfit-integrity.generated.body reports one drift naming x-okfit-integrity.generated.body",
			() =>
				Effect.gen(function* () {
					const staleDigest = yield* digestOf(SOURCE);
					const generated = Generated.make({ by: actor("human:okfit-test") });
					const integrity = Integrity.make({ generated: { body: staleDigest } });
					const result = yield* provenanceLint(
						bundleOf(conceptWith(generated, OTHER_SOURCE, integrity)),
						OkfitConfig.DEFAULTS,
					);
					assert.strictEqual(result.length, 1);
					assert.include(result[0]?.message ?? "", `x-okfit-integrity.generated.body is ${staleDigest}`);
				}).pipe(Effect.provide(noFactsDigest)),
		);

		it.effect("reports when the digest no longer matches the current body", () =>
			Effect.gen(function* () {
				const staleDigest = yield* digestOf(SOURCE);
				const currentDigest = yield* digestOf(OTHER_SOURCE);
				const generated = Generated.make({ by: actor("human:okfit-test"), body_sha256: staleDigest });
				const result = yield* provenanceLint(bundleOf(conceptWith(generated, OTHER_SOURCE)), OkfitConfig.DEFAULTS);
				assert.strictEqual(result.length, 1);
				assert.strictEqual(result[0]?.code, "generated-at-drift");
				assert.include(result[0]?.message ?? "", "the body has changed since generated.at was last stamped");
				// The recorded value came from the legacy field, so the message names that field.
				assert.include(result[0]?.message ?? "", `generated.body_sha256 is ${staleDigest}`);
				assert.notInclude(result[0]?.message ?? "", "x-okfit-integrity.generated.body");
				assert.include(result[0]?.message ?? "", staleDigest);
				assert.include(result[0]?.message ?? "", currentDigest);
			}).pipe(Effect.provide(noFactsDigest)),
		);

		it.effect("is silent even when derived.at would differ from recorded.at (the squash case)", () =>
			Effect.gen(function* () {
				// The digest matches, so tier 1 never reaches `Derivation.generatedAt` at all -- `noGit`
				// dying on any git call is the proof: a stale `at` alongside a matching digest can never
				// surface, exactly what a squash/rebase merge that only rewrites commit dates leaves behind.
				const digest = yield* digestOf(SOURCE);
				const generated = Generated.make({
					by: actor("human:okfit-test"),
					at: DateTime.makeUnsafe("2020-01-01T00:00:00Z"),
					body_sha256: digest,
				});
				const result = yield* provenanceLint(bundleOf(conceptWith(generated, SOURCE)), OkfitConfig.DEFAULTS);
				assert.deepStrictEqual(result, []);
			}).pipe(Effect.provide(noFactsDigest)),
		);

		it.effect("reports a changed body immediately, without needing a commit (a dirty worktree)", () =>
			Effect.gen(function* () {
				// Tier 1 reads `concept.document.source`, which for a real bundle load is the worktree's
				// current bytes -- there is no git-committed state to wait for.
				const stampedAt = yield* digestOf(SOURCE);
				const generated = Generated.make({ by: actor("human:okfit-test"), body_sha256: stampedAt });
				const result = yield* provenanceLint(bundleOf(conceptWith(generated, OTHER_SOURCE)), OkfitConfig.DEFAULTS);
				assert.strictEqual(result.length, 1);
				assert.strictEqual(result[0]?.code, "generated-at-drift");
			}).pipe(Effect.provide(noFactsDigest)),
		);

		it.effect("ranges the drift at generated.at's own value when the concept has real frontmatter", () =>
			Effect.gen(function* () {
				const staleDigest = yield* digestOf(SOURCE);
				const documentSource =
					'---\ntype: Module\ntitle: Digested\ngenerated:\n  by: human:okfit-test\n  at: "2020-01-01T00:00:00Z"\n---\n\n# Digested\n\nA different body.\n';
				const generated = Generated.make({ by: actor("human:okfit-test"), body_sha256: staleDigest });
				const concept = LoadedConcept.make({
					...conceptWith(generated, OTHER_SOURCE),
					document: Result.getOrThrow(MarkdownDocument.parseResult(documentSource, FRONTMATTER_OPTIONS)),
				});
				const result = yield* provenanceLint(bundleOf(concept), OkfitConfig.DEFAULTS);
				assert.strictEqual(result.length, 1);
				assert.isDefined(result[0]?.range);
				assert.strictEqual(
					documentSource.slice(result[0]!.range!.offset, result[0]!.range!.offset + result[0]!.range!.length),
					'"2020-01-01T00:00:00Z"',
				);
			}).pipe(Effect.provide(noFactsDigest)),
		);

		it.effect("stays range-less for a concept with no frontmatter document at all (positive control above)", () =>
			Effect.gen(function* () {
				const staleDigest = yield* digestOf(SOURCE);
				const generated = Generated.make({ by: actor("human:okfit-test"), body_sha256: staleDigest });
				const result = yield* provenanceLint(bundleOf(conceptWith(generated, OTHER_SOURCE)), OkfitConfig.DEFAULTS);
				assert.strictEqual(result.length, 1);
				assert.isUndefined(result[0]?.range);
			}).pipe(Effect.provide(noFactsDigest)),
		);
	});

	it.effect("silent for an uncommitted body", () =>
		Effect.gen(function* () {
			const generated = Generated.make({ by: actor("human:okfit-test"), at: DateTime.makeUnsafe(topic.authoredAt) });
			// The document holds the working copy, as an open buffer does: HEAD's text and a paragraph nothing committed.
			const result = yield* provenanceLint(
				bundleOf(conceptWith(generated, `${HEAD_TEXT}\nAn uncommitted paragraph.\n`)),
				OkfitConfig.DEFAULTS,
			);
			assert.deepStrictEqual(result, []);
		}).pipe(
			Effect.provide(
				factsWorld({ worktree: `${HEAD_TEXT}\nAn uncommitted paragraph.\n`, head: Option.some(HEAD_TEXT) }),
			),
		),
	);

	it.effect("silent for a concept with no generated block", () =>
		Effect.gen(function* () {
			const result = yield* provenanceLint(bundleOf(conceptWith(undefined)), OkfitConfig.DEFAULTS);
			assert.deepStrictEqual(result, []);
		}).pipe(Effect.provide(noFactsDigest)),
	);

	it.effect("returns [] outside a git repository", () =>
		Effect.gen(function* () {
			const generated = Generated.make({ by: actor("human:okfit-test"), at: DateTime.makeUnsafe(topic.authoredAt) });
			const result = yield* provenanceLint(bundleOf(conceptWith(generated, HEAD_TEXT)), OkfitConfig.DEFAULTS);
			assert.deepStrictEqual(result, []);
		}).pipe(Effect.provide(outsideFactsDigest)),
	);
});
