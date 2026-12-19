import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { findWorkspaceRootSync } from "@effected/workspaces";
import { nodeSyncOps } from "@effected/workspaces/node-sync";
import { SourceBoundary } from "@effected/workspaces/testing";
import { Effect, FileSystem, Path } from "effect";

const WORKSPACE = findWorkspaceRootSync(import.meta.dirname, nodeSyncOps) ?? assert.fail("no workspace root found");

/** A span is `Module.operation`: a capitalised module, a dot, a lower-case operation. */
const SPAN_NAME = /^[A-Z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/;

/**
 * The string literal that opens a `fn(` call (`Effect.fn`, or `E.fn` under an alias) or a call that names a span:
 * `withSpan(`, `withSpanScoped(`, `makeSpan(`, `makeSpanScoped(` or `useSpan(`.
 */
const SPAN_CALL =
	/(?:\b[A-Za-z_$][\w$]*\.fn|\b(?:withSpan|withSpanScoped|makeSpan|makeSpanScoped|useSpan))\(\s*(["'`])([^"'`]*)\1/g;

/** Every span name `source` opens with a string literal; a name that sits in a comment is not one. */
const spanNamesIn = (source: string): ReadonlyArray<string> =>
	[...SourceBoundary.stripComments(source).matchAll(SPAN_CALL)].map((match) => match[2] ?? "");

/** The names that break the rule, as `name` strings. */
const misnamed = (names: ReadonlyArray<string>): ReadonlyArray<string> => names.filter((name) => !SPAN_NAME.test(name));

describe("every span is named Module.operation", () => {
	it.effect("each Effect.fn and withSpan name under packages/*/src matches the pattern", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const files = yield* fs.glob("packages/*/src/**/*.{ts,tsx}", { root: WORKSPACE });
			assert.isAbove(files.length, 100, "the glob found too few source files to prove anything");
			// The braces matched both extensions: the CLI's Ink screens are `.tsx`.
			assert.isTrue(
				files.some((file) => file.endsWith(".tsx")),
				"the glob found no .tsx file",
			);
			const found: Array<{ readonly file: string; readonly name: string }> = [];
			for (const file of files) {
				const source = yield* fs.readFileString(path.join(WORKSPACE, file));
				for (const name of spanNamesIn(source)) found.push({ file, name });
			}
			// Non-vacuity: a collector that stopped seeing calls would pass the rule below for free.
			assert.isAbove(found.length, 70);
			// The one span the engine opens with `Effect.makeSpan` is found, in whichever file now opens it: a collector that
			// misses that call fails here, and a file move does not.
			assert.isTrue(
				found.some(({ name }) => name === "Validate.run"),
				`the scan did not find Validate.run, which the engine opens with Effect.makeSpan (it was last in packages/engine/src/engine/bundleStep.ts); scanned ${files.length} files`,
			);
			// Joined, so a failure prints each offending name beside its file instead of an elided array.
			assert.strictEqual(
				found
					.filter(({ name }) => misnamed([name]).length > 0)
					.map(({ file, name }) => `${file}: ${name}`)
					.join("\n"),
				"",
			);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	// Positive and negative controls over the collector itself, no filesystem: the scan above is not clean because
	// the collector cannot see a name.
	it("the collector reports a name that breaks the rule and spares one that keeps it", () => {
		const source = [
			'export const a = Effect.fn("okfit/verify/runVerify")(function* () {});',
			'export const b = Effect.fn("readRules")(function* () {});',
			'export const c = x.pipe(Effect.withSpan("lower.case"));',
			"export const d = Effect.fn(",
			'\t"Good.name",',
			")(function* () {});",
			'export const f = E.fn("okfit/aliased/name")(function* () {});',
			'export const e = x.pipe(Effect.withSpan("Verify.runVerify", { attributes: { n: 1 } }));',
			'export const g = Effect.makeSpan("Validate.run", { attributes: { n: 1 } });',
			'export const h = Effect.makeSpan("lower.case");',
			"export const i = Effect.makeSpan(",
			'\t"badName",',
			");",
			'// Effect.fn("commented/out") is no span',
			'/* Effect.withSpan("also/commented") */',
		].join("\n");
		const names = spanNamesIn(source);
		assert.deepStrictEqual(names, [
			"okfit/verify/runVerify",
			"readRules",
			"lower.case",
			"Good.name",
			"okfit/aliased/name",
			"Verify.runVerify",
			"Validate.run",
			"lower.case",
			"badName",
		]);
		assert.deepStrictEqual(misnamed(names), [
			"okfit/verify/runVerify",
			"readRules",
			"lower.case",
			"okfit/aliased/name",
			"lower.case",
			"badName",
		]);
		// The control the scan above leans on for `Validate.run`: a makeSpan call alone is found, whatever file holds it.
		assert.deepStrictEqual(spanNamesIn('Effect.makeSpan("X.y")'), ["X.y"]);
		assert.deepStrictEqual(misnamed(["Checkouts.declare", "SyncIndex.writeOrCompare", "Cli.printDiagnostics"]), []);
	});
});
