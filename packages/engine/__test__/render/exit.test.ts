import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { forDiagnostics, tally } from "../../src/render/exit.js";
import type { RenderedDiagnostic } from "../../src/render/sort.js";

const of = (source: RenderedDiagnostic["source"], severity: RenderedDiagnostic["severity"]): RenderedDiagnostic => ({
	source,
	severity,
	file: "a.md",
	code: "x",
	message: "m",
});

describe("tally", () => {
	it.effect("counts each source/severity combination independently", () =>
		Effect.sync(() => {
			const t = tally([
				of("core.conformance", "error"),
				of("core.lint", "error"),
				of("core.lint", "warning"),
				of("core.lint", "info"),
				of("profile", "error"),
			]);
			assert.deepStrictEqual(t, {
				conformanceErrors: 1,
				lintErrors: 1,
				lintWarnings: 1,
				lintInfo: 1,
				profileErrors: 1,
			});
		}),
	);

	it.effect("a warning or info severity never increments an error count, for any source", () =>
		Effect.sync(() => {
			const t = tally([of("core.conformance", "warning"), of("profile", "info"), of("profile", "warning")]);
			assert.strictEqual(t.conformanceErrors, 0);
			assert.strictEqual(t.lintErrors, 0);
			assert.strictEqual(t.profileErrors, 0);
		}),
	);

	it.effect("a profile warning or info is counted as a lint one is: the summary reports every warning and info", () =>
		Effect.sync(() => {
			const t = tally([
				of("profile", "warning"),
				of("profile", "warning"),
				of("profile", "info"),
				of("core.lint", "warning"),
				of("core.lint", "info"),
			]);
			assert.deepStrictEqual(t, {
				conformanceErrors: 0,
				lintErrors: 0,
				lintWarnings: 3,
				lintInfo: 2,
				profileErrors: 0,
			});
			// Control: a profile error stays its own count, and is in no lint count.
			assert.deepStrictEqual(tally([of("profile", "error")]), {
				conformanceErrors: 0,
				lintErrors: 0,
				lintWarnings: 0,
				lintInfo: 0,
				profileErrors: 1,
			});
		}),
	);

	it.effect("an empty diagnostic list tallies to all zeros", () =>
		Effect.sync(() => {
			assert.deepStrictEqual(tally([]), {
				conformanceErrors: 0,
				lintErrors: 0,
				lintWarnings: 0,
				lintInfo: 0,
				profileErrors: 0,
			});
		}),
	);

	it("counts a core-owned family's findings as lint, and its error exits 1", () => {
		const found = [of("markdown", "error"), of("markdown", "warning"), of("markdown", "info")];
		assert.deepStrictEqual(tally(found), {
			conformanceErrors: 0,
			lintErrors: 1,
			lintWarnings: 1,
			lintInfo: 1,
			profileErrors: 0,
		});
		assert.strictEqual(forDiagnostics(found), 1);
		// Control: without the error the run passes.
		assert.strictEqual(forDiagnostics(found.slice(1)), 0);
	});
});

describe("forDiagnostics", () => {
	it.effect("a conformance error wins tier 2 even alongside a co-occurring lint error", () =>
		Effect.sync(() => {
			assert.strictEqual(forDiagnostics([of("core.conformance", "error"), of("core.lint", "error")]), 2);
		}),
	);

	it.effect("a lint error alone is tier 1", () =>
		Effect.sync(() => {
			assert.strictEqual(forDiagnostics([of("core.lint", "error")]), 1);
		}),
	);

	it.effect("a profile error alone lands in tier 1, same as a lint error (K-7)", () =>
		Effect.sync(() => {
			assert.strictEqual(forDiagnostics([of("profile", "error")]), 1);
		}),
	);

	it.effect("warnings and info alone never move the exit code off 0, from a profile as from core", () =>
		Effect.sync(() => {
			assert.strictEqual(
				forDiagnostics([of("core.lint", "warning"), of("core.lint", "info"), of("core.conformance", "warning")]),
				0,
			);
			assert.strictEqual(forDiagnostics([of("profile", "warning"), of("profile", "info")]), 0);
			// Control: the same warning beside a profile error is tier 1.
			assert.strictEqual(forDiagnostics([of("profile", "warning"), of("profile", "error")]), 1);
		}),
	);

	it.effect("no diagnostics at all is tier 0", () =>
		Effect.sync(() => {
			assert.strictEqual(forDiagnostics([]), 0);
		}),
	);

	it.effect("migrate entries never count, whatever their severity (R50)", () =>
		Effect.sync(() => {
			assert.strictEqual(forDiagnostics([of("migrate", "warning"), of("migrate", "info"), of("migrate", "error")]), 0);
			// control: the same list with a lint error beside it is tier 1
			assert.strictEqual(forDiagnostics([of("migrate", "warning"), of("core.lint", "error")]), 1);
			assert.strictEqual(tally([of("migrate", "error")]).lintErrors, 0);
		}),
	);
});
