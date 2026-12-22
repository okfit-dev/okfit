// settledBy: what a submit's settle step did that the submit should report.
import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import type { SettleReport } from "../../src/settle/index.js";
import { printable } from "../../src/submit/edits.js";
import { NOTHING_SETTLED, settledBy } from "../../src/submit/settleStep.js";

const report = (over: Partial<Extract<SettleReport, { _tag: "Settled" }>>): SettleReport => ({
	_tag: "Settled",
	checkout: "kb",
	outcomes: [],
	behind: 0,
	pinDrift: false,
	onFollowed: false,
	conflicted: [],
	saved: [],
	unapplied: [],
	leftover: [],
	overwrittenGenerated: [],
	...over,
});

describe("settledBy", () => {
	it("a path listed as conflicted before the step is not news; a new one is", () => {
		const before = [{ path: "a.md", baseline: 0 }];
		assert.deepStrictEqual(settledBy([report({ conflicted: ["a.md"] })], before), Option.none());
		assert.deepStrictEqual(
			settledBy([report({ conflicted: ["a.md", "b.md"] })], before),
			Option.some({ ...NOTHING_SETTLED, conflicted: ["b.md"] }),
		);
	});
	it("a path listed before is matched as it is printed", () => {
		const before = [{ path: "a\u001bb.md", baseline: 0 }];
		assert.deepStrictEqual(settledBy([report({ conflicted: [printable("a\u001bb.md")] })], before), Option.none());
	});
	it("replaced generated files alone are worth a report", () => {
		assert.deepStrictEqual(
			settledBy([report({ overwrittenGenerated: ["alpha/index.md"] })], []),
			Option.some({ ...NOTHING_SETTLED, overwrittenGenerated: ["alpha/index.md"] }),
		);
	});
	it("nothing done, a busy checkout or no report is none", () => {
		for (const reports of [[report({})], [{ _tag: "Busy", checkout: "kb" } as const], []]) {
			assert.deepStrictEqual(settledBy(reports, []), Option.none());
		}
	});
});
