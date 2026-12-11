import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { DateTime, Effect, Layer, Option, Path, Schema } from "effect";
import type { BundleRead, LoadedBundle, ParsedFile } from "../src/Bundle.js";
import { Bundle } from "../src/Bundle.js";
import type { AnyCheck } from "../src/Check.js";
import { CoreChecks } from "../src/CoreChecks.js";
import { Derive } from "../src/Derive.js";
import type { LintCode } from "../src/Diagnostic.js";
import { Diagnostic } from "../src/Diagnostic.js";
import type { FactKey } from "../src/Facts.js";
import { Facts } from "../src/Facts.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { OkfVersion } from "../src/OkfVersion.js";
import { Validate, loadTimeLint } from "../src/Validate.js";

const NOW = DateTime.makeUnsafe("2026-12-10T00:00:00Z");
const ROOT = "/repo/bundle-level";

const note = (extra = "") => `---\ntype: Note\n${extra}---\n\n# Note\n`;

/** One file per kind of finding: the bundle-level lints, and every load-time code a document's parse can raise. */
const SOURCES: Record<string, string> = {
	// index-metadata-invalid: a title that is not a string; the root declares 0.3, the config says 0.2.
	"index.md": '---\nokf_version: "0.3"\ntitle: 5\n---\n\n# Index\n',
	// log-frontmatter.
	"log.md": "---\ntitle: Log\n---\n\n# Log\n",
	// frontmatter-missing, type-missing.
	"nofront.md": "# No frontmatter\n",
	"notype.md": "---\ntitle: No type\n---\n\n# No type\n",
	// A conformance finding (R4): it is no check's.
	"unclosed.md": "---\ntype: Note\n",
	// value-unknown, value-malformed, entry-ignored, family-invalid, legacy-timestamp, computation-runtime-missing.
	"unknown.md": note("status: bogus\n"),
	"malformed.md": note("tags:\n  - fine\n  - 5\n"),
	"entry.md": note("sources:\n  - author: human:ada\n"),
	"family.md": note("x-okfit-integrity: nope\n"),
	"legacy.md": note("timestamp: 2026-09-02T00:00:00Z\n"),
	"computation.md": "---\ntype: Attested Computation\nstatus: stable\n---\n\n# Attested\n\nNo computation.\n",
	// missing-index: `loose` and `deep` and `deep/inner` have no index.md; `kept` has one that did not load.
	"loose/inner.md": note(),
	"deep/inner/x.md": note(),
	"kept/index.md": "---\nokf_version: [\n---\n\n# Kept\n",
	"kept/y.md": note(),
	// actor-email in the document.
	"email.md": note("generated:\n  by: human:ada@example.com\n  at: 2026-01-01T00:00:00Z\n"),
};

const CONFIG = OkfitConfig.merge(
	OkfitConfig.DEFAULTS,
	Schema.decodeUnknownSync(OkfitConfig)({
		okf_version: "0.2",
		mystery: "kept",
		other: 1,
		actors: { humans: ["human:ada", "human:eve@example.com", "human:bob@example.org"] },
	}),
);
const CONFIG_PATH = "/repo/okfit.toml";

const load = (sources: Record<string, string>) => {
	const seed: Record<string, string> = {};
	for (const [relative, content] of Object.entries(sources)) seed[`${ROOT}/${relative}`] = content;
	return Effect.provide(Bundle.load({ root: ROOT }), Layer.mergeAll(MemoryFileSystem.layerWith(seed), Path.layer));
};

const documentsOf = (bundle: LoadedBundle, sources: Record<string, string>): ReadonlyArray<ParsedFile> =>
	bundle.files.filter((file) => file.endsWith(".md")).map((file) => Bundle.parseFile(file, sources[file] ?? ""));

const shown = (entry: Diagnostic) => ({
	file: entry.file,
	code: entry.code,
	message: entry.message,
	range: entry.range,
});

/** The value of each fact a bundle check reads, as the engine serves it. */
const factValue = (
	key: FactKey<unknown>,
	bundle: LoadedBundle,
	config: OkfitConfig,
	file: string | undefined,
	walk: ReadonlyArray<Diagnostic>,
): unknown => {
	if (key === Facts.Document) return Bundle.parseFile(file ?? "", "");
	if (key === Facts.ConfigFile)
		return { extensionKeys: Object.keys(config.extensions), okfVersion: config.okf_version, path: CONFIG_PATH };
	if (key === Facts.DeclaredVersion) return OkfVersion.declared(bundle);
	if (key === Facts.Actors) return config.actors;
	if (key === Facts.Layout) return Derive.layout(bundle);
	if (key === Facts.Walk) return walk;
	throw new Error(`no value for ${key.name}`);
};

const runBundle = (check: AnyCheck, bundle: LoadedBundle, config = CONFIG, walk: ReadonlyArray<Diagnostic> = []) =>
	check.run({
		root: bundle.root,
		file: undefined,
		values: Object.fromEntries(
			Object.entries(check.reads).map(([name, key]) => [name, factValue(key, bundle, config, undefined, walk)]),
		),
		now: NOW,
	});

const runDocument = (check: AnyCheck, parsed: ParsedFile) =>
	check.run({ root: ROOT, file: parsed.file, values: { document: parsed }, now: NOW });

describe("the bundle-level core checks", () => {
	it.effect("each reports what its lint rule reports: same findings, messages and order", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			const lint = Validate.lint(bundle, CONFIG, { now: NOW, configPath: CONFIG_PATH });
			const cases: ReadonlyArray<readonly [AnyCheck, LintCode, (entry: Diagnostic) => boolean]> = [
				[CoreChecks.configUnknownKey, "config-unknown-key", () => true],
				[CoreChecks.configOkfVersionStale, "config-okf-version-stale", () => true],
				[CoreChecks.actorEmailConfig, "actor-email", (entry) => entry.file === ""],
				[CoreChecks.missingIndex, "missing-index", () => true],
			];
			for (const [check, code, wanted] of cases) {
				const expected = lint.filter((entry) => entry.code === code && wanted(entry)).map(shown);
				const actual = (yield* runBundle(check, bundle)).map(shown);
				// Non-vacuity: every code has findings in the fixture bundle.
				assert.isAbove(expected.length, 0, `${code} has a finding to compare`);
				assert.deepStrictEqual(actual, expected, code);
			}
			// Spot checks on what the fixture is meant to raise.
			assert.deepStrictEqual(
				lint.filter((entry) => entry.code === "missing-index").map((entry) => entry.file),
				["deep/index.md", "deep/inner/index.md", "loose/index.md"],
			);
		}),
	);

	it.effect("config-okf-version-stale follows the fact's two inputs: the stated and the declared version", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			const run = (okfVersion: string | undefined, declared: Option.Option<string>, path: string | undefined) =>
				CoreChecks.configOkfVersionStale.run({
					root: ROOT,
					file: undefined,
					values: { configFile: { extensionKeys: [], okfVersion, path }, declared },
					now: NOW,
				});
			assert.deepStrictEqual(yield* run(undefined, Option.some("0.3"), undefined), []);
			assert.deepStrictEqual(yield* run("0.3", Option.none(), undefined), []);
			assert.deepStrictEqual(yield* run("0.3", Option.some("0.3"), undefined), []);
			// Not a <major>.<minor> version on one side: compared as written.
			assert.lengthOf(yield* run("0.3", Option.some("0.3.0"), undefined), 1);
			const named = yield* run("0.2", Option.some("0.3"), CONFIG_PATH);
			assert.lengthOf(named, 1);
			assert.include(named[0]?.message ?? "", `in ${CONFIG_PATH}`);
			const unnamed = yield* run("0.2", Option.some("0.3"), undefined);
			assert.include(unnamed[0]?.message ?? "", "in the config");
			assert.strictEqual(bundle.root, ROOT);
		}),
	);

	it.effect("actor-email has a config half and a document half under two ids, one code", () =>
		Effect.gen(function* () {
			assert.strictEqual(CoreChecks.actorEmailConfig.id, "actor-email-config");
			assert.strictEqual(CoreChecks.actorEmailDocument.id, "actor-email-document");
			assert.deepStrictEqual(CoreChecks.actorEmailConfig.codes, ["actor-email"]);
			const bundle = yield* load(SOURCES);
			const config = yield* runBundle(CoreChecks.actorEmailConfig, bundle);
			assert.deepStrictEqual(
				config.map((entry) => [entry.file, entry.code]),
				[
					["", "actor-email"],
					["", "actor-email"],
				],
			);
			assert.deepStrictEqual(yield* runBundle(CoreChecks.actorEmailConfig, bundle, OkfitConfig.DEFAULTS), []);
		}),
	);

	it.effect("reads the narrow facts the brief names, at bundle scope, and is memoized", () =>
		Effect.sync(() => {
			const reads = (check: AnyCheck) =>
				Object.values(check.reads)
					.map((key) => key.name)
					.sort();
			assert.deepStrictEqual(reads(CoreChecks.configUnknownKey), ["ConfigFile"]);
			assert.deepStrictEqual(reads(CoreChecks.configOkfVersionStale), ["ConfigFile", "DeclaredVersion"]);
			assert.deepStrictEqual(reads(CoreChecks.actorEmailConfig), ["Actors"]);
			assert.deepStrictEqual(reads(CoreChecks.missingIndex), ["Layout"]);
			assert.deepStrictEqual(reads(CoreChecks.loadWalk), ["Walk"]);
			assert.deepStrictEqual(reads(CoreChecks.loadDocument), ["Document"]);
			for (const check of [
				CoreChecks.configUnknownKey,
				CoreChecks.configOkfVersionStale,
				CoreChecks.actorEmailConfig,
				CoreChecks.missingIndex,
				CoreChecks.loadWalk,
			]) {
				assert.strictEqual(check.scope, "bundle", check.id);
				assert.strictEqual(check.kind, "memoized", check.id);
				assert.strictEqual(check.status, "implemented", check.id);
			}
			assert.strictEqual(CoreChecks.loadDocument.scope, "document");
			assert.strictEqual(CoreChecks.loadDocument.kind, "memoized");
			assert.deepStrictEqual(CoreChecks.configUnknownKey.codes, ["config-unknown-key"]);
			assert.deepStrictEqual(CoreChecks.configOkfVersionStale.codes, ["config-okf-version-stale"]);
			assert.deepStrictEqual(CoreChecks.missingIndex.codes, ["missing-index"]);
		}),
	);
});

describe("Derive.layout", () => {
	it.effect("names the files, the directories that owe an index and the index files a read refused", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			const layout = Derive.layout(bundle);
			assert.deepStrictEqual(layout.files, bundle.files);
			assert.deepStrictEqual([...layout.indexDirs], Derive.indexDirectories(bundle));
			assert.deepStrictEqual([...layout.readChangedIndexes], []);
		}),
	);
});

describe("the load-time checks", () => {
	it.effect("load-document reports each document's lint-coded parse findings as the load gave them, in order", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			const documents = documentsOf(bundle, SOURCES);
			const walkCodes = new Set<string>(CoreChecks.loadWalk.codes);
			const expected = loadTimeLint(bundle, () => "warning").filter((entry) => !walkCodes.has(entry.code));
			const actual = (yield* Effect.forEach(documents, (parsed) =>
				runDocument(CoreChecks.loadDocument, parsed),
			)).flat();
			// Every code the check declares has a finding here (non-vacuity), and the order is the load's.
			assert.deepStrictEqual(
				[...new Set(actual.map((entry) => entry.code))].sort(),
				[...CoreChecks.loadDocument.codes].sort(),
			);
			assert.deepStrictEqual(actual.map(shown), expected.map(shown));
			// R4: a conformance finding is no check's.
			assert.isTrue(bundle.diagnostics.some((entry) => entry.code === "frontmatter-unclosed"));
			assert.isFalse(actual.some((entry) => entry.code === "frontmatter-unclosed"));
		}),
	);

	it("load-document and load-walk together declare every lint code a load can give, once each", () => {
		const all = [...CoreChecks.loadDocument.codes, ...CoreChecks.loadWalk.codes];
		assert.strictEqual(new Set(all).size, all.length);
		assert.deepStrictEqual([...CoreChecks.loadWalk.codes].sort(), [
			"read-changed",
			"symlink-escape",
			"walk-unreadable",
		]);
		assert.deepStrictEqual(
			[...CoreChecks.loadDocument.codes].sort(),
			[
				"computation-runtime-missing",
				"entry-ignored",
				"family-invalid",
				"frontmatter-missing",
				"index-metadata-invalid",
				"legacy-timestamp",
				"log-frontmatter",
				"type-missing",
				"value-malformed",
				"value-unknown",
			].sort(),
		);
	});

	it.effect("load-walk reports the walk's findings and the refused reads, in the load's order", () =>
		Effect.gen(function* () {
			const refused = Diagnostic.make({
				file: "gone.md",
				code: "read-changed",
				severity: "warning",
				message: "changed while it was read",
			});
			const read: BundleRead = {
				root: ROOT,
				files: ["a.md", "gone.md"],
				walk: [
					Diagnostic.make({
						file: "locked",
						code: "walk-unreadable",
						severity: "warning",
						message: "could not be read",
					}),
					Diagnostic.make({ file: "leak.md", code: "symlink-escape", severity: "warning", message: "leaves" }),
				],
				entries: [
					{ file: "a.md", text: note() },
					{ file: "gone.md", refused },
				],
			};
			const bundle = Bundle.assemble(read, new Map());
			const walk = [...read.walk, refused];
			const expected = loadTimeLint(bundle, () => "warning");
			assert.deepStrictEqual(
				expected.map((entry) => entry.code),
				["walk-unreadable", "symlink-escape", "read-changed"],
			);
			assert.deepStrictEqual(
				(yield* runBundle(CoreChecks.loadWalk, bundle, CONFIG, walk)).map(shown),
				expected.map(shown),
			);
			// A conformance-coded entry is dropped here as well.
			const conformance = Diagnostic.make({
				file: "x.md",
				code: "frontmatter-unclosed",
				severity: "error",
				message: "x",
			});
			assert.deepStrictEqual(yield* runBundle(CoreChecks.loadWalk, bundle, CONFIG, [conformance]), []);
		}),
	);

	it.effect("loadTimeLint leaves out the codes it is told to skip, and Validate.lint passes the skip on", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			const all = loadTimeLint(bundle, () => "warning");
			assert.isAbove(all.length, 3);
			const skip = new Set<LintCode>(["value-unknown", "type-missing"]);
			const left = loadTimeLint(bundle, () => "warning", skip);
			assert.deepStrictEqual(left.map(shown), all.filter((entry) => !skip.has(entry.code as LintCode)).map(shown));
			// The rules keep running; only the load-time group shrinks.
			const lint = Validate.lint(bundle, CONFIG, { skip });
			assert.isFalse(lint.some((entry) => skip.has(entry.code as LintCode)));
			assert.isTrue(lint.some((entry) => entry.code === "legacy-timestamp"));
			// Moving every load-time code leaves the coarse lint with none.
			const every = new Set<LintCode>([...CoreChecks.loadDocument.codes, ...CoreChecks.loadWalk.codes] as LintCode[]);
			const bare = Validate.lint(bundle, CONFIG, { skip: every });
			const loadCodes = new Set<string>(every);
			assert.isFalse(bare.some((entry) => loadCodes.has(entry.code)));
		}),
	);
});
