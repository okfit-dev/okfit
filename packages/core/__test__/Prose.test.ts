import { assert, describe, it, vi } from "@effect/vitest";
import type { MarkdownDocument } from "@effected/markdown";
import { MarkdownProse } from "@effected/markdown";
import { Result } from "effect";
import { Bundle } from "../src/Bundle.js";
import type { ProseSentence } from "../src/Prose.js";
import { Prose } from "../src/Prose.js";

// The prose view of a document: which text it holds, what each sentence is named, and that a range is the sentence's own
// place in the file whatever the file is written with.

const parsed = (source: string): MarkdownDocument => Result.getOrThrow(Bundle.parseDocument(source));
const proseOf = (source: string) => Prose.of(parsed(source));
const named = (source: string): ReadonlyArray<readonly [string, string]> =>
	proseOf(source).sentences.map(({ name, text }) => [name, text] as const);
const texts = (source: string): ReadonlyArray<string> => proseOf(source).sentences.map(({ text }) => text);
/** The source under a sentence's range. */
const sliced = (source: string, { range }: ProseSentence): string =>
	source.slice(range.offset, range.offset + range.length);

const PROCEDURE = `---
type: Runbook
title: Deploy. Not prose.
---

# Deploy the site

A deploy takes ten minutes. It needs no approval.

## Steps

1. Pull the tag. Check that it is signed.
2. Run the script:
   - It prints a line per host.

\`\`\`sh
echo "Not prose. Not at all."
\`\`\`

| Host | Note |
| ---- | ---- |
| a    | Not prose. |

> Someone else's words.
`;

describe("Prose.of", () => {
	it("names the sentences of a procedure: headings, explanations, steps and list items", () => {
		assert.deepStrictEqual(named(PROCEDURE), [
			["heading", "Deploy the site"],
			["explanation", "A deploy takes ten minutes."],
			["explanation", "It needs no approval."],
			["heading", "Steps"],
			["procedure-step", "Pull the tag."],
			["procedure-step", "Check that it is signed."],
			["procedure-step", "Run the script:"],
			["list-item", "It prints a line per host."],
		]);
	});

	it("reads the prose of a concept over the whole file, frontmatter counted in the offsets", () => {
		const { concept } = Bundle.parseFile("deploy.md", PROCEDURE);
		assert.isDefined(concept);
		if (concept === undefined) return;
		for (const sentence of Prose.of(concept.document).sentences) {
			assert.strictEqual(sliced(PROCEDURE, sentence), sentence.text);
		}
	});

	it("does not split at an abbreviation, a version, a file name, a decimal, an initial or a numbered start", () => {
		for (const one of [
			"Use a tool, e.g. Turbo, i.e. The runner.",
			"Ask Dr. Smith or J. Smith about it.",
			"See Fig. 2 and no. 7 of the list.",
			"Version 1.2.3 needs Node 24.0 or later.",
			"Edit okfit.toml and README.md first.",
			"It grew by 3.5 percent.",
			"The U.S. English spelling wins.",
			"Run `a. B` and stop.",
		]) {
			assert.deepStrictEqual(texts(`${one}\n`), [one.replaceAll("`", "")], one);
		}
	});

	it("splits at a full stop, a question, an exclamation and an ellipsis, closing marks included", () => {
		assert.deepStrictEqual(texts('One is done. Is two? "Yes!" Then three… Four.\n'), [
			"One is done.",
			"Is two?",
			'"Yes!"',
			"Then three…",
			"Four.",
		]);
	});

	it("a name written in lower case opens a sentence when it holds a hyphen, a slash, a hash or a digit", () => {
		assert.deepStrictEqual(texts("It works. savvy-web/systems holds it. md5 is old. so it goes on.\n"), [
			"It works.",
			"savvy-web/systems holds it.",
			"md5 is old. so it goes on.",
		]);
	});

	const RICH =
		'Use the [build *tool*](./tool.md "T.") now. 𝒜 *second*\nsentence goes `on. Here` too. **Third** &amp; last.';
	for (const [name, source] of [
		["LF", RICH],
		["CRLF", RICH.replaceAll("\n", "\r\n")],
		["a byte order mark", `\uFEFF${RICH}`],
		["a list item", `- ${RICH.replaceAll("\n", "\n  ")}`],
	] as const) {
		it(`gives exact ranges over ${name}: links, emphasis, code, an astral character and a hard wrap`, () => {
			const view = proseOf(source);
			assert.deepStrictEqual(
				view.sentences.map(({ text }) => text),
				["Use the build tool now.", "𝒜 second sentence goes on. Here too.", "Third & last."],
			);
			const [first, second, third] = view.sentences.map((sentence) => sliced(source, sentence));
			assert.strictEqual(first, 'Use the [build *tool*](./tool.md "T.") now.');
			assert.match(second ?? "", /^𝒜 \*second\*\r?\n(?: {2})?sentence goes `on\. Here` too\.$/u);
			assert.strictEqual(third, "Third** &amp; last.");
		});
	}

	it("builds the view once, on the first read, and not before", () => {
		const build = vi.spyOn(MarkdownProse, "of");
		try {
			const view = proseOf(PROCEDURE);
			assert.strictEqual(build.mock.calls.length, 0);
			assert.isAbove(view.sentences.length, 0);
			assert.isAbove(view.paragraphs.length, 0);
			assert.strictEqual(view.sentences, view.sentences);
			assert.strictEqual(build.mock.calls.length, 1);
		} finally {
			build.mockRestore();
		}
	});

	it("counts the words of a sentence, a code span as one", () => {
		const [first, second] = proseOf("Run `a b c` in well-known v1.2.3 now. Then stop.\n").sentences;
		assert.strictEqual(first?.words, 6);
		assert.strictEqual(second?.words, 2);
	});
});
