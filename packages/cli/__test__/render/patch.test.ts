import { stripVTControlCharacters } from "node:util";
import { assert, describe, it } from "@effect/vitest";
import { CliEnv, CliLinks } from "@effected/cli-kit";
import { CliUiTest } from "@effected/cli-kit/ui/testing";
import { Effect, Layer } from "effect";
import { printPatch, sinceText } from "../../src/render/patch.js";

/** What {@link printPatch} writes to stdout, without its colours and last line break. */
const printed = (patch: string, cap?: number) =>
	Effect.gen(function* () {
		const session = yield* CliUiTest.session({ interactive: true });
		yield* printPatch(patch, cap).pipe(
			Effect.provide(session.layer),
			Effect.provide(Layer.mergeAll(CliEnv.layerTest({ audience: "human" }), CliLinks.layerTest("off"))),
		);
		return stripVTControlCharacters(yield* session.stdout).replace(/\n$/, "");
	});

const HEADER = "diff --git a/x.ts b/x.ts\nindex 1..2 100644\n--- a/x.ts\n+++ b/x.ts\n";

describe("printPatch", () => {
	it.effect("starts at the first hunk and marks what is hidden", () =>
		Effect.gen(function* () {
			const text = yield* printed(`${HEADER}@@ -1 +1 @@\n-a\n+b\u202e\n`);
			assert.strictEqual(text, "@@ -1 +1 @@\n-a\n+b<U+202E>");
		}),
	);

	it.effect("cuts at the cap and says how much is missing; a patch of exactly the cap is whole", () =>
		Effect.gen(function* () {
			const lines = Array.from({ length: 9 }, (_, i) => `+line ${i}`);
			const patch = `${HEADER}@@ -0,0 +1,9 @@\n${lines.join("\n")}\n`;
			const cut = (yield* printed(patch, 4)).split("\n");
			assert.deepStrictEqual(cut.slice(0, 4), ["@@ -0,0 +1,9 @@", "+line 0", "+line 1", "+line 2"]);
			assert.include(cut.slice(4).join("\n"), "6");
			assert.notInclude(cut.join("\n"), "+line 3");
			assert.strictEqual((yield* printed(patch, 10)).split("\n").length, 10);
		}),
	);

	it.effect("an empty patch says so", () =>
		Effect.gen(function* () {
			assert.strictEqual(yield* printed(""), "(no textual difference)");
		}),
	);
});

describe("sinceText", () => {
	it("says when the baseline is not the version that was verified", () => {
		assert.strictEqual(sinceText({ _tag: "diff", baseline: "abc1234", patch: "" }), "changed since abc1234:");
		assert.include(sinceText({ _tag: "diff", baseline: "abc1234", patch: "", approximate: true }), "not found in git");
	});
});
