import { readFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { betterleaksLayer, reasonOf } from "../../src/secrets/betterleaks.js";
import { SecretEngine } from "../../src/secrets/engine.js";

const PLANTED = "planted-text-of-a-failure";
const failure = (members: object) => Object.assign(new Error(PLANTED), members);

describe("the Betterleaks SDK", () => {
	it("gives a reason of a closed set for each failure, and none of its text", () => {
		for (const [error, reason] of [
			[failure({ status: 2 }), "config"],
			[failure({ status: 4 }), "limit"],
			[failure({ status: 1 }), "scan"],
			[failure({ status: 3 }), "scan"],
			[failure({ status: 5 }), "scan"],
			[failure({ code: "ERR_DLOPEN_FAILED" }), "load"],
			[failure({ cause: failure({ code: "MODULE_NOT_FOUND" }) }), "platform"],
			[failure({}), "platform"],
			[new TypeError(PLANTED), "scan"],
			["thrown text", "platform"],
		] as const)
			assert.strictEqual(reasonOf(error), reason);
	});

	it("is never told to send a credential anywhere", () => {
		const source = readFileSync(new URL("../../src/secrets/betterleaks.ts", import.meta.url), "utf8");
		assert.notMatch(source, /\b(?:validate|analyze)\s*:/);
	});

	it.effect("finds nothing in a plain text where it loads, and says why where it does not", () =>
		Effect.gen(function* () {
			const engine = yield* SecretEngine;
			const answer = yield* Effect.gen(function* () {
				const scanner = yield* engine.make({ markers: true });
				return yield* scanner.scan("plain text\n", "a.md");
			}).pipe(Effect.scoped, Effect.result);
			if (answer._tag === "Success") assert.deepStrictEqual(answer.success, { findings: [], skipped: false });
			else {
				assert.strictEqual(answer.failure.reason, "platform");
				// CI's Linux has a build: a run there that cannot load it proves nothing about the real one.
				assert.notStrictEqual(process.platform, "linux");
			}
		}).pipe(Effect.provide(betterleaksLayer)),
	);
});
