import { assert, describe, it } from "@effect/vitest";
import { Effect, Graph as EffectGraph, Equal } from "effect";
import type {
	StyleEdge,
	StyleEdgeInput,
	StyleGraphInput,
	StyleNode,
	StyleNodeInput,
	StyleSource,
} from "../src/StyleBook.js";
import { StyleBook } from "../src/StyleBook.js";
import type { StyleRule } from "../src/StyleRule.js";

// The rules of every plugin related by one graph: what a style resolves to, what a lookup gives, and each mistake.

const rule = (title: string, more: Partial<StyleRule> = {}): StyleRule => ({
	title,
	guidance: `About ${title}.`,
	...more,
});
const word = (
	preferred: string,
	replaces: Record<string, "report" | "advise">,
	more: Partial<StyleRule> = {},
): StyleRule => rule(preferred, { check: { kind: "word", word: preferred, replaces }, ...more });

const okfit: StyleSource = {
	name: "okfit",
	style_groups: { length: { title: "Length" } },
	style_rules: {
		"sentence-length": rule("Sentence length", {
			group: "length",
			check: { kind: "sentence-length", max_words: 40 },
		}),
		simply: word("", { simply: "report" }, { title: "simply" }),
	},
	styles: { plain: { description: "Plain words.", rules: { "sentence-length": true, simply: true } } },
};

const messages = (...sources: ReadonlyArray<StyleSource>): ReadonlyArray<string> =>
	StyleBook.of(sources).problems.map(({ plugin, message }) => `${plugin}: ${message}`);

/** The ids of the rules a style resolves to; `undefined` when it does not. */
const rulesOf = (book: StyleBook, id: string) => book.resolve(id)?.rules.map((one) => one.id);

const maxWords = (book: StyleBook, id: string): number | undefined => {
	const check = book.resolve(id)?.rules.find((one) => one.id === "okfit/sentence-length")?.check;
	return check?.kind === "sentence-length" ? check.max_words : undefined;
};

describe("StyleBook.of", () => {
	it("is the empty book when no plugin has a style, a rule, a group or a function", () => {
		assert.strictEqual(StyleBook.of([]), StyleBook.empty);
		assert.strictEqual(StyleBook.of([{ name: "house" }, { name: "recipes" }]), StyleBook.empty);
		assert.deepStrictEqual(StyleBook.empty.problems, []);
		assert.strictEqual(EffectGraph.nodeCount(StyleBook.empty.graph), 0);
		assert.isUndefined(StyleBook.empty.resolve("okfit/plain"));
		assert.deepStrictEqual(StyleBook.empty.words("simply"), []);
	});

	it("resolves a style to its rules, each with its level, its group and its check, by id", () => {
		assert.deepStrictEqual<unknown>(StyleBook.of([okfit]).resolve("okfit/plain"), {
			name: "okfit/plain",
			description: "Plain words.",
			rules: [
				{
					id: "okfit/sentence-length",
					title: "Sentence length",
					guidance: "About Sentence length.",
					level: "info",
					check: { kind: "sentence-length", max_words: 40 },
					group: "okfit/length",
					related: [],
					contrasts: [],
				},
				{
					id: "okfit/simply",
					title: "simply",
					guidance: "About .",
					level: "warn",
					check: { kind: "word", word: "", replaces: { simply: "report" } },
					related: [],
					contrasts: [],
				},
			],
		});
	});

	it("gives values that compare as data, patterns included", () => {
		const made = (find: RegExp) =>
			StyleBook.of([
				{
					name: "house",
					style_rules: { since: rule("since", { check: { kind: "pattern", patterns: [{ find, say: "x" }] } }) },
					styles: { docs: { rules: { since: true } } },
				},
			]).resolve("house/docs");
		assert.isDefined(made(/since/i));
		assert.isTrue(Equal.equals(made(/since/i), made(/since/gi)));
		assert.isFalse(Equal.equals(made(/since/i), made(/Since/i)));
	});

	it("reads a bare name as the plugin's own and a qualified one as written", () => {
		const house: StyleSource = {
			name: "house",
			style_groups: { spelling: { title: "Spelling" } },
			style_rules: {
				simply: word("", { "just simply": "report" }, { title: "simply", group: "spelling" }),
				omit: word("omit", { "leave out": "advise" }, { group: "house/spelling", related: ["simply", "okfit/simply"] }),
			},
			styles: { docs: { rules: { simply: true, "house/omit": true, "okfit/simply": true } } },
		};
		const book = StyleBook.of([okfit, house]);
		assert.deepStrictEqual(book.problems, []);
		assert.deepStrictEqual(rulesOf(book, "house/docs"), ["house/omit", "house/simply", "okfit/simply"]);
		assert.isUndefined(book.resolve("docs"));
		assert.deepStrictEqual(book.rule("house/omit")?.related, ["house/simply", "okfit/simply"]);
		assert.strictEqual(book.rule("house/omit")?.group, "house/spelling");
	});

	it("may link to a plugin that is declared after it", () => {
		const first: StyleSource = { name: "first", styles: { docs: { extends: "okfit/plain" } } };
		const book = StyleBook.of([first, okfit]);
		assert.deepStrictEqual(book.problems, []);
		assert.lengthOf(book.resolve("first/docs")?.rules ?? [], 2);
	});

	it("keeps names that every object has apart from what it inherits", () => {
		const house: StyleSource = {
			name: "house",
			style_groups: { constructor: { title: "C" } },
			style_rules: {
				constructor: word(
					"constructor",
					{ constructors: "report", toString: "advise" as const },
					{ group: "constructor" },
				),
			},
			styles: { constructor: { rules: { constructor: true } } },
		};
		const book = StyleBook.of([house]);
		assert.deepStrictEqual(book.problems, []);
		assert.deepStrictEqual(rulesOf(book, "house/constructor"), ["house/constructor"]);
		assert.deepStrictEqual(book.group("house/constructor")?.rules, ["house/constructor"]);
		assert.isUndefined(book.rule("constructor"));
		assert.isUndefined(book.rule("house/toString"));
		assert.deepStrictEqual(book.words("hasOwnProperty"), []);
		assert.lengthOf(book.words("tostring"), 1);
	});

	it("refuses a name that is no name", () => {
		const proto = <A>(value: A): Record<string, A> => Object.fromEntries([["__proto__", value]]);
		assert.deepStrictEqual(
			messages({
				name: "house",
				style_groups: proto({ title: "x" }),
				style_rules: proto(rule("x")),
				styles: { ...proto({}), none: {} },
			}),
			[
				'house: "__proto__" is no name for a group: a lower-case letter, then lower-case letters, digits or hyphens, up to 64 characters in all',
				'house: "__proto__" is no name for a rule: a lower-case letter, then lower-case letters, digits or hyphens, up to 64 characters in all',
				'house: "__proto__" is no name for a style: a lower-case letter, then lower-case letters, digits or hyphens, up to 64 characters in all',
				'house: "none" selects no style and may not name one',
			],
		);
	});

	it("makes a problem of a field no schema has judged, and does not throw", () => {
		const bad = { name: "house", style_rules: { x: { title: 3 } }, styles: { docs: { rules: { x: true } } } };
		const [first, second, ...rest] = messages(bad as unknown as StyleSource);
		assert.match(first ?? "", /^house: the rule "house\/x" is not valid: rule\.title: /);
		assert.strictEqual(second, 'house: the style "house/docs" names the rule "house/x", which does not exist');
		assert.deepStrictEqual(rest, []);
	});
});

describe("a style that extends another", () => {
	const middle: StyleSource = {
		name: "house",
		style_rules: { omit: word("omit", { "leave out": "report" }) },
		styles: {
			base: {
				extends: "okfit/plain",
				rules: { omit: true, "okfit/simply": false, "okfit/sentence-length": { check: { max_words: 30 } } },
			},
			docs: { extends: "base", rules: { "okfit/sentence-length": { check: { max_words: 20 }, level: "warn" } } },
			same: { extends: "base", rules: { "okfit/sentence-length": true, "okfit/simply": true, omit: false } },
		},
	};
	const book = StyleBook.of([okfit, middle]);

	it("adds, removes and changes rules, and the nearest style wins", () => {
		assert.deepStrictEqual(book.problems, []);
		assert.deepStrictEqual(rulesOf(book, "house/base"), ["house/omit", "okfit/sentence-length"]);
		assert.deepStrictEqual(rulesOf(book, "house/docs"), ["house/omit", "okfit/sentence-length"]);
		assert.strictEqual(maxWords(book, "okfit/plain"), 40);
		assert.strictEqual(maxWords(book, "house/base"), 30);
		assert.strictEqual(maxWords(book, "house/docs"), 20);
		const changed = book.resolve("house/docs")?.rules[1];
		assert.strictEqual(changed?.level, "warn");
		assert.strictEqual(changed?.title, "Sentence length");
	});

	it("`true` leaves a rule the style already has as it is, and adds one that was removed", () => {
		assert.strictEqual(maxWords(book, "house/same"), 30);
		assert.deepStrictEqual(rulesOf(book, "house/same"), ["okfit/sentence-length", "okfit/simply"]);
	});

	it("a change keeps the kind of the check, and does not touch the rule itself", () => {
		assert.deepStrictEqual<unknown>(book.resolve("house/base")?.rules[1]?.check, {
			kind: "sentence-length",
			max_words: 30,
		});
		assert.deepStrictEqual<unknown>(book.rule("okfit/sentence-length")?.check, {
			kind: "sentence-length",
			max_words: 40,
		});
	});

	it("a change of a rule the style does not have adds it, changed", () => {
		const alone = StyleBook.of([
			okfit,
			{ name: "house", styles: { docs: { rules: { "okfit/sentence-length": { check: { max_words: 12 } } } } } },
		]);
		assert.deepStrictEqual(rulesOf(alone, "house/docs"), ["okfit/sentence-length"]);
		assert.strictEqual(maxWords(alone, "house/docs"), 12);
	});

	it("a change may move a rule to a group of the style's plugin and give it other links", () => {
		const moved = StyleBook.of([
			okfit,
			{
				name: "house",
				style_groups: { ours: { title: "Ours" } },
				styles: {
					docs: {
						rules: { "okfit/simply": { group: "ours", related: ["okfit/sentence-length"], title: "simply" } },
					},
				},
			},
		]);
		assert.deepStrictEqual(moved.problems, []);
		const [simply] = moved.resolve("house/docs")?.rules ?? [];
		assert.strictEqual(simply?.group, "house/ours");
		assert.deepStrictEqual(simply?.related, ["okfit/sentence-length"]);
		assert.strictEqual(simply?.title, "simply");
		assert.isUndefined(moved.rule("okfit/simply")?.group);
	});

	it("a change of the links gives each once, sorted, and never the rule itself", () => {
		const book = StyleBook.of([
			{
				name: "house",
				style_rules: { a: rule("a"), b: rule("b"), c: rule("c") },
				styles: { docs: { rules: { a: { related: ["c", "a", "b", "c"], contrasts: ["house/c", "c", "a"] } } } },
			},
		]);
		const [a] = book.resolve("house/docs")?.rules ?? [];
		assert.deepStrictEqual(a?.related, ["house/b", "house/c"]);
		assert.deepStrictEqual(a?.contrasts, ["house/c"]);
	});

	it("a change may take every pattern of a word away, and not those of a pattern rule", () => {
		const patterns = [{ find: /since/, say: "because" }];
		const house = (rules: Record<string, { check: { patterns: [] } }>): StyleSource => ({
			name: "house",
			style_rules: {
				word: rule("word", { check: { kind: "word", word: "because", replaces: {}, patterns } }),
				since: rule("since", { check: { kind: "pattern", patterns } }),
			},
			styles: { docs: { rules } },
		});
		const none = { check: { patterns: [] as [] } };
		const book = StyleBook.of([house({ word: none })]);
		assert.deepStrictEqual(book.problems, []);
		assert.deepStrictEqual<unknown>(book.resolve("house/docs")?.rules[0]?.check, {
			kind: "word",
			word: "because",
			replaces: {},
			patterns: [],
		});
		assert.deepStrictEqual(messages(house({ since: none })), [
			'house: the style "house/docs" takes every pattern of the rule "house/since", and a "pattern" check needs one',
		]);
	});

	it("resolves a long line of styles without a deep call", () => {
		const styles = Object.fromEntries(
			Array.from({ length: 20_000 }, (_, at) => [`s${at}`, at === 0 ? {} : { extends: `s${at - 1}` }]),
		);
		assert.deepStrictEqual(StyleBook.of([{ name: "house", styles }]).resolve("house/s19999")?.rules, []);
	});
});

describe("two plugins with one rule name", () => {
	it("are two rules, and one style may have both", () => {
		const with_ = (name: string, preferred: string): StyleSource => ({
			name,
			style_rules: { allowlist: word(preferred, { [`${preferred}-x`]: "report" }) },
		});
		const book = StyleBook.of([
			with_("one", "a"),
			{ ...with_("two", "b"), styles: { docs: { rules: { allowlist: true, "one/allowlist": true } } } },
		]);
		assert.deepStrictEqual(book.problems, []);
		assert.deepStrictEqual(rulesOf(book, "two/docs"), ["one/allowlist", "two/allowlist"]);
		assert.strictEqual(book.rule("one/allowlist")?.title, "a");
		assert.strictEqual(book.rule("two/allowlist")?.title, "b");
	});
});

describe("two sources with one name", () => {
	it("are a problem of that plugin, and the first one is kept", () => {
		const book = StyleBook.of([okfit, { name: "okfit", styles: { plain: {}, other: {} } }]);
		assert.deepStrictEqual(book.problems, [
			{ plugin: "okfit", message: 'two plugins are named "okfit"; the styles of the second are not read' },
		]);
		assert.lengthOf(book.resolve("okfit/plain")?.rules ?? [], 2);
		assert.isUndefined(book.resolve("okfit/other"));
	});
});

describe("the mistakes a book finds", () => {
	it("names a rule, a group and a style that do not exist", () => {
		assert.deepStrictEqual(
			messages({
				name: "house",
				style_rules: { a: rule("a", { group: "nope", related: ["gone"], contrasts: ["other/gone"] }) },
				styles: {
					docs: { extends: "okfit/plain", rules: { missing: true, "house/away": false } },
					moved: { rules: { a: { group: "lost", related: ["lost"], contrasts: ["lost"] } } },
				},
			}),
			[
				'house: the rule "house/a" is in the group "house/nope", which does not exist',
				'house: the rule "house/a" is related to the rule "house/gone", which does not exist',
				'house: the rule "house/a" contrasts with the rule "other/gone", but no plugin named "other" is declared in [plugins]',
				'house: the style "house/docs" extends the style "okfit/plain", but no plugin named "okfit" is declared in [plugins]',
				'house: the style "house/docs" names the rule "house/missing", which does not exist',
				'house: the style "house/docs" names the rule "house/away", which does not exist',
				'house: the style "house/moved" changes the group of the rule "house/a" to "house/lost", which does not exist',
				'house: the style "house/moved" changes the related rules of the rule "house/a" to "house/lost", which does not exist',
				'house: the style "house/moved" changes the contrasts of the rule "house/a" to "house/lost", which does not exist',
			],
		);
	});

	it("says nothing of a link to a plugin that is declared and did not load, and resolves only what does not need it", () => {
		const house: StyleSource = {
			name: "house",
			style_rules: {
				near: rule("near", { related: ["absent/r", "far"], contrasts: ["absent/r"] }),
				far: rule("far"),
				grouped: rule("grouped", { group: "absent/g" }),
			},
			styles: {
				child: { extends: "absent/base" },
				grandchild: { extends: "child" },
				uses: { rules: { "absent/r": true } },
				changes: { rules: { "absent/r": { level: "info" } } },
				inherits: { rules: { grouped: true } },
				moves: { rules: { near: { group: "absent/g" } } },
				near: { rules: { near: true } },
				links: { rules: { near: { related: ["absent/r", "far"], contrasts: ["absent/r"] } } },
				without: { extends: "near", rules: { "absent/r": false } },
			},
		};
		const book = StyleBook.of([house], ["absent"]);
		assert.deepStrictEqual(book.problems, []);
		assert.deepStrictEqual(
			book.styles.filter((id) => book.state(id) === "sound"),
			["house/links", "house/near", "house/without"],
		);
		for (const id of ["house/near", "house/links", "house/without"]) {
			const [near] = book.resolve(id)?.rules ?? [];
			assert.deepStrictEqual([near?.id, near?.related, near?.contrasts], ["house/near", ["house/far"], []], id);
		}
		assert.strictEqual(book.state("absent/base"), "broken");
		// Control: a plugin nobody declares is a problem of each of the ten links, and its style does not resolve.
		const undeclared = StyleBook.of([house]);
		assert.lengthOf(undeclared.problems, 10);
		for (const { message } of undeclared.problems) {
			assert.match(message, /, but no plugin named "absent" is declared in \[plugins\]$/);
		}
		assert.isUndefined(undeclared.resolve("house/near"));
		assert.isUndefined(undeclared.state("absent/base"));
		// What a style extends is no style because of that.
		assert.notInclude(undeclared.styles, "absent/base");
		assert.notInclude(book.styles, "absent/base");
	});

	it("says nothing of an edge a style_graph draws to a plugin that did not load", () => {
		const draws: StyleSource = {
			name: "house",
			style_rules: { a: rule("a") },
			styles: { docs: {}, fine: { rules: { a: true } } },
			style_graph: ({ Graph, Option }, graph) => {
				const at = (id: string) => Graph.findNode(graph, (node) => node.id === id).pipe(Option.getOrThrow);
				return Graph.mutate(graph, (mutable) => {
					const away = Graph.addNode(mutable, {
						kind: "rule",
						id: "absent/r",
						rule: { title: "r", guidance: "About r." },
					});
					Graph.addEdge(mutable, at("house/a"), away, { kind: "related" });
					Graph.addEdge(mutable, at("house/docs"), away, { kind: "includes" });
				});
			},
		};
		const book = StyleBook.of([draws], ["absent"]);
		assert.deepStrictEqual(book.problems, []);
		assert.isUndefined(book.rule("absent/r"));
		assert.strictEqual(book.state("house/docs"), "broken");
		assert.strictEqual(book.state("house/fine"), "sound");
		// Control: the same node is a problem when nobody declares its plugin.
		assert.match(StyleBook.of([draws]).problems[0]?.message ?? "", /^style_graph adds the rule "absent\/r"/);
	});

	it("takes an id with no slash for no plugin's", () => {
		const book = StyleBook.of([okfit], ["absent"]);
		assert.strictEqual(book.state("absent/x"), "broken");
		assert.isUndefined(book.state("absentx"));
	});

	it("counts a plugin it has as loaded, whatever the list says", () => {
		const book = StyleBook.of([okfit], ["okfit"]);
		assert.isUndefined(book.state("okfit/fancy"));
		assert.strictEqual(book.state("okfit/plain"), "sound");
	});

	it("names styles that extend each other in a circle, once, and resolves none of them", () => {
		const house: StyleSource = {
			name: "house",
			styles: { a: { extends: "b" }, b: { extends: "c" }, c: { extends: "a" }, d: { extends: "a" }, ok: {} },
		};
		const book = StyleBook.of([house]);
		assert.deepStrictEqual(book.problems, [
			{ plugin: "house", message: 'the styles "house/a", "house/b" and "house/c" extend each other in a circle' },
		]);
		for (const name of ["a", "b", "c", "d"]) assert.isUndefined(book.resolve(`house/${name}`), name);
		assert.isDefined(book.resolve("house/ok"));
		assert.deepStrictEqual(messages({ name: "house", styles: { a: { extends: "a" } } }), [
			'house: the style "house/a" extends itself',
		]);
	});

	it("names the first few members of a long circle and counts the rest", () => {
		const styles = Object.fromEntries(
			Array.from({ length: 9 }, (_, at) => [`s${at}`, { extends: `s${(at + 1) % 9}` }]),
		);
		assert.deepStrictEqual(messages({ name: "house", styles }), [
			'house: the styles "house/s0", "house/s1", "house/s2", "house/s3", "house/s4" and 4 more extend each other in a circle',
		]);
	});

	it("gives a circle over two plugins to the one declared last", () => {
		assert.deepStrictEqual(
			messages(
				{ name: "one", styles: { a: { extends: "two/b" } } },
				{ name: "two", styles: { b: { extends: "one/a" } } },
			),
			['two: the styles "one/a" and "two/b" extend each other in a circle'],
		);
	});

	const both = { docs: { rules: { a: true, b: true } } };

	it("names two reported words that replace each other", () => {
		const house: StyleSource = {
			name: "house",
			style_rules: { a: word("color", { colour: "report" }), b: word("colour", { color: "report" }) },
			styles: { ...both, us: { rules: { a: true } }, gb: { rules: { b: true } } },
		};
		const book = StyleBook.of([house]);
		assert.deepStrictEqual(book.problems, [
			{
				plugin: "house",
				message:
					'in the style "house/docs", the words "color" and "colour" replace each other in a circle (rules "house/a" and "house/b")',
			},
		]);
		assert.isUndefined(book.resolve("house/docs"));
		// Each rule is sound by itself: a style with one of them holds.
		assert.isDefined(book.resolve("house/us"));
		assert.isDefined(book.resolve("house/gb"));
	});

	it("names a reported word that another rule of the same style prefers, and one that a rule itself prefers", () => {
		assert.deepStrictEqual(
			messages({
				name: "house",
				style_rules: { a: word("use", { utilize: "report" }), b: word("utilize", { leverage: "advise" }) },
				styles: both,
			}),
			['house: in the style "house/docs", the rule "house/a" reports "utilize", which the rule "house/b" prefers'],
		);
		assert.deepStrictEqual(
			messages({
				name: "house",
				style_rules: { a: word("use", { use: "report" }) },
				styles: { d: { rules: { a: true } } },
			}),
			['house: in the style "house/d", the rule "house/a" reports "use", the word it prefers'],
		);
	});

	it("judges the words a style has after its changes", () => {
		assert.deepStrictEqual(
			messages({
				name: "house",
				style_rules: { a: word("use", {}), b: word("utilize", {}) },
				styles: { docs: { rules: { a: { check: { replaces: { utilize: "report" } } }, b: true } } },
			}),
			['house: in the style "house/docs", the rule "house/a" reports "utilize", which the rule "house/b" prefers'],
		);
	});

	it("has no problem with advice in a circle, or with two words that differ in letter case only", () => {
		assert.deepStrictEqual(
			messages({
				name: "house",
				style_rules: {
					a: word("verify", { validate: "advise" }),
					b: word("validate", { verify: "advise" }),
					c: word("Markdown", { markdown: "report" }),
				},
				styles: { docs: { rules: { a: true, b: true, c: true } } },
			}),
			[],
		);
	});

	it("names a change that does not fit the rule's check", () => {
		assert.deepStrictEqual(
			messages(okfit, {
				name: "house",
				style_rules: { tone: rule("tone") },
				styles: {
					docs: { rules: { "okfit/simply": { check: { max_words: 3 } }, tone: { check: { max_words: 3 } } } },
				},
			}),
			[
				'house: the style "house/docs" changes "max_words" of the rule "okfit/simply", but a "word" check has no such field',
				'house: the style "house/docs" changes the check of the rule "house/tone", which has none',
			],
		);
	});

	it("names a rule a style names twice with two answers", () => {
		assert.deepStrictEqual(
			messages({
				name: "house",
				style_rules: { a: rule("a") },
				styles: { d: { rules: { a: true, "house/a": false } } },
			}),
			['house: the style "house/d" says two things about the rule "house/a"'],
		);
	});

	it("a style that reaches a problem does not resolve, and others do", () => {
		const book = StyleBook.of([
			okfit,
			{
				name: "house",
				style_rules: { bad: rule("bad", { group: "nope" }), good: rule("good", { related: ["bad"] }) },
				styles: {
					docs: { rules: { bad: true } },
					child: { extends: "docs", rules: { bad: false } },
					fine: { extends: "okfit/plain", rules: { good: true } },
				},
			},
		]);
		assert.lengthOf(book.problems, 1);
		assert.isUndefined(book.resolve("house/docs"));
		assert.isUndefined(book.resolve("house/child"));
		assert.isDefined(book.resolve("house/fine"));
		assert.isDefined(book.resolve("okfit/plain"));
	});

	it("shows a hidden character in a name, and never echoes it", () => {
		const hidden = `a${String.fromCodePoint(0x202e)}b`;
		const [message] = messages({ name: "house", styles: { docs: { rules: { [hidden]: true } } } });
		assert.include(message, "<U+202E>");
		assert.notInclude(message, hidden);
	});
});

describe("lookups", () => {
	const house: StyleSource = {
		name: "house",
		style_groups: { senses: { title: "Senses", description: "Three words." } },
		style_rules: {
			verify: word("verify", { validate: "advise" }, { group: "senses", contrasts: ["validate"], related: ["check"] }),
			validate: word("validate", { verify: "advise" }, { group: "senses", contrasts: ["verify", "validate"] }),
			check: word("check", { Verify: "report", "leave  out": "report" }, { related: ["verify", "verify"] }),
		},
		styles: { docs: { rules: { verify: true } }, more: { extends: "docs", rules: { validate: true } } },
	};
	const book = StyleBook.of([house]);

	it("finds the neighbours of a rule from both ends, each once and never the rule itself", () => {
		assert.deepStrictEqual(book.rule("house/verify")?.related, ["house/check"]);
		assert.deepStrictEqual(book.rule("house/check")?.related, ["house/verify"]);
		assert.deepStrictEqual(book.rule("house/verify")?.contrasts, ["house/validate"]);
		assert.deepStrictEqual(book.rule("house/validate")?.contrasts, ["house/verify"]);
	});

	it("names the group of a rule, the styles that have it, and the rules of a group", () => {
		assert.strictEqual(book.rule("house/verify")?.group, "house/senses");
		assert.deepStrictEqual(book.rule("house/verify")?.styles, ["house/docs", "house/more"]);
		assert.deepStrictEqual(book.rule("house/validate")?.styles, ["house/more"]);
		assert.deepStrictEqual(book.rule("house/check")?.styles, []);
		assert.deepStrictEqual(book.group("house/senses"), {
			id: "house/senses",
			title: "Senses",
			description: "Three words.",
			rules: ["house/validate", "house/verify"],
		});
		assert.isUndefined(book.group("house/verify"));
		assert.isUndefined(book.rule("house/senses"));
	});

	it("finds a word in any letter case, preferred or replaced", () => {
		assert.deepStrictEqual(book.words("Verify"), [
			{ rule: "house/check", text: "Verify", use: "replaced", mode: "report" },
			{ rule: "house/validate", text: "verify", use: "replaced", mode: "advise" },
			{ rule: "house/verify", text: "verify", use: "preferred" },
		]);
		assert.lengthOf(book.words(" leave out "), 1);
		assert.deepStrictEqual(book.words("verif"), []);
		assert.deepStrictEqual(book.words(""), []);
	});

	it("draws the graph as Mermaid and as DOT", () => {
		const mermaid = book.toMermaid();
		assert.match(mermaid, /^flowchart TD/);
		assert.include(mermaid, "house/verify");
		assert.include(mermaid, "replaced-by #40;advise#41;");
		const dot = StyleBook.of([okfit]).toGraphViz();
		assert.match(dot, /^digraph/);
		assert.include(dot, '[label="(omit)"]');
	});
});

describe("style_graph", () => {
	const fields: StyleSource = {
		name: "house",
		style_groups: { senses: { title: "Senses" } },
		style_rules: {
			verify: word("verify", { validate: "advise" }, { group: "senses", contrasts: ["validate"] }),
			validate: word("validate", { verify: "advise" }, { related: ["okfit/simply"] }),
		},
		styles: {
			docs: {
				description: "Ours.",
				extends: "okfit/plain",
				rules: { verify: true, "okfit/simply": false, "okfit/sentence-length": { check: { max_words: 30 } } },
			},
		},
	};
	const style = (id: string, description?: string): StyleNode => ({
		kind: "style",
		id,
		...(description === undefined ? {} : { description }),
	});
	const wordNode = (id: string, replaced: string): StyleNode => ({
		kind: "rule",
		id: `house/${id}`,
		rule: {
			title: id,
			guidance: `About ${id}.`,
			level: "warn",
			check: { kind: "word", word: id, replaces: { [replaced]: "advise" } },
		},
	});

	/** The problems of a plugin with only this function, beside okfit's own rules. */
	const problemsOf = (style_graph: unknown): ReadonlyArray<string> =>
		messages(okfit, { ...fields, style_graph } as StyleSource).map((line) => line.replace(/^house: /, ""));

	const adding =
		(add: (mutable: EffectGraph.MutableDirectedGraph<StyleNodeInput, StyleEdgeInput>) => void) =>
		(_: unknown, graph: StyleGraphInput) =>
			EffectGraph.mutate(graph, (mutable) => {
				add(mutable);
			});
	const at = (
		graph: StyleGraphInput | EffectGraph.MutableDirectedGraph<StyleNodeInput, StyleEdgeInput>,
		kind: string,
		id: string,
	) => {
		for (const [index, node] of graph) if (node.kind === kind && node.id === id) return index;
		throw new Error(`no ${kind} ${id}`);
	};

	it("made from nothing equals the same graph made from fields", () => {
		const byHand: StyleSource = {
			name: "house",
			style_graph: ({ Graph }) =>
				Graph.directed<StyleNode, StyleEdge>((mutable) => {
					const docs = Graph.addNode(mutable, style("house/docs", "Ours."));
					const plain = Graph.addNode(mutable, style("okfit/plain", "Plain words."));
					const senses = Graph.addNode(mutable, { kind: "group", id: "house/senses", group: { title: "Senses" } });
					const verify = Graph.addNode(mutable, wordNode("verify", "validate"));
					const validate = Graph.addNode(mutable, wordNode("validate", "verify"));
					// Another plugin's rules, as the graph it was given shows them.
					const simply = Graph.addNode(mutable, {
						kind: "rule",
						id: "okfit/simply",
						rule: {
							title: "simply",
							guidance: "About .",
							level: "warn",
							check: { kind: "word", word: "", replaces: { simply: "report" } },
						},
					});
					const length = Graph.addNode(mutable, {
						kind: "rule",
						id: "okfit/sentence-length",
						rule: {
							title: "Sentence length",
							guidance: "About Sentence length.",
							level: "info",
							check: { kind: "sentence-length", max_words: 40 },
						},
					});
					Graph.addEdge(mutable, docs, plain, { kind: "extends" });
					Graph.addEdge(mutable, docs, verify, { kind: "includes" });
					Graph.addEdge(mutable, docs, simply, { kind: "excludes" });
					Graph.addEdge(mutable, docs, length, { kind: "includes", change: { check: { max_words: 30 } } });
					Graph.addEdge(mutable, verify, senses, { kind: "in" });
					Graph.addEdge(mutable, verify, validate, { kind: "contrasts" });
					Graph.addEdge(mutable, validate, simply, { kind: "related" });
				}),
		};
		const hand = StyleBook.of([okfit, byHand]);
		const made = StyleBook.of([okfit, fields]);
		assert.deepStrictEqual(made.problems, []);
		assert.deepStrictEqual(hand.problems, made.problems);
		assert.isDefined(made.resolve("house/docs"));
		for (const id of ["house/docs", "okfit/plain"]) assert.deepStrictEqual(hand.resolve(id), made.resolve(id));
		for (const id of ["house/verify", "house/validate", "okfit/simply", "okfit/sentence-length"]) {
			assert.deepStrictEqual(hand.rule(id), made.rule(id), id);
		}
		assert.deepStrictEqual(hand.group("house/senses"), made.group("house/senses"));
		assert.deepStrictEqual(hand.words("verify"), made.words("verify"));
	});

	it("returned unchanged, changes nothing", () => {
		const made = StyleBook.of([okfit, fields]);
		const same = StyleBook.of([okfit, { ...fields, style_graph: (_, graph) => graph }]);
		assert.deepStrictEqual(same.problems, []);
		assert.isTrue(Equal.equals(same.graph, made.graph));
	});

	it("runs the example of the design: links that follow a pattern", () => {
		const book = StyleBook.of([
			{
				name: "house",
				style_rules: { verify: rule("verify"), validate: rule("validate"), check: rule("check") },
				style_graph: ({ Graph, Option }, graph) => {
					const ruleAt = (id: string) =>
						Option.getOrThrow(Graph.findNode(graph, (node) => node.kind === "rule" && node.id === id));
					const senses = ["house/verify", "house/validate", "house/check"].map(ruleAt);
					return Graph.mutate(graph, (mutable) => {
						for (const from of senses)
							for (const to of senses) if (from < to) Graph.addEdge(mutable, from, to, { kind: "contrasts" });
					});
				},
			},
		]);
		assert.deepStrictEqual(book.problems, []);
		assert.deepStrictEqual(book.rule("house/verify")?.contrasts, ["house/check", "house/validate"]);
		assert.deepStrictEqual(book.rule("house/check")?.contrasts, ["house/validate", "house/verify"]);
	});

	it("sees the plugins before it and not those after it, in order", () => {
		const seen: Array<ReadonlyArray<string>> = [];
		const look = (name: string): StyleSource => ({
			name,
			styles: { docs: {} },
			style_graph: (_, graph) => {
				seen.push(Array.from(graph, ([, node]) => node.id));
				return graph;
			},
		});
		StyleBook.of([look("one"), look("two")]);
		assert.deepStrictEqual(seen, [["one/docs"], ["one/docs", "two/docs"]]);
	});

	it("keeps a field's link to a later plugin, which the function was not shown", () => {
		const book = StyleBook.of([{ ...fields, style_graph: (_, graph) => graph }, okfit]);
		assert.deepStrictEqual(book.problems, []);
		assert.strictEqual(maxWords(book, "house/docs"), 30);
	});

	it("may remove, change and add the plugin's own nodes, and a rule written with a regular expression", () => {
		const book = StyleBook.of([
			okfit,
			{
				...fields,
				style_graph: ({ Graph }, graph) => {
					const open: StyleGraphInput = graph;
					return Graph.mutate(open, (mutable) => {
						Graph.removeNode(mutable, at(graph, "rule", "house/validate"));
						Graph.updateNode(mutable, at(graph, "style", "house/docs"), () => style("house/docs", "Changed."));
						const since = Graph.addNode(mutable, {
							kind: "rule",
							id: "house/since",
							rule: {
								title: "since",
								guidance: "x",
								check: { kind: "pattern", patterns: [{ find: /since/i, say: "because" }] },
							},
						});
						Graph.addEdge(mutable, at(graph, "style", "house/docs"), since, { kind: "includes" });
					});
				},
			},
		]);
		assert.deepStrictEqual(book.problems, []);
		assert.isUndefined(book.rule("house/validate"));
		assert.strictEqual(book.resolve("house/docs")?.description, "Changed.");
		const since = book.rule("house/since");
		assert.strictEqual(since?.level, "warn");
		assert.deepStrictEqual<unknown>(since?.check, {
			kind: "pattern",
			patterns: [{ find: { source: "since", flags: "iu" }, say: "because" }],
		});
	});

	it("names a rule of another plugin that a later function removed", () => {
		assert.deepStrictEqual(
			messages(
				{ name: "one", styles: { docs: { rules: { "two/a": true } } } },
				{
					name: "two",
					style_rules: { a: rule("a") },
					style_graph: ({ Graph }) => Graph.directed<StyleNode, StyleEdge>(),
				},
			),
			['one: the style "one/docs" names the rule "two/a", which does not exist'],
		);
	});

	it("ignores word nodes and their edges, which follow from the rules", () => {
		const made = StyleBook.of([okfit, fields]);
		const book = StyleBook.of([
			okfit,
			{
				...fields,
				style_graph: ({ Graph }, graph) =>
					Graph.mutate(graph, (mutable) => {
						const extra = Graph.addNode(mutable, { kind: "word", id: "extra" });
						Graph.addEdge(mutable, extra, at(graph, "word", "verify"), {
							kind: "replaced-by",
							mode: "report",
							rule: "okfit/simply",
						});
						Graph.addEdge(mutable, at(graph, "rule", "okfit/simply"), extra, { kind: "prefers" });
						Graph.removeNode(mutable, at(graph, "word", "validate"));
					}),
			},
		]);
		assert.deepStrictEqual(book.problems, []);
		assert.isTrue(Equal.equals(book.graph, made.graph));
	});

	it("takes its own copy: what a plugin does to its values later or in place changes nothing", () => {
		const kept: Array<{ rule: { title: string } }> = [];
		const book = StyleBook.of([
			okfit,
			{
				...fields,
				style_graph: (_, graph) => {
					for (const [, node] of graph) if (node.kind === "rule") kept.push(node as never);
					return graph;
				},
			},
		]);
		assert.isAbove(kept.length, 0);
		for (const node of kept) node.rule.title = "changed later";
		assert.strictEqual(book.rule("house/verify")?.title, "verify");
		assert.strictEqual(book.rule("okfit/simply")?.title, "simply");
		assert.deepStrictEqual(
			problemsOf((_: unknown, graph: StyleGraphInput) => {
				for (const [, node] of graph)
					if (node.id === "okfit/simply" && node.kind === "rule") Object.assign(node.rule, { title: "mine now" });
				return graph;
			}),
			[
				'style_graph changes the rule "okfit/simply", but a plugin changes only what its own name is in front of ("house/...")',
			],
		);
	});

	it("refuses a new node in another plugin's name, and a new edge that starts at a foreign node", () => {
		assert.deepStrictEqual(
			problemsOf(
				adding((mutable) => {
					EffectGraph.addNode(mutable, style("okfit/mine"));
					EffectGraph.addNode(mutable, style("bare"));
				}),
			),
			[
				'style_graph adds the style "okfit/mine", but a plugin adds only what its own name is in front of ("house/...")',
				'style_graph adds the style "bare", but a plugin adds only what its own name is in front of ("house/...")',
			],
		);
		assert.deepStrictEqual(
			problemsOf(
				adding((mutable) => {
					EffectGraph.addEdge(mutable, at(mutable, "style", "okfit/plain"), at(mutable, "rule", "house/verify"), {
						kind: "includes",
					});
				}),
			),
			[
				'style_graph adds an "includes" edge that starts at the style "okfit/plain", but a plugin adds only edges that start at its own',
			],
		);
	});

	it("refuses a node or an edge it cannot read, one between the wrong kinds, and a node given twice", () => {
		const [unread, ...none] = problemsOf(
			adding((mutable) => {
				EffectGraph.addNode(mutable, { kind: "rule", id: "house/x", rule: { title: "x" } } as unknown as StyleNode);
			}),
		);
		assert.match(unread ?? "", /^style_graph gives a node that is not valid: rule\.guidance: /);
		assert.deepStrictEqual(none, []);
		assert.match(
			problemsOf(
				adding((mutable) => {
					const docs = at(mutable, "style", "house/docs");
					EffectGraph.addEdge(mutable, docs, docs, { kind: "likes" } as unknown as StyleEdge);
				}),
			)[0] ?? "",
			/^style_graph gives an edge that is not valid: /,
		);
		assert.deepStrictEqual(
			problemsOf(
				adding((mutable) => {
					EffectGraph.addEdge(mutable, at(mutable, "rule", "house/verify"), at(mutable, "style", "house/docs"), {
						kind: "in",
					});
				}),
			),
			['style_graph gives an "in" edge from a rule to a style; it goes from a rule to a group'],
		);
		assert.deepStrictEqual(
			problemsOf(
				adding((mutable) => {
					EffectGraph.addNode(mutable, style("house/docs"));
				}),
			),
			['style_graph gives the style "house/docs" twice'],
		);
	});

	it("refuses a second parent and a second group", () => {
		assert.deepStrictEqual(
			problemsOf(
				adding((mutable) => {
					const other = EffectGraph.addNode(mutable, style("house/other"));
					const group = EffectGraph.addNode(mutable, { kind: "group", id: "house/more", group: { title: "x" } });
					EffectGraph.addEdge(mutable, at(mutable, "style", "house/docs"), other, { kind: "extends" });
					EffectGraph.addEdge(mutable, at(mutable, "rule", "house/verify"), group, { kind: "in" });
				}),
			),
			[
				'the rule "house/verify" is in more than one group: "house/more" and "house/senses"',
				'the style "house/docs" extends more than one style: "house/other" and "okfit/plain"',
			],
		);
	});

	it("an edge given twice is one edge", () => {
		const twice = adding((mutable) => {
			EffectGraph.addEdge(mutable, at(mutable, "style", "house/docs"), at(mutable, "rule", "house/verify"), {
				kind: "includes",
			});
		});
		const book = StyleBook.of([okfit, { ...fields, style_graph: twice }]);
		assert.deepStrictEqual(book.problems, []);
		assert.isTrue(Equal.equals(book.graph, StyleBook.of([okfit, fields]).graph));
	});

	it("makes one problem of a function that throws or that returns no directed graph", () => {
		assert.deepStrictEqual(
			problemsOf(() => {
				throw new Error("no such rule");
			}),
			['style_graph threw "no such rule"'],
		);
		assert.deepStrictEqual(
			problemsOf(() => {
				throw Object.create(null);
			}),
			['style_graph threw "a value with no text form"'],
		);
		const none = "style_graph returned no graph: return the graph it was given or what `Graph.mutate` gives";
		for (const value of [undefined, null, 3, "graph", {}])
			assert.deepStrictEqual(
				problemsOf(() => value),
				[none],
			);
		assert.deepStrictEqual(
			problemsOf(() => EffectGraph.undirected()),
			["style_graph returned an undirected graph; the graph of a style is directed"],
		);
		// What only claims to be a graph is one that cannot be read.
		assert.match(problemsOf(() => ({ "~effect/Graph": true, type: "directed" }))[0] ?? "", /^style_graph threw /);
	});

	it("names the declared plugins that did not load as what may have made a function throw", () => {
		const source: StyleSource = {
			name: "house",
			style_graph: () => {
				throw new Error("no such rule");
			},
		};
		const saidWith = (...absent: ReadonlyArray<string>) => StyleBook.of([source], absent).problems[0]?.message;
		assert.strictEqual(saidWith(), 'style_graph threw "no such rule"');
		assert.strictEqual(
			saidWith("aa"),
			'style_graph threw "no such rule"; the declared plugin "aa" did not load and may be the cause',
		);
		assert.strictEqual(
			saidWith("bb", "aa"),
			'style_graph threw "no such rule"; the declared plugins "aa" and "bb" did not load and may be the cause',
		);
	});

	it("no style of a plugin whose function failed resolves, and other plugins are as they were", () => {
		const book = StyleBook.of([okfit, { ...fields, style_graph: () => undefined as never }]);
		assert.isUndefined(book.resolve("house/docs"));
		assert.isDefined(book.resolve("okfit/plain"));
		assert.strictEqual(book.rule("house/verify")?.title, "verify");
	});

	it.live("a promise is a problem, and one that rejects is not left unhandled", () =>
		Effect.gen(function* () {
			const unhandled: Array<unknown> = [];
			const listen = (reason: unknown) => unhandled.push(reason);
			process.on("unhandledRejection", listen);
			const promise = ["style_graph returned a promise; it must return the graph itself"];
			assert.deepStrictEqual(
				problemsOf(async () => {
					throw new Error("later");
				}),
				promise,
			);
			assert.deepStrictEqual(
				problemsOf(async (_: unknown, graph: StyleGraphInput) => graph),
				promise,
			);
			// Node reports an unhandled rejection after the microtasks of the turn.
			yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
			process.off("unhandledRejection", listen);
			assert.deepStrictEqual(unhandled, []);
		}),
	);
});
