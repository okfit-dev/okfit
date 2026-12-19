import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Diagnostic, DiagnosticCode, DiagnosticRange, LintCode } from "../src/Diagnostic.js";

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
				"publication-drift",
				"publication-orphan",
				"surface-unmatched",
				"verified-drift",
				"actor-email",
				"verified-actor-unknown",
				"index-metadata-invalid",
				"entry-ignored",
				"value-malformed",
				"value-unknown",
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
				"reference-not-mounted",
				"reference-missing",
				"reference-undeclared",
				"reference-local-only",
				"config-misplaced-key",
				"config-local-tracked",
				"bundle-config-invalid",
				"shape-section-missing",
				"shape-section-order",
				"shape-section-content",
				"shape-section-unexpected",
				"shape-section-duplicate",
				"shape-lead-missing",
				"shape-section-words",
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
