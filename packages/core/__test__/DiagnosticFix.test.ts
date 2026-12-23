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
	found?.fix === undefined ? undefined : MarkdownEdit.applyAll(text, found.fix.edits);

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
