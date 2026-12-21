import { assert, describe, it } from "@effect/vitest";
import { LintCode } from "../src/Diagnostic.js";
import { OkfitConfig } from "../src/OkfitConfig.js";

// What the `[lint]` table says of each core code, as a code: its default level and the words that say what a finding means.

describe("OkfitConfig.lintCodeInfo", () => {
	const codes = LintCode.literals;

	it("gives every core lint code its default level and a description", () => {
		for (const code of codes) {
			const info = OkfitConfig.lintCodeInfo(code);
			assert.isAbove(info.description.length, 20, `${code} has no description`);
			assert.include(["off", "info", "warn", "error"], info.default, code);
		}
		assert.isAbove(codes.length, 40, "control: the list is not empty");
	});

	it("reads the level from the table's own default, and the words from its annotation", () => {
		assert.strictEqual(OkfitConfig.lintCodeInfo("broken-links").default, "warn");
		assert.strictEqual(OkfitConfig.lintCodeInfo("unknown-type").default, "error");
		assert.include(OkfitConfig.lintCodeInfo("broken-links").description, "link");
	});
});
