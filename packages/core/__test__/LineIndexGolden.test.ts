import { readFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Bundle } from "../src/Bundle.js";
import { Graph } from "../src/Graph.js";
import { LINE_INDEX_GOLDEN_PATH, lineIndexGolden, readLineIndexTexts } from "./utils/lineIndexGolden.js";

/**
 * `golden.json` was produced once by the implementation at efc27159, before the reserved-file parsers and the link
 * graph built their ranges over the document's own line index (`tsx` over that commit's `packages/core/src`, then
 * this test's `lineIndexGolden`). It is never regenerated from the code under test.
 */
const golden: unknown = JSON.parse(readFileSync(LINE_INDEX_GOLDEN_PATH, "utf8"));

describe("ranges over a document's line index match the output before the index was shared", () => {
	const texts = new Map(readLineIndexTexts());

	it("the fixtures keep the bytes that make them worth pinning", () => {
		const text = (file: string): string => texts.get(file) ?? "";
		const astral = String.fromCodePoint(0x1f600);
		// A byte-order mark at the start of the nested index and log; CRLF in the root index, log and a concept.
		assert.strictEqual(text("sub/index.md").charCodeAt(0), 0xfeff);
		assert.strictEqual(text("sub/log.md").charCodeAt(0), 0xfeff);
		for (const file of ["index.md", "log.md", "concept-crlf.md", "sub/log.md"]) {
			assert.include(text(file), "\r\n", file);
		}
		for (const file of ["index.md", "log.md", "concept-crlf.md", "concept-lf.md", "sub/index.md", "sub/log.md"]) {
			assert.include(text(file), astral, file);
		}
		for (const file of ["index.md", "log.md", "concept-crlf.md", "concept-lf.md"]) {
			assert.isTrue(text(file).startsWith("---"), file);
		}
	});

	it("LogGroup, LogItem, IndexSection, IndexEntry, diagnostic and edge ranges equal the stored golden", () => {
		assert.deepStrictEqual(lineIndexGolden({ Bundle, Graph }, readLineIndexTexts()), golden);
	});
});
