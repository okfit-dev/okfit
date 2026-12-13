import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, Layer, Path } from "effect";
import type { LoadedBundle } from "../src/Bundle.js";
import { Bundle } from "../src/Bundle.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { lintOf } from "./utils/lintChecks.js";

const load = (sources: Record<string, string>) => {
	const mount = "/repo/non-concept";
	const seed: Record<string, string> = {};
	for (const [relative, content] of Object.entries(sources)) seed[`${mount}/${relative}`] = content;
	return Effect.provide(Bundle.load({ root: mount }), Layer.mergeAll(MemoryFileSystem.layerWith(seed), Path.layer));
};

const withGlobs = (globs: ReadonlyArray<string>, lint: Record<string, "off" | "warn"> = {}): OkfitConfig =>
	OkfitConfig.merge(OkfitConfig.DEFAULTS, { bundle: { non_concepts: [...globs] }, lint, extensions: {} });

const unlisted = (bundle: LoadedBundle, config: OkfitConfig) =>
	lintOf(bundle, config)
		.filter((d) => d.code === "non-concept-unlisted")
		.map((d) => d.file);

const SOURCES = {
	"README.md": "# Readme\n",
	"notes.md": "# Notes\n",
	"docs/a/README.md": "# Nested\n",
	"typeless.md": "---\ntitle: No type\n---\n\n# Typeless\n",
	"concept.md": "---\ntype: Note\n---\n\n# Concept\n",
};

describe("non-concept-unlisted", () => {
	it.effect("is silent without a non_concepts key, while type-missing and frontmatter-missing still fire", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			assert.deepStrictEqual(unlisted(bundle, OkfitConfig.DEFAULTS), []);
			const loadCodes = bundle.diagnostics.map((d) => [d.file, d.code]).sort();
			assert.deepStrictEqual(loadCodes, [
				["README.md", "frontmatter-missing"],
				["docs/a/README.md", "frontmatter-missing"],
				["notes.md", "frontmatter-missing"],
				["typeless.md", "type-missing"],
			]);
		}),
	);

	it.effect("profile none with no key fires nothing, while type-missing still loads on the same file", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			const none = OkfitConfig.merge(OkfitConfig.DEFAULTS, { bundle: { profile: "none" }, extensions: {} });
			assert.deepStrictEqual(unlisted(bundle, none), []);
			assert.isTrue(bundle.diagnostics.some((d) => d.file === "typeless.md" && d.code === "type-missing"));
		}),
	);

	it.effect("fires on every typeless file no glob matches, and an empty list allows none", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			assert.deepStrictEqual(unlisted(bundle, withGlobs(["**/README.md"])).sort(), ["notes.md", "typeless.md"]);
			assert.deepStrictEqual(unlisted(bundle, withGlobs([])).sort(), [
				"README.md",
				"docs/a/README.md",
				"notes.md",
				"typeless.md",
			]);
		}),
	);

	it.effect("an empty non_concepts allows none, and the message says so (#482)", () =>
		Effect.gen(function* () {
			const bundle = yield* load({ "README.md": "# Readme\n" });
			const found = lintOf(bundle, withGlobs([])).filter((d) => d.code === "non-concept-unlisted");
			assert.strictEqual(
				found[0]?.message,
				"README.md is not a concept (no frontmatter) and [bundle] non_concepts is empty, so it allows no non-concept file; add frontmatter with a type, move it out of the bundle, or add a glob that matches it to non_concepts",
			);
			// control: a glob that matches silences it
			assert.deepStrictEqual(unlisted(bundle, withGlobs(["README.md"])), []);
		}),
	);

	it.effect("words the reason by the load diagnostic and keeps type-missing and frontmatter-missing unchanged", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			const config = withGlobs(["**/README.md", "**/AGENTS.md"]);
			const found = lintOf(bundle, config).filter((d) => d.code === "non-concept-unlisted");
			const byFile = Object.fromEntries(found.map((d) => [d.file, d.message]));
			assert.strictEqual(
				byFile["notes.md"],
				"notes.md is not a concept (no frontmatter) and matches no [bundle] non_concepts glob (**/README.md, **/AGENTS.md); add frontmatter with a type, move it out of the bundle, or list it in non_concepts",
			);
			assert.match(byFile["typeless.md"] ?? "", /\(no type\)/);
			assert.isTrue(found.every((d) => d.severity === "warning"));
			// R46: the listed README keeps its load diagnostic.
			assert.isTrue(bundle.diagnostics.some((d) => d.file === "README.md" && d.code === "frontmatter-missing"));
		}),
	);

	it.effect("copies the load diagnostic's range, and off silences only this code", () =>
		Effect.gen(function* () {
			const bundle = yield* load(SOURCES);
			const config = withGlobs([]);
			const loadDiagnostic = bundle.diagnostics.find((d) => d.file === "typeless.md");
			const lint = lintOf(bundle, config).find((d) => d.code === "non-concept-unlisted" && d.file === "typeless.md");
			assert.deepStrictEqual(lint?.range, loadDiagnostic?.range);
			const off = withGlobs([], { non_concept_unlisted: "off" });
			assert.deepStrictEqual(unlisted(bundle, off), []);
			assert.isTrue(bundle.diagnostics.length > 0);
			const stillThere = lintOf(bundle, off).map((d) => d.code);
			assert.isFalse(stillThere.includes("non-concept-unlisted"));
			assert.isTrue(stillThere.includes("type-missing") && stillThere.includes("frontmatter-missing"));
			assert.isTrue(
				lintOf(bundle, withGlobs([])).some((d) => d.code === "non-concept-unlisted"),
				"control: the same bundle fires with the lint on",
			);
		}),
	);

	it.effect("never fires on a typed concept, even one named README.md", () =>
		Effect.gen(function* () {
			const bundle = yield* load({ "README.md": "---\ntype: Note\n---\n\n# Typed\n", "notes.md": "# Notes\n" });
			assert.deepStrictEqual(unlisted(bundle, withGlobs([])), ["notes.md"]);
		}),
	);
});
