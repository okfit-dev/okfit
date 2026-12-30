import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { copyMountedSetProject } from "./utils/fixtureProject.js";
import { makeHarness } from "./utils/harness.js";
import { copyRootOnlyProject } from "./utils/migrationProject.js";

const NOW = "2030-01-01T00:00:00Z";

const out = (result: { readonly structuredContent?: unknown }) => result.structuredContent as Record<string, unknown>;

describe("the ok discriminator on the encoded success", () => {
	it.effect("describe_vocabulary, list_concepts, stale_report and apply_migration_fixes answer ok: true", () =>
		Effect.gen(function* () {
			const root = yield* copyRootOnlyProject;
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			const calls: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
				["describe_vocabulary", {}],
				["find_style_rules", {}],
				["list_concepts", {}],
				["lint_text", { text: "# T\n" }],
				["stale_report", { now: NOW }],
				["apply_migration_fixes", { target: "0.3", dry_run: true }],
				["apply_lint_fixes", { dry_run: true }],
				["apply_generated_stamps", { ids: [], dry_run: true }],
				["get_concept", { id: "metrics/rooted" }],
				["concept_neighbors", { id: "metrics/rooted" }],
			];
			for (const [tool, args] of calls) {
				const result = yield* harness.callTool(tool, args);
				assert.notOk(result.isError, tool);
				assert.strictEqual(out(result).ok, true, tool);
			}
		}).pipe(Effect.scoped),
	);

	it.effect(
		"validate_bundle and stale_report with all: true carry no ok: a report has none, a refusal says false",
		() =>
			Effect.gen(function* () {
				const root = yield* copyMountedSetProject();
				const harness = yield* makeHarness(root);
				yield* harness.initialize;
				for (const [tool, args] of [
					["validate_bundle", { now: NOW }],
					["validate_bundle", { all: true, now: NOW }],
					["stale_report", { all: true, now: NOW }],
				] as const) {
					const result = yield* harness.callTool(tool, args);
					assert.notOk(result.isError, tool);
					assert.notProperty(out(result), "ok", tool);
					assert.isArray(out(result).bundles, tool);
				}
				// the same tools refuse with ok === false
				for (const tool of ["validate_bundle", "stale_report"]) {
					const refused = yield* harness.callTool(tool, { all: true, bundle: "infra" });
					assert.strictEqual(out(refused).ok, false, tool);
				}
			}).pipe(Effect.scoped),
	);
});
