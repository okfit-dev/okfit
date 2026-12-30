import { assert, describe, it, vi } from "@effect/vitest";
import type { MarkdownDocument, MarkdownRange } from "@effected/markdown";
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

	/** Each sentence's count and its asides, each with its count and the source under its range. */
	const counted = (source: string) =>
		proseOf(source).sentences.map(({ words, asides }) => [
			words,
			...asides.map((aside) => {
				const under = source.slice(aside.range.offset, aside.range.offset + aside.range.length);
				return `${aside.words}: ${aside.text}${under === aside.text ? "" : ` = ${under}`}`;
			}),
		]);

	it("counts an aside as one word of its sentence, and its own words apart", () => {
		assert.deepStrictEqual(counted("Run it (or ask *Ann* first) now (see `a b`).\n"), [
			[5, "4: or ask Ann first = or ask *Ann* first", "2: see a b = see `a b"],
		]);
	});

	it("takes the outermost pair, whose opening mark starts the sentence or follows a space", () => {
		assert.deepStrictEqual(counted("One (two (three four) five) six.\n"), [[3, "4: two (three four) five"]]);
		assert.deepStrictEqual(counted("Open file(s) now.\n"), [[4]]);
		assert.deepStrictEqual(counted("(One two) three. (Four five.) Six\n(seven eight).\n"), [
			[2, "2: One two"],
			[1, "2: Four five."],
			[2, "2: seven eight"],
		]);
	});

	it("finds an aside inside a pair that is none, and none inside an aside", () => {
		assert.deepStrictEqual(counted("call(a (b c d) e) z.\n"), [[5, "3: b c d"]]);
		assert.deepStrictEqual(counted("call(a (b (c) d) e (f g)) z.\n"), [[6, "3: b (c) d", "2: f g"]]);
		assert.deepStrictEqual(counted("See (call(a (b c) d) e) z.\n"), [[3, "6: call(a (b c) d) e"]]);
	});

	it("looks at no mark without its partner, none in code and no pair without a word", () => {
		assert.deepStrictEqual(counted("One (two three four.\n"), [[4]]);
		assert.deepStrictEqual(counted("One) two (three (four five) six.\n"), [[5, "2: four five"]]);
		assert.deepStrictEqual(counted("One `(` two three `)` four `f (a b)` five.\n"), [[8]]);
		assert.deepStrictEqual(counted("Say (`)` or x) and () or (!) here.\n"), [[5, "3: ) or x = )` or x"]]);
		assert.deepStrictEqual(counted("See (https://x.org/a_(b) and c) now.\n"), [[3, "3: https://x.org/a_(b) and c"]]);
	});

	it("keeps an aside of several sentences when the sentence goes on, and has none where a sentence ends inside it", () => {
		assert.deepStrictEqual(counted("Run it (build first. then test. then ship) today.\n"), [
			[4, "6: build first. then test. then ship"],
		]);
		assert.deepStrictEqual(texts("Run it (build first. Then test) today.\n"), [
			"Run it (build first.",
			"Then test) today.",
		]);
		assert.deepStrictEqual(counted("Run it (build first. Then test) today.\n"), [[4], [3]]);
	});
});

describe("Prose.wordsIn", () => {
	it("counts each word of an aside, as a section's least number of words does", () => {
		const source = "One two (three four five) six.\n";
		const view = proseOf(source);
		assert.strictEqual(view.sentences[0]?.words, 4);
		assert.strictEqual(Prose.wordsIn(view, { offset: 0, length: source.length } as MarkdownRange), 6);
	});
});
