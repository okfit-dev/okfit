import { assert, describe, it } from "@effect/vitest";
import type { TrustPlan } from "@okfit/engine";
import { humanGrantsDoc, humanTrustDoc, trustPlanLines } from "../../src/render/trust.js";

const plan: TrustPlan = {
	root: "/work/repo",
	profiles: [
		{
			kind: "profile",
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
	kept: [],
	replaces: null,
	judged: { configFiles: [], ownedFiles: [] },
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

describe("trustPlanLines, a module of markdown rules", () => {
	const own = {
		kind: "markdown-rules",
		bundle: "",
		name: "house",
		manifest: "rules/house.js",
		module: "rules/house.js",
		pin: { manifest: "rules/house.js", module: "rules/house.js" },
		digest: "b".repeat(64),
		bytes: 40,
	} as const;

	it("shows its one file and its digest, and never calls it a profile", () => {
		const lines = trustPlanLines({ ...plan, profiles: [own] }, "pinned").join("\n");
		assert.include(lines, 'markdown rules "house" (the project\'s): 40 bytes of code');
		assert.include(lines, "code module: rules/house.js");
		assert.include(lines, "bbbbbbbb");
		assert.notInclude(lines, 'profile "house"');
	});

	it("names no bundle when it is left out", () => {
		const lines = trustPlanLines(
			{ ...plan, profiles: [], skipped: [{ bundle: "", because: 'markdown rules "house": why' }] },
			"pinned",
		).join("\n");
		assert.include(lines, 'left out: markdown rules "house": why');
	});
});

const text = (doc: ReturnType<typeof humanTrustDoc>): string => JSON.stringify(doc);

describe("humanTrustDoc, nothing to grant", () => {
	it("says no profile needs a grant only when none was left out", () => {
		const doc = humanTrustDoc({ action: "nothing", plan: { ...plan, profiles: [] }, mode: "pinned" });
		assert.include(text(doc), "no profile or rule module of /work/repo needs a grant");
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
		assert.include(text(doc), "nothing can be granted in /work/repo: what was found there is left out, below");
		assert.include(text(doc), "left out (bundle okf): the profile did not load: manifest-invalid");
	});
});

describe("trustPlanLines, track", () => {
	it("states the breadth of a path-only grant in fixed words: every profile under the root, now and later, whatever its code becomes", () => {
		const mode = trustPlanLines(plan, "track").at(-1) ?? "";
		assert.include(mode, "mode: track");
		assert.include(
			mode,
			"covers every profile and rule module under /work/repo now and later, whatever its code becomes, and nothing is checked again",
		);
	});
});

describe("trustPlanLines, a profile outside the repository", () => {
	it("says beside its digest that it cannot be pinned, and says so of no other", () => {
		const [inside] = plan.profiles;
		assert.isDefined(inside);
		const outside = { ...inside, manifest: "../sib/okfit-profile.toml", pin: null, digest: "c".repeat(64) } as const;
		const lines = trustPlanLines({ ...plan, profiles: [inside as NonNullable<typeof inside>, outside] }, "track");
		assert.deepStrictEqual(
			lines.filter((line) => line.startsWith("  digest:")),
			[`  digest: ${"a".repeat(12)}`, `  digest: ${"c".repeat(12)} (outside the repository: cannot be pinned)`],
		);
	});
});

describe("trustPlanLines, an earlier grant of the same root", () => {
	it("lists the entries kept unchanged", () => {
		const lines = trustPlanLines(
			{
				...plan,
				kept: [{ manifest: "other/okfit-profile.toml", module: "other/checks.js", digest: "b".repeat(64) }],
			},
			"pinned",
		);
		assert.include(
			lines.join("\n"),
			`kept unchanged from the grant this repository holds: other/okfit-profile.toml (digest ${"b".repeat(12)})`,
		);
	});

	it("says when a change of mode or owner replaces the whole earlier grant", () => {
		const lines = trustPlanLines({ ...plan, replaces: { reason: "mode", was: "track", now: "pinned" } }, "pinned");
		assert.include(
			lines.join("\n"),
			"replaces the whole grant this repository holds, and keeps none of it: its mode was track and is now pinned",
		);
	});
});

describe("roots in the human output", () => {
	const ESC = String.fromCodePoint(0x1b);
	const RLO = String.fromCodePoint(0x202e);
	const grant = (root: string) => ({
		root,
		at: "2026-12-20T00:00:00.000Z",
		mode: "track" as const,
		owner: null,
		profiles: [],
	});
	const shown = (root: string): string => JSON.stringify(humanGrantsDoc([grant(root)]));

	it("shows no escape or bidi character, and tells a hostile name from its cleaned twin by a visible marker", () => {
		const hostile = shown(`/work/h${ESC}[31mred${RLO}x`);
		assert.notInclude(hostile, ESC);
		assert.notInclude(hostile, RLO);
		assert.include(hostile, "<U+001B>");
		assert.include(hostile, "<U+202E>");
		assert.notStrictEqual(hostile, shown("/work/h[31mredx"));
	});

	it("leaves an ordinary root as it is", () => {
		assert.include(shown("/work/repo"), "/work/repo  track");
	});
});
