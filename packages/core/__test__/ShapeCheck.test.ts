import { assert, describe, it } from "@effect/vitest";
import { MarkdownOutline } from "@effected/markdown";
import { Effect, Option } from "effect";
import { Bundle } from "../src/Bundle.js";
import { CoreChecks } from "../src/CoreChecks.js";
import type { Diagnostic } from "../src/Diagnostic.js";
import type { ShapeTable } from "../src/Shape.js";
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

	it.effect("the planned words check never runs and reports nothing", () =>
		Effect.gen(function* () {
			assert.strictEqual(CoreChecks.shapeWords.status, "planned");
			assert.deepStrictEqual(yield* CoreChecks.shapeWords.run({ root: "/r", file: "a.md", values: {} } as never), []);
		}),
	);
});
