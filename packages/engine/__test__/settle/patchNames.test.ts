import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import { backupTopic, dropPatchPathFor, patchPathFor } from "../../src/settle/checkout.js";
import type { InFlightEntry } from "../../src/submit/inflight.js";

const entry = (over: Partial<InFlightEntry>): InFlightEntry => ({
	topic: "fix-a",
	branch: "okf/fix-a",
	pr: Option.some(12),
	localCommit: "",
	paths: [],
	submittedAt: "2026-01-01T00:00:00Z",
	pushedCommit: Option.none(),
	state: "open",
	reason: Option.none(),
	conflictPaths: [],
	repairs: 0,
	requeues: 0,
	rejections: 0,
	attemptedCommit: Option.none(),
	...over,
});

describe("the saved patch names", () => {
	it("a topic that is a topic names the patch, with its pull request", () => {
		assert.strictEqual(patchPathFor("/g", entry({})), "/g/okfit-settle/fix-a-12.patch");
	});
	it("a topic that is not a topic reads `unnamed`, whatever it holds", () => {
		for (const topic of ["../x", "a/b", "", "UPPER", "x\ny", "z".repeat(5000)]) {
			assert.strictEqual(
				patchPathFor("/g", entry({ topic, pr: Option.none() })),
				"/g/okfit-settle/unnamed.patch",
				topic,
			);
		}
	});
	it("a dropped entry with no topic and no commit id reads `_dropped-unnamed`, a shape no topic can spell", () => {
		assert.strictEqual(
			dropPatchPathFor("/g", entry({ topic: "../x", localCommit: "not a commit" })),
			"/g/okfit-settle/_dropped-unnamed.patch",
		);
	});
});

describe("backupTopic", () => {
	const tip = "a".repeat(40);
	it("reads the topic of a Resolve's backup, with or without its directory and number", () => {
		for (const name of [`unsubmitted-fix-a-${tip}.patch`, `okfit-settle/unsubmitted-fix-a-${tip}-2.patch`]) {
			assert.deepStrictEqual(backupTopic(name), Option.some("fix-a"), name);
		}
	});
	it("is none for a backup without one, another patch and text that is no topic", () => {
		for (const name of [
			`okfit-settle/unsubmitted-${tip}.patch`,
			`okfit-settle/unsubmitted-${tip}-2.patch`,
			"okfit-settle/fix-a-12.patch",
			`okfit-settle/unsubmitted-Fix_A-${tip}.patch`,
			`okfit-settle/unsubmitted-${"z".repeat(61)}-${tip}.patch`,
			`okfit-settle/unsubmitted-fix-a\n-${tip}.patch`,
			`okfit-settle/unsubmitted-fix-a-${tip}.patch\n`,
		]) {
			assert.deepStrictEqual(backupTopic(name), Option.none(), name);
		}
	});
});
