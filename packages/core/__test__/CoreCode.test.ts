import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { CORE_CODE_NAMESPACES, MarkdownCode, coreNamespaceOf } from "../src/CoreCode.js";
import { Diagnostic, DiagnosticCode } from "../src/Diagnostic.js";
import { reservedNamespaceReason } from "../src/Namespace.js";
import { Plugin } from "../src/Plugin.js";

const MALFORMED = [
	"markdown/",
	"markdown/MD013",
	"markdown/a/b",
	"markdown/default",
	"markdown/line_length",
	"markdown",
];

describe("the core-owned code namespaces", () => {
	it("pins the families, their sources and their report order", () => {
		assert.deepStrictEqual(CORE_CODE_NAMESPACES, [{ name: "markdown", source: "markdown" }]);
		assert.isTrue(Object.isFrozen(CORE_CODE_NAMESPACES));
	});

	it("are all reserved, so no plugin can take one", () => {
		for (const { name } of CORE_CODE_NAMESPACES) assert.isString(reservedNamespaceReason(name), name);
	});

	it("find the family of a well-formed code only", () => {
		assert.strictEqual(coreNamespaceOf("markdown/line-length")?.name, "markdown");
		for (const code of [...MALFORMED, "markdowns/x", "recipes/x", "broken-links", "security/leak"]) {
			assert.isUndefined(coreNamespaceOf(code), code);
		}
	});
});

describe("MarkdownCode", () => {
	it("is a diagnostic code and never a plugin's code", () => {
		assert.isTrue(Schema.is(MarkdownCode)("markdown/line-length"));
		assert.isTrue(Schema.is(DiagnosticCode)("markdown/line-length"));
		assert.isFalse(Plugin.isCode("markdown/line-length"));
		const made = Diagnostic.make({ file: "a.md", code: "markdown/line-length", severity: "warning", message: "m" });
		assert.isFalse(Diagnostic.isConformance(made));
	});

	it("refuses a markdownlint id, a second slash, a snake key and the reserved name", () => {
		for (const code of MALFORMED) assert.isFalse(Schema.is(DiagnosticCode)(code), code);
	});
});
