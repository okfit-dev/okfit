import { assert, describe, it } from "@effect/vitest";
import { MarkdownDocument } from "@effected/markdown";
import { LineIndex } from "@effected/source";
import { Effect, Result, Schema } from "effect";
import { Diagnostic, DiagnosticCode, DiagnosticRange, LintCode } from "../src/Diagnostic.js";
import { OPTIONS } from "../src/internal/reserved.js";

const decodeCode = Schema.decodeUnknownEffect(DiagnosticCode);

describe("DiagnosticRange", () => {
	it("fromOffset recomputes line and character from the file text (D-14)", () => {
		const text = "---\ntype: Note\n---\n";
		const range = DiagnosticRange.fromOffset(text, 4, 4);
		assert.strictEqual(range.offset, 4);
		assert.strictEqual(range.length, 4);
		assert.strictEqual(range.line, 1);
		assert.strictEqual(range.character, 0);
	});

	describe("a shared line index answers exactly what fromOffset answers", () => {
		const fragments = [
			"\n",
			"\r\n",
			"\r",
			"\u2028",
			"\u2029",
			"\u0085",
			"\f",
			"\v",
			"a",
			"bc",
			"\u{1F600}",
			" ",
			"\uFEFF",
			"---\n",
		];
		/** A deterministic spread of texts over the line-break and width shapes, from a seeded generator. */
		const generated = (count: number): ReadonlyArray<string> => {
			let seed = 0x2545f491;
			// The high bits: the low bit of this generator alternates, so a modulo over it makes only half the pairs reachable.
			const next = (): number => {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				return seed >>> 16;
			};
			return Array.from({ length: count }, (_, at) => {
				const parts = Array.from({ length: next() % 14 }, () => fragments[next() % fragments.length] ?? "");
				// Every fifth text opens a frontmatter fence, so the block-start shapes are reached.
				return (at % 5 === 0 ? "---\n" : "").concat(parts.join(""));
			});
		};
		const samples: ReadonlyArray<readonly [string, string]> = [
			["empty", ""],
			["LF", "a\nb\n\nc"],
			["CRLF", "a\r\nb\r\n\r\nc"],
			["bare CR", "a\rb\r\rc"],
			["mixed breaks", "a\r\nb\rc\nd\r\n"],
			["BOM", "\uFEFF---\ntype: Note\n---\nbody\n"],
			["astral", "\u{1F600} a\n\u{1F600}\u{1F600}\nb"],
			["no final newline", "# Title\n\nlast line"],
			["final newline", "# Title\n\nlast line\n"],
			["U+2028", "a\u2028b\nc"],
			...generated(60).map((text, at) => [`generated ${at}`, text] as const),
		];

		for (const [name, text] of samples) {
			it(`${name}: every offset from -1 to length + 3`, () => {
				const index = LineIndex.make(text);
				const parsed = MarkdownDocument.parseResult(text, OPTIONS);
				if (Result.isFailure(parsed)) return assert.fail("the sample must parse");
				assert.strictEqual(parsed.success.source, text);
				for (let offset = -1; offset <= text.length + 3; offset++) {
					const expected = DiagnosticRange.fromOffset(text, offset, 5);
					assert.deepStrictEqual(DiagnosticRange.fromIndex(index, offset, 5), expected);
					assert.deepStrictEqual(DiagnosticRange.fromDocument(parsed.success, offset, 5), expected);
				}
			});
		}

		it("keeps the RangeError of a non-integer offset", () => {
			const index = LineIndex.make("a\nb");
			assert.throws(() => DiagnosticRange.fromOffset("a\nb", 1.5, 1), RangeError);
			assert.throws(() => DiagnosticRange.fromIndex(index, 1.5, 1), RangeError);
		});

		it("fromDocument reads the document's own index, so a second call over one document builds nothing", () => {
			const parsed = MarkdownDocument.parseResult("# T\n\n- a\n- b\n", OPTIONS);
			if (!Result.isSuccess(parsed)) return assert.fail("the sample must parse");
			assert.strictEqual(parsed.success.lineIndex, parsed.success.lineIndex);
			assert.deepStrictEqual(
				DiagnosticRange.fromDocument(parsed.success, 9, 3),
				DiagnosticRange.fromOffset(parsed.success.source, 9, 3),
			);
		});
	});
});

describe("Diagnostic", () => {
	it.effect("every conformance and lint code decodes through the union", () =>
		Effect.gen(function* () {
			assert.strictEqual(yield* decodeCode("type-missing"), "type-missing");
			assert.strictEqual(yield* decodeCode("stale"), "stale");
			assert.strictEqual((yield* Effect.flip(decodeCode("not-a-code")))._tag, "SchemaError");
		}),
	);
	it.effect("decodes every LintCode member, including status-missing and source-resource-missing", () =>
		Effect.gen(function* () {
			const codes = [
				"broken-links",
				"missing-index",
				"unknown-type",
				"required-key-missing",
				"field-value-unknown",
				"require-verified-unmet",
				"verified-before-change",
				"family-invalid",
				"computation-runtime-missing",
				"footnote-source-unknown",
				"footnote-undefined",
				"log-frontmatter",
				"actor-prefix-unknown",
				"legacy-timestamp",
				"config-unknown-key",
				"stale",
				"walk-unreadable",
				"read-changed",
				"generated-at-drift",
				"status-missing",
				"source-resource-missing",
				"generated-missing",
				"surface-unmatched",
				"verified-drift",
				"actor-email",
				"verified-actor-unknown",
				"index-metadata-invalid",
				"entry-ignored",
				"value-malformed",
				"value-unknown",
				"resource-changed",
				"resource-ignored",
				"resource-untracked",
				"resource-outside-project",
				"superseded-by-orphan",
				"superseded-by-unresolved",
				"frontmatter-missing",
				"type-missing",
				"symlink-escape",
				"non-concept-unlisted",
				"computation-missing",
				"generated-at-future",
				"config-okf-version-stale",
				"scaffold-invalid",
				"reference-not-mounted",
				"reference-missing",
				"reference-undeclared",
				"reference-local-only",
				"config-misplaced-key",
				"config-local-tracked",
				"private-concept-named",
				"checkout-unsettled",
				"bundle-config-invalid",
				"profile-unloadable",
				"profile-contract-unsupported",
				"profile-code-skipped",
				"plugin-unloadable",
				"plugin-contract-unsupported",
				"plugin-not-loaded",
				"plugin-definition-clash",
				"shape-section-missing",
				"shape-section-order",
				"shape-section-content",
				"shape-section-unexpected",
				"shape-section-duplicate",
				"shape-lead-missing",
				"shape-section-words",
				"style-avoid",
				"style-sentence-length",
				"hard-wrapped-paragraph",
				"cited-concept-missing",
				"override-unmatched",
				"path-hidden-character",
				"suppression-unused",
				"suppression-invalid",
				"secret-detected",
				"markdown-rules-unloadable",
				"markdown-rules-skipped",
			];
			assert.deepStrictEqual([...codes].sort(), [...LintCode.literals].sort());
			for (const code of codes) {
				assert.strictEqual(yield* decodeCode(code), code);
			}
		}),
	);
	it("isConformance is true only for a ConformanceCode member (D-32/D-33)", () => {
		const conformance = Diagnostic.make({
			file: "a.md",
			code: "frontmatter-unclosed",
			severity: "error",
			message: "x",
		});
		const lint = Diagnostic.make({ file: "a.md", code: "stale", severity: "info", message: "x" });
		assert.isTrue(Diagnostic.isConformance(conformance));
		assert.isFalse(Diagnostic.isConformance(lint));
		assert.isFalse(
			"range" in Diagnostic.make({ file: "", code: "config-unknown-key", severity: "warning", message: "x" }),
		);
	});
});
