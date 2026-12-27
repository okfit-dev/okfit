import { assert, describe, it } from "@effect/vitest";
import type { ContributeConfig } from "@okfit/core";
import { Effect, Option, Result } from "effect";
import type { CheckoutEntry } from "../../src/config/set.js";
import { branchFor, isTopic, matchesNeedsApproval, policyOf } from "../../src/submit/index.js";

const checkout = (over: Partial<CheckoutEntry> = {}): CheckoutEntry =>
	({
		name: "kit",
		repo: "o/kit",
		path: "/p/kit",
		kind: "clone",
		access: "read-write",
		state: "present",
		declaredIn: "project",
		purpose: Option.none(),
		contribute: Option.some({}),
		repoRaw: "o/kit",
		url: Option.none(),
		branch: Option.none(),
		managed: true,
		...over,
	}) as CheckoutEntry;

const withContribute = (c: ContributeConfig) => checkout({ contribute: Option.some(c) });
const refusalCode = (entry: CheckoutEntry, consumer = {}) => {
	const result = policyOf(entry, consumer as never);
	assert.isTrue(Result.isFailure(result));
	return Result.isFailure(result) ? result.failure.code : "";
};

describe("policyOf", () => {
	it("no [contribute] is no-contribute", () => {
		assert.strictEqual(refusalCode(checkout({ contribute: Option.none() })), "no-contribute");
	});

	it("a code repository is read-only whatever its access and [contribute] say", () => {
		assert.strictEqual(refusalCode(checkout({ codeRepository: true })), "read-only");
	});

	it("an empty table takes the defaults", () => {
		const result = policyOf(withContribute({}), {} as never);
		assert.isTrue(Result.isSuccess(result));
		if (Result.isSuccess(result)) {
			assert.deepStrictEqual(result.success, {
				flow: "pull-request",
				branchPattern: "okf/{topic}",
				merge: "auto-squash",
				sign: false,
				repoRequiresSign: false,
				needsApproval: [],
			});
		}
	});

	it("signed = true signs regardless of [submit] sign = false", () => {
		const result = policyOf(withContribute({ signed: true }), { submit: { sign: false } } as never);
		assert.isTrue(Result.isSuccess(result));
		if (Result.isSuccess(result)) {
			assert.strictEqual(result.success.sign, true);
			assert.strictEqual(result.success.repoRequiresSign, true);
		}
	});

	it("signed unset with [submit] sign = true signs without the repo requiring it", () => {
		const result = policyOf(withContribute({}), { submit: { sign: true } } as never);
		assert.isTrue(Result.isSuccess(result));
		if (Result.isSuccess(result)) {
			assert.strictEqual(result.success.sign, true);
			assert.strictEqual(result.success.repoRequiresSign, false);
		}
	});

	it("carries the declared flow, branch, merge and approval globs", () => {
		const result = policyOf(
			withContribute({ flow: "push", branch: "x/{topic}", merge: "none", needs_approval: ["a/**"] }),
			{} as never,
		);
		assert.isTrue(Result.isSuccess(result));
		if (Result.isSuccess(result)) {
			assert.strictEqual(result.success.flow, "push");
			assert.strictEqual(result.success.branchPattern, "x/{topic}");
			assert.strictEqual(result.success.merge, "none");
			assert.deepStrictEqual(result.success.needsApproval, ["a/**"]);
		}
	});

	it("refuses an uncompilable needs_approval glob, naming it", () => {
		const glob = "a".repeat(100000);
		const result = policyOf(withContribute({ needs_approval: ["ok/**", glob] }), {} as never);
		assert.isTrue(Result.isFailure(result));
		if (Result.isFailure(result)) {
			assert.strictEqual(result.failure.code, "invalid-contribute");
			assert.include(result.failure.message, "needs_approval");
		}
	});

	it("refuses a branch pattern without exactly one {topic}", () => {
		for (const branch of ["okf/fixed", "okf/{topic}/{topic}"]) {
			const result = policyOf(withContribute({ branch }), {} as never);
			assert.isTrue(Result.isFailure(result));
			if (Result.isFailure(result)) assert.strictEqual(result.failure.code, "invalid-contribute");
		}
	});

	it("checks invalid-contribute after the no-contribute gate", () => {
		assert.strictEqual(refusalCode(checkout({ contribute: Option.none() })), "no-contribute");
	});

	it("refuses by the checkout's own gates", () => {
		assert.strictEqual(refusalCode(checkout({ access: "read" })), "read-only");
		assert.strictEqual(refusalCode(checkout({ managed: false })), "unmanaged");
		assert.strictEqual(refusalCode(checkout({ state: "not-mounted" })), "not-present");
		assert.strictEqual(refusalCode(checkout({ state: "invalid" })), "invalid");
	});

	it("checks gates in order: invalid, not-present, unmanaged, read-only, no-contribute", () => {
		const all = { state: "invalid", managed: false, access: "read", contribute: Option.none() } as const;
		assert.strictEqual(refusalCode(checkout(all)), "invalid");
		assert.strictEqual(refusalCode(checkout({ ...all, state: "not-mounted" })), "not-present");
		assert.strictEqual(refusalCode(checkout({ ...all, state: "present" })), "unmanaged");
		assert.strictEqual(refusalCode(checkout({ ...all, state: "present", managed: true })), "read-only");
		assert.strictEqual(
			refusalCode(checkout({ ...all, state: "present", managed: true, access: "read-write" })),
			"no-contribute",
		);
	});
});

describe("branchFor, isTopic", () => {
	it("substitutes the topic and suffixes a taken branch", () => {
		assert.strictEqual(branchFor("okf/{topic}", "fix-a", new Set()), "okf/fix-a");
		assert.strictEqual(branchFor("okf/{topic}", "fix-a", new Set(["okf/fix-a"])), "okf/fix-a-2");
		assert.strictEqual(branchFor("okf/{topic}", "fix-a", new Set(["okf/fix-a", "okf/fix-a-2"])), "okf/fix-a-3");
	});

	it("accepts only lowercase kebab topics of at most 60 characters", () => {
		assert.isFalse(isTopic("Fix A"));
		assert.isFalse(isTopic(""));
		assert.isFalse(isTopic("a--b"));
		assert.isFalse(isTopic("-a"));
		assert.isTrue(isTopic("fix-a1"));
		assert.isTrue(isTopic("a".repeat(60)));
		assert.isFalse(isTopic("a".repeat(61)));
	});
});

describe("matchesNeedsApproval", () => {
	it.effect("returns the paths a glob matches", () =>
		Effect.sync(() => {
			assert.deepStrictEqual(matchesNeedsApproval(["alpha/okfit.toml", "alpha/x.md"], ["**/okfit.toml"]), [
				"alpha/okfit.toml",
			]);
			assert.deepStrictEqual(matchesNeedsApproval(["a/x.md"], []), []);
			assert.deepStrictEqual(matchesNeedsApproval([".github/w.yml"], [".github/**"]), [".github/w.yml"]);
		}),
	);

	it("an uncompilable glob matches every path (fail closed)", () => {
		assert.deepStrictEqual(matchesNeedsApproval(["a", "b"], ["a".repeat(100000)]), ["a", "b"]);
	});
});
