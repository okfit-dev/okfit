import { assert, describe, it } from "@effect/vitest";
import type { TrustPlan } from "@okfit/engine";
import { humanTrustDoc, trustPlanLines } from "../../src/render/trust.js";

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

const text = (doc: ReturnType<typeof humanTrustDoc>): string => JSON.stringify(doc);

describe("humanTrustDoc, nothing to grant", () => {
	it("says no profile needs a grant only when none was left out", () => {
		const doc = humanTrustDoc({ action: "nothing", plan: { ...plan, profiles: [] }, mode: "pinned" });
		assert.include(text(doc), "no profile of /work/repo needs a grant");
	});

	it("lists what was left out and does not say none needs a grant when one did not load", () => {
		const doc = humanTrustDoc({
			action: "nothing",
			plan: {
				...plan,
				profiles: [],
				skipped: [{ bundle: "okf", because: "the profile did not load: manifest-invalid" }],
			},
			mode: "pinned",
		});
		assert.notInclude(text(doc), "needs a grant");
		assert.include(text(doc), "nothing can be granted in /work/repo: the profiles found there are left out, below");
		assert.include(text(doc), "left out (bundle okf): the profile did not load: manifest-invalid");
	});
});

describe("trustPlanLines, track", () => {
	it("states the breadth of a path-only grant in fixed words: every profile under the root, now and later, whatever its code becomes", () => {
		const mode = trustPlanLines(plan, "track").at(-1) ?? "";
		assert.include(mode, "mode: track");
		assert.include(
			mode,
			"covers every profile under /work/repo now and later, whatever its code becomes, and nothing is checked again",
		);
	});
});
