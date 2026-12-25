import { assert, describe, it } from "@effect/vitest";
import { migrationRefusalText } from "../../src/index.js";

describe("migrationRefusalText", () => {
	const reason = "2 reference(s) still resolve only from the bundle root; fix them first or run without --only/targets";

	it("names no flag of the command line, and offers the whole-bundle run only to a narrowed one", () => {
		const text = (narrowed: boolean) =>
			migrationRefusalText({ reason, cause: { _tag: "ReferencesRemain", count: 2, narrowed } });
		assert.strictEqual(
			text(false),
			"2 reference(s) in the bundle still resolve only from its root, so the version is not declared; fix them first",
		);
		assert.strictEqual(text(true), `${text(false)}, or apply every safe fix of the bundle at once`);
	});

	it("is the reason for a cause whose reason reads the same everywhere", () => {
		assert.strictEqual(migrationRefusalText({ reason: "a.md is a link", cause: { _tag: "Linked" } }), "a.md is a link");
	});
});
