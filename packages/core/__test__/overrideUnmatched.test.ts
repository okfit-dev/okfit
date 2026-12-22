import { assert, describe, it } from "@effect/vitest";
import type { BundleLayout } from "../src/Facts.js";
import { overrideUnmatchedFindings } from "../src/internal/checks/overrides.js";

const LAYOUT: BundleLayout = {
	files: ["a.md", "gen/b.md", "pic.png"],
	indexDirs: new Set(["", "gen"]),
	readChangedIndexes: new Set(),
};
const messages = (entry: { readonly files?: ReadonlyArray<string>; readonly kinds?: ReadonlyArray<"index"> }) =>
	overrideUnmatchedFindings({ prefix: "okf/", entries: [{ id: "gen", ...entry }] }, LAYOUT).map(
		({ message }) => message,
	);

describe("override-unmatched", () => {
	it("names each glob that matches no file, and no other", () => {
		const found = messages({ files: ["okf/gen/**", "okf/gone/**", "gen/**", "!okf/nothing/**"] });
		assert.lengthOf(found, 2);
		assert.include(found[0], "[overrides.gen]");
		assert.include(found[0], '"okf/gone/**"');
		assert.include(found[1], '"gen/**"');
	});

	it("counts a file that is no Markdown, and an index.md a directory owes", () => {
		assert.deepStrictEqual(messages({ files: ["okf/*.png", "okf/gen/index.md", "okf/index.md"] }), []);
	});

	it("does not call a glob dead when an exclusion takes every file it matches", () => {
		assert.deepStrictEqual(messages({ files: ["okf/gen/**", "!okf/gen/**"] }), []);
	});

	it("says that an override with no files and no kinds applies to nothing, and leaves kinds alone", () => {
		assert.lengthOf(messages({}), 1);
		assert.deepStrictEqual(messages({ kinds: ["index"] }), []);
	});

	it("shows a hidden character of a glob as a marker", () => {
		assert.notInclude(messages({ files: ["x\u202e"] })[0], "\u202e");
	});
});
