import { assert, describe, it } from "@effect/vitest";
import type { TrustPlan } from "@okfit/engine";
import { trustPlanLines } from "../../src/render/trust.js";

const plan: TrustPlan = {
	root: "/work/repo",
	profiles: [
		{
			bundle: "okf",
			name: "acme",
			manifest: "prof/okfit-profile.toml",
			module: "prof/checks.js",
			pin: { manifest: "prof/okfit-profile.toml", module: "prof/checks.js" },
			digest: "a".repeat(64),
			bytes: 120,
		},
	],
	skipped: [],
	owner: null,
};

describe("trustPlanLines, pinned", () => {
	const lines = trustPlanLines(plan, "pinned");
	const mode = lines.at(-1) ?? "";

	it("says the pin covers the manifest and the entry module, and that what the module imports is not checked", () => {
		assert.include(mode, "mode: pinned");
		assert.include(mode, "the manifest and the entry module");
		assert.include(mode, "files the entry module imports are not checked");
	});

	it("does not claim that the code as a whole is held to what was shown", () => {
		assert.notInclude(lines.join("\n"), "exactly as above");
	});
});
