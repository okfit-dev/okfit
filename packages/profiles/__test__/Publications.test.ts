import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { MarkdownDocument, MarkdownParseOptions } from "@effected/markdown";
import type { Diagnostic } from "@okfit/core";
import { Concept, ConceptId, Facts, LoadedBundle, LoadedConcept, OkfitConfig } from "@okfit/core";
import { DateTime, Effect, Layer, Option, Result } from "effect";
import { Digest } from "effect/crypto";
import { Derivation } from "../src/Derivation.js";
import { Publications } from "../src/Publications.js";

const FRONTMATTER_OPTIONS = MarkdownParseOptions.make({ frontmatter: true });

/** A concept at bundle-relative `path` (with `.md`), with `raw` mirroring its frontmatter. */
const conceptAt = (path: string, type: string, raw: Record<string, unknown>, source: string): LoadedConcept =>
	LoadedConcept.make({
		id: Option.getOrThrow(ConceptId.normalize(path)),
		path,
		frontmatter: Concept.make({ type, extensions: {}, raw }),
		document: Result.getOrThrow(MarkdownDocument.parseResult(source, FRONTMATTER_OPTIONS)),
		computationBody: Option.none(),
	});

const bundleOf = (...concepts: ReadonlyArray<LoadedConcept>): LoadedBundle =>
	LoadedBundle.make({
		root: "/bundle",
		files: concepts.map((c) => c.path),
		directories: [""],
		concepts: new Map(concepts.map((c) => [c.id, c])),
		indexes: new Map(),
		logs: new Map(),
		diagnostics: [],
	});

const sourceA = conceptAt(
	"interfaces/a.md",
	"Interface",
	{ type: "Interface" },
	"---\ntype: Interface\n---\n\n# A\n\nBody of A.\n",
);
const sourceB = conceptAt(
	"interfaces/b.md",
	"Interface",
	{ type: "Interface" },
	"---\ntype: Interface\n---\n\n# B\n\nBody of B.\n",
);
const surface = conceptAt("surfaces/readme.md", "Surface", { type: "Surface" }, "---\ntype: Surface\n---\n\n# S\n");

const digestOf = (c: LoadedConcept) =>
	Derivation.bodyDigest(c.document.source).pipe(Effect.provide(NodeCrypto.layerDigest));

/** A Publication at `publications/pr.md` whose frontmatter text matches `raw`. */
const publication = (raw: Record<string, unknown>, frontmatterYaml: string): LoadedConcept =>
	conceptAt(
		"publications/pr.md",
		"Publication",
		{ type: "Publication", resource: "../../README.md", ...raw },
		`---\ntype: Publication\nresource: ../../README.md\n${frontmatterYaml}---\n\n# PR\n`,
	);

const STALE = "0".repeat(64);

describe("Publications.resolveRef", () => {
	it("normalises .md, ./ and ../", () => {
		assert.strictEqual(
			Publications.resolveRef("publications/pr.md", "../conventions/commits.md"),
			"conventions/commits",
		);
		assert.strictEqual(Publications.resolveRef("publications/pr.md", "../conventions/commits"), "conventions/commits");
		assert.strictEqual(Publications.resolveRef("publications/pr.md", "./sub/x.md"), "publications/sub/x");
	});
	it("returns empty when escaping the bundle", () => {
		assert.strictEqual(Publications.resolveRef("publications/pr.md", "../../docs/x.md"), "");
	});
});

describe("Publications.resolveRef (OKF v0.3 section 6)", () => {
	const from = "publications/docs/api.md";
	const at = (raw: string) => Publications.resolveRef(from, raw);
	it("reads a leading slash from the bundle root, beside a file-relative control", () => {
		assert.strictEqual(at("/modules/core.md"), "modules/core");
		assert.strictEqual(at("modules/core.md"), "publications/docs/modules/core");
		assert.strictEqual(at("../../modules/core.md"), "modules/core");
		assert.strictEqual(at("./x.md"), "publications/docs/x");
		assert.strictEqual(at("../x"), "publications/x");
	});
	it("ignores an anchor or query and a missing .md alike", () => {
		assert.strictEqual(at("/modules/core.md#top"), "modules/core");
		assert.strictEqual(at("/modules/core?x=1"), "modules/core");
		assert.strictEqual(at("/modules/core"), "modules/core");
		assert.strictEqual(at("x.md#a"), "publications/docs/x");
	});
	it("decodes percent escapes before resolving, and survives a malformed escape", () => {
		assert.strictEqual(at("/a%2Fb.md"), "a/b");
		assert.strictEqual(at("/..%2F..%2Fx"), "");
		assert.strictEqual(at("/%2e%2e/x"), "");
		assert.strictEqual(at("x%2Emd"), "publications/docs/x");
		assert.strictEqual(at("/%ZZ/x.md"), "%ZZ/x");
	});
	it("resolves a reference with a suffix as the same reference without it", () => {
		assert.strictEqual(at("/modules/core.md#section"), at("/modules/core.md"));
		assert.strictEqual(at("/modules/core.md?q=1"), at("/modules/core.md"));
		assert.strictEqual(at("/modules/core.md?q=1#s"), "modules/core");
		assert.notStrictEqual(at("/modules/core.md#section"), at("/modules/other.md"));
	});
	it("does not fall back to the bundle root for a bare reference, beside the slash form that reaches it", () => {
		assert.notStrictEqual(at("modules/core.md"), "modules/core");
		assert.strictEqual(at("/modules/core.md"), "modules/core");
	});
	it("treats a lone or doubled slash as the root", () => {
		assert.strictEqual(at("/"), "");
		assert.strictEqual(at("//x"), "x");
	});
	it("returns empty for a reference climbing above the bundle root, beside a staying-inside control", () => {
		assert.strictEqual(at("/../x"), "");
		assert.strictEqual(at("../../../x"), "");
		assert.strictEqual(at("/a/../x"), "x");
		assert.strictEqual(at("../../x"), "x");
	});
});

describe("Publications.lint", () => {
	const run = (bundle: LoadedBundle, config: OkfitConfig = OkfitConfig.DEFAULTS) =>
		Publications.lint(bundle, config).pipe(Effect.provide(NodeCrypto.layerDigest));

	it.effect("silent when every digest matches", () =>
		Effect.gen(function* () {
			const a = yield* digestOf(sourceA);
			const pub = publication(
				{
					"x-okfit-surface": "../surfaces/readme.md",
					"x-okfit-renders": [{ path: "../interfaces/a.md", body_sha256: a }],
				},
				`x-okfit-surface: ../surfaces/readme.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n    body_sha256: ${a}\n`,
			);
			assert.deepStrictEqual(yield* run(bundleOf(sourceA, surface, pub)), []);
		}),
	);

	it.effect("reads renders[].body (16 hex) and a legacy 64-hex body_sha256 by prefix; drift says renders[i].body", () =>
		Effect.gen(function* () {
			const a = yield* digestOf(sourceA);
			const full = yield* Derivation.digestFull(Derivation.body(sourceA.document.source)).pipe(
				Effect.provide(NodeCrypto.layerDigest),
			);
			const fresh = publication(
				{ "x-okfit-surface": "../surfaces/readme.md", "x-okfit-renders": [{ path: "../interfaces/a.md", body: a }] },
				`x-okfit-surface: ../surfaces/readme.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n    body: ${a}\n`,
			);
			assert.deepStrictEqual(yield* run(bundleOf(sourceA, surface, fresh)), []);
			const legacy = publication(
				{
					"x-okfit-surface": "../surfaces/readme.md",
					"x-okfit-renders": [{ path: "../interfaces/a.md", body_sha256: full }],
				},
				`x-okfit-surface: ../surfaces/readme.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n    body_sha256: ${full}\n`,
			);
			assert.deepStrictEqual(yield* run(bundleOf(sourceA, surface, legacy)), []);
			const entries = Publications.rendersOf(fresh);
			assert.strictEqual(entries?.[0]?.body, a);
			const stale = publication(
				{
					"x-okfit-surface": "../surfaces/readme.md",
					"x-okfit-renders": [{ path: "../interfaces/a.md", body: "0".repeat(16) }],
				},
				`x-okfit-surface: ../surfaces/readme.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n    body: ${"0".repeat(16)}\n`,
			);
			const result = yield* run(bundleOf(sourceA, surface, stale));
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0]?.code, "publication-drift");
		}),
	);

	it.effect("one publication-drift naming every changed source", () =>
		Effect.gen(function* () {
			const pub = publication(
				{
					"x-okfit-surface": "../surfaces/readme.md",
					"x-okfit-renders": [
						{ path: "../interfaces/a.md", body_sha256: STALE },
						{ path: "../interfaces/b.md", body_sha256: STALE },
					],
				},
				`x-okfit-surface: ../surfaces/readme.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n    body_sha256: ${STALE}\n  - path: ../interfaces/b.md\n    body_sha256: ${STALE}\n`,
			);
			const result = yield* run(bundleOf(sourceA, sourceB, surface, pub));
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0]?.code, "publication-drift");
			assert.strictEqual(result[0]?.severity, "warning");
			assert.strictEqual(result[0]?.file, "publications/pr.md");
			assert.isDefined(result[0]?.range);
			assert.include(result[0]?.message, "interfaces/a (changed)");
			assert.include(result[0]?.message, "interfaces/b (changed)");
			assert.include(result[0]?.message, "okfit sync --publication publications/pr");
		}),
	);

	it.effect("reports never-stamped entries as drift, not orphan", () =>
		Effect.gen(function* () {
			const pub = publication(
				{ "x-okfit-surface": "../surfaces/readme.md", "x-okfit-renders": [{ path: "../interfaces/a.md" }] },
				"x-okfit-surface: ../surfaces/readme.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n",
			);
			const result = yield* run(bundleOf(sourceA, surface, pub));
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0]?.code, "publication-drift");
			assert.include(result[0]?.message, "interfaces/a (never stamped)");
		}),
	);

	it.effect("publication-orphan when surface does not resolve", () =>
		Effect.gen(function* () {
			const a = yield* digestOf(sourceA);
			const pub = publication(
				{
					"x-okfit-surface": "../surfaces/missing.md",
					"x-okfit-renders": [{ path: "../interfaces/a.md", body_sha256: a }],
				},
				`x-okfit-surface: ../surfaces/missing.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n    body_sha256: ${a}\n`,
			);
			const result = yield* run(bundleOf(sourceA, pub));
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0]?.code, "publication-orphan");
			assert.strictEqual(result[0]?.severity, "error");
			assert.strictEqual(result[0]?.file, "publications/pr.md");
			const range = result[0]?.range;
			assert.isDefined(range);
			const offset = pub.document.source.indexOf("../surfaces/missing.md");
			assert.strictEqual(range?.offset, offset);
		}),
	);

	it.effect("publication-orphan per unresolvable renders[i].path", () =>
		Effect.gen(function* () {
			const a = yield* digestOf(sourceA);
			const pub = publication(
				{
					"x-okfit-surface": "../surfaces/readme.md",
					"x-okfit-renders": [
						{ path: "../interfaces/a.md", body_sha256: a },
						{ path: "../interfaces/gone.md", body_sha256: a },
						{ path: "../../escape.md", body_sha256: a },
					],
				},
				`x-okfit-surface: ../surfaces/readme.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n    body_sha256: ${a}\n  - path: ../interfaces/gone.md\n    body_sha256: ${a}\n  - path: ../../escape.md\n    body_sha256: ${a}\n`,
			);
			const result = yield* run(bundleOf(sourceA, surface, pub));
			assert.deepStrictEqual(
				result.map((d) => d.code),
				["publication-orphan", "publication-orphan"],
			);
			assert.include(result[0]?.message, "interfaces/gone");
			assert.include(result[1]?.message, "escape");
			assert.strictEqual(result[0]?.range?.offset, pub.document.source.indexOf("../interfaces/gone.md"));
			assert.strictEqual(result[1]?.range?.offset, pub.document.source.indexOf("../../escape.md"));
		}),
	);

	it.effect("publication-orphan when renders is not a list of { path }", () =>
		Effect.gen(function* () {
			const pub = publication(
				{ "x-okfit-surface": "../surfaces/readme.md", "x-okfit-renders": "x" },
				"x-okfit-surface: ../surfaces/readme.md\nx-okfit-renders: x\n",
			);
			const result = yield* run(bundleOf(surface, pub));
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0]?.code, "publication-orphan");
			assert.strictEqual(result[0]?.severity, "error");
			assert.include(result[0]?.message, "renders must be a list");
			assert.isDefined(result[0]?.range);
		}),
	);

	it.effect("publication-orphan when renders is an empty list", () =>
		Effect.gen(function* () {
			const pub = publication(
				{ "x-okfit-surface": "../surfaces/readme.md", "x-okfit-renders": [] },
				"x-okfit-surface: ../surfaces/readme.md\nx-okfit-renders: []\n",
			);
			const result = yield* run(bundleOf(surface, pub));
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0]?.code, "publication-orphan");
			assert.include(result[0]?.message, "renders must name at least one source");
			assert.isDefined(result[0]?.range);
		}),
	);

	it.effect("publication-orphan naming the actual type when surface resolves to a non-Surface concept", () =>
		Effect.gen(function* () {
			const a = yield* digestOf(sourceA);
			const pub = publication(
				{
					"x-okfit-surface": "../interfaces/b.md",
					"x-okfit-renders": [{ path: "../interfaces/a.md", body_sha256: a }],
				},
				`x-okfit-surface: ../interfaces/b.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n    body_sha256: ${a}\n`,
			);
			const result = yield* run(bundleOf(sourceA, sourceB, pub));
			assert.strictEqual(result.length, 1);
			assert.strictEqual(result[0]?.code, "publication-orphan");
			assert.include(result[0]?.message, "Interface");
			assert.include(result[0]?.message, "Surface");
		}),
	);

	it.effect("skips the surface check when surface is absent", () =>
		Effect.gen(function* () {
			const a = yield* digestOf(sourceA);
			const pub = publication(
				{ "x-okfit-renders": [{ path: "../interfaces/a.md", body_sha256: a }] },
				`x-okfit-renders:\n  - path: ../interfaces/a.md\n    body_sha256: ${a}\n`,
			);
			assert.deepStrictEqual(yield* run(bundleOf(sourceA, pub)), []);
		}),
	);

	describe("severity combinations", () => {
		// One stale source (drift) plus an unresolvable surface (orphan).
		const both = () =>
			publication(
				{
					"x-okfit-surface": "../surfaces/missing.md",
					"x-okfit-renders": [{ path: "../interfaces/a.md", body_sha256: STALE }],
				},
				`x-okfit-surface: ../surfaces/missing.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n    body_sha256: ${STALE}\n`,
			);
		const withLint = (lint: Partial<OkfitConfig["lint"]>): OkfitConfig => ({
			...OkfitConfig.DEFAULTS,
			lint: { ...OkfitConfig.DEFAULTS.lint, ...lint },
		});

		it.effect("default severities report both codes", () =>
			Effect.gen(function* () {
				const result = yield* run(bundleOf(sourceA, both()));
				assert.deepStrictEqual(
					result.map((d) => [d.code, d.severity]),
					[
						["publication-drift", "warning"],
						["publication-orphan", "error"],
					].sort(([a], [b]) => (a < b ? -1 : 1)),
				);
			}),
		);

		it.effect("drift off with orphan on reports only the orphan", () =>
			Effect.gen(function* () {
				const result = yield* run(bundleOf(sourceA, both()), withLint({ publication_drift: "off" }));
				assert.deepStrictEqual(
					result.map((d) => d.code),
					["publication-orphan"],
				);
			}),
		);

		it.effect("orphan off with drift on reports only the drift", () =>
			Effect.gen(function* () {
				const result = yield* run(bundleOf(sourceA, both()), withLint({ publication_orphan: "off" }));
				assert.deepStrictEqual(
					result.map((d) => d.code),
					["publication-drift"],
				);
			}),
		);

		it.effect("an override raises the severity of each code", () =>
			Effect.gen(function* () {
				const result = yield* run(
					bundleOf(sourceA, both()),
					withLint({ publication_drift: "error", publication_orphan: "warn" }),
				);
				assert.deepStrictEqual(
					result.map((d) => [d.code, d.severity]),
					[
						["publication-drift", "error"],
						["publication-orphan", "warning"],
					],
				);
			}),
		);
	});

	it.effect("returns [] for both codes when both are off", () =>
		Effect.gen(function* () {
			const pub = publication(
				{
					"x-okfit-surface": "../surfaces/missing.md",
					"x-okfit-renders": [{ path: "../interfaces/a.md", body_sha256: STALE }],
				},
				`x-okfit-surface: ../surfaces/missing.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n    body_sha256: ${STALE}\n`,
			);
			const config: OkfitConfig = {
				...OkfitConfig.DEFAULTS,
				lint: { ...OkfitConfig.DEFAULTS.lint, publication_drift: "off", publication_orphan: "off" },
			};
			// A Digest that dies on any use proves no digest work happens.
			const dying = Layer.succeed(
				Digest.Digest,
				new Proxy({} as Digest.Digest["Service"], {
					get: () => {
						throw new Error("Digest must not be used");
					},
				}),
			);
			const result = yield* Publications.lint(bundleOf(sourceA, pub), config).pipe(Effect.provide(dying));
			assert.deepStrictEqual(result, []);
		}),
	);

	it.effect("ignores concepts that are not Publications", () =>
		Effect.gen(function* () {
			const module = conceptAt(
				"modules/m.md",
				"Module",
				{ type: "Module", "x-okfit-renders": "x", "x-okfit-surface": "../nope.md" },
				"---\ntype: Module\nx-okfit-renders: x\nsurface: ../nope.md\n---\n\n# M\n",
			);
			assert.deepStrictEqual(yield* run(bundleOf(module)), []);
		}),
	);
});

describe("Publications.check", () => {
	/** What a finding says apart from its severity, which the runner puts back by code. */
	const said = (found: ReadonlyArray<Diagnostic>) =>
		found.map(({ file, code, message, range }) => ({ file, code, message, range }));

	const run = (bundle: LoadedBundle) =>
		Publications.lint(bundle, OkfitConfig.DEFAULTS).pipe(Effect.provide(NodeCrypto.layerDigest));

	const runCheck = (bundle: LoadedBundle) =>
		Publications.check
			.run({ root: bundle.root, file: undefined, values: { bundle }, now: DateTime.makeUnsafe(0) })
			.pipe(Effect.provide(NodeCrypto.layerDigest));

	it("is one memoized bundle check of the two publication codes that reads the bundle, and needs no outside state", () => {
		const { check } = Publications;
		assert.deepStrictEqual(
			[check.id, check.kind, check.scope, check.codes, check.status, check.refresh, check.requires],
			[
				"publications",
				"memoized",
				"bundle",
				["publication-drift", "publication-orphan"],
				"implemented",
				undefined,
				undefined,
			],
		);
		assert.deepStrictEqual(check.reads, { bundle: Facts.Bundle });
	});

	it.effect("equals the lint over a bundle with a stale source, an orphan surface and a clean publication", () =>
		Effect.gen(function* () {
			const a = yield* digestOf(sourceA);
			const stale = conceptAt(
				"publications/stale.md",
				"Publication",
				{
					type: "Publication",
					"x-okfit-surface": "../surfaces/readme.md",
					"x-okfit-renders": [{ path: "../interfaces/a.md", body: STALE }],
				},
				`---\ntype: Publication\nx-okfit-surface: ../surfaces/readme.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n    body: ${STALE}\n---\n\n# S\n`,
			);
			const orphan = conceptAt(
				"publications/orphan.md",
				"Publication",
				{
					type: "Publication",
					"x-okfit-surface": "../surfaces/missing.md",
					"x-okfit-renders": [{ path: "../interfaces/gone.md", body: a }],
				},
				`---\ntype: Publication\nx-okfit-surface: ../surfaces/missing.md\nx-okfit-renders:\n  - path: ../interfaces/gone.md\n    body: ${a}\n---\n\n# O\n`,
			);
			const clean = conceptAt(
				"publications/clean.md",
				"Publication",
				{
					type: "Publication",
					"x-okfit-surface": "../surfaces/readme.md",
					"x-okfit-renders": [{ path: "../interfaces/a.md", body: a }],
				},
				`---\ntype: Publication\nx-okfit-surface: ../surfaces/readme.md\nx-okfit-renders:\n  - path: ../interfaces/a.md\n    body: ${a}\n---\n\n# C\n`,
			);
			const bundle = bundleOf(sourceA, surface, stale, orphan, clean);
			const expected = yield* run(bundle);
			// control: the fixtures report both codes, and only the clean one is silent
			assert.deepStrictEqual(
				expected.map(({ file, code }) => `${file}:${code}`),
				[
					"publications/orphan.md:publication-orphan",
					"publications/orphan.md:publication-orphan",
					"publications/stale.md:publication-drift",
				],
			);
			assert.deepStrictEqual(said(yield* runCheck(bundle)), said(expected));
		}),
	);

	it.effect("says nothing of a bundle with no Publication", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* runCheck(bundleOf(sourceA, surface)), []);
		}),
	);
});
