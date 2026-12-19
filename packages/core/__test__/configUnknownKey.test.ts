import { assert, describe, it } from "@effect/vitest";
import { configUnknownKeyFindings } from "../src/internal/checks/config.js";

const messages = (extensionKeys: ReadonlyArray<string>, unknownPaths: ReadonlyArray<string> = []) =>
	configUnknownKeyFindings(extensionKeys, unknownPaths).map((found) => found.message);

describe("configUnknownKeyFindings, a key a file owner chose", () => {
	it("words a plain key as it always was, top-level keys first", () => {
		assert.deepStrictEqual(messages(["mystery"], ["lint.brokn_links"]), [
			'Unknown config key "mystery"',
			'Unknown config key "lint.brokn_links"',
		]);
	});

	it("shows an escape, a newline and a bidi override as markers or one plain line, never raw", () => {
		const [message] = messages(["a\u001b[31mred\nline\u202e"]);
		for (const hidden of ["\u001b", "\n", "\u202e"]) assert.notInclude(message ?? "", hidden);
		assert.include(message ?? "", "<U+202E>");
	});

	it("cuts a 10 kB key to a short message", () => {
		const [message] = messages(["k".repeat(10_000)]);
		assert.isBelow((message ?? "").length, 300);
	});
});
