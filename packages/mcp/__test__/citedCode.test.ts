import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { copyCodedProject } from "./utils/fixtureProject.js";
import { makeHarness } from "./utils/harness.js";

interface Answer {
	readonly items: ReadonlyArray<{ readonly id: string; readonly cited: string }>;
	readonly cited: string;
	readonly cited_changed: ReadonlyArray<string>;
	readonly integrity: string;
	readonly incoming: ReadonlyArray<{ readonly summary: { readonly cited: string } | null }>;
	readonly diagnostics: ReadonlyArray<{ readonly code: string; readonly message: string }>;
}

describe("the cited signal in the tools", { timeout: 30_000 }, () => {
	it.effect("names the cited files that changed, filters by them, and leaves integrity current", () =>
		Effect.gen(function* () {
			const root = yield* copyCodedProject;
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			const call = (tool: string, args: Record<string, unknown>) =>
				Effect.map(harness.callTool(tool, args), (result) => {
					assert.notOk(result.isError);
					return result.structuredContent as Answer;
				});
			const changedIds = Effect.map(call("list_concepts", { code_changed: true }), ({ items }) =>
				items.map(({ id }) => id),
			);

			const before = yield* call("get_concept", { id: "metrics/coded" });
			assert.deepStrictEqual([before.cited, before.cited_changed, before.integrity], ["unchanged", [], "current"]);
			assert.deepStrictEqual(yield* changedIds, []);

			yield* Effect.promise(() => writeFile(join(root, "src/rate.ts"), "export const RATE = 'hidden';\n"));
			const after = yield* call("get_concept", { id: "metrics/coded" });
			assert.deepStrictEqual(
				[after.cited, after.cited_changed, after.integrity],
				["changed", ["../../src/rate.ts"], "current"],
			);
			assert.deepStrictEqual(yield* changedIds, ["metrics/coded"]);
			const all = yield* call("list_concepts", {});
			assert.strictEqual(all.items.find(({ id }) => id === "metrics/coded")?.cited, "changed");
			assert.strictEqual(all.items.find(({ id }) => id === "metrics/churn")?.cited, "none");

			const { diagnostics } = yield* call("validate_bundle", {});
			const found = diagnostics.filter(({ code }) => code === "resource-changed");
			assert.strictEqual(found.length, 1);
			assert.include(found[0]?.message, '"../../src/rate.ts" changed since human:ada verified this concept');
			assert.notInclude(JSON.stringify([after, all, diagnostics]), "hidden");
		}).pipe(Effect.scoped),
	);
});
