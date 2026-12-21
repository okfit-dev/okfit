import { assert, describe, it } from "@effect/vitest";
import { Diagnostic, DiagnosticRange } from "@okfit/core";
import { Effect } from "effect";
import type { RenderedDiagnostic } from "../../src/render/sort.js";
import { collect, sort } from "../../src/render/sort.js";

const range = (offset: number): DiagnosticRange => DiagnosticRange.make({ offset, length: 1, line: 0, character: 0 });

describe("collect", () => {
	it.effect("tags conformance, lint and profile entries with their producer", () =>
		Effect.sync(() => {
			const conformance = [Diagnostic.make({ file: "a.md", code: "type-missing", severity: "error", message: "m1" })];
			const lint = [Diagnostic.make({ file: "b.md", code: "broken-links", severity: "warning", message: "m2" })];
			const profile = [
				Diagnostic.make({ file: "", code: "software-project/project-missing", severity: "error", message: "m3" }),
			];
			const result = collect(conformance, lint, profile);
			assert.deepStrictEqual(
				result.map((d) => d.source),
				["core.conformance", "core.lint", "profile"],
			);
			assert.strictEqual(result[0]?.file, "a.md");
			assert.strictEqual(result[1]?.code, "broken-links");
			assert.strictEqual(result[2]?.message, "m3");
		}),
	);

	it.effect("omits the range key entirely when a diagnostic carries none", () =>
		Effect.sync(() => {
			const [rendered] = collect(
				[Diagnostic.make({ file: "a.md", code: "type-missing", severity: "error", message: "m" })],
				[],
				[],
			);
			assert.isFalse(Object.hasOwn(rendered ?? {}, "range"));
		}),
	);

	it.effect("carries a present range through untouched, zero-based", () =>
		Effect.sync(() => {
			const [rendered] = collect(
				[],
				[
					Diagnostic.make({
						file: "a.md",
						code: "broken-links",
						severity: "warning",
						message: "m",
						range: range(4),
					}),
				],
				[],
			);
			assert.strictEqual(rendered?.range?.offset, 4);
		}),
	);

	it("takes a core-owned family's source from the code, and leaves every other lint finding core.lint", () => {
		const at = (code: Diagnostic["code"]) => Diagnostic.make({ file: "a.md", code, severity: "error", message: "m" });
		const result = collect([], [at("markdown/line-length"), at("broken-links"), at("type-missing")], []);
		assert.deepStrictEqual(
			result.map((d) => d.source),
			["markdown", "core.lint", "core.lint"],
		);
		// A conformance code that a caller lists as lint is tagged by its list, as before.
		assert.deepStrictEqual(
			collect([], [at("frontmatter-unclosed")], []).map((d) => d.source),
			["core.lint"],
		);
	});
});

describe("collect with a migration", () => {
	it.effect("tags migration findings source migrate and keeps their fix", () =>
		Effect.sync(() => {
			const result = collect(
				[],
				[],
				[],
				[
					{ file: "index.md", code: "okf-version-older", severity: "warning", message: "m", fix: "okf-version" },
					{ file: "a.md", code: "computation-locator", severity: "info", message: "n" },
				],
			);
			assert.deepStrictEqual(
				result.map((d) => [d.source, d.code, d.fix ?? null]),
				[
					["migrate", "okf-version-older", "okf-version"],
					["migrate", "computation-locator", null],
				],
			);
			// control: without a migration argument nothing is tagged migrate
			assert.deepStrictEqual(collect([], [], []), []);
		}),
	);
});

describe("sort", () => {
	const of = (file: string, code: string, r?: DiagnosticRange): RenderedDiagnostic => ({
		source: "core.lint",
		file,
		code,
		severity: "error",
		message: "m",
		...(r === undefined ? {} : { range: r }),
	});

	it.effect('orders file ascending, so a bundle-level ("") entry leads', () =>
		Effect.sync(() => {
			const result = sort([of("b.md", "z"), of("", "z"), of("a.md", "z")]);
			assert.deepStrictEqual(
				result.map((d) => d.file),
				["", "a.md", "b.md"],
			);
		}),
	);

	it.effect("within one file, range-less entries sort before ranged ones", () =>
		Effect.sync(() => {
			const result = sort([of("a.md", "z", range(0)), of("a.md", "y")]);
			assert.deepStrictEqual(
				result.map((d) => d.code),
				["y", "z"],
			);
			assert.isUndefined(result[0]?.range);
		}),
	);

	it.effect("ranged entries in one file order by range.offset ascending", () =>
		Effect.sync(() => {
			const result = sort([of("a.md", "z", range(9)), of("a.md", "y", range(1))]);
			assert.deepStrictEqual(
				result.map((d) => d.code),
				["y", "z"],
			);
		}),
	);

	it.effect("equal file and range order by code, plain code-unit comparison", () =>
		Effect.sync(() => {
			const result = sort([of("a.md", "b"), of("a.md", "A")]);
			assert.deepStrictEqual(
				result.map((d) => d.code),
				["A", "b"],
			);
		}),
	);

	it.effect("is stable: two entries with equal file, range and code keep their input order", () =>
		Effect.sync(() => {
			const first = of("a.md", "z");
			const second = of("a.md", "z");
			const result = sort([first, second]);
			assert.strictEqual(result[0], first);
			assert.strictEqual(result[1], second);
		}),
	);
});

describe("collect with a bundle", () => {
	const finding = (file: string) => Diagnostic.make({ file, code: "type-missing", severity: "error", message: "m" });

	it.effect("stamps the bundle on every producer's entries", () =>
		Effect.sync(() => {
			const profile = [
				Diagnostic.make({ file: "", code: "software-project/project-missing", severity: "error", message: "p" }),
			];
			const migration = [
				{ file: "index.md", code: "okf-version-older", severity: "info", message: "m", fix: "okf-version" },
			] as const;
			const result = collect([finding("a.md")], [finding("b.md")], profile, migration, "aa");
			assert.deepStrictEqual(
				result.map((d) => [d.source, d.bundle]),
				[
					["core.conformance", "aa"],
					["core.lint", "aa"],
					["profile", "aa"],
					["migrate", "aa"],
				],
			);
			// the other fields are untouched
			assert.strictEqual(result[3]?.fix, "okf-version");
		}),
	);

	it.effect("leaves the key out entirely when no bundle is given", () =>
		Effect.sync(() => {
			const [rendered] = collect([finding("a.md")], [], []);
			assert.isFalse(Object.hasOwn(rendered ?? {}, "bundle"));
		}),
	);
});

describe("sort across bundles", () => {
	const at = (file: string, bundle?: string): RenderedDiagnostic => ({
		source: "core.lint",
		file,
		code: "c",
		severity: "error",
		message: "m",
		...(bundle === undefined ? {} : { bundle }),
	});

	it.effect("puts findings of no bundle first, then groups by bundle name, then orders by K-17 within one", () =>
		Effect.sync(() => {
			const result = sort([at("a.md", "bb"), at("z.md", "aa"), at("zz.md"), at("a.md", "aa"), at("", "bb")]);
			assert.deepStrictEqual(
				result.map((d) => [d.bundle ?? null, d.file]),
				[
					[null, "zz.md"],
					["aa", "a.md"],
					["aa", "z.md"],
					["bb", ""],
					["bb", "a.md"],
				],
			);
		}),
	);
});
