import { assert, describe, it } from "@effect/vitest";
import { LineIndex } from "@effected/source";
import { Bundle, DiagnosticRange } from "@okfit/core";
import type { RenderedDiagnostic } from "@okfit/engine";
import { Effect } from "effect";
import { vi } from "vitest";
import { sourceIndexOf, toLspDiagnostic } from "../../src/convert/diagnostic.js";
import { toLspLocation, toLspRange } from "../../src/convert/range.js";

const SAMPLES: ReadonlyArray<readonly [string, string]> = [
	["empty", ""],
	["LF", "a\nb\n\nc"],
	["CRLF", "a\r\nb\r\n\r\nc"],
	["bare CR", "a\rb\r\rc"],
	["BOM", "\uFEFF---\ntype: Note\n---\nbody\n"],
	["astral", "\u{1F600} a\n\u{1F600}\u{1F600}\nb"],
	["no final newline", "# Title\n\nlast line"],
];

const base: RenderedDiagnostic = {
	source: "core.lint",
	file: "a.md",
	code: "broken-links",
	severity: "warning",
	message: "m",
};

describe("toLspRange over a shared index", () => {
	for (const [name, text] of SAMPLES) {
		it(`${name}: a line index answers what the text answers, for every range`, () => {
			const index = LineIndex.make(text);
			for (let offset = 0; offset <= text.length; offset++) {
				for (const length of [0, 1, 4]) {
					const range = DiagnosticRange.fromOffset(text, offset, length);
					assert.deepStrictEqual(toLspRange(index, range), toLspRange(text, range));
					assert.deepStrictEqual(
						toLspLocation("file:///a.md", index, range),
						toLspLocation("file:///a.md", text, range),
					);
					assert.deepStrictEqual(toLspDiagnostic({ ...base, range }, index), toLspDiagnostic({ ...base, range }, text));
				}
			}
		});
	}

	it.effect("converting many diagnostics over one index builds no index, over the text builds one each", () =>
		Effect.acquireUseRelease(
			Effect.sync(() => vi.spyOn(LineIndex, "make")),
			(spy) =>
				Effect.sync(() => {
					const text = "# T\n\n".concat("- item\n".repeat(60));
					const index = LineIndex.make(text);
					const ranges = Array.from({ length: 50 }, (_, at) => DiagnosticRange.fromIndex(index, 5 + at, 2));
					spy.mockClear();
					for (const range of ranges) toLspDiagnostic({ ...base, range }, index);
					assert.strictEqual(spy.mock.calls.length, 0);
					for (const range of ranges) toLspDiagnostic({ ...base, range }, text);
					assert.strictEqual(spy.mock.calls.length, 50);
				}),
			(spy) => Effect.sync(() => spy.mockRestore()),
		),
	);
});

describe("sourceIndexOf", () => {
	it("is the document's own index for a loaded concept, and undefined otherwise", () => {
		const text = "---\ntype: Note\n---\n\nbody\n";
		const bundle = Bundle.assemble(
			{ root: "/b", files: ["a.md"], walk: [], entries: [{ file: "a.md", text }] },
			new Map(),
		);
		const concept = [...bundle.concepts.values()][0];
		if (concept === undefined) return assert.fail("the sample must load as a concept");
		assert.strictEqual(sourceIndexOf(bundle, "a.md"), concept.document.lineIndex);
		assert.strictEqual(sourceIndexOf(bundle, "missing.md"), undefined);
		assert.strictEqual(sourceIndexOf(bundle, "dir/index.md"), undefined);
	});
});
