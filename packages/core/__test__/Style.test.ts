import { assert, describe, it } from "@effect/vitest";
import { Schema } from "effect";
import { Bundle } from "../src/Bundle.js";
import type { KnownPlugin } from "../src/FamilyConfig.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { Prose } from "../src/Prose.js";
import type { StyleChoice } from "../src/Style.js";
import { Style } from "../src/Style.js";
import type { ResolvedStyle } from "../src/StyleBook.js";
import { StyleBook } from "../src/StyleBook.js";
import type { StyleCheck, StyleRule } from "../src/StyleRule.js";
import { lengthRule, ownStyle, paragraphRule, patternRule, styleRule, styledPlugin, wordRule } from "./utils/styles.js";

// The style a bundle selects: which one of a book it is, why it is none, its levels, its text, and its two checkers.

/** The one style of a plugin that has `rules`. */
const styleWith = (rules: Record<string, StyleRule>): ResolvedStyle => {
	const style = ownStyle(rules).resolve("okfit/own");
	if (style === undefined) throw new Error("the style does not resolve");
	return style;
};

describe("[bundle] style in a config", () => {
	it("core's own defaults select none, and both codes are off", () => {
		assert.isUndefined(OkfitConfig.DEFAULTS.bundle?.style);
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "style-avoid"), "off");
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "style-sentence-length"), "off");
	});

	it("refuses what is no name of a style", () => {
		assert.throws(() => Schema.decodeUnknownSync(OkfitConfig)({ bundle: { style: "Not A Name" } }), /style/);
	});
});

describe("the style a choice selects", () => {
	const simply = { simply: wordRule("", ["simply"]) };
	const sources = [
		{ ...styledPlugin("okfit", simply, "plain"), builtin: true },
		{ ...styledPlugin("house", simply, "docs"), styles: { docs: { rules: {} }, plain: { rules: {} } } },
		{ ...styledPlugin("broken", simply, "docs"), styles: { docs: { rules: { missing: true } }, fine: { rules: {} } } },
		{ ...styledPlugin("bare", {}), style_graph: () => undefined as never },
	];
	const book = StyleBook.of(sources, ["absent"]);
	const known = (name: string, loaded = true): KnownPlugin => ({
		name,
		codes: loaded ? [] : undefined,
		profiles: loaded ? [] : undefined,
	});
	const declared = [known("okfit"), known("house"), known("broken"), known("bare"), known("absent", false)];
	const nameOf = (choice: StyleChoice | undefined) => Style.resolve(book, choice)?.name;
	const said = (choice: StyleChoice | undefined) => Style.unknown(book, choice, declared).map(({ message }) => message);

	it("is none, and nothing is said, without a style and with none", () => {
		for (const choice of [undefined, {}, { style: "none" }, { profile: "house/base" }]) {
			assert.isUndefined(nameOf(choice));
			assert.deepStrictEqual(said(choice), []);
		}
	});

	it("is the plugin's own by its whole name, under any profile", () => {
		for (const profile of [undefined, "none", "software-project", "house/base", "absent/base", 7]) {
			assert.strictEqual(nameOf({ style: "okfit/plain", profile }), "okfit/plain");
			assert.strictEqual(nameOf({ style: "house/docs", profile }), "house/docs");
		}
	});

	it("is by a bare name one of the profile's plugin, then one okfit ships, and no other plugin's", () => {
		assert.strictEqual(nameOf({ style: "plain", profile: "house/base" }), "house/plain");
		assert.strictEqual(nameOf({ style: "plain", profile: "broken/base" }), "okfit/plain");
		for (const profile of [undefined, "none", "software-project"]) {
			assert.strictEqual(nameOf({ style: "plain", profile }), "okfit/plain");
			assert.isUndefined(nameOf({ style: "docs", profile }));
		}
		assert.deepStrictEqual(said({ style: "docs" }), [
			`Unknown style "docs" in bundle.style: a bare name is a style of the profile's plugin or one okfit ships; for a plugin's style write "broken/docs" or "house/docs"`,
		]);
	});

	it("is none with the reason: no such plugin, no such style, no style of the name", () => {
		assert.deepStrictEqual(said({ style: "cooking/plain" }), [
			'Unknown style "cooking/plain" in bundle.style: no plugin named "cooking" is declared in [plugins]',
		]);
		assert.deepStrictEqual(said({ style: "house/fancy" }), [
			'Unknown style "house/fancy" in bundle.style: the plugin "house" has no such style (its styles are "docs", "plain")',
		]);
		assert.lengthOf(said({ style: "constructor" }), 1);
		assert.isUndefined(nameOf({ style: "constructor" }));
		const loaded = declared.filter(({ codes }) => codes !== undefined);
		assert.match(
			Style.unknown(StyleBook.of(sources), { style: "fancy" }, loaded)[0]?.message ?? "",
			/no plugin has a style of that name \(the styles are .*"okfit\/plain"\)/,
		);
	});

	it("is none and says nothing more when its plugin did not load, or has told the problem of its rules", () => {
		for (const choice of [
			{ style: "absent/plain" },
			{ style: "plain", profile: "absent/base" },
			{ style: "broken/docs" },
			{ style: "docs", profile: "broken/base" },
			{ style: "bare/anything" },
		]) {
			assert.isUndefined(nameOf(choice), JSON.stringify(choice));
			assert.deepStrictEqual(said(choice), [], JSON.stringify(choice));
		}
		assert.strictEqual(nameOf({ style: "broken/fine" }), "broken/fine");
	});

	it("is okfit's own by a bare name under a profile whose plugin nobody declares, and the finding names that plugin", () => {
		const choice = { style: "plain", profile: "cooking/base" };
		assert.strictEqual(nameOf(choice), "okfit/plain");
		assert.deepStrictEqual(said(choice), []);
		assert.deepStrictEqual(said({ style: "docs", profile: "cooking/base" }), [
			'Unknown style "docs" in bundle.style: no plugin named "cooking" is declared in [plugins]',
		]);
	});

	it("by a bare name no loaded plugin has says where okfit looks while a declared plugin did not load", () => {
		for (const profile of [undefined, "house/base"]) {
			assert.deepStrictEqual(said({ style: "fancy", ...(profile === undefined ? {} : { profile }) }), [
				'Unknown style "fancy" in bundle.style: a bare name is looked up only in the profile\'s plugin and in the plugins okfit ships; for a style of another plugin write "<plugin>/fancy"',
			]);
		}
	});
});

describe("the levels and the words of a style", () => {
	it("a code has the highest level of the rules that report it, and none without such a rule", () => {
		const levels = (rules: Record<string, StyleRule>) => Style.levels(styleWith(rules));
		assert.deepStrictEqual(Style.levels(undefined), {});
		assert.deepStrictEqual(levels({ calm: styleRule("Calm") }), {});
		const advice = styleRule("use", { check: { kind: "word", word: "use", replaces: { utilize: "advise" } } });
		assert.deepStrictEqual(levels({ use: advice }), {});
		assert.deepStrictEqual(
			levels({
				a: wordRule("", ["simply"], { level: "warn" }),
				b: wordRule("to", ["in order to"], { level: "info" }),
				c: lengthRule(3, { level: "info" }),
			}),
			{ style_avoid: "warn", style_sentence_length: "info" },
		);
	});

	it("a paragraph limit has a code of its own, and a pattern has the code of the words, in a word rule too", () => {
		const paragraph = paragraphRule(3);
		const pattern = patternRule([/asides/, "an aside"], { level: "info" });
		assert.deepStrictEqual(Style.levels(styleWith({ paragraph })), { style_paragraph_length: "info" });
		assert.deepStrictEqual(Style.levels(styleWith({ pattern })), { style_avoid: "info" });
		const check = { kind: "word", word: "use", replaces: { utilize: "advise" } } as const;
		const patterns = [{ find: /utiliz/u, say: "write use" }];
		assert.deepStrictEqual(Style.levels(styleWith({ use: styleRule("use", { check: { ...check, patterns } }) })), {
			style_avoid: "warn",
		});
		assert.deepStrictEqual(
			Style.levels(styleWith({ use: styleRule("use", { check: { ...check, patterns: [] } }) })),
			{},
		);
	});

	it("knows a word by its rules after the style's changes, in any letter case and through any white space", () => {
		const book = StyleBook.of([
			{
				name: "house",
				style_rules: { use: wordRule("use", ["utilize", "make use of"]), to: wordRule("to", ["in order to"]) },
				styles: {
					docs: {
						rules: { use: { check: { replaces: { employ: "advise", "make use of": "report" } } } },
					},
				},
			},
		]);
		const style = book.resolve("house/docs");
		if (style === undefined) throw new Error("no style");
		assert.deepStrictEqual(Style.words(style, " USE"), [{ rule: "house/use", text: "use", use: "preferred" }]);
		assert.deepStrictEqual(Style.words(style, "Make  use\tof"), [
			{ rule: "house/use", text: "make use of", use: "replaced", mode: "report" },
		]);
		assert.deepStrictEqual(Style.words(style, "employ"), [
			{ rule: "house/use", text: "employ", use: "replaced", mode: "advise" },
		]);
		for (const none of ["utilize", "in order to", "make use", ""]) assert.deepStrictEqual(Style.words(style, none), []);
		assert.lengthOf(book.words("utilize"), 1);
	});
});

const readProse = (text: string) => {
	const { concept } = Bundle.parseFile("a.md", text);
	if (concept === undefined) throw new Error("no concept");
	return { prose: Prose.of(concept.document), source: concept.document.source };
};
const proseOf = (body: string) => readProse(`---\ntype: Note\ntitle: T\n---\n\n${body}`);

describe("Style.sentenceLength", () => {
	const found = (body: string, limit: number) => {
		const { prose, source } = proseOf(body);
		return Style.sentenceLength(prose, styleWith({ length: lengthRule(limit) })).map(
			({ message, level, range, rule }) => {
				assert.include(message, `(${rule})`);
				assert.strictEqual(level, "info");
				return [message, source.slice(range.offset, range.offset + range.length)];
			},
		);
	};

	it("counts an aside as one word, and gives a long one a finding of its own at its own range", () => {
		const body = "One two (three *four* five) six.\n";
		assert.deepStrictEqual(found(body, 4), []);
		assert.deepStrictEqual(found(body, 3), [
			["Sentence has 4 words; the limit is 3 (okfit/length)", "One two (three *four* five) six."],
		]);
		assert.deepStrictEqual(found("One (two three four five) six.\n", 3), [
			["Aside has 4 words; the limit is 3 (okfit/length)", "two three four five"],
		]);
		assert.deepStrictEqual(found("# One (two three four five) six\n", 3), []);
	});

	it("measures the aside alone when it is the whole sentence", () => {
		assert.deepStrictEqual(found("(One two three four.) Five.\n", 3), [
			["Aside has 4 words; the limit is 3 (okfit/length)", "One two three four."],
		]);
	});

	it("reports a sentence over the limit at its own range, and one at the limit not at all", () => {
		const { prose, source } = proseOf(
			"# One two three four five\n\nOne two three. One *two* three\nfour.\n\n- a b c d\n",
		);
		const found = Style.sentenceLength(prose, styleWith({ length: lengthRule(3) }));
		assert.deepStrictEqual(
			found.map(({ message, range }) => [message, source.slice(range.offset, range.offset + range.length)]),
			[
				["Sentence has 4 words; the limit is 3 (okfit/length)", "One *two* three\nfour."],
				["Sentence has 4 words; the limit is 3 (okfit/length)", "a b c d"],
			],
		);
	});
});

describe("Style.avoid", () => {
	const found = (body: string, ...list: ReadonlyArray<readonly [string, string]>) => {
		const { prose, source } = proseOf(body);
		const rules = Object.fromEntries(list.map(([phrase, use], at) => [`rule-${at}`, wordRule(use, [phrase])]));
		return Style.avoid(prose, styleWith(rules)).map(({ message, range }) => [
			message,
			source.slice(range.offset, range.offset + range.length),
		]);
	};

	it("finds whole words in any letter case, over markup and a line ending, headings included", () => {
		assert.deepStrictEqual(
			found(
				"# Simply put\n\nIn *order*\nto win, act. Disorderly in order total.\n",
				["in order to", "to"],
				["simply", ""],
			),
			[
				['"simply": omit it (okfit/rule-1)', "Simply"],
				['"in order to": write "to" (okfit/rule-0)', "In *order*\nto"],
			],
		);
	});

	it("passes over code, a longer word that holds the phrase, a table and a quote", () => {
		const body =
			"Run `simply` or simply-typed code. Oversimply. See simply.md.\n\n```\nsimply\n```\n\n| simply |\n| - |\n\n> simply\n";
		assert.deepStrictEqual(found(body, ["simply", ""]), []);
	});

	it("takes a phrase as text and not as a pattern, and finds one that starts or ends with a mark", () => {
		assert.deepStrictEqual(found("Say a.b or aXb, etc. and C++ too.\n", ["a.b", "x"], ["etc.", ""], ["c++", "C"]), [
			['"a.b": write "x" (okfit/rule-0)', "a.b"],
			['"etc.": omit it (okfit/rule-1)', "etc."],
			['"c++": write "C" (okfit/rule-2)', "C++"],
		]);
	});

	it("reports one finding where phrases overlap: the longest that starts first", () => {
		assert.deepStrictEqual(
			found("Do it in order to win.\n", ["order to win", ""], ["in order", ""], ["in order to", "to"]),
			[['"in order to": write "to" (okfit/rule-2)', "in order to"]],
		);
	});
});

/** What the style with `rules` avoids in `body`: each message with the text it is about. */
const avoided = (body: string, rules: Record<string, StyleRule>, style = styleWith(rules)) =>
	avoidedIn(proseOf(body), style);
const avoidedIn = ({ prose, source }: ReturnType<typeof proseOf>, style: ResolvedStyle) => {
	return Style.avoid(prose, style).map(({ message, range }) => [
		message,
		source.slice(range.offset, range.offset + range.length),
	]);
};

/** A rule that reports each of `spellings` in favor of `word`, with more fields of its check. */
const wordWith = (
	word: string,
	spellings: ReadonlyArray<string>,
	more: Partial<Extract<StyleCheck, { kind: "word" }>>,
) =>
	styleRule(word, {
		check: { kind: "word", word, replaces: Object.fromEntries(spellings.map((text) => [text, "report"])), ...more },
	});

describe("Style.paragraphLength", () => {
	const found = (body: string, limit: number) => {
		const { prose, source } = proseOf(body);
		return Style.paragraphLength(prose, styleWith({ short: paragraphRule(limit) })).map(({ message, level, range }) => [
			message,
			level,
			source.slice(range.offset, range.offset + range.length),
		]);
	};

	it("reports from the first sentence past the limit to the end of the paragraph", () => {
		assert.deepStrictEqual(found("One is. Two is.\nThree *is*. Four `is`.\n\nOne is. Two is.\n", 2), [
			["Paragraph has 4 sentences; the limit is 2 (okfit/short)", "info", "Three *is*. Four `is`."],
		]);
		assert.deepStrictEqual(found("One is. Two is.\n", 2), []);
	});

	it("measures no heading, list item, paragraph of a list item, table or quotation", () => {
		const long = "One is. Two is. Three is.";
		const body = `# ${long}\n\n- ${long}\n\n  ${long}\n\n1. ${long}\n\n| a |\n| - |\n| ${long} |\n\n> ${long}\n`;
		assert.deepStrictEqual(found(body, 2), []);
		assert.lengthOf(found(`${body}\n${long}\n`, 2), 1);
	});
});

describe("the words of a style", () => {
	it("in an exact case are found in that case only, and in any case otherwise but never as the preferred word itself", () => {
		const body = "Use markdown, Markdown and MARKDOWN.\n";
		const says = '"markdown": write "Markdown" (okfit/markdown)';
		assert.deepStrictEqual(avoided(body, { markdown: wordWith("Markdown", ["markdown"], { exact_case: true }) }), [
			[says, "markdown"],
		]);
		assert.deepStrictEqual(avoided(body, { markdown: wordWith("Markdown", ["markdown"], {}) }), [
			[says, "markdown"],
			[says, "MARKDOWN"],
		]);
		assert.deepStrictEqual(
			avoided("A Read me\nand a read me.\n", { readme: wordWith("Read me", ["read me"], {}) }).map(([, text]) => text),
			["read me"],
		);
	});

	it("are correct inside a longer phrase the rule excepts, and only wholly inside it", () => {
		const except = ["PR title", "the title page"];
		const rules = { name: wordWith("name", ["title", "title of"], { except }) };
		assert.deepStrictEqual(avoided("The PR *Title* and the title\npage. The XPR title. A PR title of note.\n", rules), [
			['"title": write "name" (okfit/name)', "title"],
			['"title of": write "name" (okfit/name)', "title of"],
		]);
		// The phrase of one rule says nothing of another's.
		assert.lengthOf(avoided("A PR title.\n", { ...rules, title: wordRule("heading", ["title"]) }), 1);
		// An excepted phrase follows the case of the rule, as a spelling does.
		const exact = { name: wordWith("name", ["title"], { except, exact_case: true }) };
		assert.lengthOf(avoided("A PR title and a pr title.\n", exact), 1);
	});

	it("are correct inside the rule's own word, for a spelling and for a pattern, in the word's exact case", () => {
		const rules = { pr: wordWith("PR title", ["title"], { patterns: [{ find: /\bPR\b/iu, say: "write it out" }] }) };
		assert.deepStrictEqual(avoided("The PR *title* and the PR\ntitle are long.\n", rules), []);
		assert.deepStrictEqual(
			avoided("The pr title, a PR and a title.\n", rules).map(([, text]) => text),
			["pr", "title", "PR", "title"],
		);
	});

	it("may be searched for with patterns as well, which report what the pattern says", () => {
		const rules = {
			use: wordWith("use", ["utilize"], { patterns: [{ find: /utiliz\w+/iu, say: 'write a form of "use"' }] }),
		};
		assert.deepStrictEqual(avoided("Utilize it by utilizing it.\n", rules), [
			['"utilize": write "use" (okfit/use)', "Utilize"],
			['"utilizing": write a form of "use" (okfit/use)', "utilizing"],
		]);
		const own = { md: wordWith("Markdown", [], { patterns: [{ find: /markdown/iu, say: "write it right" }] }) };
		assert.deepStrictEqual(avoided("Markdown or MarkDown.\n", own), [
			['"MarkDown": write it right (okfit/md)', "MarkDown"],
		]);
	});
});

describe("the patterns of a style", () => {
	const since = { since: patternRule([/, since\b/iu, 'write "because" for a reason']) };

	it("report the text as it is found and what the plugin says of it", () => {
		assert.deepStrictEqual(avoided("# It fails, since T\n\nIt *fails,*\nSINCE it `runs`, since then.\n", since), [
			['", since": write "because" for a reason (okfit/since)', ", since"],
			['", SINCE": write "because" for a reason (okfit/since)', ",*\nSINCE"],
			['", since": write "because" for a reason (okfit/since)', ", since"],
		]);
	});

	it("never touch code, and keep their offsets after it", () => {
		const any = { any: patternRule([/\b(?:foo|a.{0,3}b|c\S*)/gu, "no"]) };
		assert.deepStrictEqual(
			avoided("Run `foo, since a` then a `x` b then c`y` then foo.\n\n```\nfoo\n```\n", { ...any, ...since }),
			[['"foo": no (okfit/any)', "foo"]],
		);
	});

	it("see no code beside what they match either, and match no ordinary character in its place", () => {
		const rules = { a: patternRule([/(?<=foo )bar|bar(?= \w)/u, "no"]) };
		assert.deepStrictEqual(avoided("Run `foo` bar `foo` and foo bar.\n", rules).length, 1);
	});

	it("read one sentence at a time, and a heading whole", () => {
		const across = { across: patternRule([/one\W+two|^Three/iu, "no"]) };
		assert.deepStrictEqual(
			avoided("# So one. Two\n\nIt is one. Two is. Three is, and Three.\n", across).map(([, text]) => text),
			["one. Two", "Three"],
		);
	});

	it("pass over an empty match and go on, and an excepted phrase", () => {
		const rules = { x: patternRule([/(?=D)|b+|since \w+/u, "no"], {}, ["since Monday"]) };
		assert.deepStrictEqual(
			avoided("Dab a abb. Since since monday, since then.\n", rules).map(([, text]) => text),
			["b", "bb", "since then"],
		);
	});

	it("are made once for a style, whatever number of documents it judges", () => {
		let reads = 0;
		const style = styleWith(since);
		const find = {
			flags: "iu",
			get source() {
				reads++;
				return ", since\\b";
			},
		};
		const rules = style.rules.map((rule) => ({
			...rule,
			check: { kind: "pattern" as const, patterns: [{ find, say: "no" }] },
		}));
		const counted: ResolvedStyle = { ...style, rules };
		for (let at = 0; at < 3; at++) assert.lengthOf(avoided("A, since b. C, since d.\n", {}, counted), 2);
		assert.strictEqual(reads, 1);
	});

	it("show a plugin's text as one plain line", () => {
		const hidden = String.fromCodePoint(0x200d);
		const [found] = avoided("A bad word.\n", { x: patternRule([/bad/u, `do${hidden}not`]) });
		assert.notInclude(found?.[0] ?? hidden, hidden);
	});
});

describe("the range of a finding", () => {
	it("is the source under it after a CRLF, an emoji, a combining mark, a no-break space and a code span", () => {
		const [emoji, accent, space] = [0x1f600, 0x301, 0xa0].map((point) => String.fromCodePoint(point));
		const before = `One\r\ntwo ${emoji} cafe${accent}${space}and \`c${emoji}\` `;
		const body = `${before}*utilize*, since\r\nutilize${space}it ${emoji} since.\r\n`;
		const rules = { use: wordRule("use", ["utilize", "utilize it"]), since: patternRule([/, since\b/u, "no"]) };
		assert.deepStrictEqual(
			avoided(body, rules).map(([, text]) => text),
			["utilize", ", since", `utilize${space}it`],
		);
	});
});

describe("the words of a title and a description", () => {
	const rules = { simply: wordRule("", ["simply"]), to: wordRule("to", ["in order to"]) };
	const inFrontmatter = (...lines: ReadonlyArray<string>) =>
		avoidedIn(readProse(["---", "type: Note", ...lines, "---", "", "# T", ""].join("\n")), styleWith(rules)).map(
			([, text]) => text,
		);

	it("are found at their own place, plain and quoted, before those of the body", () => {
		const source = "---\ntype: Note\ntitle: Simply win\ndescription: 'Run it in order to win'\n---\n\nSimply go.\n";
		assert.deepStrictEqual(avoidedIn(readProse(source), styleWith(rules)), [
			['"simply": omit it (okfit/simply)', "Simply"],
			['"in order to": write "to" (okfit/to)', "in order to"],
			['"simply": omit it (okfit/simply)', "Simply"],
		]);
		assert.deepStrictEqual(inFrontmatter('title: "Simply win"'), ["Simply"]);
	});

	it("have the whole value as their place where the file writes it in another way than it reads", () => {
		assert.deepStrictEqual(inFrontmatter("description: Run it in order", "  to win"), ["Run it in order\n  to win"]);
		assert.deepStrictEqual(inFrontmatter("description: 'It''s simply fine'"), ["'It''s simply fine'"]);
	});

	it("are not looked for in code, in another key, or in a value that is no text", () => {
		assert.deepStrictEqual(inFrontmatter("title: The `simply` flag", "note: simply", "tags: [simply]"), []);
		assert.deepStrictEqual(inFrontmatter("title: 7", "description: [simply]"), []);
		assert.deepStrictEqual(inFrontmatter("title:", "description: ''"), []);
	});

	it("are right in a file with CRLF line endings", () => {
		const source = "---\r\ntype: Note\r\ntitle: Simply win\r\n---\r\n\r\nFine.\r\n";
		assert.deepStrictEqual(
			avoidedIn(readProse(source), styleWith(rules)).map(([, text]) => text),
			["Simply"],
		);
	});

	it("count for no limit of length", () => {
		const { prose } = readProse("---\ntype: Note\ndescription: One two three four. Five six.\n---\n\nOne.\n");
		assert.deepStrictEqual(Style.sentenceLength(prose, styleWith({ s: lengthRule(2) })), []);
		assert.deepStrictEqual(Style.paragraphLength(prose, styleWith({ p: paragraphRule(1) })), []);
	});
});

describe("rules that find one stretch of text", () => {
	const rules = {
		b: wordRule("to", ["in order to"]),
		a: patternRule([/in order to/u, "no"]),
		c: patternRule([/order to win/u, "no"], { level: "info" }),
		d: patternRule([/in order/u, "no"]),
	};

	it("give one finding in all, the first, then the longest, then by the rule's id, in whatever order they come", () => {
		const style = styleWith(rules);
		const reversed: ResolvedStyle = { ...style, rules: [...style.rules].reverse() };
		for (const each of [style, reversed]) {
			assert.deepStrictEqual(avoided("Do it in order to win. The order to win.\n", {}, each), [
				['"in order to": no (okfit/a)', "in order to"],
				['"order to win": no (okfit/c)', "order to win"],
			]);
		}
	});

	it("each keep the level of their own rule", () => {
		const { prose } = proseOf("Do it in order to win. The order to win.\n");
		assert.deepStrictEqual(
			Style.avoid(prose, styleWith(rules)).map(({ level }) => level),
			["warn", "info"],
		);
	});
});

describe("a style with no rule of a kind", () => {
	it("never looks at the prose for it", () => {
		const prose = new Proxy({} as ReturnType<typeof Prose.of>, {
			get: () => {
				throw new Error("read");
			},
		});
		const advice = styleRule("use", { check: { kind: "word", word: "use", replaces: { utilize: "advise" } } });
		const none = { calm: styleRule("Calm"), advice };
		const [avoid, sentence, paragraph] = [
			{ simply: wordRule("", ["simply"]) },
			{ s: lengthRule(3) },
			{ p: paragraphRule(3) },
		];
		assert.deepStrictEqual(Style.avoid(prose, styleWith({ ...none, ...sentence, ...paragraph })), []);
		assert.deepStrictEqual(Style.sentenceLength(prose, styleWith({ ...none, ...avoid, ...paragraph })), []);
		assert.deepStrictEqual(Style.paragraphLength(prose, styleWith({ ...none, ...avoid, ...sentence })), []);
		assert.throws(() => Style.avoid(prose, styleWith(avoid)), /read/);
	});
});
