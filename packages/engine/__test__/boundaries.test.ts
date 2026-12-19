import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { SourceBoundary } from "@effected/workspaces/testing";
import { Effect } from "effect";

const SRC_ROOT = join(import.meta.dirname, "..", "src");
/**
 * The fact graph is not public: `src/index.ts` names no specifier of `@effected/facts`, the kit package that runs it. A
 * `forbidTokens` rule cannot do this (a token never matches inside a string, and a specifier is one), so it is a
 * `forbidImports` rule: an entry forbids its own specifier and every subpath of it.
 */
const FACTS_EXPORT_RULE = { forbidImports: ["@effected/facts"] };

/** K-9: no file under `src/` may import these three names from `@effected/app`. */
const APP_RULE = { forbidImportedNames: { from: "@effected/app", names: ["App", "AppStore", "AppCache"] } };

describe("@okfit/engine boundaries", () => {
	// `@effected/workspaces/testing`'s `SourceBoundary` replaces this
	// package's own hand-rolled comment-stripping `process` scanner (K-32):
	// its "process" rule already exempts `process.env.__PACKAGE_VERSION__`
	// -- the ONE token `version.ts` reads -- unconditionally (the bundler
	// substitutes it at build time), so this package's own allowlist can be
	// truly empty; no other file under `src/` may read `process` at all.
	it.effect(
		"no file under src/ reads `process` -- SourceBoundary's own `__PACKAGE_VERSION__` exemption covers version.ts",
		() =>
			Effect.gen(function* () {
				const fixtureFailures = SourceBoundary.verifyFixtures();
				assert.deepStrictEqual(fixtureFailures, []);
				const scan = yield* SourceBoundary.scan({
					root: SRC_ROOT,
					rules: ["process", "node:process", { forbidTokens: ["process.env.__PACKAGE_VERSION__"] }],
					// The bundler-substituted version token is confined to version.ts.
					allowRules: { forbidTokens: ["version.ts"] },
				});
				// Non-vacuity: an empty `root` glob or a typo'd path would
				// otherwise report a spotless boundary because nothing was
				// scanned at all.
				assert.isAbove(scan.files.length, 0);
				assert.deepStrictEqual(scan.violations, []);
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	// A positive control for the `"node:process"` rule: the `"process"` rule
	// alone misses a named/default/namespace import of the `node:process`
	// specifier (review finding I2), so this proves the second rule catches
	// what the first one does not.
	it("SourceBoundary.check flags a node:process import", () => {
		const offending = SourceBoundary.check("platform.ts", 'import { stdout } from "node:process";', ["node:process"]);
		assert.isAbove(offending.length, 0);
	});

	// K-9: `forbidImportedNames` forbids specific names from a module that is
	// otherwise legitimately imported -- `config/layer.ts` imports `AppConfig`
	// from `@effected/app`, so a whole-specifier `forbidImports` is not
	// available here. The lexer does not see a name taken from a dynamic
	// `import()` or `require()` call, nor a computed member (`m["App"]`); the
	// retired regex scanner did not see those either.
	it.effect("no file under src/ imports App, AppStore or AppCache from @effected/app (K-9)", () =>
		Effect.gen(function* () {
			const scan = yield* SourceBoundary.scan({ root: SRC_ROOT, rules: [APP_RULE] });
			assert.isAbove(scan.files.length, 0);
			assert.deepStrictEqual(scan.violations, []);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	// Positive controls: the rule fires on each import form and lets AppConfig through.
	it("the K-9 rule flags App in each import form and lets AppConfig through", () => {
		const flagged = (source: string) => SourceBoundary.check("x.ts", source, [APP_RULE]).length;
		assert.isAbove(flagged('import {\n\tApp,\n} from "@effected/app";'), 0);
		assert.isAbove(flagged('import { type AppCache, App as MyApp, AppStore } from "@effected/app";'), 0);
		assert.isAbove(flagged('import type { App } from "@effected/app";'), 0);
		assert.isAbove(flagged('export { App } from "@effected/app";'), 0);
		// A default import binds the module's `default` export, not `App`; only `names: ["default"]` forbids it.
		assert.strictEqual(flagged('import App, { AppConfig } from "@effected/app";'), 0);
		assert.isAbove(flagged('import * as m from "@effected/app";\nm.App;'), 0);
		assert.strictEqual(flagged('import { AppConfig } from "@effected/app";'), 0);
		assert.strictEqual(flagged('import { Effect } from "effect";'), 0);
	});

	// `effect/reactivity` is imported by no file of the workspace: the rule scans every package's `src/`, so it lives in
	// `@okfit/plugin`'s `reactivityBoundary.test.ts`.
	it("src/index.ts names no @effected/facts specifier", () => {
		const text = readFileSync(join(SRC_ROOT, "index.ts"), "utf8");
		// Non-vacuity: an emptied or moved barrel would otherwise pass for free.
		assert.isAbove(SourceBoundary.importSpecifiers(text).length, 0);
		assert.strictEqual(
			SourceBoundary.check("index.ts", text, [FACTS_EXPORT_RULE])
				.map((offence) => offence.label)
				.join("\n"),
			"",
		);
	});

	it("the index rule flags every form of an @effected/facts specifier and spares its neighbours", () => {
		const flagged = (source: string) => SourceBoundary.check("index.ts", source, [FACTS_EXPORT_RULE]).length;
		assert.isAbove(flagged('export * from "@effected/facts";'), 0);
		assert.isAbove(flagged('export { FactGraph } from "@effected/facts";'), 0);
		assert.isAbove(flagged('export type { Source } from "@effected/facts";'), 0);
		assert.isAbove(flagged('export * as Facts from "@effected/facts";'), 0);
		assert.isAbove(flagged('import "@effected/facts";'), 0);
		assert.strictEqual(flagged('export * from "./errors.js";'), 0);
		assert.strictEqual(flagged('export * from "@effected/factsheet";'), 0);
	});
});

/**
 * What the fact graph names and the public engine surface must not: a type from `src/facts/` in the built entry. `Source<`
 * is bounded on the left so a name that merely ends in it (`ConfigSource<...>`, in a comment) is not one.
 */
const FACT_GRAPH_NAMES =
	/\bSource<|\bSnapshotNode\b|\bRecomputed\b|\bFactFailure\b|\bAtomRegistry\b|\bEventOutcome\b|\bEngineShape\b|\bsnapshot\??:/g;

/** The built entry declaration: `pnpm build` writes it, and `pnpm test` builds first. */
const BUILT_ENTRY = join(import.meta.dirname, "..", "dist", "prod", "npm", "pkg", "index.d.ts");

describe("@okfit/engine public surface", () => {
	it("the built entry names no type of the fact graph", () => {
		const text = readFileSync(BUILT_ENTRY, "utf8");
		// Controls: the entry is the engine's own, and the search fires on what it looks for.
		assert.include(text, "makeEngine");
		assert.deepStrictEqual(
			"a: Source<A>; SnapshotNode; Recomputed; EventOutcome; EngineShape; readonly snapshot: () => X".match(
				FACT_GRAPH_NAMES,
			),
			["Source<", "SnapshotNode", "Recomputed", "EventOutcome", "EngineShape", "snapshot:"],
		);
		assert.deepStrictEqual(text.match(FACT_GRAPH_NAMES) ?? [], []);
	});

	it("the built entry exports the folder run recipe both front ends call", () => {
		const text = readFileSync(BUILT_ENTRY, "utf8");
		const exported = (name: string) => new RegExp(`export declare const ${name}\\b`).test(text);
		// Control: the search fails for a name the entry does not export.
		assert.isFalse(exported("noSuchRecipeStep"));
		for (const name of ["makeEngine", "resolveFolderSet", "runEntries", "openDocuments"]) {
			assert.isTrue(exported(name), name);
		}
	});
});

describe("@okfit/engine telemetry boundary", () => {
	// A library never installs an exporter: the front end that starts the process does (`@okfit/cli`'s `telemetry.ts`).
	const NO_EXPORTER = [{ forbidImports: ["effect/observability"] }];

	it.effect("no file under src/ imports effect/observability", () =>
		Effect.gen(function* () {
			const scan = yield* SourceBoundary.scan({ root: SRC_ROOT, rules: NO_EXPORTER });
			assert.isAbove(scan.files.length, 0);
			assert.deepStrictEqual(scan.violations, []);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it("the exporter rule flags the module and its subpaths, and spares the rest of effect", () => {
		for (const source of [
			'import { Otlp } from "effect/observability";',
			'import * as Otlp from "effect/observability/Otlp";',
			'const m = await import("effect/observability");',
		]) {
			assert.isAbove(SourceBoundary.check("a.ts", source, NO_EXPORTER).length, 0, source);
		}
		assert.lengthOf(SourceBoundary.check("a.ts", 'import { Effect } from "effect";', NO_EXPORTER), 0);
		assert.lengthOf(SourceBoundary.check("a.ts", 'import { Atom } from "effect/reactivity";', NO_EXPORTER), 0);
	});
});
