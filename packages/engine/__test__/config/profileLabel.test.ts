import { assert, describe, it } from "@effect/vitest";
import { profileLabel } from "../../src/config/resolve.js";

describe("profileLabel", () => {
	it("is a name as written, or the table's one key with its kind, or says the table is unresolved", () => {
		assert.strictEqual(profileLabel("software-project"), "software-project");
		assert.strictEqual(profileLabel({ path: "tools/profile" }), "path:tools/profile");
		assert.strictEqual(profileLabel({ package: "@acme/okfit-profile" }), "package:@acme/okfit-profile");
		assert.strictEqual(profileLabel({}), "(unresolved profile table)");
		assert.strictEqual(profileLabel({ path: "a", package: "b" }), "(unresolved profile table)");
	});
});
