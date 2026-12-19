import { assert, describe, it } from "@effect/vitest";
import { unsafePathProblem, unsafeTextProblem } from "../src/internal/unsafeText.js";

/**
 * The code points the text rule allows and the path rule refuses, as the scaffold's documentation lists them: the zero-width
 * non-joiner and joiner, the left-to-right, right-to-left and Arabic letter marks, the variation selectors and private use.
 */
const ORTHOGRAPHIC: ReadonlyArray<readonly [number, number]> = [
	[0x061c, 0x061c],
	[0x180b, 0x180f],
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
});
