import { assert, describe, it } from "@effect/vitest";
import type { FoundSecret } from "@okfit/core";
import { Bundle, DiagnosticRange } from "@okfit/core";
import { SECRET_MASK as M, maskSecrets } from "../../src/secrets/mask.js";

const at = (text: string, ...words: ReadonlyArray<string>): ReadonlyArray<FoundSecret> =>
	words.map((word) => {
		const offset = text.indexOf(word);
		assert.isAtLeast(offset, 0, `control: the text holds ${word}`);
		return { rule: "r", range: DiagnosticRange.fromOffset(text, offset, word.length) };
	});
const concept = (lines: string, body = "Body.\n") => `---\ntype: Note\n${lines}\n---\n\n${body}`;

describe("maskSecrets", () => {
	it("masks each place in the body and joins the ones that overlap", () => {
		const text = concept("title: T", "a PLANT b XPLANTY c\n");
		assert.strictEqual(
			maskSecrets(text, at(text, "PLANT", "XPLANT", "PLANTY")),
			concept("title: T", `a ${M} b ${M} c\n`),
		);
	});

	it("masks the whole value of a frontmatter line, so the file is still a concept", () => {
		for (const [line, word, expected] of [
			['token: "a PLANT b"', "PLANT", `token: ${M}`],
			['token: "PLANT"', '"PLANT', `token: ${M}`],
			["token: PLANT", "token: PLANT", `token: ${M}`],
			["tags:\n  - a\n  - PLANT", "PLANT", `tags:\n  - a\n  - ${M}`],
			["tags: [a, PLANT]", "PLANT", `tags: ${M}`],
			["note: |\n  one\n  PLANT\n  two", "PLANT", `note: |\n  one\n  ${M}\n  two`],
			["token: PLANT\r", "PLANT", `token: ${M}\r`],
		] as const) {
			const text = concept(line);
			const masked = maskSecrets(text, at(text, word));
			assert.strictEqual(masked, concept(expected), line);
			assert.isDefined(Bundle.parseFile("a.md", masked ?? "").concept, line);
		}
	});

	it("takes the whole line for a secret that is the key", () => {
		const text = concept("PLANT: value");
		assert.strictEqual(maskSecrets(text, at(text, "PLANT")), concept(M));
	});

	it("masks a secret that runs from the frontmatter into the body, and a text with no frontmatter", () => {
		const text = concept("token: ONE", "TWO\n");
		assert.notMatch(maskSecrets(text, at(text, "ONE\n---\n\nTWO")) ?? "ONE", /ONE|TWO/);
		assert.strictEqual(maskSecrets("PLANT", at("PLANT", "PLANT")), M);
	});

	it("shows nothing when a secret has no place, and changes nothing when there is none", () => {
		assert.isUndefined(maskSecrets("text", [{ rule: "r", range: undefined }]));
		assert.strictEqual(maskSecrets("text", []), "text");
	});
});
