import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { runGraph } from "../../src/graph/run.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { writeTree } from "../utils/set.js";
import { concept, graphAt, own } from "../utils/setGraph.js";

const INDEX = "# Index\n";

/** Two bundles: `aa` holds `idea.md` with `body`; `pv` holds `decisions/x.md`. */
const twoBundles = (body: string, aaConfig = ""): Record<string, string> => ({
	"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.pv]\npath = "pv"\n',
	"aa/okfit.toml": own(aaConfig),
	"aa/index.md": INDEX,
	"aa/idea.md": concept(body),
	"pv/okfit.toml": own(),
	"pv/index.md": INDEX,
	"pv/decisions/x.md": concept(),
});

describe("runSetGraph", () => {
	it.effect("a single bundle gives the same LinkGraph as runGraph", () =>
		withDir("okfit-setgraph-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n',
					"okf/index.md": INDEX,
					"okf/a.md": concept("See [b](b.md) and [gone](gone.md).\n"),
					"okf/b.md": concept("Back to [a](a.md).\n"),
				});
				const out = yield* graphAt(dir);
				const direct = yield* runGraph({ root: join(dir, "okf") }).pipe(Effect.provide(TestPlatform));
				assert.strictEqual(out.loaded.length, 1);
				const graph = out.graph.graphs.get(out.loaded[0]?.entry.name ?? "");
				assert.isDefined(graph);
				assert.deepStrictEqual(graph?.edges, direct.graph.edges);
				assert.deepStrictEqual(graph?.nodes, direct.graph.nodes);
				assert.deepStrictEqual(out.graph.cross, []);
				// the control: the comparison is not over an empty graph
				assert.isAbove(direct.graph.edges.length, 1);
			}),
		),
	);

	it.effect("a named reference is a cross edge with via reference", () =>
		withDir("okfit-setgraph-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...twoBundles("See [x](pvt:decisions/x.md).\n", '[references.pvt]\nrepo = "o/n"\npath = "pv"\n'),
					"aa/other.md": concept("", "resource: pvt:decisions/x.md\n"),
				});
				const out = yield* graphAt(dir);
				assert.deepStrictEqual(out.graph.cross, [
					{
						from: { bundle: "aa", id: "idea" },
						to: { bundle: "pv", id: "decisions/x" },
						via: "reference",
					},
					{
						from: { bundle: "aa", id: "other" },
						to: { bundle: "pv", id: "decisions/x" },
						via: "reference",
					},
				]);
				// the per-bundle graphs are unchanged: neither holds the cross edge
				assert.strictEqual(out.graph.graphs.get("aa")?.edges.length, 0);
				assert.strictEqual(out.graph.graphs.get("pv")?.edges.length, 0);
			}),
		),
	);

	it.effect("a reference to a file, to a missing target or to an absent root adds no edge", () =>
		withDir("okfit-setgraph-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...twoBundles(
						"See [a](pvt:notes.txt), [b](pvt:decisions/nope.md), [c](far:x.md) and [d](nope:x.md).\n",
						'[references.pvt]\nrepo = "o/n"\npath = "pv"\n[references.far]\nrepo = "o/far"\n',
					),
					"pv/notes.txt": "plain\n",
				});
				const out = yield* graphAt(dir);
				assert.deepStrictEqual(out.graph.cross, []);
			}),
		),
	);

	it.effect("a ../sibling relative link between two loaded bundles is a cross edge with via sibling", () =>
		withDir("okfit-setgraph-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, twoBundles("See [x](../pv/decisions/x.md#why) and [y](../pv/decisions/x).\n"));
				const out = yield* graphAt(dir);
				const edge = {
					from: { bundle: "aa", id: "idea" },
					to: { bundle: "pv", id: "decisions/x" },
					via: "sibling" as const,
				};
				// two links, one edge: both go from idea to decisions/x as a sibling
				assert.deepStrictEqual(out.graph.cross, [edge]);
				// control: aa's own graph classed the link external, so it holds no edge for it
				assert.strictEqual(out.graph.graphs.get("aa")?.edges.length, 0);
			}),
		),
	);

	it.effect("a repeated reference is one edge, and a reference and a sibling link to one concept stay two", () =>
		withDir("okfit-setgraph-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(
					dir,
					twoBundles(
						"See [x](pvt:decisions/x.md), [again](pvt:decisions/x.md#why) and [y](../pv/decisions/x.md).\n",
						'[references.pvt]\nrepo = "o/n"\npath = "pv"\n',
					),
				);
				const out = yield* graphAt(dir);
				assert.deepStrictEqual(
					out.graph.cross.map(
						(edge) => `${edge.from.bundle}:${edge.from.id} ${edge.to.bundle}:${edge.to.id} ${edge.via}`,
					),
					["aa:idea pv:decisions/x reference", "aa:idea pv:decisions/x sibling"],
				);
			}),
		),
	);

	it.effect("the same link with the sibling absent adds no edge and no diagnostic", () =>
		withDir("okfit-setgraph-", (dir) =>
			Effect.gen(function* () {
				const files = twoBundles("See [x](../pv/decisions/x.md).\n");
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.pv]\npath = "pv"\n',
					"aa/okfit.toml": files["aa/okfit.toml"] ?? "",
					"aa/index.md": INDEX,
					"aa/idea.md": files["aa/idea.md"] ?? "",
				});
				const out = yield* graphAt(dir);
				assert.deepStrictEqual(out.graph.cross, []);
				assert.deepStrictEqual(
					out.loaded.map((l) => l.entry.name),
					["aa"],
				);
				assert.deepStrictEqual(out.loaded[0]?.bundle.diagnostics, []);
			}),
		),
	);

	it.effect("two bundles with the same concept id stay distinct", () =>
		withDir("okfit-setgraph-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...twoBundles("See [x](../pv/decisions/x.md) and [own](decisions/x.md).\n"),
					"aa/decisions/x.md": concept(),
				});
				const out = yield* graphAt(dir);
				assert.deepStrictEqual(out.graph.cross, [
					{ from: { bundle: "aa", id: "idea" }, to: { bundle: "pv", id: "decisions/x" }, via: "sibling" },
				]);
				const aa = out.graph.graphs.get("aa");
				const pv = out.graph.graphs.get("pv");
				// aa's own link reaches aa's own concept, and pv's concept is a separate node in a separate graph
				assert.deepStrictEqual(
					aa?.successors("idea").map((n) => n.id),
					["decisions/x"],
				);
				assert.isTrue(Option.isSome(pv?.node("decisions/x") ?? Option.none()));
				assert.deepStrictEqual(pv?.predecessors("decisions/x"), []);
			}),
		),
	);

	it.effect("loads every present bundle for resolution but returns only the selected ones", () =>
		withDir("okfit-setgraph-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, twoBundles("See [x](../pv/decisions/x.md).\n"));
				const onlyAa = yield* graphAt(dir, Option.some("aa"));
				assert.deepStrictEqual(
					onlyAa.loaded.map((l) => l.entry.name),
					["aa"],
				);
				assert.deepStrictEqual([...onlyAa.graph.graphs.keys()], ["aa"]);
				// the edge into the unselected bundle is still reported, with that bundle's name
				assert.deepStrictEqual(onlyAa.graph.cross, [
					{ from: { bundle: "aa", id: "idea" }, to: { bundle: "pv", id: "decisions/x" }, via: "sibling" },
				]);
				// only edges whose source is in a selected bundle are reported
				const onlyPv = yield* graphAt(dir, Option.some("pv"));
				assert.deepStrictEqual(onlyPv.graph.cross, []);
			}),
		),
	);

	it.effect("a link into a non-concept file of another bundle adds no edge", () =>
		withDir("okfit-setgraph-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...twoBundles("See [i](../pv/index.md) and [n](../pv/nope.md).\n"),
				});
				const out = yield* graphAt(dir);
				assert.deepStrictEqual(out.graph.cross, []);
			}),
		),
	);
});
