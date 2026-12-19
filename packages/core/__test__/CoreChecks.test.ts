import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { DateTime, Effect, Layer, Path, Schema } from "effect";
import type { LoadedBundle, ParsedFile } from "../src/Bundle.js";
import { Bundle } from "../src/Bundle.js";
import type { AnyCheck } from "../src/Check.js";
import { CoreChecks } from "../src/CoreChecks.js";
import type { Diagnostic } from "../src/Diagnostic.js";
import type { FactKey } from "../src/Facts.js";
import { Facts } from "../src/Facts.js";
import { Graph } from "../src/Graph.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { OkfVersion } from "../src/OkfVersion.js";
import { lintOf } from "./utils/lintChecks.js";

const NOW = DateTime.makeUnsafe("2026-12-10T00:00:00Z");
const ROOT = "/repo/per-document";

/** What the checks of this task are, by id, with the code each reports. */
const CHECKS: ReadonlyArray<readonly [AnyCheck, string]> = [
	[CoreChecks.unknownType, "unknown-type"],
	[CoreChecks.requiredKeyMissing, "required-key-missing"],
	[CoreChecks.fieldValueUnknown, "field-value-unknown"],
	[CoreChecks.requireVerifiedUnmet, "require-verified-unmet"],
	[CoreChecks.verifiedBeforeChange, "verified-before-change"],
	[CoreChecks.statusMissing, "status-missing"],
	[CoreChecks.nonConceptUnlisted, "non-concept-unlisted"],
	[CoreChecks.generatedMissing, "generated-missing"],
	[CoreChecks.computationMissing, "computation-missing"],
	[CoreChecks.generatedAtFuture, "generated-at-future"],
	[CoreChecks.actorPrefixUnknown, "actor-prefix-unknown"],
	[CoreChecks.verifiedActorUnknown, "verified-actor-unknown"],
	[CoreChecks.footnoteSourceUnknown, "footnote-source-unknown"],
	[CoreChecks.footnoteUndefined, "footnote-undefined"],
	[CoreChecks.supersededByOrphan, "superseded-by-orphan"],
	[CoreChecks.supersededByUnresolved, "superseded-by-unresolved"],
	[CoreChecks.stale, "stale"],
	[CoreChecks.actorEmailDocument, "actor-email"],
];

const CONFIG = OkfitConfig.merge(
	OkfitConfig.DEFAULTS,
	Schema.decodeUnknownSync(OkfitConfig)({
		types: {
			Note: {
				required: ["owner"],
				require_verified: true,
				fields: { kind: { description: "Kind.", values: { a: "A" } } },
			},
			"Attested Computation": {},
		},
		actors: { agent: "claude/1", humans: ["human:alice"] },
		bundle: { non_concepts: ["listed/**"] },
		lint: { status_missing: "warn" },
	}),
);

const note = (extra: string, body = "# Note\n") => `---\ntype: Note\nowner: someone\nkind: a\n${extra}---\n\n${body}`;

/** One document per kind of finding, each beside a document that misses (`clean.md`, `listed/ok.md`, `index.md`). */
const SOURCES: Record<string, string> = {
	"index.md": '---\nokf_version: "0.3"\n---\n\n# Index\n',
	"clean.md": note(
		"status: stable\ngenerated:\n  by: claude/1\n  at: 2026-01-01T00:00:00Z\nverified:\n  - by: human:alice\n    at: 2026-02-01T00:00:00Z\n",
	),
	// unknown-type, generated-at-future, actor-email, verified-before-change, verified-actor-unknown, superseded-by-orphan
	"future.md":
		"---\ntype: Mystery\nsuperseded_by: clean.md\ngenerated:\n  by: human:bob@example.com\n  at: 2099-01-01T00:00:00Z\nverified:\n  - by: human:carol\n    at: 2026-01-01T00:00:00Z\n---\n\n# Future\n",
	// required-key-missing, field-value-unknown, require-verified-unmet, status-missing, generated-missing, stale,
	// actor-prefix-unknown, footnote-source-unknown, footnote-undefined
	"gaps.md":
		"---\ntype: Note\nkind: z\nstale_after: 2026-06-01T00:00:00Z\nsources:\n  - resource: https://example.com/a\n    id: s1\n    author: weird:x\n---\n\n# Gaps\n\nCited[^s2] and again[^s2] and [^s1].\n",
	// superseded-by-unresolved (a file that is not a concept, the concept itself), computation-missing
	"deprecated.md":
		"---\ntype: Attested Computation\nstatus: deprecated\nsuperseded_by: plain.md\nattested:\n  runtime: sql\n---\n\n# Deprecated\n",
	"itself.md": "---\ntype: Note\nstatus: deprecated\nsuperseded_by: itself.md\n---\n\n# Itself\n",
	"plain.md": "# Plain\n",
	"typeless.md": "---\ntitle: No type\n---\n\n# Typeless\n",
	"listed/ok.md": "# Listed\n",
};

const load = (sources: Record<string, string>) => {
	const seed: Record<string, string> = {};
	for (const [relative, content] of Object.entries(sources)) seed[`${ROOT}/${relative}`] = content;
	return Effect.provide(Bundle.load({ root: ROOT }), Layer.mergeAll(MemoryFileSystem.layerWith(seed), Path.layer));
};

/** The value each fact a check reads has over `bundle`, as the engine serves them. */
const factValue = (key: FactKey<unknown>, bundle: LoadedBundle, parsed: ParsedFile, config: OkfitConfig): unknown => {
	if (key === Facts.Document) return parsed;
	if (key === Facts.LinkTargets) return Graph.linkTargets(bundle);
	if (key === Facts.SupersededByTarget) {
		return parsed.concept === undefined
			? undefined
			: Graph.supersededBy(parsed.concept, () => Graph.linkTargets(bundle));
	}
	if (key === Facts.Now) return NOW;
	if (key === Facts.TypeRules) return { types: config.types, concepts: config.concepts };
	if (key === Facts.Actors) return config.actors;
	if (key === Facts.NonConcepts) return config.bundle?.non_concepts;
	if (key === Facts.DeclaredVersion) return OkfVersion.declared(bundle);
	throw new Error(`no value for ${key.name}`);
};

/** The documents of the bundle as the engine parses them: a concept as loaded, any other Markdown file as parsed. */
const documentsOf = (bundle: LoadedBundle, sources: Record<string, string>): ReadonlyArray<ParsedFile> =>
	bundle.files
		.filter((file) => file.endsWith(".md"))
		.map((file) => {
			const concept = [...bundle.concepts.values()].find((entry) => entry.path === file);
			return concept === undefined ? Bundle.parseFile(file, sources[file] ?? "") : { file, diagnostics: [], concept };
		});

const shown = (entry: Diagnostic) => ({
	file: entry.file,
	code: entry.code,
	message: entry.message,
	range: entry.range,
});

/** What a check reports over every document of the bundle, in document order. */
const reported = (check: AnyCheck, bundle: LoadedBundle, documents: ReadonlyArray<ParsedFile>, config: OkfitConfig) =>
	Effect.forEach(documents, (parsed) =>
		check.run({
			root: bundle.root,
			file: parsed.file,
			values: Object.fromEntries(
				Object.entries(check.reads).map(([name, key]) => [name, factValue(key, bundle, parsed, config)]),
			),
			now: NOW,
		}),
	).pipe(Effect.map((lists) => lists.flat()));

describe("the per-document core checks", () => {
	it.effect("each check reports what its lint rule reports: same findings, messages, ranges and order", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			const documents = documentsOf(bundle, SOURCES);
			const lint = lintOf(bundle, CONFIG, { now: NOW });
			for (const [check, code] of CHECKS) {
				const expected = lint.filter((entry) => entry.code === code).map(shown);
				const actual = (yield* reported(check, bundle, documents, CONFIG)).map(shown);
				// Non-vacuity: every code has a hit in the fixture bundle (the config half of actor-email has none: it has no document).
				assert.isAbove(expected.length, 0, `${code} has a finding to compare`);
				assert.deepStrictEqual(
					actual,
					expected.filter((entry) => entry.file !== ""),
					code,
				);
			}
		}),
	);

	it.effect("a check yields nothing on a document that misses its rule", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			const documents = documentsOf(bundle, SOURCES);
			for (const [check, code] of CHECKS) {
				const clean = documents.filter((parsed) => ["clean.md", "index.md", "listed/ok.md"].includes(parsed.file));
				assert.strictEqual(clean.length, 3);
				assert.deepStrictEqual(yield* reported(check, bundle, clean, CONFIG), [], code);
			}
		}),
	);

	it.effect("a legacy bundle words computation-missing as the rule does", () =>
		Effect.gen(function* () {
			const sources = { "deprecated.md": SOURCES["deprecated.md"] as string };
			const bundle = yield* load(sources);
			assert.isTrue(OkfVersion.legacyFallbacks(bundle));
			const expected = lintOf(bundle, CONFIG).filter((entry) => entry.code === "computation-missing");
			assert.strictEqual(expected.length, 1);
			assert.include(expected[0]?.message ?? "", "top-level Computation section");
			assert.deepStrictEqual(
				(yield* reported(CoreChecks.computationMissing, bundle, documentsOf(bundle, sources), CONFIG)).map(shown),
				expected.map(shown),
			);
		}),
	);

	it.effect("a check with no clock is silent, and one that reads the clock follows it", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			const documents = documentsOf(bundle, SOURCES);
			const lint = lintOf(bundle, CONFIG);
			assert.deepStrictEqual(
				lint.filter((entry) => entry.code === "stale" || entry.code === "generated-at-future"),
				[],
			);
			// The same documents at a clock before `stale_after` and before the future stamp: nothing is stale or ahead of it.
			const early = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
			const gaps = documents.filter((parsed) => parsed.file === "gaps.md");
			const run = (now: DateTime.Utc) =>
				CoreChecks.stale.run({
					root: bundle.root,
					file: "gaps.md",
					values: { document: gaps[0], now },
					now,
				});
			assert.deepStrictEqual(yield* run(early), []);
			assert.strictEqual((yield* run(NOW)).length, 1);
		}),
	);

	it("reads exactly the facts the brief names, in the check's own declaration", () => {
		const reads = (check: AnyCheck) =>
			Object.values(check.reads)
				.map((key) => key.name)
				.sort();
		assert.deepStrictEqual(reads(CoreChecks.unknownType), ["Document", "TypeRules"]);
		assert.deepStrictEqual(reads(CoreChecks.fieldValueUnknown), ["Document", "TypeRules"]);
		assert.deepStrictEqual(reads(CoreChecks.requireVerifiedUnmet), ["Document", "TypeRules"]);
		assert.deepStrictEqual(reads(CoreChecks.computationMissing), ["DeclaredVersion", "Document"]);
		assert.deepStrictEqual(reads(CoreChecks.requiredKeyMissing), ["Document", "TypeRules"]);
		assert.deepStrictEqual(reads(CoreChecks.generatedMissing), ["Actors", "Document"]);
		assert.deepStrictEqual(reads(CoreChecks.verifiedActorUnknown), ["Actors", "Document"]);
		assert.deepStrictEqual(reads(CoreChecks.actorEmailDocument), ["Document"]);
		assert.deepStrictEqual(reads(CoreChecks.generatedAtFuture), ["Document", "Now"]);
		assert.deepStrictEqual(reads(CoreChecks.stale), ["Document", "Now"]);
		assert.deepStrictEqual(reads(CoreChecks.supersededByUnresolved), ["Document", "SupersededByTarget"]);
		assert.deepStrictEqual(reads(CoreChecks.nonConceptUnlisted), ["Document", "NonConcepts"]);
		for (const check of [
			CoreChecks.verifiedBeforeChange,
			CoreChecks.statusMissing,
			CoreChecks.actorPrefixUnknown,
			CoreChecks.footnoteSourceUnknown,
			CoreChecks.footnoteUndefined,
			CoreChecks.supersededByOrphan,
		]) {
			assert.deepStrictEqual(reads(check), ["Document"], check.id);
		}
		// Every one is a memoized, document-scope check whose id is its code (the actor-email half aside).
		for (const [check, code] of CHECKS) {
			assert.strictEqual(check.kind, "memoized");
			assert.strictEqual(check.scope, "document");
			assert.deepStrictEqual(check.codes, [code]);
			assert.strictEqual(check.id, check === CoreChecks.actorEmailDocument ? "actor-email-document" : code);
		}
	});
});

describe("Graph.resolveIn", () => {
	it.effect("equals Graph.resolve on every reference of a bundle, in a 0.3 and a legacy one", () =>
		Effect.gen(function* () {
			const legacySources = { ...SOURCES, "index.md": "# Index\n", "v1.2.md": "---\ntype: Note\n---\n\n# V\n" };
			for (const sources of [SOURCES, legacySources]) {
				const bundle = yield* load(sources);
				const targets = Graph.linkTargets(bundle);
				const raws = [
					"clean.md",
					"clean",
					"./clean.md",
					"../clean.md",
					"plain.md",
					"listed/ok.md",
					"gone.md",
					"v1.2",
					"clean.md#top",
					"https://example.com/x",
					"#self",
					"",
					"/clean.md",
				];
				let compared = 0;
				for (const from of ["clean.md", "listed/ok.md", "future.md"]) {
					for (const raw of raws) {
						for (const field of [undefined, "superseded_by", "sources.resource", "resource", "computation"] as const) {
							assert.deepStrictEqual(
								Graph.resolveIn(targets, from, raw, field),
								Graph.resolve(bundle, from, raw, field),
								`${from} ${raw} ${field ?? "body"}`,
							);
							compared++;
						}
					}
				}
				assert.isAbove(compared, 100);
			}
		}),
	);
});
