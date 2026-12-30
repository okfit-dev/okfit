import { assert, describe, it } from "@effect/vitest";
import { RepositoryConfigRefusedError } from "../../src/provenance/RepositoryGit.js";
import { refusedCheckoutFinding } from "../../src/validate/refusedCheckout.js";

describe("refusedCheckoutFinding", () => {
	const refused = new RepositoryConfigRefusedError({ directory: "/work/mounts/knowledge", keys: ["core.fsmonitor"] });

	it("is one error finding on the bundle root naming the bundle and the refused key", () => {
		const finding = refusedCheckoutFinding({ bundle: "infra", refused });
		assert.strictEqual(finding.code, "bundle-config-invalid");
		assert.strictEqual(finding.severity, "error");
		assert.strictEqual(finding.file, "");
		assert.strictEqual(finding.message, `bundle "infra" was not validated: ${refused.message}`);
		assert.include(finding.message, "core.fsmonitor");
	});

	it("is one plain line even when the bundle's name carries a line break or an escape", () => {
		const esc = String.fromCharCode(27);
		const finding = refusedCheckoutFinding({ bundle: `a\nb${esc}[31m`, refused });
		assert.notInclude(finding.message, "\n");
		assert.notInclude(finding.message, esc);
	});
});
