import { assert, describe, it } from "@effect/vitest";
import type { MarkdownEdit } from "@effected/markdown";
import { Option } from "effect";
import { suppressInFile, suppressOnLine } from "../../src/features/suppressEdits.js";

const NEXT = "<!-- okfit-disable-next-line stale -->";
const FILE = "<!-- okfit-disable-file stale -->";
const HEAD = "---\ntype: Idea\n---\n";

const applied = (source: string, edit: Option.Option<MarkdownEdit>): string | undefined =>
	Option.getOrUndefined(
		Option.map(
			edit,
			({ offset, length, content }) => source.slice(0, offset) + content + source.slice(offset + length),
		),
	);

describe("suppressOnLine", () => {
	/** Each row: what the line is in, the text, the line that holds `here`, and the text after. */
	const rows: ReadonlyArray<readonly [string, string, string | undefined]> = [
		["a paragraph's first line", "# T\n\nhere\n", `# T\n\n${NEXT}\nhere\n`],
		["a heading", "Text.\n\n## here\n", `Text.\n\n${NEXT}\n## here\n`],
		["the first line of the body", `${HEAD}here\n`, `${HEAD}${NEXT}\nhere\n`],
		["the first line of a file", "here\n", `${NEXT}\nhere\n`],
		["an indented line of a list", "- a\n\n  here\n", `- a\n\n  ${NEXT}\n  here\n`],
		["CRLF text", "# T\r\n\r\nhere\r\n", `# T\r\n\r\n${NEXT}\r\nhere\r\n`],
		["the middle of a paragraph", "One\nhere\nthree\n", `One ${NEXT}\nhere\nthree\n`],
		["the middle of a CRLF paragraph", "One\r\nhere\r\n", `One ${NEXT}\r\nhere\r\n`],
		["a later item of a list", "- a\n- here\n", `- a ${NEXT}\n- here\n`],
		["a later line of a quote", "> a\n> here\n", `> a ${NEXT}\n> here\n`],
		["a code block", "```\na\nhere\n```\n", undefined],
		["a table", "| a |\n| --- |\n| b |\n| here |\n", undefined],
		["a tag over two lines", 'Text <a\nhref="here">x</a>.\n', undefined],
		["an image tag over two lines", '<img\n  src="here">\n', undefined],
		["the opening tag of a block", '<div\n  class="here">\n\nText.\n\n</div>\n', undefined],
		["a line under a frontmatter that never closes", "---\ntype: Idea\n\n# T\n\nhere\n", undefined],
		["a line after a tag", "One <b>two</b>\nhere <i>three</i>\n", `One <b>two</b> ${NEXT}\nhere <i>three</i>\n`],
		["the frontmatter", "---\ntype: Idea\ntitle: here\n---\n\nText.\n", undefined],
	];
	for (const [what, source, expected] of rows) {
		it(`${expected === undefined ? "has no place in" : "covers"} ${what}`, () => {
			const line = source.slice(0, source.indexOf("here")).split("\n").length - 1;
			assert.strictEqual(applied(source, suppressOnLine(source, line, "stale")), expected);
		});
	}

	it("covers a second line of a file that names the same code above, other HTML between them", () => {
		for (const between of ["one<br>two", "<!-- okfit-disable-next-line broken-links -->\nfoo"]) {
			const source = `# T\n\n${NEXT}\nfirst\n\n${between}\n\nhere\n`;
			const line = source.split("\n").indexOf("here");
			assert.strictEqual(
				applied(source, suppressOnLine(source, line, "stale")),
				source.replace("here", `${NEXT}\nhere`),
			);
		}
	});

	it("does not make the line above longer for a line that is too long", () => {
		const code = "markdown/line-length";
		assert.isTrue(Option.isNone(suppressOnLine("One\nhere\n", 1, code)));
		assert.isTrue(Option.isSome(suppressOnLine("# T\n\nhere\n", 2, code)));
	});

	it("has no place past the end of the file", () => {
		assert.isTrue(Option.isNone(suppressOnLine("a\n", 9, "stale")));
	});

	it("stacks over a comment already there", () => {
		const source = "# T\n\n<!-- okfit-disable-next-line broken-links -->\nhere\n";
		assert.strictEqual(
			applied(source, suppressOnLine(source, 3, "stale")),
			`# T\n\n<!-- okfit-disable-next-line broken-links -->\n${NEXT}\nhere\n`,
		);
	});
});

describe("suppressInFile", () => {
	const rows: ReadonlyArray<readonly [string, string, string]> = [
		["after the frontmatter", `${HEAD}\n# T\n`, `${HEAD}\n${FILE}\n\n# T\n`],
		["and sets it off from a body that follows at once", `${HEAD}# T\n`, `${HEAD}\n${FILE}\n\n# T\n`],
		["at the start of a file with no frontmatter", "# T\n", `${FILE}\n\n# T\n`],
		["after a frontmatter that ends the file", "---\ntype: Idea\n---", `---\ntype: Idea\n---\n\n${FILE}\n`],
		["in CRLF text", "---\r\na: b\r\n---\r\n\r\n# T\r\n", `---\r\na: b\r\n---\r\n\r\n${FILE}\r\n\r\n# T\r\n`],
		["in an empty file", "", `${FILE}\n`],
	];
	for (const [what, source, expected] of rows) {
		it(`puts the comment ${what}`, () => {
			assert.strictEqual(applied(source, suppressInFile(source, "stale")), expected);
		});
	}

	it("has no place where a frontmatter never closes, whose error it would hide", () => {
		for (const source of ["---\ntype: Idea\n\n# T\n", "---\ntype: Idea\n---  \n\n# T\n", "---\ra: b\r"])
			assert.isTrue(Option.isNone(suppressInFile(source, "stale")), source);
	});
});
