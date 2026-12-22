import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { CheckStatusEntry } from "../../src/checks/status.js";
import { ContextCode } from "../../src/render/context.js";
import { JsonDiagnostic } from "../../src/render/json.js";
import { KNOWN_SOURCES, ReportSource } from "../../src/render/source.js";

describe("the published source", () => {
	it("is an open string whose description names every known value", () => {
		const schema = Schema.toJsonSchemaDocument(ReportSource).schema as Record<string, unknown>;
		assert.strictEqual(schema.type, "string");
		assert.isUndefined(schema.enum);
		for (const source of Object.keys(KNOWN_SOURCES)) assert.include(String(schema.description), `\`${source}\``);
	});

	it("is the one schema of a finding, a check and a code", () => {
		assert.strictEqual(JsonDiagnostic.fields.source, ReportSource);
		assert.strictEqual(CheckStatusEntry.fields.source, ReportSource);
		assert.strictEqual(ContextCode.fields.source, ReportSource);
	});

	it("pins the known values", () => {
		assert.deepStrictEqual(Object.keys(KNOWN_SOURCES), [
			"core.conformance",
			"core.lint",
			"profile",
			"migrate",
			"markdown",
		]);
	});
});
