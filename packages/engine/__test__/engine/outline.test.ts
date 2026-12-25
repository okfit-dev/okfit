import { assert, describe, it } from "@effect/vitest";
import { FactGraph } from "@effected/facts";
import type { BundleRead } from "@okfit/core";
import { Diagnostic, Facts } from "@okfit/core";
import { Effect, Equal } from "effect";
import { makeDocuments } from "../../src/engine/documents.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { ROOT } from "../utils/bundle.js";
import { probe } from "../utils/checks.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt, opened } from "../utils/engine.js";
import { macrotask, snapshotNodes } from "../utils/factGraph.js";

// The heading outline as a fact beside the parse: `Facts.Outline` holds the ranged outline and `Facts.OutlineShape` its
// offset-free shape, which is the one a reader compares for early cutoff.

const A = `${ROOT}/a.md`;
const B = `${ROOT}/b.md`;

const concept = (title: string, body: string): string => `---\ntype: Module\ntitle: ${title}\n---\n\n${body}\n`;

/** One section with a paragraph and a bullet list, and a second with nothing in it. */
const BODY = "# Deploy\n\nSome prose here.\n\n## Steps\n\n- first\n\n## End state\n";

const SEED = {
	[A]: concept("A", BODY),
	[B]: concept("B", "# Other\n\nText.\n"),
};

describe("the outline facts over a fact graph of their own", () => {
	const text = (body: string) => concept("A", body);
	const read = (files: Readonly<Record<string, string>>): BundleRead => ({
		root: "/r",
		files: Object.keys(files).sort(),
		walk: [],
		entries: Object.entries(files)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([file, content]) => ({ file, text: content })),
	});
	const setup = () => {
		const facts = FactGraph.make();
		return { facts, documents: makeDocuments(facts) };
	};

	it("a concept's outline is its headings, and a file that is no concept has none", () => {
		const { facts, documents } = setup();
		facts.commit(documents.commitRead("/r", read({ "a.md": text(BODY), "plain.md": "# No frontmatter\n" })));
		const outline = facts.getOrThrow(documents.outline("/r", "a.md"));
		assert.deepStrictEqual(
			outline?.shape.sections.map((section) => [section.depth, section.text, section.slug]),
			[[1, "Deploy", "deploy"]],
		);
		assert.deepStrictEqual(
			outline?.sections[0]?.children.map((section) => section.text),
			["Steps", "End state"],
		);
		assert.deepStrictEqual(facts.getOrThrow(documents.outlineShape("/r", "a.md")), outline?.shape);
		assert.isUndefined(facts.getOrThrow(documents.outline("/r", "plain.md")));
		assert.isUndefined(facts.getOrThrow(documents.outlineShape("/r", "plain.md")));
		facts.dispose();
	});

	it("an edit that changes only prose moves the outline and leaves its shape, and a new list moves both", () => {
		const { facts, documents } = setup();
		facts.commit(documents.commitRead("/r", read({ "a.md": text(BODY) })));
		const outline = documents.outline("/r", "a.md");
		const shape = documents.outlineShape("/r", "a.md");
		const first = facts.getOrThrow(outline);
		const shapeBefore = facts.getOrThrow(shape);
		const outlineRevision = facts.revision(outline);
		const shapeRevision = facts.revision(shape);
		// Prose only, and long enough to move every later offset.
		facts.commit(
			documents.commitFiles("/r", [
				{ file: "a.md", text: text(BODY.replace("Some prose here.", "Some prose here, and more.")) },
			]),
		);
		assert.isAbove(facts.revision(outline), outlineRevision);
		assert.notStrictEqual(facts.getOrThrow(outline), first);
		assert.notDeepEqual(facts.getOrThrow(outline)?.sections, first?.sections);
		assert.strictEqual(facts.revision(shape), shapeRevision);
		assert.isTrue(Equal.equals(facts.getOrThrow(shape), shapeBefore));
		// Control: a numbered list in a section changes what the section holds, so the shape moves.
		facts.commit(
			documents.commitFiles("/r", [{ file: "a.md", text: text(BODY.replace("- first", "- first\n\n1. one\n2. two")) }]),
		);
		assert.isAbove(facts.revision(shape), shapeRevision);
		assert.isTrue(facts.getOrThrow(shape)?.sections[0]?.children[0]?.content.orderedList);
		facts.dispose();
	});

	it("a retained shape is the first one's, and the outline is never a stale one", () => {
		const { facts, documents } = setup();
		facts.commit(documents.commitRead("/r", read({ "a.md": text(BODY) })));
		const shape = facts.getOrThrow(documents.outlineShape("/r", "a.md"));
		const edited = text(BODY.replace("Some prose here.", "Some prose here, a good deal longer than it was."));
		facts.commit(documents.commitFiles("/r", [{ file: "a.md", text: edited }]));
		// Early cutoff keeps the shape value it had; the outline is recomputed against the new text, so an edit built
		// from it reads that text and no other.
		assert.strictEqual(facts.getOrThrow(documents.outlineShape("/r", "a.md")), shape);
		const outline = facts.getOrThrow(documents.outline("/r", "a.md"));
		const range = outline?.sections[0]?.children[1]?.range;
		assert.deepStrictEqual(range === undefined ? undefined : range.offset + range.length, edited.length);
		facts.dispose();
	});

	it("release drops the outline members of a file with the file, and of the root with the root", async () => {
		const { facts, documents } = setup();
		facts.commit(documents.commitRead("/r", read({ "a.md": text(BODY), "b.md": text(BODY) })));
		facts.getOrThrow(documents.outline("/r", "a.md"));
		facts.getOrThrow(documents.outlineShape("/r", "a.md"));
		facts.getOrThrow(documents.outlineShape("/r", "b.md"));
		const labels = () => snapshotNodes(facts.snapshot()).map(FactGraph.label);
		assert.isTrue(labels().some((label) => label.startsWith("outline[") && label.includes("a.md")));
		assert.isTrue(labels().some((label) => label.startsWith("outlineShape[") && label.includes("b.md")));
		facts.commit(documents.commitRead("/r", read({ "a.md": text(BODY) })));
		documents.release("/r", new Set(["a.md"]));
		await macrotask();
		assert.isFalse(labels().some((label) => label.includes("b.md")));
		assert.isTrue(labels().some((label) => label.startsWith("outline[") && label.includes("a.md")));
		documents.release("/r");
		await macrotask();
		assert.deepStrictEqual(labels(), []);
		facts.dispose();
	});

	it("a refused read has no outline, and the next good read gives one", () => {
		const { facts, documents } = setup();
		const refused = Diagnostic.make({ file: "a.md", code: "read-changed", severity: "warning", message: "again" });
		facts.commit(
			documents.commitRead("/r", { root: "/r", files: ["a.md"], walk: [], entries: [{ file: "a.md", refused }] }),
		);
		assert.isUndefined(facts.getOrThrow(documents.outlineShape("/r", "a.md")));
		facts.commit(documents.commitFiles("/r", [{ file: "a.md", text: text(BODY) }]));
		assert.strictEqual(facts.getOrThrow(documents.outline("/r", "a.md"))?.sections[0]?.text, "Deploy");
		facts.dispose();
	});
});

describe("a check that reads the outline, as the engine runs it", () => {
	/** A document-scope check over `reads`, and the engine it runs in, validated once on the `full` tier. */
	const started = Effect.gen(function* () {
		const shape = probe({
			id: "reads-shape",
			code: "footnote-undefined",
			scope: "document",
			reads: { shape: Facts.OutlineShape },
		});
		const ranged = probe({
			id: "reads-outline",
			code: "footnote-source-unknown",
			scope: "document",
			reads: { outline: Facts.Outline },
		});
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [shape.check, ranged.check] });
		yield* committing(engine, [givenBundle(inputsAt())]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return { engine, shape, ranged };
	});

	/** The runs a check made since `from`, as the sorted files. */
	const since = (runs: ReadonlyArray<string>, from: number) => runs.slice(from).toSorted();

	const edit = (engine: EngineShape, text: string) =>
		engine.dispatch(eventOf([opened(A, text)], { validate: [ROOT], tier: "edit" }));

	it.effect("the first event runs each reader once for every document", () =>
		Effect.gen(function* () {
			const { shape, ranged } = yield* started;
			assert.deepStrictEqual(shape.runs.toSorted(), ["a.md", "b.md"]);
			assert.deepStrictEqual(ranged.runs.toSorted(), ["a.md", "b.md"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit to a paragraph reruns the reader of the outline and not the reader of its shape", () =>
		Effect.gen(function* () {
			const { engine, shape, ranged } = yield* started;
			const [shapeFrom, rangedFrom] = [shape.runs.length, ranged.runs.length];
			const outcome = yield* edit(engine, concept("A", BODY.replace("Some prose here.", "Some prose here, and more.")));
			// The outline was computed again for the edited document and for no other.
			assert.isTrue(outcome.recomputed.some((fact) => fact.name === "outline" && fact.key?.endsWith("a.md")));
			assert.isFalse(outcome.recomputed.some((fact) => fact.name === "outline" && fact.key?.endsWith("b.md")));
			assert.deepStrictEqual(since(ranged.runs, rangedFrom), ["a.md"]);
			// Control: the check that reads the shape was not run, though the shape was asked.
			assert.isTrue(outcome.recomputed.some((fact) => fact.name === "outlineShape" && fact.key?.endsWith("a.md")));
			assert.deepStrictEqual(since(shape.runs, shapeFrom), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit that only moves offsets does not rerun the reader of the shape", () =>
		Effect.gen(function* () {
			const { engine, shape } = yield* started;
			const from = shape.runs.length;
			yield* edit(
				engine,
				concept(
					"A",
					BODY.replace("Some prose here.", "Some prose here.\n\nAnother paragraph that moves every heading after it."),
				),
			);
			assert.deepStrictEqual(since(shape.runs, from), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("adding a numbered list to a section reruns the reader of the shape", () =>
		Effect.gen(function* () {
			const { engine, shape } = yield* started;
			const from = shape.runs.length;
			yield* edit(engine, concept("A", BODY.replace("- first", "- first\n\n1. one\n2. two")));
			assert.deepStrictEqual(since(shape.runs, from), ["a.md"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a second link in a paragraph reruns the reader of the outline only: counts are not in the shape", () =>
		Effect.gen(function* () {
			const linked = concept("A", BODY.replace("Some prose here.", "Some [prose](b.md) here."));
			const { engine, shape, ranged } = yield* started;
			yield* edit(engine, linked);
			const [shapeFrom, rangedFrom] = [shape.runs.length, ranged.runs.length];
			// The paragraph already held a link, so a second one changes a count and no flag.
			yield* edit(
				engine,
				concept("A", BODY.replace("Some prose here.", "Some [prose](b.md) and [more](b.md#x) here.")),
			);
			assert.deepStrictEqual(since(shape.runs, shapeFrom), []);
			assert.deepStrictEqual(since(ranged.runs, rangedFrom), ["a.md"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
