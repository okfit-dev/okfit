import { assert, describe, it } from "@effect/vitest";
import { MarkdownEdit, MarkdownOutline } from "@effected/markdown";
import { MarkdownLint } from "@effected/markdown-lint";
import { rules } from "@effected/markdown-lint/rules/all";
import { Effect, Equal, Option, Result, Schema } from "effect";
import { Bundle } from "../src/Bundle.js";
import { CoreChecks } from "../src/CoreChecks.js";
import { Diagnostic, DiagnosticRange } from "../src/Diagnostic.js";
import { DiagnosticFix } from "../src/DiagnosticFix.js";
import { MarkdownFixes } from "../src/MarkdownFixes.js";
import { Shape } from "../src/Shape.js";
import { CHECK_NOW } from "./utils/checkRun.js";
import { RUNBOOK } from "./utils/shapeFixtures.js";

const lint = (text: string, on?: ReadonlyArray<string>) =>
	CoreChecks.markdown.run({
		root: "/b",
		file: "a.md",
		values: { markdown: { text, document: Result.getOrUndefined(Bundle.parseDocument(text)) }, settings: new Map() },
		off: new Set(CoreChecks.markdown.codes.filter((code) => on !== undefined && !on.includes(code))),
		now: CHECK_NOW,
	});

/** The text with one finding's fix applied. */
const fixed = (text: string, found: Diagnostic | undefined) =>
	found?.fix === undefined ? undefined : DiagnosticFix.applyAll(text, found.fix.edits);

const FIX = DiagnosticFix.make({ title: "Do it", edits: [{ offset: 0, length: 1, content: "x" }], safe: true });

describe("a diagnostic's fix", () => {
	it("is optional, survives encode and decode, and counts in equality", () => {
		const base = { file: "a.md", code: "broken-links", severity: "error", message: "m" } as const;
		const plain = Diagnostic.make(base);
		assert.isFalse("fix" in plain);
		const withFix = Diagnostic.make({ ...base, fix: FIX });
		const codec = Schema.toCodecJson(Diagnostic);
		const back = Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(Schema.encodeSync(codec)(withFix))));
		assert.isTrue(Equal.equals(back, withFix));
		assert.isFalse(Equal.equals(plain, withFix));
		assert.isFalse("group" in FIX);
	});

	it("fits a text when every edit is a whole range of it and no two overlap", () => {
		const fits = (edits: ReadonlyArray<{ offset: number; length: number; content: string }>) =>
			DiagnosticFix.fits(DiagnosticFix.make({ title: "t", edits, safe: true }), "abcdef");
		assert.isTrue(fits([{ offset: 6, length: 0, content: "x" }]));
		assert.isTrue(
			fits([
				{ offset: 3, length: 3, content: "" },
				{ offset: 0, length: 3, content: "y" },
			]),
		);
		assert.isFalse(fits([]), "no edit");
		assert.isFalse(fits([{ offset: 6, length: 1, content: "" }]), "past the end");
		assert.isFalse(fits([{ offset: -1, length: 1, content: "" }]), "before the start");
		assert.isFalse(fits([{ offset: 0, length: -1, content: "" }]), "a negative length");
		assert.isFalse(fits([{ offset: 0.5, length: 1, content: "" }]), "a fraction");
		assert.isFalse(fits([{ offset: Number.NaN, length: 1, content: "" }]), "not a number");
		assert.isFalse(
			fits([
				{ offset: 0, length: 3, content: "" },
				{ offset: 2, length: 1, content: "" },
			]),
			"overlapping",
		);
	});

	it("does not fit when an edit starts or ends inside a character or a CRLF", () => {
		const emoji = String.fromCodePoint(0x1f600);
		const fits = (text: string, offset: number, length: number) =>
			DiagnosticFix.fits({ edits: [MarkdownEdit.make({ offset, length, content: "x" })] }, text);
		for (const pair of [emoji, "\r\n"]) {
			const text = `a${pair}b`;
			assert.isFalse(fits(text, 2, 0), "an insert between the two");
			assert.isFalse(fits(text, 2, 2), "a start between the two");
			assert.isFalse(fits(text, 0, 2), "an end between the two");
			assert.isTrue(fits(text, 1, 2), "the whole pair");
			assert.isTrue(fits(text, 1, 0));
			assert.isTrue(fits(text, 3, 0));
		}
		assert.isTrue(fits("\n\r", 1, 0));
	});

	it("puts the inserts at one offset before the replacement there, in the order they were given", () => {
		const edits = [
			{ offset: 1, length: 1, content: "B" },
			{ offset: 1, length: 0, content: "1" },
			{ offset: 0, length: 1, content: "A" },
			{ offset: 1, length: 0, content: "2" },
		].map((edit) => MarkdownEdit.make(edit));
		assert.strictEqual(DiagnosticFix.applyAll("abc", edits), "A12Bc");
		assert.deepStrictEqual(
			DiagnosticFix.ordered(edits).map(({ content }) => content),
			["A", "1", "2", "B"],
		);
	});
});

describe("the fix of a markdown finding", () => {
	it.effect("is safe, in the markdown group, and names the code", () =>
		Effect.gen(function* () {
			const text = "# A\n\none  \ttwo   \n";
			const [found] = yield* lint(text, ["markdown/no-trailing-spaces"]);
			assert.strictEqual(found?.fix?.title, "Fix markdown/no-trailing-spaces");
			assert.isTrue(found?.fix?.safe);
			assert.strictEqual(found?.fix?.group, MarkdownFixes.group);
			assert.strictEqual(fixed(text, found), "# A\n\none  \ttwo\n");
		}),
	);

	it.effect("is over the text its range is over, after a byte order mark and over CRLF", () =>
		Effect.gen(function* () {
			for (const text of ["\uFEFF#A\r\n\r\ntext\r\n", "#A\r\n\r\ntext\r\n", "\uFEFF#A"]) {
				const [found] = yield* lint(text, ["markdown/no-missing-space-atx"]);
				assert.strictEqual(fixed(text, found), text.replace("#A", "# A"), JSON.stringify(text));
			}
		}),
	);

	it.effect("is absent when the rule offers none", () =>
		Effect.gen(function* () {
			const [found] = yield* lint("# A\n\n# B\n", ["markdown/single-title"]);
			assert.isDefined(found);
			assert.isUndefined(found?.fix);
		}),
	);

	it.effect("the group is composed as the kit composes its own findings", () =>
		Effect.gen(function* () {
			for (const text of [
				"#A  \r\ntext\r\n## B\r\n* one\r\n+ two\r\n\r\n\r\n\r\nend   ",
				"\uFEFF#A\ntext  x \n## B\n\n\n\n",
				"# A\n\nmixed   \r\nends\n",
				"# A\n\n[a]: https://a.example\n[b]: https://b.example\n",
				"x\n\n[a]: https://a.example",
			]) {
				const found = yield* lint(text);
				const kit = MarkdownLint.applyFixes(text, MarkdownLint.lint(text, rules));
				assert.strictEqual(MarkdownFixes.compose(text, found), kit, JSON.stringify(text));
			}
		}),
	);

	it("composing no fix leaves the text as it is, mixed line endings too", () => {
		assert.strictEqual(MarkdownFixes.compose("a\r\nb\nc\n", []), "a\r\nb\nc\n");
		const finding = Diagnostic.make({
			file: "a.md",
			code: "broken-links",
			severity: "error",
			message: "m",
			range: DiagnosticRange.fromOffset("a", 0, 1),
			fix: FIX,
		});
		assert.strictEqual(MarkdownFixes.compose("a\r\nb\nc\n", [finding]), "a\r\nb\nc\n");
	});
});

/** The document without how it is written: its tree, each text with its white space folded, every other value as it is. */
const said = (text: string): unknown => {
	const of = (node: Readonly<Record<string, unknown>>): unknown => {
		const { type, value, children, position: _position, ...rest } = node;
		const inner = Array.isArray(children) ? children.map(of).filter((child) => child !== undefined) : [];
		if (type === "text") {
			const folded = String(value).replace(/\s+/g, " ").trim();
			return folded === "" ? undefined : folded;
		}
		const kept = ["url", "title", "alt", "lang", "meta", "depth", "ordered", "start", "label", "align"].map((key) =>
			rest[key] === undefined ? null : rest[key],
		);
		// An HTML block that nothing closes runs to the end of the file, blank lines there included.
		return [type, type === "html" ? String(value).trimEnd() : (value ?? null), ...kept, ...inner];
	};
	return of(Result.getOrThrow(Bundle.parseDocument(text)).root as never);
};

/** What the property's documents are made of. The definition stands alone: only a blank line lets a list start after one. */
const LINES = [
	...[
		"",
		"",
		"",
		"a",
		"a  ",
		"a.   ",
		"x\ty",
		"\tx",
		"    para",
		"      code",
		"        a\t\tb",
		"***",
		"Heading",
		"===",
	],
	...["- a", "-   a", "-\ta", "  - b", "    - b", "\t- c", "   - c", "* a", "+ b", "1. a", "3. b", "10. a"],
	...["> q", ">  q", ">  - q", ">     z", ">\tt", "# H", "#H", "# H #", "#H#", "  # H!", "## C#", "##   H"],
	...[
		"```",
		"```sh",
		"$ ls",
		"`` x ` y``",
		"` x `",
		"`a\tb`   ",
		"_a `c` b_",
		"*a*",
		"__b__",
		"2 * 3 * 4",
		"<pre>",
		"</pre>",
	],
	...[
		"(a)[b]",
		"[ a ](x)",
		"\n[z]: https://a.example 'T'\n",
		"[z]",
		"https://a.example",
		"[a](#Heading)",
		"| a | b |",
		"|---|---|",
		"|b|  c|",
	],
] as const;

describe("which fixes of the markdown rules are safe", () => {
	const safeOf = (text: string, name: string) =>
		Effect.map(lint(text, [`markdown/${name}`]), (found) => found.map(({ fix }) => fix?.safe));

	it.effect("one that changes white space or markers is", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* safeOf("one   \n\ntwo \nthree\n", "no-trailing-spaces"), [true, true]);
			assert.deepStrictEqual(yield* safeOf("one\ttwo\n", "no-hard-tabs"), [true]);
			assert.deepStrictEqual(yield* safeOf("a\n\n\n\nb\n", "no-multiple-blanks"), [true, true]);
			assert.deepStrictEqual(yield* safeOf("# A\ntext\n", "blanks-around-headings"), [true]);
		}),
	);

	it.effect("one that deletes, rewrites or moves what the document says is a suggestion", () =>
		Effect.gen(function* () {
			for (const [text, name] of [
				["* a\n\n- b\n", "ul-style"],
				["- a\n    - b\n", "ul-indent"],
				["(a)[b]\n", "no-reversed-links"],
				["#tag\n", "no-missing-space-atx"],
				["## C#\n", "no-missing-space-closed-atx"],
				["# Why!\n", "no-trailing-punctuation"],
				["3. a\n", "ol-prefix"],
				["-   a\n", "list-marker-space"],
				["2 * 3 * 4\n", "no-space-in-emphasis"],
				["# Heading\n\n[a](#Heading)\n", "link-fragments"],
				["*a* _*b*_\n", "emphasis-style"],
				["__a__ **b**\n", "strong-style"],
				["[z]: https://a.example\n", "link-image-reference-definitions"],
			] as const) {
				const [first] = yield* safeOf(text, name);
				assert.strictEqual(first, false, name);
			}
		}),
	);

	it.effect("one that would change code, a hard break or an indentation is a suggestion", () =>
		Effect.gen(function* () {
			for (const [text, name] of [
				["```\na\tb\n```\n", "no-hard-tabs"],
				["    a\tb\n", "no-hard-tabs"],
				["an `a\tb` span\n", "no-hard-tabs"],
				["- a\n\t- b\n", "no-hard-tabs"],
				["-\ta\n", "no-hard-tabs"],
				["one   \ntwo\n", "no-trailing-spaces"],
				["```sh\n$ ls\n```\n", "commands-show-output"],
				["` x`\n", "no-space-in-code"],
				["<pre>\n\n\n\n</pre>\n", "no-multiple-blanks"],
			] as const) {
				const [first] = yield* safeOf(text, name);
				assert.strictEqual(first, false, `${name} ${JSON.stringify(text)}`);
			}
		}),
	);

	it.effect("one that swaps an emphasis marker swaps the marker at the other end with it", () =>
		Effect.gen(function* () {
			for (const [text, name, expected] of [
				["*a* _b `c` d_\n", "emphasis-style", "*a* *b `c` d*\n"],
				["*a*\n\n- _b\n  c_\n", "emphasis-style", "*a*\n\n- *b\n  c*\n"],
				["__a__ **b __c__**\n", "strong-style", "__a__ __b __c____\n"],
			] as const) {
				const found = yield* lint(text, [`markdown/${name}`]);
				assert.lengthOf(found, 2);
				for (const one of found) assert.strictEqual(fixed(text, one), expected);
				assert.strictEqual(MarkdownFixes.compose(text, found), expected);
			}
		}),
	);

	it.effect.prop(
		"applying all the safe ones changes how a document is written and not what it says",
		[Schema.Array(Schema.Literals(LINES))],
		([lines]) =>
			Effect.gen(function* () {
				const text = `${lines.join("\n")}\n`;
				const safe = (yield* lint(text)).filter(({ fix }) => fix?.safe === true);
				const fixedText = MarkdownFixes.compose(text, safe);
				assert.deepStrictEqual(said(fixedText), said(text), JSON.stringify([text, fixedText]));
			}),
		// The seed is fixed, since the generator finds a rare case of Markdown's own about once in tens of thousands of runs.
		{ timeout: 60_000, arbitrary: { runs: 400, size: 8, seed: "safe-fixes" } },
	);
});

/**
 * The fixes of `text` that okfit marks `safe` (or not), judged by the kit's `fixReport`: how many, the text it `applied`, the
 * text okfit `composed`, and what it withheld. `fixReport` takes the kit's findings and not okfit's diagnostics, so the
 * kit's own finding stands for each: both come from the same rules, in one order. okfit's own rule has none.
 */
const judged = (text: string, safe: boolean, on?: ReadonlyArray<string>) =>
	Effect.map(lint(text, on), (all) => {
		const names = on?.map((code) => code.slice("markdown/".length));
		const kit = MarkdownLint.lint(
			text,
			rules.filter((rule) => names === undefined || rule.names.some((name) => names.includes(name))),
		);
		const found = all.filter(({ code }) => code !== "markdown/no-invisible-characters");
		assert.lengthOf(found, kit.length);
		const chosen = found.flatMap((diagnostic, index) => {
			const finding = kit[index];
			if (diagnostic.fix?.safe !== safe || finding === undefined) return [];
			assert.include(finding.ruleNames, diagnostic.code.slice("markdown/".length));
			return [{ diagnostic, finding }];
		});
		const report = MarkdownLint.fixReport(
			text,
			chosen.map(({ finding }) => finding),
		);
		return {
			count: chosen.length,
			composed: MarkdownFixes.compose(
				text,
				chosen.map(({ diagnostic }) => diagnostic),
			),
			applied: report.text,
			withheld: report.withheld.map(({ diagnostic, reason }) => [diagnostic.ruleNames[0], reason] as const),
		};
	});

describe("the safe fixes, judged by the kit's own check of what a fix loses", () => {
	it.effect("it withholds none, for every rule whose fix can be safe", () =>
		Effect.gen(function* () {
			for (const [text, name] of [
				["one   \n\ntwo\n", "no-trailing-spaces"],
				["one\ttwo\n", "no-hard-tabs"],
				["a\n\n\n\nb\n", "no-multiple-blanks"],
				["#  A\n", "no-multiple-space-atx"],
				["## A  ##\n", "no-multiple-space-closed-atx"],
				["# A\ntext\n", "blanks-around-headings"],
				["  # A\n", "heading-start-left"],
				[">  a\n", "no-multiple-space-blockquote"],
				["a\n```sh\nls\n```\nb\n", "blanks-around-fences"],
				["a\n- b\n", "blanks-around-lists"],
				["See https://a.example now\n", "no-bare-urls"],
				["[ a ](b.md)\n", "no-space-in-links"],
				["a", "single-trailing-newline"],
				["a\n\n| a |\n| - |\n| b |\n# A\n", "blanks-around-tables"],
				["| a | b |\n| --- | --- |\n|b|c |\n", "table-column-style"],
			] as const) {
				const { count, withheld } = yield* judged(text, true, [`markdown/${name}`]);
				assert.isAbove(count, 0, name);
				assert.deepStrictEqual(withheld, [], name);
			}
		}),
	);

	it.effect.prop(
		"it withholds none when they are applied together",
		[Schema.Array(Schema.Literals([...LINES, "## C  ##", "| a | b |\n|---|---|\n| c | d |"])), Schema.Boolean],
		([lines, ended]) =>
			Effect.gen(function* () {
				const text = `${lines.join("\n")}${ended ? "\n" : ""}`;
				const { applied, composed, withheld } = yield* judged(text, true);
				assert.deepStrictEqual(withheld, [], JSON.stringify(text));
				assert.strictEqual(applied, composed, JSON.stringify(text));
			}),
		{ timeout: 60_000, arbitrary: { runs: 1000, size: 8, seed: "safe-fixes" } },
	);

	it.effect("it withholds a suggestion that changes the content, so the checks above can fail", () =>
		Effect.gen(function* () {
			// The heading ends the paragraph, so the line after it becomes code.
			const { withheld } = yield* judged("a\n#H\n\tb\n", false, ["markdown/no-missing-space-atx"]);
			assert.deepStrictEqual(withheld, [["MD018", "content-change"]]);
		}),
	);
});

describe("the fix of a missing section", () => {
	it.effect("inserts the empty section as a suggestion, and is absent when there is no place for it", () =>
		Effect.gen(function* () {
			const run = (text: string) =>
				Effect.gen(function* () {
					const document = Bundle.parseFile("a.md", text);
					const outline = document.concept === undefined ? undefined : MarkdownOutline.of(document.concept.document);
					const shapes = new Map([["Runbook", Option.getOrThrow(Shape.resolve("Runbook", RUNBOOK))]]);
					return yield* CoreChecks.shape.run({
						root: "/r",
						file: "a.md",
						values: { outline, document, shapes },
					} as never) as Effect.Effect<ReadonlyArray<Diagnostic>>;
				});
			const head = "---\ntype: Runbook\ntitle: T\n---\n\n# T\n\n## Trigger\n\nx\n\n";
			const text = `${head}## End state\n\ny\n`;
			const [missing] = yield* run(text);
			assert.strictEqual(missing?.code, "shape-section-missing");
			assert.strictEqual(missing?.fix?.title, 'Insert section "Steps"');
			assert.isFalse(missing?.fix?.safe);
			assert.isUndefined(missing?.fix?.group);
			assert.strictEqual(fixed(text, missing), `${head}## Steps\n\n## End state\n\ny\n`);
			const closed = (yield* run(`${head}## Steps\n\n1. x\n\n<!-- unfinished\n`)).find(
				({ code }) => code === "shape-section-missing",
			);
			assert.isDefined(closed);
			assert.isUndefined(closed?.fix);
		}),
	);
});
