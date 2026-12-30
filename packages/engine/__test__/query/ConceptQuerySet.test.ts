import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import type { ConceptSignal } from "../../src/provenance/Trust.js";
import { ConceptQuery } from "../../src/query/ConceptQuery.js";
import { withDir } from "../utils/git.js";
import { writeTree } from "../utils/set.js";
import { concept, graphAt, own } from "../utils/setGraph.js";

const INDEX = "# Index\n";
const NO_SIGNALS: ReadonlyMap<string, ConceptSignal> = new Map();

/** `aa` links to its own `decisions/x` and to `pv`'s by sibling link; `pv` has `decisions/x` and a link back to nothing. */
const FILES: Record<string, string> = {
	"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.pv]\npath = "pv"\n',
	"aa/okfit.toml": own("[types.Note]\n"),
	"aa/index.md": INDEX,
	"aa/idea.md": concept("See [own](decisions/x.md) and [theirs](../pv/decisions/x.md).\n"),
	"aa/decisions/x.md": concept(),
	"pv/okfit.toml": own(),
	"pv/index.md": INDEX,
	"pv/decisions/x.md": concept(),
};

describe("ConceptQuery over a set", () => {
	it.effect("neighbours of a concept include its cross-bundle neighbours, each with a bundle", () =>
		withDir("okfit-setquery-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, FILES);
				const result = yield* graphAt(dir);
				const out = yield* ConceptQuery.neighborsInSet(result, { bundle: "aa", id: "idea" });
				assert.deepStrictEqual(out.ref, { bundle: "aa", id: "idea" });
				assert.deepStrictEqual(
					out.outgoing.map((n) => [n.bundle, n.id, n.kind, n.concept?.id ?? null]),
					[
						["aa", "decisions/x", "concept", "decisions/x"],
						["pv", "decisions/x", "concept", "decisions/x"],
					],
				);
				// the same id in two bundles is two neighbours, and the foreign one carries its own concept
				assert.notStrictEqual(out.outgoing[0]?.concept, out.outgoing[1]?.concept);
				// incoming, seen from the other side
				const back = yield* ConceptQuery.neighborsInSet(result, { bundle: "pv", id: "decisions/x" });
				assert.deepStrictEqual(
					back.incoming.map((n) => [n.bundle, n.id]),
					[["aa", "idea"]],
				);
				// the in-bundle one is not confused with the foreign one of the same id
				const own_ = yield* ConceptQuery.neighborsInSet(result, { bundle: "aa", id: "decisions/x" });
				assert.deepStrictEqual(
					own_.incoming.map((n) => [n.bundle, n.id]),
					[["aa", "idea"]],
				);
			}),
		),
	);

	it.effect("a neighbour in a loaded bundle that was not selected carries its concept", () =>
		withDir("okfit-setquery-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, FILES);
				const result = yield* graphAt(dir, Option.some("aa"));
				const out = yield* ConceptQuery.neighborsInSet(result, { bundle: "aa", id: "idea" });
				const foreign = out.outgoing.find((n) => n.bundle === "pv");
				assert.strictEqual(foreign?.id, "decisions/x");
				assert.strictEqual(foreign?.kind, "concept");
				// the concept itself, read from the bundle the run loaded but did not select
				assert.strictEqual(foreign?.concept?.id, "decisions/x");
				assert.strictEqual(foreign?.concept?.frontmatter.title, "Idea");
				// the selection really left pv out, so the concept came from the loaded set and not the selected members
				assert.deepStrictEqual(
					result.loaded.map((l) => l.entry.name),
					["aa"],
				);
			}),
		),
	);

	it.effect("null still means a node that is not a concept", () =>
		withDir("okfit-setquery-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...FILES,
					"aa/idea.md": concept("See [data](data.csv) and [theirs](../pv/decisions/x.md).\n"),
					"aa/data.csv": "a,b\n",
				});
				const result = yield* graphAt(dir, Option.some("aa"));
				const out = yield* ConceptQuery.neighborsInSet(result, { bundle: "aa", id: "idea" });
				const file = out.outgoing.find((n) => n.id === "data.csv");
				assert.strictEqual(file?.kind, "file");
				assert.strictEqual(file?.concept, null);
				assert.isNotNull(out.outgoing.find((n) => n.bundle === "pv")?.concept);
			}),
		),
	);

	it.effect("an id that names no concept of the bundle fails like the single-bundle query", () =>
		withDir("okfit-setquery-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, FILES);
				const result = yield* graphAt(dir);
				const missing = yield* Effect.flip(ConceptQuery.neighborsInSet(result, { bundle: "aa", id: "nope" }));
				assert.strictEqual(missing._tag, "QueryConceptNotFoundError");
				const wrongBundle = yield* Effect.flip(ConceptQuery.neighborsInSet(result, { bundle: "zz", id: "idea" }));
				assert.strictEqual(wrongBundle._tag, "QueryConceptNotFoundError");
			}),
		),
	);

	it.effect("list over a set carries the bundle and judges a filter by each bundle's vocabulary", () =>
		withDir("okfit-setquery-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, FILES);
				const result = yield* graphAt(dir);
				const members = result.loaded.map(({ entry, bundle }) => ({
					name: entry.name,
					bundle,
					config: entry.config,
					signals: NO_SIGNALS,
				}));
				const all = yield* ConceptQuery.listInSet(members, {});
				assert.deepStrictEqual(
					all.map((c) => [c.bundle, c.concept.id]),
					[
						["aa", "decisions/x"],
						["aa", "idea"],
						["pv", "decisions/x"],
					],
				);
				// `Note` is declared by aa only: pv contributes nothing, and the filter is not an error
				const notes = yield* ConceptQuery.listInSet(members, { types: ["Note"] });
				assert.deepStrictEqual(
					notes.map((c) => c.bundle),
					["aa", "aa"],
				);
				// a type no bundle declares is still a failure
				const unknown = yield* Effect.flip(ConceptQuery.listInSet(members, { types: ["Nope"] }));
				assert.strictEqual(unknown._tag, "QueryUnknownVocabularyError");
			}),
		),
	);

	it.effect("a type or tag any selected bundle declares is accepted; one that none declares is refused", () =>
		withDir("okfit-setquery-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...FILES,
					"aa/okfit.toml": own("[types.Note]\n[tags.hot]\n"),
					"pv/okfit.toml": own("[types.Task]\n[tags.cold]\n"),
					"pv/todo.md": concept().replace("type: Note", "type: Task"),
				});
				const result = yield* graphAt(dir);
				const members = result.loaded.map(({ entry, bundle }) => ({
					name: entry.name,
					bundle,
					config: entry.config,
					signals: NO_SIGNALS,
				}));
				const both = yield* ConceptQuery.listInSet(members, { types: ["Note", "Task"] });
				// pv's own `Note` is of a type pv does not declare, so pv contributes its `Task` only.
				assert.deepStrictEqual(
					both.map((c) => `${c.bundle}:${c.concept.id}`),
					["aa:decisions/x", "aa:idea", "pv:todo"],
				);
				// Tags are AND: a bundle that declares only one of them holds no match, and nothing is refused.
				assert.deepStrictEqual(yield* ConceptQuery.listInSet(members, { tags: ["hot", "cold"] }), []);

				const typo = yield* Effect.flip(ConceptQuery.listInSet(members, { types: ["Note", "Nope"] }));
				assert.deepStrictEqual([typo.kind, typo.requested, typo.valid], ["type", "Nope", ["Note", "Task"]]);
				const tag = yield* Effect.flip(ConceptQuery.listInSet(members, { types: ["Task"], tags: ["warm"] }));
				assert.deepStrictEqual([tag.kind, tag.requested, tag.valid], ["tag", "warm", ["cold", "hot"]]);

				// Only the selected bundles count: with pv alone, aa's type is unknown.
				const alone = members.filter((member) => member.name === "pv");
				const unselected = yield* Effect.flip(ConceptQuery.listInSet(alone, { types: ["Note"] }));
				assert.deepStrictEqual(unselected.valid, ["Task"]);
				assert.deepStrictEqual(yield* ConceptQuery.listInSet([], { types: ["Note"] }), []);
			}),
		),
	);
});
