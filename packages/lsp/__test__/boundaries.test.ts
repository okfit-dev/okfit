import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { SourceBoundary } from "@effected/workspaces/testing";
import { Effect } from "effect";

const SRC_ROOT = join(import.meta.dirname, "..", "src");

/** Reads one `src/`-relative file's raw text, for computing an expected waiver below. */
const readSrc = (file: string): string => readFileSync(join(SRC_ROOT, file), "utf8");

describe("@okfit/lsp boundaries", () => {
	/**
	 * `@effected/workspaces/testing`'s `SourceBoundary` expresses this
	 * package's whole `src/` boundary (`CLAUDE.md`'s Rules section) in ONE
	 * scan. Two kit features make that possible:
	 *
	 * - `allowRules` (not `allow`) waives one NAMED rule per file, leaving
	 *   every other rule still enforced on it. `main.ts` is exempt from
	 *   `process`/`node:process` (it owns the process boundary) but stays
	 *   checked for `stdout-write`/`console-stdout` like every other file --
	 *   `allow` could not express that split, since it would have exempted
	 *   `main.ts` from a stray `console.log` or `.write()` call too.
	 * - `"console-stdout"` spares a member access to `console.error`/`.warn`/
	 *   `.trace`/`.assert` (Node's own stderr-routed methods). This package's
	 *   own policy only needs `.error` spared; the extra three are simply
	 *   never triggered by anything under `src/` (confirmed below by this
	 *   scan's own `scan.violations` staying empty).
	 *
	 * `"stdout-write"` itself needs no `allowRules` entry for `main.ts`'s bare
	 * `process.stdout` handle (passed to `makeReferenceTransport` as a stream
	 * object): it flags an actual `<name>.write(` call, in any form, and never
	 * a bare reference -- so "may hold the handle, must never call `.write()`
	 * on it" falls out of the rule's own definition with nothing to waive.
	 *
	 * `{ forbidImports: ["vscode-languageserver"] }` with its own
	 * `allowRules.forbidImports` entry expresses "only these files import
	 * `vscode-languageserver`" -- `forbidImports` matches a specifier that
	 * equals an entry OR is a subpath of one, so it catches both the bare
	 * `"vscode-languageserver"` import and the `"vscode-languageserver/node"`
	 * subpath `protocol/reference.ts` uses, and (per
	 * `SourceBoundary.importSpecifiers`) a type-only import too, which is why
	 * `protocol/types.ts` needs the same waiver despite never loading the
	 * library at runtime.
	 *
	 * Nothing in this package's boundary is left inexpressible: the whole
	 * policy is one `SourceBoundary.scan` call plus the positive controls
	 * below, which prove the rules discriminate rather than pass vacuously.
	 */
	it.effect("expresses this package's whole src/ boundary in one scan", () =>
		Effect.gen(function* () {
			const fixtureFailures = SourceBoundary.verifyFixtures();
			assert.deepStrictEqual(fixtureFailures, []);

			const scan = yield* SourceBoundary.scan({
				root: SRC_ROOT,
				rules: [
					"process",
					"node:process",
					"stdout-write",
					"console-stdout",
					{ forbidImports: ["vscode-languageserver"] },
					{ forbidTokens: ["process.env.__PACKAGE_VERSION__"] },
				],
				allowRules: {
					forbidTokens: ["version.ts"],
					process: ["bin.ts", "main.ts"],
					"node:process": ["bin.ts", "main.ts"],
					forbidImports: ["protocol/reference.ts", "main.ts", "protocol/types.ts"],
				},
			});

			// Non-vacuity: an empty `root` glob or a typo'd path would otherwise
			// report a spotless boundary because nothing was scanned at all.
			assert.isAbove(scan.files.length, 0);
			assert.deepStrictEqual(scan.violations, []);

			// The waiver can't go stale silently: pin exactly what it waives,
			// computed from the allowlisted files' own text rather than a
			// hardcoded line/column list, so a real edit to any of their
			// process reads or library imports moves this expectation in
			// lockstep -- while still failing the moment `allowRules` starts
			// waiving a `stdout-write` or `console-stdout` offence it never
			// should (neither rule has an `allowRules` entry above, so any
			// such offence would show up in `scan.violations` instead, which
			// the assertion above already pins to `[]`).
			const expectedWaived = [
				...(["bin.ts", "main.ts"] as const).flatMap((file) =>
					SourceBoundary.check(file, readSrc(file), ["process", "node:process"]),
				),
				...(["protocol/reference.ts", "main.ts", "protocol/types.ts"] as const).flatMap((file) =>
					SourceBoundary.check(file, readSrc(file), [{ forbidImports: ["vscode-languageserver"] }]),
				),
				...SourceBoundary.check("version.ts", readSrc("version.ts"), [
					{ forbidTokens: ["process.env.__PACKAGE_VERSION__"] },
				]),
			].map((offence) => offence.label);
			assert.isAbove(expectedWaived.length, 0);
			assert.deepStrictEqual(scan.waived.map((offence) => offence.label).toSorted(), expectedWaived.toSorted());
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it("looks for no path inside an error: a failed folder's `site.path` is the one answer", () => {
		const probes = (source: string): boolean => /["']path["'] in\b/.test(source);
		const files = readdirSync(SRC_ROOT, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));
		assert.include(files, join("session", "registry.ts"));
		assert.deepStrictEqual(
			files.filter((file) => probes(readSrc(file))),
			[],
		);
		assert.isTrue(probes('"path" in state.error ? state.error.path : undefined'));
	});

	// Positive controls, over the raw scanner (no filesystem): each proves its
	// rule discriminates a real disallowed read/write/import from an
	// allowlisted or spared one, rather than the scan above passing vacuously.

	it("SourceBoundary.check flags a bare process read and any node:process import outside the allowlist", () => {
		assert.isAbove(SourceBoundary.check("features/hover.ts", "const x = process.argv;", ["process"]).length, 0);
		assert.isAbove(
			SourceBoundary.check("features/hover.ts", 'import { env } from "node:process";', ["node:process"]).length,
			0,
		);
		assert.deepStrictEqual(
			SourceBoundary.check("version.ts", 'process.env.__PACKAGE_VERSION__ ?? "0.0.0";', ["process"]),
			[],
		);
	});

	it("SourceBoundary.check flags a stdout.write call, in any form, but spares a bare process.stdout reference", () => {
		assert.isAbove(SourceBoundary.check("main.ts", 'process.stdout.write("x");', ["stdout-write"]).length, 0);
		assert.isAbove(
			SourceBoundary.check("features/hover.ts", "const { stdout } = process; stdout.write(x);", ["stdout-write"])
				.length,
			0,
		);
		assert.deepStrictEqual(
			SourceBoundary.check("main.ts", "const streams = { output: process.stdout };", ["stdout-write"]),
			[],
		);
	});

	it("SourceBoundary.check flags console.log/info/debug/table and a bare console reference, but spares console.error", () => {
		assert.isAbove(SourceBoundary.check("features/hover.ts", "console.log(1);", ["console-stdout"]).length, 0);
		assert.isAbove(SourceBoundary.check("features/hover.ts", "const c = console;", ["console-stdout"]).length, 0);
		assert.deepStrictEqual(SourceBoundary.check("features/hover.ts", "console.error(1);", ["console-stdout"]), []);
	});

	it("SourceBoundary.check flags a vscode-languageserver import (and its subpaths) with no file-level exception -- only `scan`'s allowRules waives it", () => {
		assert.isAbove(
			SourceBoundary.check("features/hover.ts", 'import { Connection } from "vscode-languageserver";', [
				{ forbidImports: ["vscode-languageserver"] },
			]).length,
			0,
		);
		assert.isAbove(
			SourceBoundary.check("protocol/reference.ts", 'import { createConnection } from "vscode-languageserver/node";', [
				{ forbidImports: ["vscode-languageserver"] },
			]).length,
			0,
		);
	});
});

/** `telemetry.ts` is the one file of this package that may import the exporter. */
const EXPORTER_RULE = { forbidImports: ["effect/observability"] };

/** Where `telemetry.ts` can be named from this package's folders: here, one folder up and two up. */
const TELEMETRY_SPECIFIERS = ["./telemetry.js", "../telemetry.js", "../../telemetry.js"];

/** `telemetry.ts` is loaded by a dynamic import from `main.ts` only: no file imports it statically. */
const STATIC_TELEMETRY_RULE = { forbidImports: TELEMETRY_SPECIFIERS, forms: ["static"] } as const;

/** The inverse: a dynamic `import("./telemetry.js")` is allowed in `main.ts` and nowhere else. */
const DYNAMIC_TELEMETRY_RULE = { forbidImports: TELEMETRY_SPECIFIERS, forms: ["dynamic"] } as const;

/** The registration of the telemetry's exit hook with the guard, however the call is wrapped. */
const REGISTRATION = /guard\.useBeforeExit\(\s*telemetry\.beforeExit\s*\)/;

describe("@okfit/lsp telemetry boundaries", () => {
	// The exporter is confined to `telemetry.ts`, and `telemetry.ts` is never imported statically, so a run that asks
	// for no export never loads it. Both are `forbidImports` rules: a token rule never matches inside a string.
	it.effect("effect/observability is imported only by telemetry.ts", () =>
		Effect.gen(function* () {
			const scan = yield* SourceBoundary.scan({
				root: SRC_ROOT,
				rules: [EXPORTER_RULE],
				allowRules: { forbidImports: ["telemetry.ts"] },
			});
			assert.isAbove(scan.files.length, 0);
			assert.deepStrictEqual(scan.violations, []);
			// Non-vacuity: the file the exemption names exists and does import the exporter.
			assert.isAbove(SourceBoundary.check("telemetry.ts", readSrc("telemetry.ts"), [EXPORTER_RULE]).length, 0);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it("the exporter rule flags the module and its subpaths, and spares the rest of effect", () => {
		for (const source of [
			'import { Otlp } from "effect/observability";',
			'import * as Otlp from "effect/observability/Otlp";',
			'const m = await import("effect/observability");',
		]) {
			assert.isAbove(SourceBoundary.check("features/hover.ts", source, [EXPORTER_RULE]).length, 0, source);
		}
		assert.lengthOf(SourceBoundary.check("a.ts", 'import { FetchHttpClient } from "effect/http";', [EXPORTER_RULE]), 0);
	});

	// Two scans, because `allowRules` waives a key for every `{ forbidImports }` rule at once: no file imports
	// `./telemetry.js` statically, `main.ts` included, and no file but `main.ts` imports it dynamically. The waived
	// offences of the second scan are the dynamic imports `main.ts` makes, so `main.ts` loads it exactly once.
	it.effect("no file imports ./telemetry.js statically, and main.ts loads it with exactly one dynamic import", () =>
		Effect.gen(function* () {
			const statics = yield* SourceBoundary.scan({ root: SRC_ROOT, rules: [STATIC_TELEMETRY_RULE] });
			assert.isAbove(statics.files.length, 0);
			assert.deepStrictEqual(statics.violations, []);
			const dynamics = yield* SourceBoundary.scan({
				root: SRC_ROOT,
				rules: [DYNAMIC_TELEMETRY_RULE],
				allowRules: { forbidImports: ["main.ts"] },
			});
			assert.isAbove(dynamics.files.length, 0);
			assert.deepStrictEqual(dynamics.violations, []);
			assert.deepStrictEqual(
				dynamics.waived.map((offence) => offence.file),
				["main.ts"],
			);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it("each rule flags its own form of ./telemetry.js and spares the other", () => {
		const flagged = (source: string, rule: typeof STATIC_TELEMETRY_RULE | typeof DYNAMIC_TELEMETRY_RULE): number =>
			SourceBoundary.check("features/x.ts", source, [rule]).length;
		for (const source of [
			'import { telemetry } from "./telemetry.js";',
			'import * as Telemetry from "./telemetry.js";',
			'import "./telemetry.js";',
			'export { telemetry } from "./telemetry.js";',
			'import { telemetry } from "../telemetry.js";',
			'import { telemetry } from "../../telemetry.js";',
			// A named-import list that wraps over several lines, the form a formatter produces for a long list.
			'import {\n\ttelemetry,\n\tother,\n} from "./telemetry.js";',
		]) {
			assert.isAbove(flagged(source, STATIC_TELEMETRY_RULE), 0, source);
			assert.strictEqual(flagged(source, DYNAMIC_TELEMETRY_RULE), 0, source);
		}
		const dynamic = 'const { telemetry } = await import("./telemetry.js");';
		assert.isAbove(flagged(dynamic, DYNAMIC_TELEMETRY_RULE), 0);
		assert.strictEqual(flagged(dynamic, STATIC_TELEMETRY_RULE), 0);
		// A comment names neither, and a neighbouring file name is not the module.
		assert.strictEqual(flagged('// import { telemetry } from "./telemetry.js";', STATIC_TELEMETRY_RULE), 0);
		assert.strictEqual(flagged('import { x } from "./telemetry-other.js";', STATIC_TELEMETRY_RULE), 0);
	});

	// A guard exit runs no finalizer, so `guard.useBeforeExit(telemetry.beforeExit)` is the only thing that flushes the
	// exporter on one. No e2e can show that flush today (no span ends before the server connects, and a crash once
	// serving is only logged), so the wiring is held in the source: the gate, the dynamic import, the registration and
	// the server start are all in `main.ts`, in that order, with one registration. A mutant that drops the line, or
	// moves it after `runMain`, fails; so does one that stops providing the layer.
	it("main.ts registers telemetry.beforeExit with the guard once, behind the gate and before the server starts", () => {
		const main = SourceBoundary.stripComments(readSrc("main.ts"));
		const gate = main.search(/telemetryRequested\(process\.env\)/);
		const load = main.search(/\bimport\(\s*["']\.\/telemetry\.js["']\s*\)/);
		const register = main.search(REGISTRATION);
		const start = main.search(/NodeRuntime\.runMain\(/);
		for (const [name, index] of [
			["the gate", gate],
			["the dynamic import", load],
			["the registration", register],
			["the server start", start],
		] as const) {
			assert.isAtLeast(index, 0, `${name} is missing from main.ts`);
		}
		assert.strictEqual(main.match(/guard\.useBeforeExit\(/g)?.length, 1);
		assert.isTrue(gate < load, "the import sits behind the gate");
		assert.isTrue(load < register, "the hook comes from the loaded module");
		assert.isTrue(register < start, "the hook is registered before the server starts");
		// A registered hook with no layer provided flushes nothing.
		assert.match(main, /Layer\.provideMerge\(\s*telemetry\?\.layer\b/);
	});

	it("the registration pattern tells a registration from its neighbours", () => {
		assert.match("guard.useBeforeExit(telemetry.beforeExit);", REGISTRATION);
		assert.match("guard.useBeforeExit(\n\ttelemetry.beforeExit\n);", REGISTRATION);
		assert.notMatch("guard.useBeforeExit(other.beforeExit);", REGISTRATION);
		assert.notMatch(SourceBoundary.stripComments("// guard.useBeforeExit(telemetry.beforeExit);"), REGISTRATION);
	});
});

describe("@okfit/lsp e2e hermeticity", () => {
	// The e2e spawn helpers hand the child an explicit `env` and nothing else, which is what keeps an `OTEL_*` or
	// `OKFIT_TRACE_LEVEL` exported in a developer's shell out of every run. `extendEnv` would merge the parent's
	// environment back in, so no e2e file may set it (comments, which explain the rule, are stripped first).
	it("no e2e file sets extendEnv", () => {
		const root = join(import.meta.dirname, "e2e");
		const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => /\.(?:ts|mjs)$/.test(file));
		assert.isAbove(files.length, 0);
		for (const file of files) {
			const code = SourceBoundary.stripComments(readFileSync(join(root, file), "utf8"));
			assert.notMatch(code, /\bextendEnv\b/, `${file} sets extendEnv`);
		}
	});
});
