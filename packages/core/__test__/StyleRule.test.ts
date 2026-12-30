import { assert, describe, it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { StyleDefinition, StyleGroup, StyleRule, StyleRuleData } from "../src/StyleRule.js";

// A writing-style rule as an author declares it: what is accepted, what is refused, and the data okfit keeps of it.

const strict = { onExcessProperty: "error", errors: "all" } as const;
const text = { title: "allowlist", guidance: "Write it as one word." };
const word = { kind: "word", word: "allowlist", replaces: { "allow-list": "report" } };

const accept = (rule: Record<string, unknown>): StyleRule =>
	Schema.decodeUnknownSync(StyleRule, strict)({ ...text, ...rule });
const dataOf = (rule: Record<string, unknown>): StyleRuleData =>
	Schema.decodeUnknownSync(StyleRuleData, strict)({ ...text, ...rule });

/** Why `schema` refuses `value`; a value it accepts fails the test. */
const why = (schema: Schema.Codec<unknown, unknown>, value: unknown): string => {
	const result = Schema.decodeUnknownResult(schema, strict)(value);
	assert.isTrue(Result.isFailure(result), "the value was accepted");
	return Result.isFailure(result) ? String(result.failure) : "";
};
const refused = (rule: Record<string, unknown>, reason: RegExp): void =>
	assert.match(why(StyleRule, { ...text, ...rule }), reason);

describe("StyleRule", () => {
	it("accepts a rule that says everything, and keeps its regular expression", () => {
		const find = /, since\b/i;
		const rule = {
			...text,
			why: "One spelling is easier to search for.",
			group: "spelling",
			related: ["denylist"],
			contrasts: ["okfit/blocklist"],
			examples: [{ bad: "The allow-list.", good: "The allowlist.", note: "One word." }],
			level: "warn",
			check: {
				kind: "word",
				word: "allowlist",
				part: "noun",
				meaning: "The only values that are accepted.",
				replaces: { "allow-list": "report", whitelist: "advise" },
				except: ["allow-list-loader"],
				exact_case: true,
				patterns: [{ find, say: "write it as one word" }],
			},
		};
		const decoded = accept(rule);
		assert.deepStrictEqual<unknown>(decoded, rule);
		assert.strictEqual(decoded.check?.kind === "word" ? decoded.check.patterns?.[0]?.find : undefined, find);
	});

	it("accepts a word that is empty, for a spelling to omit", () => {
		assert.strictEqual(dataOf({ check: { ...word, word: "" } }).check?.kind, "word");
		refused({ check: { ...word, word: " " } }, /blank/);
	});

	it("refuses a blank title, guidance, `say` or half of an example", () => {
		for (const rule of [
			{ title: "" },
			{ title: " " },
			{ guidance: "" },
			{ examples: [{ bad: "", good: "x" }] },
			{ examples: [{ bad: "x", good: " " }] },
			{ check: { kind: "pattern", patterns: [{ find: /x/, say: " " }] } },
		]) {
			refused(rule, /is blank/);
		}
		assert.match(why(StyleGroup, { title: " " }), /the title is blank/);
	});

	it("refuses a word or a spelling that starts or ends with white space", () => {
		for (const text of [" allowlist", "allowlist "]) {
			refused({ check: { ...word, word: text } }, /the word ".*" starts or ends with white space/);
			refused(
				{ check: { ...word, replaces: { [text]: "report" } } },
				/the spelling ".*" starts or ends with white space/,
			);
		}
	});

	it("shows the white space of a word or a spelling it refuses", () => {
		const nbsp = String.fromCodePoint(0xa0);
		for (const [given, shown] of [
			[" log in", '" log in"'],
			["log in  ", '"log in  "'],
			[`log in${nbsp}`, '"log in<U+00A0>"'],
		] as const) {
			for (const check of [
				{ ...word, word: given },
				{ ...word, replaces: { [given]: "report" } },
			]) {
				assert.include(why(StyleRule, { ...text, check }), `${shown} starts or ends with white space`);
			}
		}
	});

	it("refuses a key it does not know, a level that is no level and a kind that is no kind", () => {
		refused({ severity: "warn" }, /severity/);
		refused({ level: "error" }, /level/);
		refused({ check: { kind: "tone" } }, /check/);
		refused({ check: { ...word, max_words: 3 } }, /max_words/);
	});

	it("refuses a limit under 1 or that is no whole number", () => {
		refused({ check: { kind: "sentence-length", max_words: 0 } }, /max_words/);
		refused({ check: { kind: "sentence-length", max_words: 2.5 } }, /max_words/);
		refused({ check: { kind: "paragraph-length", max_sentences: 0 } }, /max_sentences/);
	});

	it("refuses a spelling with no letter or digit, or with a hidden character", () => {
		refused({ check: { ...word, replaces: { "->": "report" } } }, /the spelling "->" holds no letter or digit/);
		refused({ check: { ...word, except: ["--"] } }, /the phrase "--" holds no letter or digit/);
		refused({ check: { ...word, replaces: { [`a${String.fromCodePoint(0x200b)}b`]: "report" } } }, /<U\+200B>/);
	});

	it("refuses a text that a finding would cut, and says the limit", () => {
		const long = "x".repeat(201);
		const at = "x".repeat(200);
		const pattern = (say: string) => ({ check: { kind: "pattern", patterns: [{ find: /y/, say }] } });
		const reason = /is longer than 200 characters, and a finding would cut it/;
		refused(pattern(long), reason);
		refused({ check: { ...word, word: long } }, reason);
		refused({ check: { ...word, replaces: { [long]: "report" } } }, reason);
		refused({ check: { ...word, patterns: [{ find: /y/, say: long }] } }, reason);
		assert.isDefined(accept(pattern(at)).check);
		assert.isDefined(accept({ check: { ...word, word: at, replaces: { [`${at.slice(1)}y`]: "report" } } }).check);
		// No finding shows advice.
		assert.isDefined(accept({ check: { ...word, replaces: { [long]: "advise" } } }).check);
		// A finding writes a hidden character as a marker, which is longer.
		refused(pattern(`${"x".repeat(199)}${String.fromCodePoint(0x200d)}`), reason);
	});

	it("refuses a hidden character in each text", () => {
		const hidden = `x${String.fromCodePoint(0x202e)}y`;
		for (const rule of [
			{ title: hidden },
			{ guidance: hidden },
			{ why: hidden },
			{ group: hidden },
			{ related: [hidden] },
			{ contrasts: [hidden] },
			{ examples: [{ bad: hidden, good: "x" }] },
			{ examples: [{ bad: "x", good: hidden }] },
			{ examples: [{ bad: "x", good: "x", note: hidden }] },
			{ check: { ...word, word: hidden } },
			{ check: { ...word, part: hidden } },
			{ check: { ...word, meaning: hidden } },
			{ check: { ...word, except: [hidden] } },
			{ check: { kind: "pattern", patterns: [{ find: /x/, say: hidden }] } },
		]) {
			refused(rule, /invisible character/);
		}
	});

	it("refuses a pattern that matches an empty text, one that is not valid with the flag `u`, and none at all", () => {
		const pattern = (find: unknown) => ({ check: { kind: "pattern", patterns: [{ find, say: "x" }] } });
		refused(pattern(/a*/), /matches an empty text/);
		// Built from a text: the linter would take the escape out of a literal.
		const escaped = "foo\\-bar";
		refused(pattern(new RegExp(escaped)), /with the flag `u`/);
		refused(pattern("since"), /regular expression/);
		refused({ check: { kind: "pattern", patterns: [] } }, /patterns/);
		// A sticky or global pattern keeps a place between two uses: the test must not depend on it.
		const find = /a|^$/g;
		find.lastIndex = 5;
		refused(pattern(find), /matches an empty text/);
	});

	it("knows a regular expression of another realm by its tag", () => {
		const find = Object.setPrototypeOf(/since/i, Object.create(RegExp.prototype));
		assert.isFalse(Object.getPrototypeOf(find) === RegExp.prototype);
		assert.strictEqual(accept({ check: { kind: "pattern", patterns: [{ find, say: "x" }] } }).check?.kind, "pattern");
		refused({ check: { kind: "pattern", patterns: [{ find: { exec: () => null }, say: "x" }] } }, /find/);
		// Only the tag, and nothing to search with.
		for (const fields of [{}, { source: "x" }, { source: "x", flags: 3 }]) {
			refused(
				{ check: { kind: "pattern", patterns: [{ find: { [Symbol.toStringTag]: "RegExp", ...fields }, say: "x" }] } },
				/regular expression[\s\S]*find/,
			);
		}
	});
});

describe("StyleRuleData", () => {
	it("gives a rule its level: `info` for the two lengths and `warn` for the rest", () => {
		assert.strictEqual(dataOf({ check: { kind: "sentence-length", max_words: 40 } }).level, "info");
		assert.strictEqual(dataOf({ check: { kind: "paragraph-length", max_sentences: 8 } }).level, "info");
		assert.strictEqual(dataOf({ check: word }).level, "warn");
		assert.strictEqual(dataOf({ check: { kind: "pattern", patterns: [{ find: /x/, say: "y" }] } }).level, "warn");
		assert.strictEqual(dataOf({}).level, "warn");
		assert.strictEqual(dataOf({ level: "warn", check: { kind: "sentence-length", max_words: 40 } }).level, "warn");
		assert.strictEqual(dataOf({ level: "info", check: word }).level, "info");
	});

	it("keeps a pattern as its source and its flags: `g` and `y` go, and `u` comes unless `v` is there", () => {
		const flagsOf = (find: unknown) => {
			const { check } = dataOf({ check: { kind: "pattern", patterns: [{ find, say: "y" }] } });
			return check?.kind === "pattern" ? check.patterns[0]?.find : undefined;
		};
		assert.deepStrictEqual(flagsOf(/, since\b/i), { source: ", since\\b", flags: "iu" });
		assert.deepStrictEqual(flagsOf(/x/gimsy), { source: "x", flags: "imsu" });
		assert.deepStrictEqual(flagsOf(/x/v), { source: "x", flags: "v" });
		// The data itself reads back as it is, so what a hand-made graph copies stays valid.
		assert.deepStrictEqual(flagsOf({ source: "x", flags: "gi" }), { source: "x", flags: "iu" });
		assert.match(
			why(StyleRuleData, {
				...text,
				check: { kind: "pattern", patterns: [{ find: { source: "(", flags: "" }, say: "y" }] },
			}),
			/not valid/,
		);
	});
});

describe("StyleGroup and StyleDefinition", () => {
	it("accepts what they document", () => {
		const group = { title: "Spelling", description: "One spelling for each word." };
		assert.deepStrictEqual(Schema.decodeUnknownSync(StyleGroup, strict)(group), group);
		const style = {
			description: "How this project writes.",
			extends: "okfit/plain",
			rules: { allowlist: true, "okfit/simply": false, "okfit/sentence-length": { check: { max_words: 30 } } },
		};
		assert.deepStrictEqual<unknown>(Schema.decodeUnknownSync(StyleDefinition, strict)(style), style);
	});

	it("lets a change take every pattern away", () => {
		const style = { rules: { simply: { check: { patterns: [] } } } };
		assert.deepStrictEqual<unknown>(Schema.decodeUnknownSync(StyleDefinition, strict)(style), style);
	});

	it("refuses an unknown key, a hidden character, and a change of the kind of a check", () => {
		assert.match(why(StyleGroup, { title: "x", rules: [] }), /rules/);
		assert.match(why(StyleGroup, { title: `x${String.fromCodePoint(0x200b)}` }), /invisible character/);
		assert.match(why(StyleDefinition, { rules: { simply: { severity: "warn" } } }), /severity/);
		assert.match(why(StyleDefinition, { rules: { simply: { check: { kind: "word" } } } }), /kind/);
		assert.match(why(StyleDefinition, { rules: { simply: { check: { max_words: 0 } } } }), /max_words/);
		assert.match(why(StyleDefinition, { rules: { simply: "off" } }), /simply/);
	});
});
