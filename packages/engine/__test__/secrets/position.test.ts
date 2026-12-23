import { assert, describe, it } from "@effect/vitest";
import { rangeOf } from "../../src/secrets/position.js";

/** What the scanner says of `needle` in `text`: one-based lines at line feeds, one-based byte columns, the end inclusive. */
const scannerLocation = (text: string, needle: string) => {
	const from = text.indexOf(needle);
	const place = (offset: number) => {
		const line = text.slice(0, offset).split("\n");
		return { line: line.length, column: Buffer.byteLength(line.at(-1) ?? "") };
	};
	const start = place(from);
	const end = place(from + needle.length);
	return { start_line: start.line, end_line: end.line, start_column: start.column + 1, end_column: end.column };
};

describe("rangeOf", () => {
	for (const [name, text, needle] of [
		["plain text", "a\ntoken SECRET end\n", "SECRET"],
		["accents and emoji before it", "caf\u00E9 \u{1F600} token: SECRET end\n", "SECRET"],
		["CRLF", "a\r\nb\r\ntoken SECRET\r\n", "SECRET"],
		["a byte order mark", "\uFEFFtoken SECRET", "SECRET"],
		["a lone surrogate before it", "a\uD800 SECRET", "SECRET"],
		["a lone carriage return, which ends no line", "a\rtoken SECRET\r", "SECRET"],
		["a line separator, which ends no line", "a\u2028token SECRET", "SECRET"],
		["several lines", "a\n\n-----BEGIN\nxyz\n-----END\nb\n", "-----BEGIN\nxyz\n-----END"],
		["the end of the text", "SECRET", "SECRET"],
	] as const) {
		it(`covers exactly the secret: ${name}`, () => {
			const range = rangeOf(text, scannerLocation(text, needle));
			assert.isDefined(range);
			assert.strictEqual(text.slice(range.offset, range.offset + range.length), needle);
		});
	}

	it("answers what the scanner gave for a real text (betterleaks 2.0.3)", () => {
		const secret = "S".repeat(40);
		const text = `---\r\ntype: Note\r\n---\r\n\r\ncaf\u00E9 \u{1F600} token: ${secret} end\r\n`;
		const range = rangeOf(text, { start_line: 5, end_line: 5, start_column: 19, end_column: 58 });
		assert.isDefined(range);
		assert.strictEqual(text.slice(range.offset, range.offset + range.length), secret);
	});

	it("answers nothing for a location that names no place in the text", () => {
		const place = { start_line: 1, end_line: 1, start_column: 1, end_column: 2 };
		assert.isDefined(rangeOf("abc", place));
		for (const wrong of [
			{},
			{ ...place, start_line: 2, end_line: 2 },
			{ ...place, end_column: 9 },
			{ ...place, start_column: 0 },
			{ ...place, start_column: 3 },
			{ ...place, start_line: Number.NaN },
			{ ...place, end_column: 1.5 },
		])
			assert.isUndefined(rangeOf("abc", wrong), JSON.stringify(wrong));
		// inside a character: the column names no boundary
		assert.isUndefined(rangeOf("\u00E9bc", { ...place, start_column: 2 }));
	});
});
