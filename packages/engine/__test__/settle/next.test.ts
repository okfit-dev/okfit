// settleNext: the one fixed word an outcome's next step is, decided in the engine for every front end.
import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import type { SettleOutcome } from "../../src/settle/index.js";
import { REASONS, REASON_NEXT, SettleDropRefusalCode, settleNext } from "../../src/settle/index.js";

const needs = (reason: string, topic = "fix-a"): SettleOutcome => ({
	_tag: "NeedsResolution",
	topic,
	pr: 1,
	reason,
	paths: [],
	check: Option.none(),
});

describe("settleNext", () => {
	it("gives submit only for the causes a submit of the topic answers by updating the pull request", () => {
		const submit = (Object.keys(REASONS) as Array<keyof typeof REASONS>).filter((key) => REASON_NEXT[key] === "submit");
		assert.deepStrictEqual(submit.sort(), ["checkFailed", "conflict", "invalid", "notCarried"]);
	});

	it("gives each reason its word, for a NeedsResolution", () => {
		for (const key of Object.keys(REASONS) as Array<keyof typeof REASONS>) {
			assert.strictEqual(settleNext(needs(REASONS[key])), REASON_NEXT[key], key);
		}
		for (const key of [
			"repairCap",
			"requeueCap",
			"rejectionCap",
			"alreadyOnBase",
			"unfinished",
			"foreign",
			"noCommit",
			"notOurs",
			"noPullRequest",
			"outsideRoots",
			"noNamespace",
			"badEntry",
		] as const) {
			assert.strictEqual(REASON_NEXT[key], "drop", key);
		}
	});

	it("never says submit for an entry whose topic is not a topic, nor for a reason okfit does not know", () => {
		assert.strictEqual(settleNext(needs(REASONS.conflict, "#2")), "drop");
		assert.strictEqual(settleNext(needs("a reason a hostile record wrote")), "settle");
	});

	it("needs-foreground and a failed step are settle; a drop name that matched nothing and every settled outcome none", () => {
		assert.strictEqual(settleNext({ _tag: "NeedsForeground", topic: "fix-a", pr: 1, action: "finish" }), "settle");
		assert.strictEqual(settleNext({ _tag: "Failed", topic: "fix-a", operation: "push", message: "boom" }), "settle");
		assert.strictEqual(settleNext({ _tag: "Failed", topic: "", operation: "drop", message: REASONS.dropMiss }), "none");
		for (const message of [REASONS.restoreMiss, REASONS.restoreNothing]) {
			assert.strictEqual(settleNext({ _tag: "Failed", topic: "fix-a", operation: "restore", message }), "none");
		}
		const restored = { _tag: "Restored", topic: "fix-a", pr: 1, paths: ["a.md"], conflicted: [] } as const;
		assert.strictEqual(settleNext(restored), "submit");
		for (const outcome of [
			{ _tag: "Landed", topic: "fix-a", pr: 1 },
			{ _tag: "Repaired", topic: "fix-a", pr: 1 },
			{ _tag: "Requeued", topic: "fix-a", pr: 1 },
			{ _tag: "Waiting", topic: "fix-a", pr: 1, on: "checks" },
			{ _tag: "Withdrawn", topic: "fix-a", pr: 1, patch: "p" },
			{ _tag: "Dropped", topic: "fix-a", patch: Option.none() },
		] satisfies ReadonlyArray<SettleOutcome>) {
			assert.strictEqual(settleNext(outcome), "none", outcome._tag);
		}
	});
});

describe("SettleDropRefusalCode", () => {
	it("the drop and restore refusals are one exported union", () => {
		assert.deepStrictEqual(
			[...SettleDropRefusalCode.literals],
			["drop-needs-foreground", "drop-needs-one-checkout", "restore-needs-foreground", "restore-needs-one-checkout"],
		);
	});
});
