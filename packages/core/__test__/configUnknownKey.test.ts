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

	it("says where a [lint] key that moved into the software-project profile's table lives now", () => {
		assert.deepStrictEqual(messages([], ["lint.publication_drift", "lint.publication_orphan", "lint.brokn_links"]), [
			'Unknown config key "lint.publication_drift": it is now publication_drift in [lint.software-project]',
			'Unknown config key "lint.publication_orphan": it is now publication_orphan in [lint.software-project]',
			'Unknown config key "lint.brokn_links"',
		]);
	});

	it("names no new home for a top-level key that merely shares a moved key's name", () => {
		assert.deepStrictEqual(messages(["publication_drift"]), ['Unknown config key "publication_drift"']);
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
