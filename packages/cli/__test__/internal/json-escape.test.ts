import { assert, describe, it } from "@effect/vitest";
import { CliFormat } from "@effected/cli-kit";
import { Effect } from "effect";
import { TestConsole } from "effect/testing";
import { escapeInvisibles, escapingInvisibles } from "../../src/internal/json-escape.js";

// Built from code points, never from typed escapes (an editing tool can turn an escape into the character).
const RLO = String.fromCodePoint(0x202e);
const LRI = String.fromCodePoint(0x2066);
const PDI = String.fromCodePoint(0x2069);
const ZWSP = String.fromCodePoint(0x200b);
const LSEP = String.fromCodePoint(0x2028);
const TAG_A = String.fromCodePoint(0xe0041);
const BOM = String.fromCodePoint(0xfeff);

describe("escapeInvisibles", () => {
	it("writes each bidi, zero-width, separator and tag character as a JSON escape, and nothing else", () => {
		assert.strictEqual(escapeInvisibles(`a${RLO}b`), "a\\u202eb");
		assert.strictEqual(escapeInvisibles(`${LRI}x${PDI}`), "\\u2066x\\u2069");
		assert.strictEqual(escapeInvisibles(`${ZWSP}${LSEP}${BOM}`), "\\u200b\\u2028\\ufeff");
		// an astral character is its surrogate pair, which JSON decodes back to the one code point
		assert.strictEqual(escapeInvisibles(`t${TAG_A}`), "t\\udb40\\udc41");
		assert.strictEqual(escapeInvisibles("plain é 日本 ✓ \\u202e"), "plain é 日本 ✓ \\u202e");
	});

	it("leaves the decoded string exact: parsing the escaped JSON gives the original value", () => {
		const root = `/home/me/h${RLO}x${LRI}y${PDI}${ZWSP}${TAG_A}${LSEP}z${BOM}`;
		const escaped = escapeInvisibles(JSON.stringify({ root }));
		assert.notInclude(escaped, RLO);
		assert.notInclude(escaped, LRI);
		assert.notInclude(escaped, TAG_A);
		assert.strictEqual((JSON.parse(escaped) as { root: string }).root, root);
	});
});

describe("escapingInvisibles", () => {
	it.effect("prints the kit's JSON with no raw override on the wire, and the same decoded value", () =>
		Effect.gen(function* () {
			const value = { root: `/r/h${RLO}x${LRI}`, note: "ok" };
			yield* escapingInvisibles(CliFormat.printJson(value, { indent: 0 }));
			const line = String((yield* TestConsole.logLines)[0]);
			assert.notInclude(line, RLO);
			assert.notInclude(line, LRI);
			assert.include(line, "\\u202e");
			assert.include(line, "\\u2066");
			assert.deepStrictEqual(JSON.parse(line), value);
		}),
	);
});
