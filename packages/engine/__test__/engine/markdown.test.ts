import { assert, describe, it } from "@effect/vitest";
import { FactGraph } from "@effected/facts";
import type { BundleRead, MarkdownFile, OkfitConfig } from "@okfit/core";
import { Diagnostic, Facts } from "@okfit/core";
import { Effect } from "effect";
import { makeDocuments } from "../../src/engine/documents.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { probe } from "../utils/checks.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt, opened } from "../utils/engine.js";
import { macrotask, snapshotNodes } from "../utils/factGraph.js";

// The text and the parse of every Markdown file as a fact beside the concept's own parse: `Facts.Markdown`.

const rootIndex = (version: string) => `---\nokf_version: "${version}"\n---\n\n# Index\n`;

/** One file of each kind the loader tells apart. Only `a.md` is a concept. */
const KINDS = {
	"a.md": moduleConcept("A"),
	"broken.md": "---\ntype: [\n---\n\n# Broken\n",
	"index.md": rootIndex("0.2"),
	"log.md": "# Log\n\n## 2026-12-21\n\n- Entry.\n",
	"notes.md": "# Notes\n\nNo frontmatter.\n",
	"unclosed.md": "---\ntype: Module\n\n# Unclosed\n",
};

describe("the markdown fact over a fact graph of its own", () => {
	const read = (files: Readonly<Record<string, string>>): BundleRead => ({
		root: "/r",
		files: Object.keys(files).sort(),
		walk: [],
		entries: Object.entries(files)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([file, text]) => ({ file, text })),
	});
	const setup = (files: Readonly<Record<string, string>>) => {
		const facts = FactGraph.make();
		const documents = makeDocuments(facts);
		facts.commit(documents.commitRead("/r", read(files)));
		return { facts, documents, held: (file: string) => facts.getOrThrow(documents.markdown("/r", file)) };
	};

	it("holds the text and the parse of every kind of file, concept or not", () => {
		const { facts, documents, held } = setup(KINDS);
		for (const [file, text] of Object.entries(KINDS)) {
			const value = held(file);
			assert.strictEqual(value?.text, text, file);
			assert.strictEqual(value?.document?.source, text, file);
			assert.isTrue(
				value?.document?.root.children.some((node) => node.type === "heading"),
				file,
			);
		}
		// Control: the parse the loader keeps is of one of them only.
		const concepts = Object.keys(KINDS).filter(
			(file) => facts.getOrThrow(documents.parsed("/r", file))?.concept !== undefined,
		);
		assert.deepStrictEqual(concepts, ["a.md"]);
		facts.dispose();
	});

	it("a concept is not parsed again: its document is the concept's own", () => {
		const { facts, documents, held } = setup(KINDS);
		const own = facts.getOrThrow(documents.parsed("/r", "a.md"))?.concept?.document;
		assert.isDefined(own);
		assert.strictEqual(held("a.md")?.document, own);
		facts.dispose();
	});

	it("a file nested past what the kit parses keeps its text and has no document", () => {
		const deep = `${">".repeat(300)} deep\n`;
		const { facts, held } = setup({ "deep.md": deep });
		assert.deepStrictEqual(held("deep.md"), { text: deep, document: undefined });
		facts.dispose();
	});

	it("an edit moves the edited file only, and the parse is always of the text beside it", () => {
		const { facts, documents, held } = setup(KINDS);
		const notes = documents.markdown("/r", "notes.md");
		held("a.md");
		facts.getOrThrow(notes);
		const notesRevision = facts.revision(notes);
		// A concept edited, then no concept, then one again.
		for (const text of [moduleConcept("A", "Two."), "# Plain\n", moduleConcept("A", "Three.")]) {
			const before = facts.revision(documents.markdown("/r", "a.md"));
			facts.commit(documents.commitFiles("/r", [{ file: "a.md", text }]));
			assert.strictEqual(held("a.md")?.text, text);
			assert.strictEqual(held("a.md")?.document?.source, text);
			assert.isAbove(facts.revision(documents.markdown("/r", "a.md")), before);
		}
		assert.strictEqual(facts.revision(notes), notesRevision);
		facts.commit(documents.commitFiles("/r", [{ file: "notes.md", text: "# Notes\n\nEdited.\n" }]));
		assert.isAbove(facts.revision(notes), notesRevision);
		facts.dispose();
	});

	it("a new okf_version in the root index reparses a concept and leaves its markdown where it was", () => {
		const { facts, documents, held } = setup(KINDS);
		const markdown = documents.markdown("/r", "a.md");
		const parsed = documents.parsed("/r", "a.md");
		held("a.md");
		const [markdownRevision, parsedRevision] = [facts.revision(markdown), facts.revision(parsed)];
		facts.commit(documents.commitFiles("/r", [{ file: "index.md", text: rootIndex("0.3") }]));
		// Control: the concept's parse did move.
		assert.isAbove(facts.revision(parsed), parsedRevision);
		assert.strictEqual(facts.revision(markdown), markdownRevision);
		facts.dispose();
	});

	it("a refused read has no value, and the next good read gives one", () => {
		const { facts, documents, held } = setup({ "notes.md": "# Notes\n" });
		const refused = Diagnostic.make({ file: "notes.md", code: "read-changed", severity: "warning", message: "again" });
		facts.commit(documents.commitFiles("/r", [{ file: "notes.md", refused }]));
		assert.isUndefined(held("notes.md"));
		facts.commit(documents.commitFiles("/r", [{ file: "notes.md", text: "# Back\n" }]));
		assert.strictEqual(held("notes.md")?.text, "# Back\n");
		facts.dispose();
	});

	it("release drops a file's member with the file, and every member with the root", async () => {
		const { facts, documents, held } = setup(KINDS);
		for (const file of Object.keys(KINDS)) held(file);
		const labels = () => snapshotNodes(facts.snapshot()).map(FactGraph.label);
		const members = () => labels().filter((label) => label.startsWith("markdown["));
		assert.lengthOf(members(), Object.keys(KINDS).length);
		const { "a.md": _a, "notes.md": _notes, ...kept } = KINDS;
		facts.commit(documents.commitRead("/r", read(kept)));
		documents.release("/r", new Set(Object.keys(kept)));
		await macrotask();
		assert.lengthOf(members(), Object.keys(kept).length);
		assert.isFalse(labels().some((label) => label.includes("a.md") || label.includes("notes.md")));
		documents.release("/r");
		await macrotask();
		assert.deepStrictEqual(labels(), []);
		facts.dispose();
	});

	it("release drops the root's members whatever order they were made in", async () => {
		const index = { "index.md": KINDS["index.md"] };
		const { facts, documents, held } = setup(index);
		held("index.md");
		// The concept comes after the index, and its parse reads the index's.
		facts.commit(documents.commitRead("/r", read({ ...index, "a.md": KINDS["a.md"] })));
		held("a.md");
		held("index.md");
		documents.release("/r");
		await macrotask();
		assert.deepStrictEqual(snapshotNodes(facts.snapshot()).map(FactGraph.label), []);
		facts.dispose();
	});
});

describe("a check that reads the markdown fact, as the engine runs it", () => {
	const at = (file: string) => `${ROOT}/${file}`;
	const FILES = { ...KINDS, "b.md": moduleConcept("B") };
	const ALL = Object.keys(FILES).sort();
	/** The bundle, with a file that is not Markdown beside it. */
	const SEED = {
		...Object.fromEntries(Object.entries(FILES).map(([file, text]) => [at(file), text])),
		[at("data.txt")]: "# not markdown\n",
	};

	/** An engine with one reader of the fact and one of `Facts.Document`, validated once on the `full` tier. */
	const started = Effect.gen(function* () {
		const seen = new Map<string, MarkdownFile | undefined>();
		const markdown = probe({
			id: "reads-markdown",
			code: "footnote-undefined",
			scope: "document",
			reads: { markdown: Facts.Markdown },
			give: ({ file, values }) => {
				seen.set(file ?? "", values.markdown as MarkdownFile | undefined);
				return [];
			},
		});
		const document = probe({
			id: "reads-document",
			code: "footnote-source-unknown",
			scope: "document",
			reads: { document: Facts.Document },
		});
		const engine = yield* makeGivenEngine(
			{ disabledChecks: NO_GIT_CHECKS },
			{ checks: [markdown.check, document.check] },
		);
		yield* committing(engine, [givenBundle(inputsAt())]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		const first = markdown.runs.toSorted();
		/** What `event` reran, by reader, each as sorted files. */
		const rerunBy = <E, R>(event: Effect.Effect<unknown, E, R>) =>
			Effect.gen(function* () {
				const [fromMarkdown, fromDocument] = [markdown.runs.length, document.runs.length];
				yield* event;
				return {
					markdown: markdown.runs.slice(fromMarkdown).toSorted(),
					document: document.runs.slice(fromDocument).toSorted(),
				};
			});
		return { engine, seen, first, rerunBy };
	});

	const edit = (engine: EngineShape, file: string, text: string) =>
		engine.dispatch(eventOf([opened(at(file), text)], { validate: [ROOT], tier: "edit" }));

	const regive = (engine: EngineShape, config: OkfitConfig) =>
		Effect.gen(function* () {
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config }))]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "edit" }));
		});

	it.effect("the first event gives it every Markdown file of the bundle, and nothing else", () =>
		Effect.gen(function* () {
			const { seen, first } = yield* started;
			assert.deepStrictEqual(first, ALL);
			for (const [file, text] of Object.entries(FILES)) {
				assert.strictEqual(seen.get(file)?.text, text, file);
				assert.strictEqual(seen.get(file)?.document?.source, text, file);
			}
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit of a file that is no concept reruns the readers for that file only, over its new text", () =>
		Effect.gen(function* () {
			const { engine, seen, rerunBy } = yield* started;
			const text = "# Notes\n\nEdited.\n";
			const outcome = yield* edit(engine, "notes.md", text);
			assert.strictEqual(seen.get("notes.md")?.text, text);
			assert.strictEqual(seen.get("notes.md")?.document?.source, text);
			assert.deepStrictEqual(
				outcome.recomputed.filter((fact) => fact.name === "markdown").map((fact) => fact.key),
				[`${ROOT}\0notes.md`],
			);
			assert.deepStrictEqual((yield* rerunBy(edit(engine, "log.md", "# Log\n"))).markdown, ["log.md"]);
			assert.deepStrictEqual((yield* rerunBy(edit(engine, "a.md", moduleConcept("A", "New.")))).markdown, ["a.md"]);
			// The same text again, and a full event over files nobody changed, rerun nothing.
			assert.deepStrictEqual((yield* rerunBy(edit(engine, "notes.md", text))).markdown, []);
			const full = engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			assert.deepStrictEqual((yield* rerunBy(full)).markdown, []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a file that is new to the bundle is read, and no other file is read again", () =>
		Effect.gen(function* () {
			const { engine, rerunBy } = yield* started;
			assert.deepStrictEqual((yield* rerunBy(edit(engine, "new.md", "# New\n"))).markdown, ["new.md"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a new okf_version reruns the readers for the index only, though every concept is reparsed", () =>
		Effect.gen(function* () {
			const { engine, rerunBy } = yield* started;
			const ran = yield* rerunBy(edit(engine, "index.md", rootIndex("0.3")));
			assert.deepStrictEqual(ran.markdown, ["index.md"]);
			// Control: the reader of the parse is run for each concept too.
			assert.deepStrictEqual(ran.document, ["a.md", "b.md", "index.md"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a config edit reruns nothing, unless it moves the level of the reader's own code", () =>
		Effect.gen(function* () {
			const { engine, rerunBy } = yield* started;
			const base = sessionConfig();
			const others: ReadonlyArray<OkfitConfig> = [
				{ ...base, types: { Module: {}, Note: {} } },
				{ ...base, bundle: { ...base.bundle, non_concepts: ["notes.md"] } },
				sessionConfig({ broken_links: "off" }),
			];
			for (const config of others) assert.deepStrictEqual((yield* rerunBy(regive(engine, config))).markdown, []);
			// Control: `footnote-undefined` is `warn` by default.
			const moved = yield* rerunBy(regive(engine, sessionConfig({ footnote_undefined: "error" })));
			assert.deepStrictEqual(moved.markdown, ALL);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("with the markdown family off no built-in check reads it, so no file is parsed for it", () =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			const config = { ...sessionConfig(), lint: { ...sessionConfig().lint, markdown: { default: "off" as const } } };
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config }))]);
			const outcome = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			const names = new Set(outcome.recomputed.map((fact) => fact.name));
			assert.isTrue(names.has("parsed"));
			assert.isFalse(names.has("markdown"));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
