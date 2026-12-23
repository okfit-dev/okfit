import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestConsole } from "effect/testing";
import { printJson } from "../../src/internal/printJson.js";

// Built from code points, never from typed escapes (an editing tool can turn an escape into the character).
const RLO = String.fromCodePoint(0x202e);
const LRI = String.fromCodePoint(0x2066);
const PDI = String.fromCodePoint(0x2069);
const ZWSP = String.fromCodePoint(0x200b);
const LSEP = String.fromCodePoint(0x2028);
const TAG_A = String.fromCodePoint(0xe0041);
const BOM = String.fromCodePoint(0xfeff);

describe("printJson", () => {
	it.effect("writes bidi, zero-width, separator and tag characters as JSON escapes, and nothing else", () =>
		Effect.gen(function* () {
			const value = { root: `/r/h${RLO}x${LRI}y${PDI}${ZWSP}${LSEP}${TAG_A}z${BOM}`, note: "plain é 日本 ✓" };
			yield* printJson(value);
			const lines = yield* TestConsole.logLines;
			assert.lengthOf(lines, 1);
			const line = String(lines[0]);
			for (const raw of [RLO, LRI, PDI, ZWSP, LSEP, TAG_A, BOM]) assert.notInclude(line, raw);
			// An astral character is its surrogate pair, which JSON decodes back to the one code point.
			assert.include(line, "\\u202ex\\u2066y\\u2069\\u200b\\u2028\\udb40\\udc41z\\ufeff");
			assert.include(line, "plain é 日本 ✓");
			assert.notInclude(line, "\n");
			assert.deepStrictEqual(JSON.parse(line), value);
		}),
	);
});
