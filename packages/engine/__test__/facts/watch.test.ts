import { assert, describe, it } from "@effect/vitest";
import * as FactGraph from "../../src/facts/FactGraph.js";
import { macrotask, ok } from "../utils/factGraph.js";

describe("FactGraph watch", () => {
	it("tells a source that was written to a different value and no other, each once", () => {
		const g = FactGraph.make();
		const a = g.source("a", 1);
		const b = g.source("b", 1);
		const watch = g.watch();
		g.commit([FactGraph.set(a, 2), FactGraph.set(a, 3), FactGraph.set(b, 1)]);
		// `b` was written to the value it held: it did not move.
		assert.deepStrictEqual(watch.take(), ["a"]);
		// A take clears what it told.
		assert.deepStrictEqual(watch.take(), []);
		g.dispose();
	});

	it("tells a fact only when its value is unequal to the one before, and at its first value", () => {
		const g = FactGraph.make();
		const a = g.source("a", 1);
		const parity = g.fact("parity", (read) => read(a) % 2);
		const watch = g.watch();
		ok(g.get(parity));
		assert.deepStrictEqual(watch.take(), ["parity"]);
		// 1 -> 3 recomputes the fact to an equal value: the cutoff leaves its revision, and the watch is told only of the source.
		g.commit([FactGraph.set(a, 3)]);
		assert.deepStrictEqual(watch.take(), ["a"]);
		g.commit([FactGraph.set(a, 4)]);
		assert.deepStrictEqual(watch.take().toSorted(), ["a", "parity"]);
		g.dispose();
	});

	it("names a family member by its name and key, and a source family member as name[key]", () => {
		const g = FactGraph.make();
		const texts = g.sourceFamily<string>("text", () => "");
		const lengths = g.family<number>("length", (key) => (read) => read(texts.get(key)).length);
		const watch = g.watch();
		const text = texts.get("a");
		ok(g.get(lengths.get("a")));
		assert.deepStrictEqual(watch.take(), ["length\0a"]);
		g.commit([FactGraph.set(text, "four")]);
		assert.deepStrictEqual(watch.take().toSorted(), ["length\0a", "text[a]"]);
		g.dispose();
	});

	it("tells a family member that was released, and the same id again when it is built afresh", async () => {
		const g = FactGraph.make();
		const texts = g.sourceFamily<string>("text", () => "");
		const lengths = g.family<number>("length", (key) => (read) => read(texts.get(key)).length);
		texts.get("a");
		ok(g.get(lengths.get("a")));
		const watch = g.watch();
		watch.take();
		lengths.remove("a");
		assert.deepStrictEqual(watch.take(), ["length\0a"]);
		await macrotask();
		// The member is built afresh for the key: a new node, the same id, and a move of its own.
		ok(g.get(lengths.get("a")));
		assert.deepStrictEqual(watch.take(), ["length\0a"]);
		g.dispose();
	});

	it("tells a source that was released with removeSource, and the members that left with it", async () => {
		const g = FactGraph.make();
		const texts = g.sourceFamily<string>("text", () => "");
		const lengths = g.family<number>("length", (key) => (read) => read(texts.get(key)).length);
		const text = texts.get("a");
		ok(g.get(lengths.get("a")));
		const watch = g.watch();
		watch.take();
		g.removeSource(text);
		assert.deepStrictEqual(watch.take().toSorted(), ["length\0a", "text[a]"]);
		await macrotask();
		g.dispose();
	});

	it("a closed watch is told nothing, and a second watch has its own list", () => {
		const g = FactGraph.make();
		const a = g.source("a", 1);
		const first = g.watch();
		const second = g.watch();
		g.commit([FactGraph.set(a, 2)]);
		assert.deepStrictEqual(first.take(), ["a"]);
		first.close();
		g.commit([FactGraph.set(a, 3)]);
		assert.deepStrictEqual(first.take(), []);
		assert.deepStrictEqual(second.take(), ["a"]);
		g.dispose();
	});

	it("costs a graph nobody watches nothing", () => {
		const g = FactGraph.make();
		const a = g.source("a", 1);
		g.commit([FactGraph.set(a, 2)]);
		assert.deepStrictEqual(g.watch().take(), []);
		g.dispose();
	});
});
