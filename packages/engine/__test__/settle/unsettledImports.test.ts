import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { assert, describe, it } from "@effect/vitest";

const SRC = join(import.meta.dirname, "..", "..", "src");

/** The files of `src/` that loading `file` loads: its relative imports and re-exports that are not type-only, followed. */
const loadedBy = (file: string): ReadonlySet<string> => {
	const seen = new Set([file]);
	for (const at of seen) {
		const text = readFileSync(join(SRC, at), "utf8");
		for (const [, name = ""] of text.matchAll(/^(?:import|export) (?!type )(?:[^;]*? from )?"(\.[^"]+)\.js";/gm)) {
			seen.add(relative(SRC, join(SRC, dirname(at), `${name}.ts`)));
		}
	}
	return seen;
};

describe("what the checkout-unsettled reader loads", () => {
	// The engine's steps load it, and submit loads the engine to validate a tree. A way back from here to either is an
	// import cycle, and then a module constant built from another module's (settle's `okf/local` ref) is `undefined`.
	it("reaches neither the engine nor the submit steps that validate a tree", () => {
		const loaded = loadedBy("settle/unsettled.ts");
		assert.isTrue(loaded.has("settle/trust.ts") && loaded.has("submit/inflight.ts"), "the walk follows imports");
		assert.isTrue(loadedBy("submit/publish.ts").has("engine/setStep.ts"), "the walk crosses to the engine");
		const back = [...loaded].filter((file) => file.startsWith("engine/") || file === "submit/verifyTree.ts");
		assert.deepStrictEqual(back, []);
	});
});
