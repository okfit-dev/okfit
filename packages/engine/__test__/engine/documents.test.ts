import { assert, describe, it } from "@effect/vitest";
import { FactGraph } from "@effected/facts";
import type { BundleRead } from "@okfit/core";
import { Bundle, ConceptId, Diagnostic } from "@okfit/core";
import { Effect, FileSystem, Option, Result } from "effect";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import { makeDocuments } from "../../src/engine/documents.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { ROOT, linkOutOnNthOpen, moduleConcept, recordCalls, sourceOf } from "../utils/bundle.js";
import {
	NO_GIT_CHECKS,
	committing,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
	opened,
	validatedOf,
} from "../utils/engine.js";
import { macrotask, snapshotNodes } from "../utils/factGraph.js";
import { occurrences } from "../utils/occurrences.js";

// The engine's documents as sources and facts: each file's text a keyed source, each parse a fact, the bundle a step
// validates the fact assembled from them. Driven through `dispatch` over memfs trees and read through `recomputed` and
// `snapshot`.

const make = () => makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
const A = `${ROOT}/a.md`;
const B = `${ROOT}/b.md`;
const INDEX = `${ROOT}/index.md`;
const keyOf = (file: string) => `${ROOT}\0${file}`;

const SEED = {
	[A]: moduleConcept("A", "See [B](b.md)."),
	[B]: moduleConcept("B"),
};

const COMPUTATION = "## Computation\n\n```sql\nSELECT 1\n```\n";
const rootIndex = (version: string, body = "") => `---\nokf_version: "${version}"\n---\n\n# Index\n\n${body}\n`;

/** One event on the shared root: `tier` and `changes`, validating only the root. */
const validateRoot = (engine: EngineShape, tier: "edit" | "full", changes: Parameters<typeof eventOf>[0] = []) =>
	engine.dispatch(eventOf(changes, { validate: [ROOT], tier }));

/** An engine with the shared root added and validated once, on the `full` tier. */
const started = Effect.gen(function* () {
	const engine = yield* make();
	yield* committing(engine, [givenBundle(inputsAt())]);
	yield* validateRoot(engine, "full");
	return engine;
});

const labelsOf = (engine: EngineShape) =>
	Effect.map(engine.snapshot(), (graph) => snapshotNodes(graph).map(FactGraph.label));

/** Whether the event recomputed the fact `name` of `key`. */
const recomputedOf = (outcome: EventOutcome, name: string, file: string) =>
	outcome.recomputed.some((fact) => fact.name === name && fact.key === keyOf(file));

describe("documents in the engine's graph", () => {
	it.effect("a full event commits every document and the step's bundle is Bundle.load's", () =>
		Effect.gen(function* () {
			const engine = yield* make();
			yield* committing(engine, [givenBundle(inputsAt())]);
			const outcome = yield* validateRoot(engine, "full");
			const bundle = validatedOf(outcome.bundles.get(ROOT)).bundle;
			const loaded = yield* Bundle.load({ root: ROOT });
			assert.deepStrictEqual(bundle, loaded);
			// Non-vacuity: there is something to compare, and the documents are in the graph.
			assert.strictEqual(bundle.concepts.size, 2);
			const labels = yield* labelsOf(engine);
			for (const label of [
				`walk[${ROOT}]`,
				`text[${keyOf("a.md")}]`,
				`text[${keyOf("b.md")}]`,
				`parsed[${keyOf("a.md")}]`,
				`parsed[${keyOf("b.md")}]`,
				`bundle[${ROOT}]`,
			]) {
				assert.strictEqual(occurrences(labels, label), 1, label);
			}
			// The step's bundle is the fact's own value.
			assert.strictEqual(Option.getOrThrow(yield* engine.bundle(ROOT)), bundle);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit-tier event reparses only the edited document", () =>
		Effect.gen(function* () {
			const engine = yield* started;
			const outcome = yield* validateRoot(engine, "edit", [
				{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "Edited, no links.") },
			]);
			assert.isTrue(recomputedOf(outcome, "parsed", "a.md"));
			assert.isFalse(recomputedOf(outcome, "parsed", "b.md"));
			// The step validated the new text, and the untouched document is the same object as before.
			const bundle = validatedOf(outcome.bundles.get(ROOT)).bundle;
			assert.include(sourceOf(bundle, "a.md") ?? "", "Edited, no links.");
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit-tier event reads only the file it touched, and a full event reads them all", () => {
		const calls: Array<string> = [];
		const readsOf = (file: string) => calls.filter((call) => call.endsWith(` ${file}`)).length;
		return Effect.gen(function* () {
			const engine = yield* started;
			// Positive control: the full event read both files, and the recorder sees it.
			assert.isAbove(readsOf(A), 0);
			assert.isAbove(readsOf(B), 0);
			calls.length = 0;
			// a.md is open, so the overlay serves it; b.md is on disk only, so any read of it reaches memfs.
			yield* validateRoot(engine, "edit", [{ _tag: "DocumentOpened", path: A, text: moduleConcept("A", "Typed.") }]);
			assert.strictEqual(readsOf(B), 0);
			calls.length = 0;
			yield* validateRoot(engine, "full");
			assert.isAbove(readsOf(B), 0);
		}).pipe(Effect.provide(enginePlatform(SEED, { faults: recordCalls(calls) })));
	});

	it.effect("an edit made by a buffer event is read by the revalidation that follows it", () =>
		Effect.gen(function* () {
			const engine = yield* started;
			// How the language server sends it: the buffer change validates nothing, a later event revalidates.
			yield* committing(engine, [{ _tag: "DocumentChanged", path: A, text: moduleConcept("A", "Typed.") }]);
			const outcome = yield* validateRoot(engine, "edit");
			assert.isTrue(recomputedOf(outcome, "parsed", "a.md"));
			assert.isFalse(recomputedOf(outcome, "parsed", "b.md"));
			// Read once: the next revalidation has nothing touched and finds the documents as they were.
			const again = yield* validateRoot(engine, "edit");
			assert.isFalse(recomputedOf(again, "parsed", "a.md"));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit-tier event that touched nothing reads the whole bundle", () =>
		Effect.gen(function* () {
			const engine = yield* started;
			const fs = yield* FileSystem.FileSystem;
			yield* fs.writeFileString(B, moduleConcept("B", "Changed on disk."));
			const outcome = yield* validateRoot(engine, "edit");
			assert.isTrue(recomputedOf(outcome, "parsed", "b.md"));
			assert.include(sourceOf(validatedOf(outcome.bundles.get(ROOT)).bundle, "b.md") ?? "", "Changed on disk.");
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit-tier event for a file the walk did not know reads the whole bundle", () =>
		Effect.gen(function* () {
			const engine = yield* started;
			const C = `${ROOT}/c.md`;
			const outcome = yield* validateRoot(engine, "edit", [
				{ _tag: "DocumentOpened", path: C, text: moduleConcept("C") },
			]);
			const bundle = validatedOf(outcome.bundles.get(ROOT)).bundle;
			assert.strictEqual(bundle.concepts.size, 3);
			assert.strictEqual(occurrences(yield* labelsOf(engine), `text[${keyOf("c.md")}]`), 1, `text[${keyOf("c.md")}]`);
			// Closing the buffer of a file that exists nowhere else drops it from the bundle again.
			const closed = yield* validateRoot(engine, "edit", [{ _tag: "DocumentClosed", path: C }]);
			assert.strictEqual(validatedOf(closed.bundles.get(ROOT)).bundle.concepts.size, 2);
			yield* Effect.promise(macrotask);
			assert.notInclude(yield* labelsOf(engine), `text[${keyOf("c.md")}]`);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	describe("the root index's okf_version", () => {
		const seed = {
			[INDEX]: rootIndex("0.2"),
			[A]: `---\ntype: Module\ntitle: A\n---\n\n# A\n\n${COMPUTATION}`,
			[B]: moduleConcept("B"),
		};
		const computationOf = (outcome: EventOutcome) => {
			const bundle = validatedOf(outcome.bundles.get(ROOT)).bundle;
			const id = Option.getOrThrow(ConceptId.fromPath("a.md"));
			return bundle.concepts.get(id)?.computationBody ?? Option.none<string>();
		};

		it.effect("editing it in a buffer flips computationBody, and an edit that keeps the version does not", () =>
			Effect.gen(function* () {
				const engine = yield* make();
				yield* committing(engine, [givenBundle(inputsAt())]);
				// 0.2 reads the depth-1 Computation section only: this one is nested, so there is none.
				const before = yield* validateRoot(engine, "full");
				assert.isTrue(Option.isNone(computationOf(before)));
				const flipped = yield* validateRoot(engine, "edit", [
					{ _tag: "DocumentOpened", path: INDEX, text: rootIndex("0.3") },
				]);
				assert.isTrue(flipped.recomputed.some((fact) => fact.name === "rootFallback"));
				assert.isTrue(recomputedOf(flipped, "parsed", "a.md"));
				const current = computationOf(flipped);
				// The reading a load of a 0.3 bundle gives: the first fenced block of the first Computation section.
				assert.deepStrictEqual(current, Option.some("SELECT 1\n"));
				// The version stays, the index text moves: the concepts are not reparsed (the fact's value is cut off).
				const same = yield* validateRoot(engine, "edit", [
					{ _tag: "DocumentChanged", path: INDEX, text: rootIndex("0.3", "More text.") },
				]);
				assert.isTrue(recomputedOf(same, "parsed", "index.md"));
				assert.isTrue(same.recomputed.some((fact) => fact.name === "rootFallback"));
				assert.isFalse(recomputedOf(same, "parsed", "a.md"));
				// Back to 0.2: the reading flips back.
				const back = yield* validateRoot(engine, "edit", [
					{ _tag: "DocumentChanged", path: INDEX, text: rootIndex("0.2") },
				]);
				assert.isTrue(recomputedOf(back, "parsed", "a.md"));
				assert.isTrue(Option.isNone(computationOf(back)));
			}).pipe(Effect.provide(enginePlatform(seed))),
		);
	});

	describe("a read that is refused", () => {
		const OUTSIDE = { "/outside/x.md": "# Outside\n" };
		const seed = { ...SEED, [`${ROOT}/c.md`]: "# C\n", ...OUTSIDE };
		const codesOf = (bundle: {
			readonly diagnostics: ReadonlyArray<{ readonly file: string; readonly code: string }>;
		}) => bundle.diagnostics.map((d) => `${d.file}:${d.code}`);

		it.effect("keeps its finding in file order, leaves the file out, and comes back on the next full event", () => {
			// The first open of a.md is the first event's read; the second is the read that finds a link out.
			const swap = linkOutOnNthOpen(A, 2);
			const reference = linkOutOnNthOpen(A, 1);
			return Effect.gen(function* () {
				const engine = yield* make();
				yield* committing(engine, [givenBundle(inputsAt())]);
				const fs = yield* FileSystem.FileSystem;
				const first = yield* validateRoot(engine, "full");
				assert.strictEqual(validatedOf(first.bundles.get(ROOT)).bundle.concepts.size, 2);
				swap.arm(fs);
				const refused = validatedOf((yield* validateRoot(engine, "full")).bundles.get(ROOT)).bundle;
				// What Bundle.load makes of the same race on its first read of a.md, in a volume of its own.
				const expected = yield* Effect.gen(function* () {
					reference.arm(yield* FileSystem.FileSystem);
					return yield* Bundle.load({ root: ROOT });
				}).pipe(Effect.provide(enginePlatform(seed, { faults: reference.faults })));
				assert.deepStrictEqual(codesOf(refused), codesOf(expected));
				assert.deepStrictEqual(refused.diagnostics, expected.diagnostics);
				assert.deepStrictEqual([...refused.concepts.keys()].map(String), [...expected.concepts.keys()].map(String));
				// Non-vacuity: a.md is refused, and its finding comes before the finding of c.md after it.
				assert.include(codesOf(refused), "a.md:symlink-escape");
				assert.isBelow(
					codesOf(refused).indexOf("a.md:symlink-escape"),
					codesOf(refused).indexOf("c.md:frontmatter-missing"),
				);
				assert.isFalse(refused.files.includes("a.md"));
				// The file is a plain file again: the next full event brings it back.
				yield* fs.remove(A);
				yield* fs.writeFileString(A, SEED[A]);
				const back = validatedOf((yield* validateRoot(engine, "full")).bundles.get(ROOT)).bundle;
				assert.strictEqual(back.concepts.size, 2);
				assert.isTrue(back.files.includes("a.md"));
				assert.deepStrictEqual(back, yield* Bundle.load({ root: ROOT }));
			}).pipe(Effect.provide(enginePlatform(seed, { faults: swap.faults })));
		});
	});

	it.effect("a file deleted on disk is released on the next full event", () =>
		Effect.gen(function* () {
			const engine = yield* started;
			const mine = (labels: ReadonlyArray<string>) => labels.filter((label) => label.includes("b.md"));
			// Positive control: before the deletion the file's members are in the graph: its text and its parse, once each, and
			// the stored result of each document-scope check that ran for it (`broken-links` among them), and the members named below.
			const before = mine(yield* labelsOf(engine));
			const documentChecks = new Set(
				BUILTIN_CHECKS.filter((check) => check.scope === "document").map((check) => check.id),
			);
			const resultLabels = [...documentChecks].map((id) => `result[${id}\0${keyOf("b.md")}]`);
			assert.strictEqual(occurrences(before, `parsed[${keyOf("b.md")}]`), 1);
			assert.strictEqual(occurrences(before, `text[${keyOf("b.md")}]`), 1);
			assert.strictEqual(occurrences(before, `outline[${keyOf("b.md")}]`), 1);
			assert.strictEqual(occurrences(before, `result[broken-links\0${keyOf("b.md")}]`), 1);
			const others = before.filter((label) => !/^(parsed|text)\[/.test(label));
			assert.isAbove(others.length, 1);
			// Every other member is the stored result of a document-scope check, the heading outline the `shape` check reads and the prose `shape-words` does, the
			// concept's trust signal and its input, its `superseded_by` resolution, its suppression comments, the text and settings the
			// `markdown` check reads, or the levels of a check's codes at it.
			assert.deepStrictEqual(
				others.filter(
					(label) =>
						!resultLabels.includes(label) &&
						!/^(levels|markdown|markdownSettings|outline|prose|signal|signalInput|supersededBy|suppressions)\[/.test(
							label,
						),
				),
				[],
			);
			assert.strictEqual(new Set(others).size, others.length);
			// An editor holds a buffer on another file, one that is not on disk as it reads there, while b.md is deleted.
			const buffered = moduleConcept("A", "See [B](b.md). Only in the buffer.");
			yield* committing(engine, [opened(A, buffered)]);
			const fs = yield* FileSystem.FileSystem;
			yield* fs.remove(B);
			const after = yield* validateRoot(engine, "full");
			yield* Effect.promise(macrotask);
			assert.deepStrictEqual(mine(yield* labelsOf(engine)), []);
			const bundle = validatedOf(after.bundles.get(ROOT)).bundle;
			assert.deepStrictEqual([...bundle.concepts.keys()].map(String), ["a"]);
			// The open buffer's file is untouched by the release: its members stay, and the bundle reads the buffer.
			assert.strictEqual(sourceOf(bundle, "a.md"), buffered);
			assert.isTrue((yield* labelsOf(engine)).includes(`text[${keyOf("a.md")}]`));
			assert.isFalse((yield* engine.bundleDiagnostics(ROOT)).has("b.md"));
			// a.md linked to the deleted file: its finding moved with the bundle, so the file is not forgotten by the report.
			assert.deepStrictEqual(
				(yield* engine.bundleDiagnostics(ROOT)).get("a.md")?.map((d) => d.code),
				["broken-links"],
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

describe("makeDocuments over a fact graph of its own", () => {
	const text = (heading: string, body: string) =>
		`---\ntype: Module\ntitle: ${heading}\n---\n\n# ${heading}\n\n${body}\n`;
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

	it("the link targets fact moves only when a path or a heading slug does", () => {
		const { facts, documents } = setup();
		facts.commit(documents.commitRead("/r", read({ "a.md": text("A", "Prose."), "b.md": text("B", "Prose.") })));
		const targets = documents.linkTargets("/r");
		assert.isTrue(Result.isSuccess(facts.get(targets)));
		const first = facts.revision(targets);
		// Prose only: the bundle is assembled again, the link targets are equal, so the fact's revision stays.
		const bundleBefore = facts.revision(documents.bundle("/r"));
		facts.commit(documents.commitFiles("/r", [{ file: "a.md", text: text("A", "Other prose.") }]));
		assert.isAbove(facts.revision(documents.bundle("/r")), bundleBefore);
		assert.strictEqual(facts.revision(targets), first);
		// A new heading moves a slug.
		facts.commit(documents.commitFiles("/r", [{ file: "a.md", text: text("A", "## Added\n\nProse.") }]));
		assert.isAbove(facts.revision(targets), first);
		facts.dispose();
	});

	it("the concept paths fact moves only when a file becomes a concept or stops being one", () => {
		const { facts, documents } = setup();
		const files = {
			"a.md": text("A", "x"),
			"index.md": rootIndex("0.3"),
			"plain.md": "# Plain\n",
			"sub/b.md": text("B", "x"),
		};
		facts.commit(documents.commitRead("/r", read(files)));
		const paths = documents.conceptPaths("/r");
		assert.deepStrictEqual([...facts.getOrThrow(paths)].sort(), ["a.md", "sub/b.md"]);
		const first = facts.revision(paths);
		const bundleBefore = facts.revision(documents.bundle("/r"));
		facts.commit(documents.commitFiles("/r", [{ file: "a.md", text: text("A", "Other prose.") }]));
		assert.isAbove(facts.revision(documents.bundle("/r")), bundleBefore);
		assert.strictEqual(facts.revision(paths), first);
		facts.commit(documents.commitFiles("/r", [{ file: "a.md", text: "# Plain\n" }]));
		assert.deepStrictEqual([...facts.getOrThrow(paths)], ["sub/b.md"]);
		assert.isAbove(facts.revision(paths), first);
		facts.dispose();
	});

	it("rootFallback follows the root index's declared version, and an absent index reads as legacy", () => {
		const { facts, documents } = setup();
		facts.commit(documents.commitRead("/r", read({ "a.md": text("A", "x") })));
		assert.strictEqual(facts.getOrThrow(documents.rootFallback("/r")), true);
		facts.commit(documents.commitRead("/r", read({ "a.md": text("A", "x"), "index.md": rootIndex("0.3") })));
		assert.strictEqual(facts.getOrThrow(documents.rootFallback("/r")), false);
		facts.commit(documents.commitRead("/r", read({ "a.md": text("A", "x"), "index.md": rootIndex("0.2") })));
		assert.strictEqual(facts.getOrThrow(documents.rootFallback("/r")), true);
		facts.dispose();
	});

	it("a refused entry has no parse, and stays out of the bundle", () => {
		const { facts, documents } = setup();
		const refused = Diagnostic.make({ file: "a.md", code: "read-changed", severity: "warning", message: "again" });
		facts.commit(
			documents.commitRead("/r", {
				root: "/r",
				files: ["a.md", "b.md"],
				walk: [],
				entries: [
					{ file: "a.md", refused },
					{ file: "b.md", text: text("B", "x") },
				],
			}),
		);
		assert.isUndefined(facts.getOrThrow(documents.parsed("/r", "a.md")));
		const bundle = facts.getOrThrow(documents.bundle("/r"));
		assert.deepStrictEqual([...bundle.concepts.keys()].map(String), ["b"]);
		assert.deepStrictEqual(bundle.files, ["b.md"]);
		assert.deepStrictEqual(bundle.diagnostics, [refused]);
		facts.dispose();
	});

	it("release keeps the files it is told to keep, and with none drops the whole root", async () => {
		const { facts, documents } = setup();
		facts.commit(documents.commitRead("/r", read({ "a.md": text("A", "x"), "b.md": text("B", "x") })));
		facts.getOrThrow(documents.bundle("/r"));
		facts.getOrThrow(documents.linkTargets("/r"));
		facts.getOrThrow(documents.conceptPaths("/r"));
		assert.deepStrictEqual([...(documents.files("/r") ?? [])], ["a.md", "b.md"]);
		facts.commit(documents.commitRead("/r", read({ "a.md": text("A", "x") })));
		documents.release("/r", new Set(["a.md"]));
		await macrotask();
		const labels = () => snapshotNodes(facts.snapshot()).map(FactGraph.label);
		assert.isFalse(labels().some((label) => label.includes("b.md")));
		assert.isTrue(labels().some((label) => label.includes("a.md")));
		documents.release("/r");
		await macrotask();
		assert.deepStrictEqual(labels(), []);
		assert.isUndefined(documents.files("/r"));
		facts.dispose();
	});

	// A parse reads the root index through `rootFallback`, so removing the index's text while another file's parse is still
	// held is refused: every parse goes before any text. The index sorts first (`m` and `n` come after `i`), as it does in a
	// walk, so its members are the first a release reaches.
	it("releasing a root that holds its index and other files drops every parse before any text", async () => {
		const { facts, documents } = setup();
		const files = { "index.md": rootIndex("0.3"), "m.md": text("A", "x"), "n.md": text("B", "x") };
		facts.commit(documents.commitRead("/r", read(files)));
		for (const file of Object.keys(files)) facts.getOrThrow(documents.parsed("/r", file));
		facts.getOrThrow(documents.bundle("/r"));
		facts.getOrThrow(documents.linkTargets("/r"));
		facts.getOrThrow(documents.conceptPaths("/r"));
		assert.doesNotThrow(() => documents.release("/r"));
		await macrotask();
		assert.deepStrictEqual(snapshotNodes(facts.snapshot()).map(FactGraph.label), []);
		assert.isUndefined(documents.files("/r"));
		facts.dispose();
	});

	it("releasing the files a read no longer holds, the index among them, keeps the rest", async () => {
		const { facts, documents } = setup();
		facts.commit(
			documents.commitRead(
				"/r",
				read({ "index.md": rootIndex("0.3"), "m.md": text("A", "x"), "n.md": text("B", "x") }),
			),
		);
		facts.getOrThrow(documents.bundle("/r"));
		facts.commit(documents.commitRead("/r", read({ "m.md": text("A", "x"), "n.md": text("B", "x") })));
		assert.doesNotThrow(() => documents.release("/r", new Set(["m.md", "n.md"])));
		await macrotask();
		const labels = snapshotNodes(facts.snapshot()).map(FactGraph.label);
		assert.isFalse(labels.some((label) => label.includes("index.md")));
		assert.isTrue(labels.some((label) => label.startsWith("parsed[") && label.includes("m.md")));
		facts.dispose();
	});
});
