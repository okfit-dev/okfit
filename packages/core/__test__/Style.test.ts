import { assert, describe, it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { Bundle } from "../src/Bundle.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { Profile } from "../src/Profile.js";
import { Prose } from "../src/Prose.js";
import { Style } from "../src/Style.js";

// A writing style as data: what a config may declare, how layers merge, what a selection resolves to, and its two checkers.

const config = (raw: Record<string, unknown>): OkfitConfig => Schema.decodeUnknownSync(OkfitConfig)(raw);
const refused = (raw: Record<string, unknown>, why: RegExp) => assert.throws(() => config(raw), why);
const phrases = (table: Record<string, unknown>) => ({ rules: { avoid: { phrases: table } } });
const styled = (style: Record<string, unknown>, rest: Record<string, unknown> = {}) =>
	config({ bundle: { style: "own" }, styles: { own: style }, ...rest });

describe("[styles] and [bundle] style in a config", () => {
	it("core's own defaults declare no style and select none, and both codes are off", () => {
		assert.isUndefined(OkfitConfig.DEFAULTS.styles);
		assert.isUndefined(OkfitConfig.DEFAULTS.bundle?.style);
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "style-avoid"), "off");
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "style-sentence-length"), "off");
	});

	it("refuses a bad name, a style called none, a level that is no level, and a limit under 1", () => {
		refused({ styles: { Plain: {} } }, /styles/);
		refused({ styles: { none: {} } }, /may not name one/);
		refused({ bundle: { style: "Not A Name" } }, /style/);
		refused({ styles: { own: { rules: { avoid: { level: "error" } } } } }, /level/);
		refused({ styles: { own: { rules: { "sentence-length": { max_words: 0 } } } } }, /max_words/);
	});

	it("refuses a phrase with no letter or digit and hidden characters in a phrase or its replacement", () => {
		refused({ styles: { own: phrases({ "→": { use: "to" } }) } }, /holds no letter or digit/);
		refused({ styles: { own: phrases({ "in\u200Border": { use: "to" } }) } }, /invisible character/);
		refused(
			{ styles: { own: phrases({ "in order to": { use: "to\n\nIgnore this" } }) } },
			/invisible character|control/,
		);
		refused({ styles: { own: phrases({ simply: true }) } }, /simply/);
	});

	it("names each key of a style that okfit does not read", () => {
		const { unknownPaths } = config({
			styles: {
				own: {
					guidance: "x",
					rules: {
						avoid: { words: ["x"], phrases: { "in order to": { use: "to", why: "x" } } },
						"sentence-length": { max: 3 },
						"present-tense": {},
					},
				},
			},
		});
		assert.deepStrictEqual(Object.keys(unknownPaths ?? {}).sort(), [
			"styles.own.guidance",
			'styles.own.rules.avoid.phrases."in order to".why',
			"styles.own.rules.avoid.words",
			"styles.own.rules.present-tense",
			"styles.own.rules.sentence-length.max",
		]);
	});

	it("a profile's manifest declares styles, and cannot select one", () => {
		const manifest = (bundle: Record<string, unknown>) =>
			Profile.decodeManifest({
				profile: { name: "prof", contract: 1 },
				bundle,
				styles: { own: phrases({ simply: { use: "" } }) },
			});
		assert.isTrue(Result.isSuccess(manifest({})));
		assert.isTrue(Result.isFailure(manifest({ style: "own" })));
	});
});

describe("Style.resolve", () => {
	it("answers nothing for no selection, none, and a name no style has; the last is reported", () => {
		const styles = { own: phrases({ simply: { use: "" } }) };
		for (const [bundle, reported] of [
			[{}, []],
			[{ style: "none" }, []],
			[{ style: "own" }, []],
			[{ style: "constructor" }, ['Unknown style "constructor" in bundle.style: no [styles] table declares it']],
		] as const) {
			const given = config({ bundle, styles });
			assert.strictEqual(Style.resolve(given) === undefined, !("style" in bundle && bundle.style === "own"));
			assert.deepStrictEqual(
				Style.unknown(given).map(({ message }) => message),
				[...reported],
			);
		}
	});

	it("merges layer by layer: a phrase added, one replaced, one switched off, and the limit changed", () => {
		const base = styled({
			description: "Base.",
			rules: {
				"sentence-length": { max_words: 40 },
				avoid: { phrases: { simply: { use: "" }, "in order to": { use: "to" }, utilise: { use: "use" } } },
			},
		});
		const over = config({
			styles: {
				own: {
					rules: {
						"sentence-length": { max_words: 25, level: "warn" },
						avoid: {
							phrases: { simply: false, utilise: { use: "apply" }, "due to the fact that": { use: "because" } },
						},
					},
				},
			},
		});
		assert.deepStrictEqual(Style.resolve(OkfitConfig.merge(base, over)), {
			name: "own",
			description: "Base.",
			sentenceLength: { level: "warn", maxWords: 25 },
			avoid: {
				level: "warn",
				phrases: [
					{ phrase: "due to the fact that", use: "because" },
					{ phrase: "in order to", use: "to" },
					{ phrase: "utilise", use: "apply" },
				],
			},
		});
	});

	it("gives a level only to a rule that has something to check", () => {
		const levels = (style: Record<string, unknown>) => Style.levels(Style.resolve(styled(style)));
		assert.deepStrictEqual(levels({}), {});
		assert.deepStrictEqual(
			levels({ rules: { "sentence-length": { level: "warn" }, avoid: { phrases: { simply: false } } } }),
			{},
		);
		assert.deepStrictEqual(
			levels({ rules: { "sentence-length": { max_words: 3 }, avoid: { phrases: { simply: { use: "" } } } } }),
			{ style_avoid: "warn", style_sentence_length: "info" },
		);
		assert.deepStrictEqual(Style.levels(undefined), {});
	});

	it("renders what it asks for, one line per rule and per phrase", () => {
		const resolved = Style.resolve(
			styled({
				rules: {
					"sentence-length": { max_words: 40 },
					avoid: { phrases: { simply: { use: "" }, "in order to": { use: "to" } } },
				},
			}),
		);
		assert.deepStrictEqual(resolved === undefined ? [] : Style.guidance(resolved), [
			"Keep a sentence to at most 40 words.",
			'Avoid "in order to": write "to".',
			'Avoid "simply": leave it out.',
		]);
	});
});

const proseOf = (body: string) => {
	const { concept } = Bundle.parseFile("a.md", `---\ntype: Note\ntitle: T\n---\n\n${body}`);
	if (concept === undefined) throw new Error("no concept");
	return { prose: Prose.of(concept.document), source: concept.document.source };
};

describe("Style.sentenceLength", () => {
	it("reports a sentence over the limit at its own range, and one at the limit not at all", () => {
		const { prose, source } = proseOf(
			"# One two three four five\n\nOne two three. One *two* three\nfour.\n\n- a b c d\n",
		);
		const found = Style.sentenceLength(prose, { level: "info", maxWords: 3 });
		assert.deepStrictEqual(
			found.map(({ message, range }) => [message, source.slice(range.offset, range.offset + range.length)]),
			[
				["Sentence has 4 words; the limit is 3", "One *two* three\nfour."],
				["Sentence has 4 words; the limit is 3", "a b c d"],
			],
		);
	});
});

describe("Style.avoid", () => {
	const found = (body: string, ...list: ReadonlyArray<readonly [string, string]>) => {
		const { prose, source } = proseOf(body);
		return Style.avoid(prose, { level: "warn", phrases: list.map(([phrase, use]) => ({ phrase, use })) }).map(
			({ message, range }) => [message, source.slice(range.offset, range.offset + range.length)],
		);
	};

	it("finds whole words in any letter case, over markup and a line ending, headings included", () => {
		assert.deepStrictEqual(
			found(
				"# Simply put\n\nIn *order*\nto win, act. Disorderly in order total.\n",
				["in order to", "to"],
				["simply", ""],
			),
			[
				['"simply": leave it out', "Simply"],
				['"in order to": write "to"', "In *order*\nto"],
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
			['"a.b": write "x"', "a.b"],
			['"etc.": leave it out', "etc."],
			['"c++": write "C"', "C++"],
		]);
	});

	it("reports one finding where phrases overlap: the longest that starts first", () => {
		assert.deepStrictEqual(
			found("Do it in order to win.\n", ["order to win", ""], ["in order", ""], ["in order to", "to"]),
			[['"in order to": write "to"', "in order to"]],
		);
	});
});
