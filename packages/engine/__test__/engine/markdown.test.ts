import { assert, describe, it } from "@effect/vitest";
import { FactGraph } from "@effected/facts";
import type { BundleRead } from "@okfit/core";
import { Diagnostic } from "@okfit/core";
import { makeDocuments } from "../../src/engine/documents.js";
import { moduleConcept } from "../utils/bundle.js";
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
});
