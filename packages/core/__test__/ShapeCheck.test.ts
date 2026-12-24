import { assert, describe, it, vi } from "@effect/vitest";
import { MarkdownOutline, MarkdownProse } from "@effected/markdown";
import { Effect, Option } from "effect";
import { Bundle } from "../src/Bundle.js";
import { CoreChecks } from "../src/CoreChecks.js";
import type { Diagnostic } from "../src/Diagnostic.js";
import { Prose } from "../src/Prose.js";
import type { ShapeSection, ShapeTable } from "../src/Shape.js";
import { Shape } from "../src/Shape.js";
import { RUNBOOK, outlineOf } from "./utils/shapeFixtures.js";

// The `shape` check run directly over a parsed document: what it emits before the engine places a range-less finding.

const doc = (type: string, body: string): string => `---\ntype: ${type}\ntitle: T\n---\n\n${body}`;

/** The check's diagnostics for `text` under the shape `table` of its type. */
const run = (text: string, table: ShapeTable | false, type = "Runbook") =>
	Effect.gen(function* () {
		const document = Bundle.parseFile("a.md", text);
		const concept = document.concept;
		assert.isDefined(concept);
		const shape = Option.getOrUndefined(Shape.resolve(type, table));
		const found = yield* CoreChecks.shape.run({
			root: "/r",
			file: "a.md",
			values: {
				outline: concept === undefined ? undefined : MarkdownOutline.of(concept.document),
				document,
				shapes: new Map(shape === undefined ? [] : [[type, shape]]),
			},
		} as never) as Effect.Effect<ReadonlyArray<Diagnostic>>;
		return found;
	});

describe("CoreChecks.shape", () => {
	it.effect(
		"a finding about a heading has its range, and one about the title of a document with none has no range",
		() =>
			Effect.gen(function* () {
				const titled = doc("Runbook", "# Title\n\n## Trigger\n\nx\n\n## End state\n\ny\n");
				const [missing] = yield* run(titled, RUNBOOK);
				assert.strictEqual(missing?.code, "shape-section-missing");
				assert.strictEqual(missing?.message, 'Type "Runbook" requires a section "Steps"');
				assert.strictEqual(missing?.range?.offset, titled.indexOf("# Title"));
				assert.strictEqual(missing?.range?.line, 5);
				const untitled = yield* run(doc("Runbook", "## Trigger\n\nx\n\n## End state\n\ny\n"), RUNBOOK);
				assert.deepStrictEqual(
					untitled.map((entry) => [entry.code, entry.range]),
					[["shape-section-missing", undefined]],
				);
			}),
	);

	it.effect("Shape.message is the text the check reports, finding by finding", () =>
		Effect.gen(function* () {
			const text = doc("Runbook", "# Title\n\n## Trigger\n\n### Steps\n\n1. x\n");
			const shape = Option.getOrThrow(Shape.resolve("Runbook", RUNBOOK));
			const messages = Shape.compare(shape, outlineOf(text)).map((finding) => Shape.message(shape, finding));
			assert.deepStrictEqual(messages, [
				'Type "Runbook" requires a section "Steps" (found at depth 3)',
				'Type "Runbook" requires a section "Observable end state"',
			]);
			assert.deepStrictEqual(
				(yield* run(text, RUNBOOK)).map((entry) => entry.message),
				messages,
			);
		}),
	);

	it.effect("a type with no shape, a shape set to false and a file that is no concept yield nothing", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* run(doc("Runbook", "# Title\n"), false), []);
			const document = Bundle.parseFile("a.md", "# Not a concept\n");
			assert.isUndefined(document.concept);
			const found = yield* CoreChecks.shape.run({
				root: "/r",
				file: "a.md",
				values: { document, outline: undefined, shapes: new Map() },
			} as never);
			assert.deepStrictEqual(found, []);
		}),
	);
});

describe("CoreChecks.shapeWords", () => {
	const words = (body: string, section: ShapeSection, type = "Runbook") => {
		const text = doc(type, body);
		const document = Bundle.parseFile("a.md", text);
		const concept = document.concept;
		if (concept === undefined) throw new Error("no concept");
		const shape = Option.getOrThrow(
			Shape.resolve("Runbook", { sections: { steps: { heading: "Steps", ...section } } }),
		);
		const found = Effect.runSync(
			CoreChecks.shapeWords.run({
				root: "/r",
				file: "a.md",
				values: {
					document,
					outline: MarkdownOutline.of(concept.document),
					shapes: new Map([["Runbook", shape]]),
					prose: Prose.of(concept.document),
				},
			} as never) as Effect.Effect<ReadonlyArray<Diagnostic>>,
		);
		return found.map(({ code, message, range }) => [
			code,
			message,
			range === undefined ? undefined : text.slice(range.offset, range.offset + range.length),
		]);
	};
	const short = (count: string, least: number) => [
		["shape-section-words", `Section "Steps" holds ${count}; its shape asks for at least ${least}`, "## Steps"],
	];

	it("reports a section with fewer words than its minimum, at its heading, and one with enough not at all", () => {
		const body =
			"# T\n\nA lead of many words here.\n\n## Steps\n\n1. Run `a b c` now.\n\n## Other\n\nMore words that do not count.\n";
		assert.deepStrictEqual(words(body, { min_words: 4 }), short("3 words", 4));
		assert.deepStrictEqual(words(body, { min_words: 3 }), []);
	});

	it("counts the subsections, and no heading, table, code block, quote or image", () => {
		const extras =
			"| a | b |\n| - | - |\n| c | d |\n\n```sh\nmany words here\n```\n\n> quoted words\n\n![alt words](x.png)\n";
		const body = `# T\n\n## Steps\n\nOne.\n\n### A long subheading\n\nTwo three.\n\n${extras}`;
		assert.deepStrictEqual(words(body, { min_words: 4 }), short("3 words", 4));
		assert.deepStrictEqual(words("# T\n\n## Steps\n\nOne.\n", { min_words: 2 }), short("1 word", 2));
	});

	it("leaves an empty section, a missing one, one with no minimum and another type alone, and builds no prose for them", () => {
		const build = vi.spyOn(MarkdownProse, "of");
		try {
			assert.deepStrictEqual(words("# T\n\n## Steps\n", { min_words: 5 }), []);
			assert.deepStrictEqual(words("# T\n\n## Else\n\nOne.\n", { min_words: 5 }), []);
			assert.deepStrictEqual(words("# T\n\n## Steps\n\nOne.\n", {}), []);
			assert.deepStrictEqual(words("# T\n\n## Steps\n\nOne.\n", { min_words: 5 }, "Note"), []);
			assert.strictEqual(build.mock.calls.length, 0);
			assert.lengthOf(words("# T\n\n## Steps\n\nOne.\n", { min_words: 5 }), 1);
			assert.strictEqual(build.mock.calls.length, 1);
		} finally {
			build.mockRestore();
		}
	});
});
