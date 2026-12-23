import { assert, describe, it } from "@effect/vitest";
import { cleanEnvelopePaths } from "../src/internal/untrustedText.js";

describe("the path of a refused Betterleaks config", () => {
	it("is cleaned as every path of a report is: a mounted bundle's directory names are another repository's", () => {
		const secrets = { checked: false, reason: "its config was rejected", config_path: "a\u202eb/betterleaks.toml" };
		const [bundle] = cleanEnvelopePaths({ root: "/p", bundles: [{ path: "a\u202eb", secrets }] }).bundles ?? [];
		assert.notInclude(bundle?.secrets.config_path ?? "", "\u202e");
		assert.include(bundle?.secrets.config_path ?? "", "betterleaks.toml");
		assert.strictEqual(bundle?.secrets.reason, secrets.reason);
	});
});
