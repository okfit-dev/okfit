import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { SourceBoundary } from "@effected/workspaces/testing";
import { Effect } from "effect";

const SRC_ROOT = join(import.meta.dirname, "..", "src");
const FACTS_ROOT = join(SRC_ROOT, "facts");

/**
 * The fact graph is pure: it reaches no platform, no other workspace package and no kit package, and nothing outside
 * its own folder. `./errors.js` and `./snapshot.js` between its own files are fine; `../` and deeper are not. This
 * denylist names what a reader expects to be refused; the allowlist below is what actually bounds the folder.
 */
const FACTS_RULE = {
	forbidImports: ["node:*", ...builtinModules, "@okfit/*", "@effected/*", "@effect/*", "../*"],
};

/**
 * The only specifiers the fact graph may import: `effect`, a subpath of it, and a sibling file. The kit folds a relative
 * specifier's `.` and `..` segments before it matches, so `./../x.js` is `../x.js` and `"./*"` does not admit it.
 */
const FACTS_ALLOW_RULE = { allowImports: ["effect", "./*"] };

/**
 * The fact graph is not public yet: `src/index.ts` names no specifier under `./facts`. A `forbidTokens` rule cannot do
 * this (a token never matches inside a string, and a specifier is one), so it is a `forbidImports` rule: an entry
 * forbids its own specifier and every subpath of it.
 */
const FACTS_EXPORT_RULE = { forbidImports: ["./facts"] };

/** K-9: no file under `src/` may import these three names from `@effected/app`. */
const APP_RULE = { forbidImportedNames: { from: "@effected/app", names: ["App", "AppStore", "AppCache"] } };

/**
 * The engine names no profile: a built-in profile reaches it only as a value the front end hands to the resolver, so
 * `src/` imports neither of the built-in subpaths of `@okfit/profiles`.
 */
const BUILTIN_PROFILE_RULE = { forbidImports: ["@okfit/profiles/software-project", "@okfit/profiles/builtin"] };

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

	it.effect("no file under src/ imports a built-in profile, and none names `software-project` in a string", () =>
		Effect.gen(function* () {
			const scan = yield* SourceBoundary.scan({ root: SRC_ROOT, rules: [BUILTIN_PROFILE_RULE] });
			assert.isAbove(scan.files.length, 0);
			assert.deepStrictEqual(scan.violations, []);
			// A token rule never reads inside a string, so a profile named in a literal is looked for as text.
			const named = scan.files.filter((file) =>
				/["']software-project["']/.test(readFileSync(join(SRC_ROOT, file), "utf8")),
			);
			assert.deepStrictEqual(named, []);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it("the built-in profile rule flags both subpaths and lets the package root through", () => {
		const flagged = (source: string) => SourceBoundary.check("x.ts", source, [BUILTIN_PROFILE_RULE]).length;
		assert.isAbove(flagged('import { manifest } from "@okfit/profiles/software-project";'), 0);
		assert.isAbove(flagged('import { BUILTIN_PROFILES } from "@okfit/profiles/builtin";'), 0);
		assert.isAbove(flagged('export * from "@okfit/profiles/builtin";'), 0);
		assert.strictEqual(flagged('import { Trust } from "@okfit/profiles";'), 0);
	});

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

	// The first confinement rule, `effect/reactivity` only in the fact graph, scans every package's `src/`; it lives in
	// `@okfit/plugin`'s `reactivityBoundary.test.ts` for that reason. The two rules below stay with this package.
	it.effect("the fact graph imports nothing but effect, its subpaths and its own files", () =>
		Effect.gen(function* () {
			const scan = yield* SourceBoundary.scan({ root: FACTS_ROOT, rules: [FACTS_RULE, FACTS_ALLOW_RULE] });
			// Non-vacuity: a moved folder would otherwise scan nothing and pass.
			assert.isAbove(scan.files.length, 0);
			// Joined, so a failure prints the offending files instead of an elided array.
			assert.strictEqual(scan.violations.join("\n"), "");
			// Non-vacuity: the allowlist is judged over imports the folder really makes.
			const imported = scan.files.flatMap((file) =>
				SourceBoundary.importSpecifiers(readFileSync(join(FACTS_ROOT, file), "utf8")),
			);
			assert.include(imported, "effect/reactivity");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it("the facts allowlist flags a third-party, an escaping and a look-alike specifier and lets the permitted ones through", () => {
		const flagged = (source: string) => SourceBoundary.check("facts/x.ts", source, [FACTS_ALLOW_RULE]).length;
		assert.isAbove(flagged('import x from "lodash";'), 0);
		assert.isAbove(flagged('import { y } from "lodash/fp";'), 0);
		assert.isAbove(flagged('export * from "../other.js";'), 0);
		assert.isAbove(flagged('import "./../other.js";'), 0);
		assert.isAbove(flagged('import { z } from "effectful";'), 0);
		assert.isAbove(flagged('const m = await import("zod");'), 0);
		assert.strictEqual(
			flagged(
				'import { Equal } from "effect";\nimport { Atom } from "effect/reactivity";\nimport type { A } from "./errors.js";\nimport "./sub/../b.js";',
			),
			0,
		);
	});

	it("the facts rule flags every kind of outside import and lets the fact graph's own imports through", () => {
		const flagged = (source: string) => SourceBoundary.check("facts/x.ts", source, [FACTS_RULE]).length;
		assert.isAbove(flagged('import { readFileSync } from "node:fs";'), 0);
		assert.isAbove(flagged('import { readFileSync } from "fs";'), 0);
		assert.isAbove(flagged('import { cwd } from "node:process";'), 0);
		assert.isAbove(flagged('import { Bundle } from "@okfit/core";'), 0);
		assert.isAbove(flagged('import { Glob } from "@effected/glob";'), 0);
		assert.isAbove(flagged('import { NodeServices } from "@effect/platform-node";'), 0);
		assert.isAbove(flagged('import { Now } from "../validate/run.js";'), 0);
		assert.isAbove(flagged('import { x } from "../../errors.js";'), 0);
		assert.strictEqual(flagged('import { FactFailure } from "./errors.js";'), 0);
		assert.strictEqual(flagged('import type { SnapshotNode } from "./snapshot.js";'), 0);
		assert.strictEqual(flagged('import { Equal, Result } from "effect";'), 0);
		assert.strictEqual(flagged('import { Atom, AtomRegistry } from "effect/reactivity";'), 0);
	});

	// `make({ loopWalk })` is for the fact graph's own tests: it turns loop detection off so the recompute bound is
	// what ends a loop. No engine code may reach for it. The control below proves the rule matches the option key.
	const LOOP_WALK_RULE = { forbidTokens: ["loopWalk"] };

	it.effect("no file outside facts names loopWalk", () =>
		Effect.gen(function* () {
			const scan = yield* SourceBoundary.scan({ root: SRC_ROOT, rules: [LOOP_WALK_RULE], allow: ["facts/**"] });
			// Non-vacuity: files were scanned, and the facts folder is what the allowance exempted.
			assert.isAbove(scan.files.length, 0);
			assert.isAbove(scan.allowed.length, 0);
			assert.isTrue(scan.allowed.every((file) => file.startsWith("facts/")));
			assert.strictEqual(scan.violations.join("\n"), "");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it("the loopWalk rule flags the option and spares a neighbouring name", () => {
		const flagged = (source: string) => SourceBoundary.check("engine/x.ts", source, [LOOP_WALK_RULE]).length;
		assert.isAbove(flagged("const g = make({ loopWalk: false });"), 0);
		assert.isAbove(flagged("options.loopWalk;"), 0);
		assert.strictEqual(flagged("const g = make({ walk: false });"), 0);
		assert.strictEqual(flagged("// loopWalk is for tests"), 0);
	});

	it("src/index.ts names no ./facts specifier", () => {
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

	it("the index rule flags every form of a ./facts specifier and spares its neighbours", () => {
		const flagged = (source: string) => SourceBoundary.check("index.ts", source, [FACTS_EXPORT_RULE]).length;
		assert.isAbove(flagged('export * from "./facts/FactGraph.js";'), 0);
		assert.isAbove(flagged('export { make } from "./facts/FactGraph.js";'), 0);
		assert.isAbove(flagged('export type { Source } from "./facts/FactGraph.js";'), 0);
		assert.isAbove(flagged('export * as FactGraph from "./facts/index.js";'), 0);
		assert.isAbove(flagged('import "./facts/errors.js";'), 0);
		assert.strictEqual(flagged('export * from "./errors.js";'), 0);
		assert.strictEqual(flagged('export * from "./factsheet.js";'), 0);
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
