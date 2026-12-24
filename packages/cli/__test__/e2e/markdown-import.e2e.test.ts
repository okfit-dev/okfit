/**
 * @module-tag e2e
 */

import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";

describe("okfit markdown import", () => {
	it.effect("prints the tables and writes nothing", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() =>
				writeFile(join(sandbox.cwd, ".markdownlint.yaml"), "MD013: false\nMD024: {siblings_only: true}\n"),
			);
			const before = yield* Effect.promise(() => readdir(sandbox.cwd));
			const result = yield* runOkfit(["markdown", "import", ".markdownlint.yaml"], sandbox);
			assert.strictEqual(result.exitCode, 0);
			assert.strictEqual(result.stderr, "");
			assert.include(
				result.stdout,
				'[lint.markdown]\ndefault = "error"\nno_invisible_characters = "warn"\nline_length = "off"\n',
			);
			assert.include(result.stdout, "[markdown.rules.no-duplicate-heading]\nsiblings_only = true\n");
			assert.deepStrictEqual(yield* Effect.promise(() => readdir(sandbox.cwd)), before);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("stops at a config that is a program, without running it", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() =>
				writeFile(
					join(sandbox.cwd, ".markdownlint-cli2.mjs"),
					'import { writeFileSync } from "node:fs"; writeFileSync("ran", ""); export default {};',
				),
			);
			const result = yield* runOkfit(["markdown", "import", ".markdownlint-cli2.mjs"], sandbox);
			assert.strictEqual(result.exitCode, 64);
			assert.strictEqual(result.stdout, "");
			assert.match(result.stderr, /^error: Cannot import .*does not run a markdownlint config/);
			assert.notInclude(yield* Effect.promise(() => readdir(sandbox.cwd)), "ran");
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
