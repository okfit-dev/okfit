import { assert, describe, it } from "@effect/vitest";
import { rules } from "@effected/markdown-lint/rules/all";
import { Effect, Result, Schema } from "effect";
import { Bundle } from "../src/Bundle.js";
import { CoreChecks } from "../src/CoreChecks.js";
import { MarkdownCode } from "../src/CoreCode.js";
import type { MarkdownSettings } from "../src/MarkdownSettings.js";
import { CHECK_NOW } from "./utils/checkRun.js";

const CODES = CoreChecks.markdown.codes;

/** Runs the check over `text` with only the codes of `on` not `off`. */
const lint = (
	text: string,
	on: ReadonlyArray<string>,
	settings: Readonly<Record<string, Record<string, unknown>>> = {},
) =>
	CoreChecks.markdown.run({
		root: "/b",
		file: "a.md",
		values: {
			markdown: { text, document: Result.getOrUndefined(Bundle.parseDocument(text)) },
			settings: new Map(Object.entries(settings)) satisfies MarkdownSettings,
		},
		off: new Set(CODES.filter((code) => !on.includes(code))),
		now: CHECK_NOW,
	});

/** What a range covers in `text`, with its position. */
const covered = (
	text: string,
	range: { offset: number; length: number; line: number; character: number } | undefined,
) =>
	range === undefined
		? undefined
		: [text.slice(range.offset, range.offset + range.length), range.line, range.character];

describe("the codes of the markdown check", () => {
	it("are one per rule of the kit, in its order, each the rule's first lower-case name, then okfit's own", () => {
		assert.strictEqual(CODES.length, rules.length + 1);
		assert.strictEqual(new Set(CODES).size, CODES.length);
		for (const code of CODES) assert.isTrue(Schema.is(MarkdownCode)(code), code);
		for (const code of ["markdown/line-length", "markdown/single-title", "markdown/first-line-heading"])
			assert.include(CODES, code);
		assert.strictEqual(CODES[0], "markdown/heading-increment");
	});
});

describe("the markdown check over one file", () => {
	it.effect("gives a finding its code, markdownlint's text and the range the rule names", () =>
		Effect.gen(function* () {
			const text = "---\ntype: Idea\n---\n\n# A\n\nSee https://example.com now.\n";
			const found = yield* lint(text, ["markdown/no-bare-urls"]);
			assert.deepStrictEqual(
				found.map(({ file, code, severity, message }) => [file, code, severity, message]),
				[["a.md", "markdown/no-bare-urls", "error", 'Bare URL used [Context: "https://example.com"] (MD034)']],
			);
			assert.deepStrictEqual(covered(text, found[0]?.range), ["https://example.com", 6, 4]);
		}),
	);

	it.effect("names a rule's other names, and gives a finding with no range the rest of its line", () =>
		Effect.gen(function* () {
			const text = "# A\n\n# B\n";
			const [found] = yield* lint(text, ["markdown/single-title"]);
			assert.isTrue(found?.message.endsWith('[Context: "B"] (MD025, single-h1)'), found?.message);
			assert.deepStrictEqual(covered(text, found?.range), ["# B", 2, 0]);
		}),
	);

	it.effect("ranges hold after a byte order mark and over CRLF", () =>
		Effect.gen(function* () {
			for (const text of [
				"\uFEFFhttps://a.example\r\n\r\nand https://b.example\r\n",
				"\uFEFF\r\nhttps://a.example\r\n",
			]) {
				const found = yield* lint(text, ["markdown/no-bare-urls"]);
				assert.isAbove(found.length, 0);
				for (const { range } of found) assert.match(String(covered(text, range)?.[0]), /^https:\/\/[ab]\.example$/u);
			}
		}),
	);

	it.effect("runs no rule whose code is off, whatever a comment in the file says", () =>
		Effect.gen(function* () {
			const text =
				'<!-- markdownlint-configure-file { "MD034": true, "default": true } -->\n\n# A\n\n# B\n\nhttps://a.example\n';
			const found = yield* lint(text, ["markdown/single-title"]);
			assert.deepStrictEqual(
				found.map(({ code }) => code),
				["markdown/single-title"],
			);
			assert.deepStrictEqual(yield* lint(text, []), []);
		}),
	);

	it.effect("honours markdownlint's inline comments", () =>
		Effect.gen(function* () {
			const text = "# A\n\n<!-- markdownlint-disable-next-line MD034 -->\nhttps://a.example\n\nhttps://b.example\n";
			const found = yield* lint(text, ["markdown/no-bare-urls"]);
			assert.deepStrictEqual(
				found.map(({ range }) => covered(text, range)?.[0]),
				["https://b.example"],
			);
		}),
	);

	it.effect("reads a rule's settings, and never its level from them", () =>
		Effect.gen(function* () {
			const text = "# A\n\n12345 6789 abc\n";
			const on = ["markdown/line-length"];
			assert.deepStrictEqual(yield* lint(text, on), []);
			const settings = { "line-length": { line_length: 5 } };
			assert.lengthOf(yield* lint(text, on, settings), 1);
			assert.lengthOf(
				yield* lint(text, on, { "line-length": { ...settings["line-length"], enabled: false, severity: "warning" } }),
				1,
			);
			assert.deepStrictEqual(
				yield* lint(text, on, { "no-such-rule": { line_length: 5 }, MD013: { line_length: 5 } }),
				[],
			);
		}),
	);

	it.effect("quotes a document as one plain line, with no escape sequence or hidden character", () =>
		Effect.gen(function* () {
			const at = (...points: ReadonlyArray<number>) => String.fromCodePoint(...points);
			const hidden = [at(0x1b), at(0x07), at(0x202e), at(0x200b)];
			const text = `# A\n\n# red ${at(0x1b)}[31m${at(0x1b)}]8;;https://e.example${at(0x07)} b${at(0x202e)}c${at(0x200b)}d\n`;
			const [found] = yield* lint(text, ["markdown/single-title"]);
			assert.include(found?.message, '[Context: "red ');
			for (const character of hidden) assert.notInclude(found?.message, character);
		}),
	);

	it.effect("gives every finding a range inside the text, under every rule", () =>
		Effect.gen(function* () {
			let total = 0;
			for (const text of [
				"",
				"\uFEFF",
				"\uFEFF\n\n",
				"\uFEFF# A",
				" ",
				"\t",
				"# A  \r\n\r\n\r\n#B\r",
				"\uFEFF---\r\n---\r\nx",
				"x\u2028# \u{1F600}\t",
			]) {
				for (const { range } of yield* lint(text, CODES)) {
					total += 1;
					assert.isAtLeast(range?.length ?? -1, 0, JSON.stringify(text));
					assert.isAtMost((range?.offset ?? 0) + (range?.length ?? 0), text.length, JSON.stringify(text));
				}
			}
			assert.isAbove(total, 0);
		}),
	);

	it.effect("gives nothing for a file that was refused or that the kit cannot parse", () =>
		Effect.gen(function* () {
			const run = (markdown: { text: string; document: undefined } | undefined) =>
				CoreChecks.markdown.run({
					root: "/b",
					file: "a.md",
					values: { markdown, settings: new Map() },
					now: CHECK_NOW,
				});
			assert.deepStrictEqual(yield* run(undefined), []);
			assert.deepStrictEqual(yield* run({ text: "https://a.example", document: undefined }), []);
		}),
	);
});
