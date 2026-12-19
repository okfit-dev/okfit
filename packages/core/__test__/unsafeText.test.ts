import { assert, describe, it } from "@effect/vitest";
import { unsafePathProblem, unsafeTextProblem } from "../src/internal/unsafeText.js";

/**
 * The code points the text rule allows and the path rule refuses, as the scaffold's documentation lists them: the zero-width
 * non-joiner and joiner, the left-to-right, right-to-left and Arabic letter marks, the variation selectors and private use.
 */
const ORTHOGRAPHIC: ReadonlyArray<readonly [number, number]> = [
	[0x061c, 0x061c],
	// the Mongolian free variation selectors; U+180E, the vowel separator, is an invisible format character and stays out
	[0x180b, 0x180d],
	[0x180f, 0x180f],
	[0x200c, 0x200f],
	[0xfe00, 0xfe0f],
	[0xe0100, 0xe01ef],
	[0xe000, 0xf8ff],
	[0xf0000, 0xffffd],
	[0x100000, 0x10fffd],
];

const orthographic = (codePoint: number): boolean =>
	ORTHOGRAPHIC.some(([from, to]) => codePoint >= from && codePoint <= to);

describe("the text rule against the path rule", () => {
	it("is the path rule minus exactly the orthographic set, over every code point", () => {
		const differences: Array<string> = [];
		let refusedInPathOnly = 0;
		for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
			const char = String.fromCodePoint(codePoint);
			const inPath = unsafePathProblem(char);
			const inText = unsafeTextProblem(char);
			if (orthographic(codePoint)) {
				// allowed in text, refused in a path
				if (inText !== undefined || inPath !== "invisible-character") {
					differences.push(`U+${codePoint.toString(16).toUpperCase()}: text ${inText}, path ${inPath}`);
				}
				refusedInPathOnly += 1;
			} else if (inText !== inPath) {
				differences.push(`U+${codePoint.toString(16).toUpperCase()}: text ${inText}, path ${inPath}`);
			}
		}
		assert.deepStrictEqual(differences.slice(0, 20), []);
		// Control: the set is not empty, and a code point the kit counts invisible but no list names stays refused in text.
		assert.isAbove(refusedInPathOnly, 6000);
		assert.strictEqual(unsafeTextProblem("\u034f"), "invisible-character");
	});

	it("refuses the Mongolian vowel separator and a lone surrogate in both rules", () => {
		for (const text of ["a\u180eb", `a${String.fromCharCode(0xd800)}b`, `a${String.fromCharCode(0xdfff)}`]) {
			assert.strictEqual(unsafeTextProblem(text), "invisible-character");
			assert.strictEqual(unsafePathProblem(text), "invisible-character");
		}
	});

	it("keeps a joiner that does its work in text and refuses it in a path", () => {
		const persian = `\u0645\u06cc${String.fromCodePoint(0x200c)}\u062e\u0648\u0627\u0647\u0645`;
		const family = `${String.fromCodePoint(0x1f468)}${String.fromCodePoint(0x200d)}${String.fromCodePoint(0x1f469)}`;
		const heart = `\u2764${String.fromCodePoint(0xfe0f)}`;
		for (const text of [persian, family, heart]) {
			assert.strictEqual(unsafeTextProblem(text), undefined);
			assert.strictEqual(unsafePathProblem(text), "invisible-character");
		}
	});
});
