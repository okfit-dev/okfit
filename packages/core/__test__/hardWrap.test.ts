import { assert, describe, it } from "@effect/vitest";
import { Effect, Result, Schema } from "effect";
import { Bundle } from "../src/Bundle.js";
import { CoreChecks } from "../src/CoreChecks.js";
import type { Diagnostic } from "../src/Diagnostic.js";
import { DiagnosticFix } from "../src/DiagnosticFix.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { Suppressions } from "../src/Suppressions.js";
import { CHECK_NOW } from "./utils/checkRun.js";
import { renderHtml } from "./utils/renderHtml.js";

const CODE = "hard-wrapped-paragraph";

const lint = (text: string, file = "a.md") =>
	CoreChecks.hardWrappedParagraph.run({
		root: "/b",
		file,
		values: { markdown: { text, document: Result.getOrUndefined(Bundle.parseDocument(text)) } },
		now: CHECK_NOW,
	});

/** The text with every fix among `found` applied at once. */
const joined = (text: string, found: ReadonlyArray<Diagnostic>) =>
	DiagnosticFix.applyAll(
		text,
		found.flatMap(({ fix }) => fix?.edits ?? []),
	);

describe(CODE, () => {
	it("is off by default, and not one of the markdown family's names", () => {
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, CODE), "off");
		assert.strictEqual(OkfitConfig.lintCodeInfo(CODE).default, "off");
		assert.notInclude(CoreChecks.markdown.codes, `markdown/${CODE}`);
	});

	it.effect("gives one finding for a paragraph, on all of it, however many lines it has", () =>
		Effect.gen(function* () {
			const text = "# A\n\none\ntwo\nthree\n\nshort\n\n- four\n  five\n- six\n";
			const found = yield* lint(text);
			assert.deepStrictEqual(
				found.map(({ range }) => [text.slice(range?.offset, (range?.offset ?? 0) + (range?.length ?? 0)), range?.line]),
				[
					["one\ntwo\nthree", 2],
					["four\n  five", 8],
				],
			);
			assert.include(found[0]?.message ?? "", "2 line breaks");
			assert.include(found[1]?.message ?? "", "1 line break ");
			assert.isTrue(found[0]?.fix?.safe);
			assert.isUndefined(found[0]?.fix?.group);
		}),
	);

	it.effect("says nothing of a long line, or of anything that is no paragraph", () =>
		Effect.gen(function* () {
			for (const text of [
				`${"word ".repeat(400)}\n`,
				"---\ntype: Idea\ntitle: >\n  a\n  b\n---\n\ntext\n",
				"```\na\nb\n```\n\n    c\n    d\n",
				"| a | b |\n| - | - |\n| c | d |\n",
				"<div>\na\nb\n</div>\n",
				"Heading\nover two\n===\n",
				'[a]: https://a.example\n  "title"\n[b]: https://b.example\n',
				"<!-- a\nb -->\n",
				"",
			])
				assert.lengthOf(yield* lint(text), 0, JSON.stringify(text));
		}),
	);

	it.effect("leaves a break the author asked for, and joins the lines around it", () =>
		Effect.gen(function* () {
			for (const text of ["one  \ntwo\n", "one\\\ntwo\n", "one<br>\ntwo\n", "one<BR /> \ntwo\n"])
				assert.lengthOf(yield* lint(text), 0, JSON.stringify(text));
			const text = "a\nb  \n  c\nd<br>\ne\nf\\\ng\n";
			assert.strictEqual(joined(text, yield* lint(text)), "a b  \n  c d<br>\ne f\\\ng\n");
		}),
	);

	it.effect("leaves a line that means something to a tool that reads Markdown", () =>
		Effect.gen(function* () {
			for (const text of [
				"> [!NOTE]\n> one line\n",
				"> [!warning]- A title\n> one line\n",
				":::note\none line\n:::\n",
				"$$\na + b\n= c\n$$\n",
			])
				assert.lengthOf(yield* lint(text), 0, JSON.stringify(text));
			const alert = "> [!NOTE]\n> one\n> two\n";
			assert.strictEqual(joined(alert, yield* lint(alert)), "> [!NOTE]\n> one two\n");
			const directive = ":::note\none\ntwo\n:::\n";
			assert.strictEqual(joined(directive, yield* lint(directive)), ":::note\none two\n:::\n");
		}),
	);

	it.effect("does not judge MDX, whose imports read as a paragraph", () =>
		Effect.gen(function* () {
			const text = 'import A from "./a"\nimport B from "./b"\n';
			assert.lengthOf(yield* lint(text, "docs/a.mdx"), 0);
			assert.lengthOf(yield* lint(text, "docs/a.md"), 1);
		}),
	);

	it.effect("joins with one space and keeps what the reader sees", () =>
		Effect.gen(function* () {
			for (const [text, expected] of [
				["one\ntwo", "one two"],
				["one \n   two\t\nthree\n", "one two three\n"],
				["\uFEFFone\r\ntwo\r\n\r\nthree\r\n", "\uFEFFone two\r\n\r\nthree\r\n"],
				["one\rtwo\r", "one two\r"],
				["> one\n> two\n>three\n", "> one two three\n"],
				["> one\nlazy\n", "> one lazy\n"],
				["> > one\n> two\nthree\n", "> > one two three\n"],
				["> - one\n>   two\n>\n>   three\n>   four\n", "> - one two\n>\n>   three four\n"],
				["1000. > one\n      > two\n", "1000. > one two\n"],
				["- one\n  - two\n    three\nfour\n", "- one\n  - two three four\n"],
				["10. one\n    two\n", "10. one two\n"],
				["- [ ] one\n      two\n", "- [ ] one two\n"],
				["a `b\nc` d\n", "a `b c` d\n"],
				["- a `b\n  c` d\n", "- a `b c` d\n"],
				["a [b\nc](x.md\n'T') **d\ne**\n", "a [b c](x.md 'T') **d e**\n"],
				["see [a\nb][c\nd]\n\n[c d]: x.md\n", "see [a b][c d]\n\n[c d]: x.md\n"],
				["one\n14. two\n", "one 14. two\n"],
				["one\n#two\n    - three\n    # four\n", "one #two - three # four\n"],
				["one <b>two\nthree</b>\n", "one <b>two three</b>\n"],
				["\uC548\uB155\n\uD558\uC138\uC694\n", "\uC548\uB155 \uD558\uC138\uC694\n"],
			] as const) {
				const found = yield* lint(text);
				assert.strictEqual(joined(text, found), expected, JSON.stringify(text));
				assert.strictEqual(renderHtml(expected), renderHtml(text), JSON.stringify(text));
				assert.lengthOf(yield* lint(expected), 0, JSON.stringify(expected));
			}
		}),
	);

	it.effect("joins the lines of a footnote", () =>
		Effect.gen(function* () {
			const text = "see[^1]\n\n[^1]: one\n    two\n";
			assert.strictEqual(joined(text, yield* lint(text)), "see[^1]\n\n[^1]: one two\n");
		}),
	);

	it.effect("reports without a fix where a joined line would not read the same", () =>
		Effect.gen(function* () {
			for (const text of [
				'one <a\nhref="x">two</a>\n',
				"one <!-- two\nthree --> four\n",
				"![one\ntwo](x.png)\n",
				'[one](x.md "two\nthree")\n',
				"- [ ]\n  one\n",
				// Some readers let the block above go on, or read these lines as a table.
				"[a]: x.md\n<b>\ntwo\n",
				"[a]: x.md\n- one\n  two\n",
				"| one |\n---\ntwo\nthree\n",
				"one\n| - | - |\ntwo\n",
				// Renderers differ on the white space of a code span at a line ending.
				"a `b \nc`\n",
				"a `b\n c`\n",
				"> - `a\n  b`\n",
				// The joined line would be the header of a table.
				"a | b\nc  \n:-|-:\n",
			]) {
				const found = yield* lint(text);
				assert.lengthOf(found, 1, JSON.stringify(text));
				assert.isUndefined(found[0]?.fix, JSON.stringify(text));
			}
		}),
	);

	/** Each has one finding for its wrapped paragraph, and no fix there. */
	const withoutFix = (texts: ReadonlyArray<string>) =>
		Effect.gen(function* () {
			for (const text of texts) {
				const found = yield* lint(text);
				assert.isAbove(found.length, 0, JSON.stringify(text));
				assert.isTrue(
					found.every(({ fix }) => fix === undefined),
					JSON.stringify(text),
				);
			}
		});

	it.effect("offers no fix for a paragraph a comment to a linter stands in or reaches", () =>
		withoutFix([
			"one <!-- okfit-disable-next-line markdown/no-bare-urls -->\nhttps://x.example y\n",
			"one <i>x</i>\ntwo <!-- markdownlint-disable-line MD033 -->\n",
			"one\ntwo <!-- markdownlint-disable-next-line -->\n",
			"one <!-- markdownlint-disable -->\ntwo\n",
			"one\ntwo <!-- okfit-enable markdown/* -->\n",
			"<!-- markdownlint-disable-next-line MD033 -->\none\ntwo <i>x</i>\nthree\n",
			"<!-- MARKDOWNLINT-disable-next-line -->\n- one\n  two\n",
			"<!-- okfit-disable-next-line markdown/no-bare-urls -->\n\none\nhttps://x.example\n",
			"# A <!-- markdownlint-disable-next-line -->\none\ntwo\n",
			"> <!-- okfit-disable-next-line markdown/no-bare-urls\n> -- why -->\n>\n> one\n> two\n",
		]),
	);

	it.effect("joins below a comment whose reach ends before the paragraph, or is no one line", () =>
		Effect.gen(function* () {
			for (const [text, expected] of [
				[
					"<!-- markdownlint-disable-next-line -->\nabove\n\none\ntwo\n",
					"<!-- markdownlint-disable-next-line -->\nabove\n\none two\n",
				],
				["<!-- okfit-disable markdown/* -->\n\none\ntwo\n", "<!-- okfit-disable markdown/* -->\n\none two\n"],
			] as const)
				assert.strictEqual(joined(text, yield* lint(text)), expected);
		}),
	);

	it.effect("offers no fix where GitHub ends the list, the quote or the footnote at a lazy line", () =>
		withoutFix([
			'- see the screenshot\n<img src="a.png">\n',
			"> one\n> two\n<br>\n",
			'1. Click it\n<a name="x">\ntwo\n',
			"[^1]\n\n[^1]: one\n<b>\n",
			"- [x] \nnn\n2.\n",
		]),
	);

	it.effect("offers no fix where markdown-it ends them at an indented line, or reads a table", () =>
		withoutFix([
			"> one\n>      > two\n",
			"0)   a\n    # b\n",
			"> > a\n    ___\n",
			"> > a\n    ```\n",
			'>> - \t"\nb\n',
			"> x\n|\n---\n",
			"> a  \n    > b\nc\n",
		]),
	);

	it.effect("offers no fix where the line breaks are the text's own", () =>
		withoutFix([
			"x <pre>a\nb</pre>\n",
			"x <textarea>a\nb</textarea> y\n",
			"x <PRE>a</PRE>\nb <pre>c\nd</pre>\n",
			"<div>\n<pre>\n\none\ntwo\n\n</pre>\n</div>\n",
		]),
	);

	it.effect("joins outside such an element", () =>
		Effect.gen(function* () {
			const text = "x <pre>a</pre>\nb\n\none\ntwo\n";
			assert.strictEqual(joined(text, yield* lint(text)), "x <pre>a</pre> b\n\none two\n");
		}),
	);

	it.effect("offers no fix where renderers are known to disagree about what stands at a line ending", () =>
		withoutFix([
			"one\n\u00A0\ntwo\n",
			"one  \n\u00A0\nb\nc\n",
			"one\n\u00A0two\n",
			"one\u2003\ntwo\n",
			"see http://x.example](\\\nb\n",
			"so\n$$x = 1$$\nfollows\n",
			"one\n\u200B\n",
			"   o ``a\n   b `` c\n",
			"  run `npm\n  install` now\n",
			"- a\n\n   b `c\n   d`\n",
			"- [x] a `b\n      c`\n",
		]),
	);

	it.effect("leaves the lines of other tools' syntax", () =>
		Effect.gen(function* () {
			for (const text of [
				"!!! note\n    body text\n",
				'??? note "T"\n    body text\n',
				'=== "Tab"\n    body text\n',
				"text\n{: .cls}\n",
				"{: .cls}\ntext\n",
				"text\n{:.cls}\n",
				"{% note %}\ntext\n{% endnote %}\n",
				"Term\n: Definition\n",
				"Term\n:   Definition\n:   Another\n",
				"*[HTML]: a\n*[CSS]: b\n",
			]) {
				assert.strictEqual(joined(text, yield* lint(text)), text, JSON.stringify(text));
				assert.lengthOf(yield* lint(text), 0, JSON.stringify(text));
			}
			const terms = "One\nTwo\n: Definition\n";
			assert.strictEqual(joined(terms, yield* lint(terms)), terms);
			const body = "!!! note\n    body text\n    over two\n";
			assert.strictEqual(joined(body, yield* lint(body)), "!!! note\n    body text over two\n");
		}),
	);

	it.effect("one paragraph whose join would make another block takes no fix from the others", () =>
		Effect.gen(function* () {
			for (const odd of ["- [x]\n  done\n", "- [ ]\n  done\n- [x]\n  too\n", "1. - [ ]\n     x\n"]) {
				const text = `one\ntwo\n\n${odd}\nthree\nfour\n`;
				const found = yield* lint(text);
				assert.strictEqual(joined(text, found), `one two\n\n${odd}\nthree four\n`, JSON.stringify(text));
			}
		}),
	);

	it.effect("one paragraph that cannot be joined takes no fix from the others", () =>
		Effect.gen(function* () {
			const found = yield* lint("- one\n  two\n- ![a\n  b](x.png)\n- three\n  four\n");
			assert.deepStrictEqual(
				found.map(({ fix }) => fix !== undefined),
				[true, false, true],
			);
		}),
	);

	it.effect("adds no space beside text that is written without them", () =>
		Effect.gen(function* () {
			for (const text of [
				"\u4F60\u597D\n\u4E16\u754C\n",
				"\u3053\u3093\u306B\u3061\u306F\u3002\n\u4E16\u754C\n",
				"**\u4F60\u597D**\n*\u4E16\u754C*\n",
				"English\n\u4E2D\u6587\n",
				"\u4E2D\u6587\uFF0C\nEnglish\n",
				"\u0E2A\u0E27\u0E31\u0E2A\u0E14\u0E35\n\u0E0A\u0E32\u0E27\u0E42\u0E25\u0E01\n",
				"one\ntwo \u4E2D\n\u6587\n",
			]) {
				const found = yield* lint(text);
				assert.lengthOf(found, 1, JSON.stringify(text));
				assert.isUndefined(found[0]?.fix, JSON.stringify(text));
			}
			const inside = "one \u4E2D\u6587 two\nthree\n";
			assert.strictEqual(joined(inside, yield* lint(inside)), "one \u4E2D\u6587 two three\n");
		}),
	);

	it.effect("takes time in proportion to a hostile paragraph", () =>
		Effect.gen(function* () {
			// Few enough that the parser, which is slow on a run of spaces, does not decide the time.
			const blanks = " ".repeat(5_000);
			for (const text of [
				`a${blanks}b\nc\n`,
				"a `b` \n".repeat(20_000),
				`a\n${"- ".repeat(200)}\n${"|".repeat(100_000)}\n`,
			]) {
				const started = performance.now();
				yield* lint(text);
				assert.isBelow(performance.now() - started, 5000);
			}
		}),
	);

	/** Rules about the text of a line, which a join must neither silence nor wake; the levels of the rest say how it is laid out. */
	const TEXT_RULES = new Set(
		[
			"no-inline-html",
			"no-bare-urls",
			"no-empty-links",
			"no-alt-text",
			"descriptive-link-text",
			"no-reversed-links",
		].map((alias) => `markdown/${alias}`),
	);

	/** How often each such rule still reports once the comments of the text have had their say. */
	const others = (text: string) =>
		Effect.gen(function* () {
			const document = Result.getOrThrow(Bundle.parseDocument(text));
			const { codes } = CoreChecks.markdown;
			const found = yield* CoreChecks.markdown.run({
				root: "/b",
				file: "a.md",
				values: { markdown: { text, document }, settings: new Map() },
				off: new Set(codes.filter((code) => !TEXT_RULES.has(code))),
				now: CHECK_NOW,
			});
			const { suppressed } = Suppressions.apply(Suppressions.of(document), found, {
				codes: new Set(codes),
				isOff: (code) => !TEXT_RULES.has(code),
				isSettled: () => true,
				profileMissing: false,
			});
			return found
				.filter((one) => !suppressed.has(one))
				.map(({ code, message }) => `${code} ${message}`)
				.toSorted();
		});

	it.effect.prop(
		"a join changes nothing for the other rules, whatever comments stand around",
		[
			Schema.Array(
				Schema.Literals([
					"",
					"",
					"one",
					"two",
					"- three",
					"  four",
					"> five",
					"a <i>x</i>",
					"https://x.example y",
					"[](x)",
					"![](y.png)",
					"b <!-- markdownlint-disable-line -->",
					"<!-- markdownlint-disable-line MD033 --> c",
					"d <!-- markdownlint-disable-next-line MD034 -->",
					"<!-- markdownlint-disable-next-line -->",
					"<!-- markdownlint-disable -->",
					"e <!-- markdownlint-enable MD033 -->",
					"f <!-- okfit-disable-next-line markdown/no-bare-urls, markdown/no-inline-html -->",
					"<!-- okfit-disable-next-line markdown/* -->",
					"> <!-- okfit-disable-next-line markdown/* -->",
					"g <!-- okfit-disable markdown/no-bare-urls -->",
					"<!-- okfit-enable markdown/no-bare-urls --> h",
				]),
			),
		],
		([lines]) =>
			Effect.gen(function* () {
				const text = `${lines.join("\n")}\n`;
				const after = joined(text, yield* lint(text));
				assert.deepStrictEqual(yield* others(after), yield* others(text), JSON.stringify([text, after]));
			}),
		{ timeout: 60_000, arbitrary: { runs: 1500, size: 10, seed: "comments" } },
	);

	/** What the property's documents are made of; no footnote, which the renderer does not know. */
	const LINES = [
		...[
			"",
			"",
			"one",
			"two",
			"three  ",
			"four\\",
			"five ",
			"    six",
			"      seven",
			"\teight",
			"a | b",
			"- | -",
			"| - |",
		],
		...[
			"- a",
			"  b",
			"    c",
			"- [ ] d",
			"- [ ]",
			"1. e",
			"14. f",
			"* g",
			"+",
			"> h",
			"> > i",
			">j",
			">     > k",
			"> - l",
		],
		...["# H", "#h", "===", "---", "***", "```", "~~~", "`m", "n`", "`` o", "*p", "q*", "**r", "s**", "_t", "u_"],
		...[
			"[v",
			"w](x)",
			"[y]",
			"(z)",
			"[y]: x",
			'"T"',
			"![a",
			"<b",
			"b>",
			"<b>",
			"</b>",
			"<div>",
			"<!-- c",
			"-->",
			"<br>",
		],
		...["https://a.example", "&amp", ";", "\\", "\u4E2D", "\u6587 a", ":::note", "$$", "> [!NOTE]"],
	] as const;

	it.effect.prop(
		"applying the fixes, all or one alone, never changes what an independent renderer shows",
		[Schema.Array(Schema.Literals(LINES)), Schema.Literals(["\n", "\r\n"])],
		([lines, ending]) =>
			Effect.gen(function* () {
				// A blank line first, so that no document has front matter, which the renderer does not know.
				const text = `${ending}${lines.join(ending)}${ending}`;
				const fixable = (yield* lint(text)).filter(({ fix }) => fix !== undefined);
				const before = renderHtml(text);
				for (const some of [fixable, ...fixable.map((one) => [one])]) {
					const after = joined(text, some);
					assert.isTrue(some.every(({ fix }) => fix !== undefined && DiagnosticFix.fits(fix, text)));
					assert.strictEqual(renderHtml(after), before, JSON.stringify([text, after]));
				}
				assert.lengthOf(
					(yield* lint(joined(text, fixable))).filter(({ fix }) => fix !== undefined),
					0,
					JSON.stringify(text),
				);
			}),
		{ timeout: 60_000, arbitrary: { runs: 600, size: 10, seed: "hard-wrap" } },
	);
});
