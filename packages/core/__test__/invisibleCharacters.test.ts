import { assert, describe, it } from "@effect/vitest";
import { rules } from "@effected/markdown-lint/rules/all";
import { Effect, Result } from "effect";
import { Bundle } from "../src/Bundle.js";
import { CoreChecks } from "../src/CoreChecks.js";
import type { MarkdownCode } from "../src/CoreCode.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { CHECK_NOW } from "./utils/checkRun.js";

const CODE: MarkdownCode = "markdown/no-invisible-characters";
const at = (...points: ReadonlyArray<number>) => String.fromCodePoint(...points);

/** The rule's findings in `text`: what each covers, with its position and message. */
const found = (text: string) =>
	Effect.gen(function* () {
		const document = Result.getOrUndefined(Bundle.parseDocument(text));
		assert.isDefined(document, "the text parses");
		const diagnostics = yield* CoreChecks.markdown.run({
			root: "/b",
			file: "a.md",
			values: { markdown: { text, document }, settings: new Map() },
			off: new Set(CoreChecks.markdown.codes.filter((code) => code !== CODE)),
			now: CHECK_NOW,
		});
		return diagnostics.map(({ code, message, range }) => {
			assert.strictEqual(code, CODE);
			assert.isDefined(range);
			return [text.slice(range.offset, range.offset + range.length), range.line, range.character, message] as const;
		});
	});

describe("markdown/no-invisible-characters", () => {
	it("is okfit's own rule: the last code of the family, with a name no markdownlint rule has", () => {
		assert.strictEqual(CoreChecks.markdown.codes.at(-1), CODE);
		for (const { names } of rules) assert.notInclude(names, "no-invisible-characters");
	});

	it("is a warning where nothing sets it, and the family's `default` and its own key set it", () => {
		const level = (markdown?: Record<string, "off" | "warn" | "error">) =>
			OkfitConfig.severityFor(
				markdown === undefined ? OkfitConfig.DEFAULTS : { ...OkfitConfig.DEFAULTS, lint: { markdown } },
				CODE,
			);
		assert.strictEqual(level(), "warning");
		assert.strictEqual(level({ no_bare_urls: "error" }), "warning");
		assert.strictEqual(level({ default: "off" }), "off");
		assert.strictEqual(level({ default: "off", no_invisible_characters: "error" }), "error");
		assert.strictEqual(OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "markdown/no-bare-urls"), "off");
	});

	it.effect("finds each kind, names it by number and never prints it", () =>
		Effect.gen(function* () {
			for (const [point, name] of [
				[0x200b, "U+200B"],
				[0x00ad, "U+00AD"],
				[0x2060, "U+2060"],
				[0xfeff, "U+FEFF"],
				[0x3164, "U+3164"],
				[0x2028, "U+2028"],
				[0x001b, "U+001B"],
				[0xe0041, "U+E0041"],
				[0x200d, "U+200D"],
			] as const) {
				const [finding, ...rest] = yield* found(`# A\n\nab${at(point)}cd\n`);
				assert.deepStrictEqual(finding, [at(point), 2, 2, `Invisible character ${name}`]);
				assert.lengthOf(rest, 0);
			}
		}),
	);

	it.effect("says when a character changes the order text is shown in", () =>
		Effect.gen(function* () {
			const [finding] = yield* found(`# A\n\nab${at(0x202e)}cd\n`);
			assert.strictEqual(finding?.[3], "Invisible character U+202E, which changes the order the text is shown in");
		}),
	);

	it.effect("gives a run of them one finding", () =>
		Effect.gen(function* () {
			const run = at(0x200b, 0x200b, 0xe0041, 0x2060, 0xfeff);
			assert.deepStrictEqual(yield* found(`# A\n\nab${run}cd${at(0x200b)}\n`), [
				[run, 2, 2, "5 invisible characters: U+200B, U+E0041, U+2060, …"],
				[at(0x200b), 2, 2 + run.length + 2, "Invisible character U+200B"],
			]);
		}),
	);

	it.effect("reads the frontmatter, code and comments too", () =>
		Effect.gen(function* () {
			const z = at(0x200b);
			const text = `---\ntype: Idea\ntitle: a${z}b\n---\n\n\`x${z}y\`\n\n\`\`\`sh\nrm${z}\n\`\`\`\n\n<!-- a${z} -->\n`;
			assert.deepStrictEqual(
				(yield* found(text)).map(([, line]) => line),
				[2, 5, 8, 11],
			);
		}),
	);

	it.effect("leaves layout, a leading byte order mark and what real writing needs", () =>
		Effect.gen(function* () {
			for (const text of [
				"\uFEFF# A\n\nText.\n",
				"# A\r\n\r\n\tcode\r\n",
				"# A\r\rText.\r",
				`a${at(0xa0)}b${at(0x202f)}c\n`,
				`${at(0x0645, 0x06cc, 0x200c, 0x062e, 0x0648)}\n`,
				`${at(0x0915, 0x094d, 0x200d, 0x0937)}\n`,
				`${at(0x0d28, 0x0d4d, 0x200d)}\n`,
				`${at(0x05d0, 0x200f)}!\n`,
				`${at(0x1f469, 0x200d, 0x1f4bb)} ${at(0x2764, 0xfe0f)} 1${at(0xfe0f, 0x20e3)}\n`,
				`${at(0x845b, 0xe0100)}\n`,
				`${at(0xe0a0)} branch\n`,
				...["gbeng", "gbsct", "gbwls"].map(
					(name) => `${at(0x1f3f4, ...[...name].map((c) => 0xe0000 + c.charCodeAt(0)), 0xe007f)} flag\n`,
				),
			])
				assert.deepStrictEqual(yield* found(text), [], JSON.stringify(text));
		}),
	);

	it.effect("a flag hides nothing: any other text in tag characters after one is found", () =>
		Effect.gen(function* () {
			const tags = (text: string) => at(...[...text].map((c) => 0xe0000 + c.charCodeAt(0)));
			for (const hidden of [tags("gbxyz") + at(0xe007f), tags("gbeng"), tags("run this")]) {
				const text = `${at(0x1f3f4)}${hidden}\n`;
				assert.deepStrictEqual(
					(yield* found(text)).map(([covered]) => covered),
					[hidden],
				);
			}
			const england = tags("gbeng") + at(0xe007f);
			const [after] = yield* found(`${at(0x1f3f4)}${england}${tags("more")}\n`);
			assert.strictEqual(after?.[0], tags("more"));
		}),
	);

	it.effect("a run is judged as a whole: joiners, marks and selectors hide nothing in one", () =>
		Effect.gen(function* () {
			const run = (...points: ReadonlyArray<number>) => at(...points);
			const joiners = run(...Array.from({ length: 500 }, () => [0x200d, 0x200c]).flat());
			for (const [before, hidden] of [
				["caf\u00E9", joiners],
				["a", joiners],
				["a\u00A0", joiners],
				["a", run(0x200b, 0x200d, 0x200b)],
				["a", run(0x200b, 0x200d, 0x200d)],
				["a", run(0x200e, 0x200f, 0x200e)],
				["x", run(...Array.from({ length: 50 }, (_, index) => 0xe0100 + index))],
			] as const) {
				const findings = yield* found(`${before}${hidden}b\n`);
				assert.deepStrictEqual(
					findings.map(([covered]) => covered),
					[hidden],
				);
				assert.match(findings[0]?.[3] ?? "", new RegExp(`^${[...hidden].length} invisible characters: `, "u"));
			}
		}),
	);

	it.effect("leaves a joiner beside a letter that is not ASCII, whatever is on its other side", () =>
		Effect.gen(function* () {
			const ha = at(0x200c, 0x0647, 0x0627);
			for (const text of [`PDF${ha}\n`, `\`npm\`${ha}\n`, `[a](x.md)${ha}\n`, `**${at(0x0645, 0x06cc)}**${ha}\n`])
				assert.deepStrictEqual(yield* found(text), [], JSON.stringify(text));
			for (const text of [`ab${at(0x200d)}cd\n`, `${at(0x200d)}abc\n`, `a ${at(0x200c)}\n`])
				assert.lengthOf(yield* found(text), 1, JSON.stringify(text));
		}),
	);

	it.effect("is not switched off by markdownlint's comments, which know no such rule", () =>
		Effect.gen(function* () {
			assert.lengthOf(yield* found(`<!-- markdownlint-disable -->\n\na${at(0x200b)}b\n`), 1);
		}),
	);
});
