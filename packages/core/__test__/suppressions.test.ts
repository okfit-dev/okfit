import { assert, describe, it } from "@effect/vitest";
import { Result } from "effect";
import { Bundle } from "../src/Bundle.js";
import { DiagnosticRange } from "../src/Diagnostic.js";
import type { SuppressionRules } from "../src/Suppressions.js";
import { Suppressions } from "../src/Suppressions.js";

const parse = (text: string) => Suppressions.of(Result.getOrThrow(Bundle.parseDocument(text)));

const RULES: SuppressionRules = {
	codes: new Set([
		"broken-links",
		"stale",
		"suppression-unused",
		"markdown/no-bare-urls",
		"markdown/line-length",
		"recipes/no-photo",
	]),
	isOff: () => false,
	isSettled: () => true,
	profileMissing: false,
};

interface Found {
	readonly code: string;
	readonly range?: DiagnosticRange;
}

/** A finding of `code` at the first place `needle` is in `text`; with no needle, one that names no place. */
const at = (text: string, code: string, needle?: string): Found =>
	needle === undefined
		? { code }
		: { code, range: DiagnosticRange.fromOffset(text, text.indexOf(needle), needle.length) };

/** What is left of `found` over `text`, and what the comments themselves earn as `code@covered text`. */
const judge = (text: string, found: ReadonlyArray<Found>, rules: Partial<SuppressionRules> = {}) => {
	const { suppressed, issues } = Suppressions.apply(parse(text), found, { ...RULES, ...rules });
	return {
		left: found.filter((entry) => !suppressed.has(entry)).map(({ code }) => code),
		issues: issues.map(
			({ code, range }) => `${code}@${text.slice(range.offset, range.offset + range.length).replaceAll("\n", "|")}`,
		),
	};
};

describe("reading the comments", () => {
	const read = (text: string) =>
		parse(text).map(({ kind, codes, line }) => [kind, codes.map((code) => code.text).join("+"), line]);

	it("takes codes apart at commas and spaces, once each, and leaves the reason out", () => {
		assert.deepStrictEqual(read("<!-- okfit-disable-file a, b c,a -- d, e -->\n"), [
			["disable-file", "a+b+c", undefined],
		]);
		assert.deepStrictEqual(read("<!--okfit-disable\n\ta\n\tb--c -->\n"), [["disable", "a+b--c", undefined]]);
		assert.deepStrictEqual(read("<!-- okfit-enable -- why -->\n"), [["enable", "", undefined]]);
	});

	it("reads a comment over several lines of a quote, whose markers are no codes", () => {
		const text = "> <!--\n> okfit-disable-next-line a,\n> > b\n> -->\n> Text.\n";
		assert.isTrue(Suppressions.mayHold(text));
		assert.deepStrictEqual(read(text), [["disable-next-line", "a+b", 4]]);
	});

	it("finds a comment in any block, several to a line, and none in code or in the frontmatter", () => {
		assert.deepStrictEqual(
			read(
				"---\nx: <!-- okfit-disable a -->\n---\n\n`<!-- okfit-disable b -->`\n\n```\n<!-- okfit-disable c -->\n```\n\n    <!-- okfit-disable d -->\n",
			),
			[],
		);
		assert.deepStrictEqual(
			read(
				"# H <!-- okfit-disable a -->\n\n> - x <!-- okfit-disable b --> <!-- okfit-disable c -->\n\n<div>\n<!-- okfit-disable d -->\n</div>\n",
			).map(([, codes]) => codes),
			["a", "b", "c", "d"],
		);
	});

	it("reads no other comment, and marks a name that is no directive", () => {
		assert.deepStrictEqual(read("<!-- okfit -->\n\n<!-- see okfit-disable a -->\n\n<!--> okfit-disable a -->\n"), []);
		assert.deepStrictEqual(read("<!-- okfit-disable-line a -->\n"), [[undefined, "a", undefined]]);
	});

	it("aims disable-next-line past blank lines and lines that hold only comments", () => {
		const targets = (text: string) => parse(text).map(({ line }) => line);
		assert.deepStrictEqual(targets("<!-- okfit-disable-next-line a -->\nText.\n"), [1]);
		assert.deepStrictEqual(
			targets("<!-- okfit-disable-next-line a -->\n\n<!-- okfit-disable-next-line b -->\r\n<!-- x\ny -->\nText.\n"),
			[5, 5],
		);
		assert.deepStrictEqual(targets("> Text <!-- okfit-disable-next-line a -->\n>\n> <!-- x -->\n> More.\n"), [3]);
		assert.deepStrictEqual(targets("Text.\n\n<!-- okfit-disable-next-line a -->\n"), [undefined]);
	});

	it("says which texts need no parse", () => {
		assert.isTrue(Suppressions.mayHold("x\n<!--\n  okfit-enable a -->"));
		for (const text of ["x-okfit-integrity: {}", "<!-- markdownlint-disable -->", "okfit-disable"])
			assert.isFalse(Suppressions.mayHold(text));
	});

	it("reads many unclosed openings in time that does not grow with their square", () => {
		const started = performance.now();
		assert.deepStrictEqual(read(`<div>\n${"<!-- ".repeat(100_000)}\n`), []);
		assert.isBelow(performance.now() - started, 5_000);
	});
});

describe("what a comment covers", () => {
	it("disable-next-line covers the findings that start on its line", () => {
		const text = "<!-- okfit-disable-next-line broken-links, markdown/no-bare-urls -->\nOne two.\nThree.\n";
		assert.deepStrictEqual(
			judge(text, [
				at(text, "broken-links", "One"),
				at(text, "markdown/no-bare-urls", "two"),
				at(text, "stale", "One"),
				at(text, "broken-links", "Three"),
			]),
			{ left: ["stale", "broken-links"], issues: [] },
		);
	});

	it("disable runs to the matching enable, by code, or to the end", () => {
		const text = [
			"Zero.",
			"<!-- okfit-disable broken-links, markdown/* -->",
			"One.",
			"<!-- okfit-enable markdown/line-length -->",
			"Two.",
			"<!-- okfit-enable broken-links -->",
			"Three.",
			"",
		].join("\n\n");
		const all = ["Zero", "One", "Two", "Three"].flatMap((word) =>
			["broken-links", "markdown/line-length", "markdown/no-bare-urls"].map((code) => at(text, code, word)),
		);
		assert.deepStrictEqual(judge(text, all), {
			left: [
				"broken-links",
				"markdown/line-length",
				"markdown/no-bare-urls",
				"markdown/line-length",
				"broken-links",
				"markdown/line-length",
			],
			issues: [],
		});
	});

	it("a disable that an enable of the namespace ended is not used by what follows, and a later one is", () => {
		const text =
			"<!-- okfit-disable markdown/line-length -->\n\n<!-- okfit-enable markdown/* -->\n\n<!-- okfit-disable markdown/* -->\n\nOne.\n";
		assert.deepStrictEqual(judge(text, [at(text, "markdown/line-length", "One")]), {
			left: [],
			issues: ["suppression-unused@markdown/line-length"],
		});
	});

	it("matches many comments against many findings in time that does not grow with their product", () => {
		const text = "<!-- okfit-disable stale -->\n\nOne.\n\n<!-- okfit-disable-next-line stale -->\nTwo.\n\n".repeat(
			10_000,
		);
		const comments = parse(text);
		const found = comments.map(({ range }) => ({ code: "stale", range }));
		const started = performance.now();
		const { suppressed, issues } = Suppressions.apply(comments, found, RULES);
		assert.isBelow(performance.now() - started, 5_000);
		// The first finding is the first comment itself, which covers only what follows it.
		assert.strictEqual(suppressed.size, found.length - 1);
		assert.strictEqual(issues.filter(({ code }) => code === "suppression-unused").length, 10_000);
	});

	it("only disable-file covers a finding in the frontmatter, or one that names no place", () => {
		const text = (kind: string) => `---\ntype: Idea\n---\n\n<!-- okfit-${kind} stale -->\n\nText.\n`;
		const found = (kind: string) => [at(text(kind), "stale", "type"), at(text(kind), "stale")];
		assert.deepStrictEqual(judge(text("disable-file"), found("disable-file")), { left: [], issues: [] });
		assert.deepStrictEqual(judge(text("disable"), found("disable")), {
			left: ["stale", "stale"],
			issues: ["suppression-unused@stale"],
		});
	});
});

describe("what the comments themselves earn", () => {
	const line = (codes: string) => `<!-- okfit-disable-file ${codes} -->\n`;

	it("reports each code that suppressed nothing", () => {
		const text = line("broken-links, stale, markdown/*");
		assert.deepStrictEqual(judge(text, [at(text, "stale")]), {
			left: [],
			issues: ["suppression-unused@broken-links", "suppression-unused@markdown/*"],
		});
	});

	it("reports no code twice where two comments cover one finding, and no enable", () => {
		const text = `${line("stale")}\n${line("stale")}\n<!-- okfit-enable broken-links -->\n`;
		assert.deepStrictEqual(judge(text, [at(text, "stale")]), { left: [], issues: [] });
	});

	it("is silent on a code that is off, or whose checks have not settled", () => {
		const text = line("stale, markdown/*");
		assert.deepStrictEqual(judge(text, [], { isOff: () => true }).issues, []);
		assert.deepStrictEqual(judge(text, [], { isSettled: () => false }).issues, []);
		assert.deepStrictEqual(judge(text, [], { isOff: (code) => code !== "markdown/line-length" }).issues, [
			"suppression-unused@markdown/*",
		]);
	});

	it("refuses an unknown code, a conformance one, no code, its own codes and a name that is no directive", () => {
		for (const [text, covered] of [
			[line("nope"), "nope"],
			[line("*"), "*"],
			[line("other/*"), "other/*"],
			[line("frontmatter-unclosed"), "frontmatter-unclosed"],
			[line("suppression-unused"), "suppression-unused"],
			["<!-- okfit-enable nope -->\n", "nope"],
			["<!-- okfit-disable -- why -->\n", "<!-- okfit-disable -- why -->"],
			["<!-- okfit-disable-line stale -->\n", "<!-- okfit-disable-line stale -->"],
		] as const) {
			const found = [at(text, "stale"), at(text, "suppression-unused")];
			assert.deepStrictEqual(judge(text, found), {
				left: ["stale", "suppression-unused"],
				issues: [`suppression-invalid@${covered}`],
			});
		}
	});

	it("says how a misspelt code is written", () => {
		const messageOf = (code: string) => Suppressions.apply(parse(line(code)), [], RULES).issues[0]?.message;
		assert.include(messageOf("broken_links"), 'write it "broken-links"');
		assert.include(messageOf("line-length"), 'write it "markdown/line-length"');
		assert.notInclude(messageOf("nope"), "write it");
		// A plugin's code under another name, the profile's say, when one code alone has its last part.
		assert.include(messageOf("cookbook/no-photo"), 'write it "recipes/no-photo"');
		assert.include(messageOf("cookbook/no_photo"), 'write it "recipes/no-photo"');
		assert.notInclude(messageOf("cookbook/photo"), "write it");
		const codes = new Set([...RULES.codes, "sauces/no-photo"]);
		const two = Suppressions.apply(parse(line("cookbook/no-photo")), [], { ...RULES, codes }).issues[0]?.message;
		assert.notInclude(two, "write it");
	});

	it("does not judge a profile's code while the profile is not loaded", () => {
		const text = line("cooking/no-salt, cooking/*, markdown/nope, nope");
		assert.deepStrictEqual(judge(text, [], { profileMissing: true }).issues, [
			"suppression-invalid@markdown/nope",
			"suppression-invalid@nope",
		]);
	});

	it("shows a hidden character of a code as a marker", () => {
		const [issue] = Suppressions.apply(parse(line("a\u202eb")), [], RULES).issues;
		assert.include(issue?.message, "<U+202E>");
	});
});
