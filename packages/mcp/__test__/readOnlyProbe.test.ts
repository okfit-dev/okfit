import { appendFileSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeHarness } from "./utils/harness.js";
import { MOUNTED_ROOTED, copyMigratableSetProject } from "./utils/migrationProject.js";
import { treeDigest } from "./utils/treeDigest.js";

const NOW = "2026-10-01T00:00:00Z";

/** Every tool called with `bundle: "infra"` (the read-only mounted bundle), plus the `all: true` reports. */
const CALLS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
	["describe_vocabulary", { bundle: "infra" }],
	["find_style_rules", { bundle: "infra", word: "simply" }],
	["list_concepts", { bundle: "infra" }],
	["get_concept", { bundle: "infra", id: "decisions/shared" }],
	["concept_neighbors", { bundle: "infra", id: "decisions/shared" }],
	["stale_report", { bundle: "infra", now: NOW }],
	["stale_report", { all: true, now: NOW }],
	["validate_bundle", { bundle: "infra", now: NOW, target: "0.3" }],
	[
		"validate_bundle",
		{
			bundle: "infra",
			now: NOW,
			documents: [{ path: "metrics/unsaved.md", text: "---\ntype: Metric\ntitle: U\ndescription: d\n---\n\n# U\n" }],
		},
	],
	["validate_bundle", { all: true, now: NOW }],
	["lint_text", { bundle: "infra", path: "decisions/shared.md", text: "# T\n\nText. \n" }],
	["apply_migration_fixes", { bundle: "infra", target: "0.3", dry_run: true }],
	["apply_migration_fixes", { bundle: "infra", target: "0.3" }],
	["apply_lint_fixes", { bundle: "infra", dry_run: true }],
	["apply_lint_fixes", { bundle: "infra" }],
	// Its dry run asks git, and this checkout is no repository: applyGeneratedStamps.test.ts has it.
	["apply_generated_stamps", { bundle: "infra", ids: ["decisions/shared"] }],
];

describe("no tool changes a read-only mounted bundle", () => {
	it.effect("the digest helper sees a changed byte and an added file (positive control)", () =>
		Effect.gen(function* () {
			const root = yield* copyMigratableSetProject;
			const file = `${root}/mounts/knowledge/infra/${MOUNTED_ROOTED.infra}`;
			const dir = `${root}/mounts/knowledge`;
			const before = yield* treeDigest(dir);
			assert.strictEqual(yield* treeDigest(dir), before, "the digest is stable over an untouched tree");
			const original = readFileSync(file, "utf8");
			appendFileSync(file, " ");
			const changed = yield* treeDigest(dir);
			assert.notStrictEqual(changed, before, "a one-byte change must change the digest");
			writeFileSync(file, original);
			assert.strictEqual(yield* treeDigest(dir), before, "restoring the byte restores the digest");
			writeFileSync(`${dir}/infra/added.md`, "x");
			assert.notStrictEqual(yield* treeDigest(dir), before, "an added file must change the digest");
			rmSync(`${dir}/infra/added.md`);
			assert.strictEqual(yield* treeDigest(dir), before, "removing the added file restores the digest");
			rmSync(file);
			assert.notStrictEqual(yield* treeDigest(dir), before, "a removed file must change the digest");
			writeFileSync(file, original);
			// A link is digested by its target string and never followed.
			writeFileSync(`${root}/elsewhere.md`, "one");
			symlinkSync(`${root}/elsewhere.md`, `${dir}/infra/link.md`);
			const linked = yield* treeDigest(dir);
			assert.notStrictEqual(linked, before, "an added link must change the digest");
			writeFileSync(`${root}/elsewhere.md`, "two");
			assert.strictEqual(yield* treeDigest(dir), linked, "a link's target is not part of the tree");
			rmSync(`${dir}/infra/link.md`);
			symlinkSync(`${root}/other.md`, `${dir}/infra/link.md`);
			assert.notStrictEqual(yield* treeDigest(dir), linked, "a retargeted link must change the digest");
		}).pipe(Effect.scoped),
	);

	it.effect(
		"every tool, called on infra or over all, leaves the read-only checkout byte-identical",
		() =>
			Effect.gen(function* () {
				const root = yield* copyMigratableSetProject;
				const harness = yield* makeHarness(root);
				yield* harness.initialize;
				const dir = `${root}/mounts/knowledge`;
				const before = yield* treeDigest(dir);
				for (const [name, args] of CALLS) {
					const result = yield* harness.callTool(name, args);
					const label = `${name} ${JSON.stringify(args)}`;
					const refusedWrite = name === "apply_migration_fixes" && args.dry_run !== true;
					if (refusedWrite) {
						assert.isTrue(result.isError, `${label} must be refused`);
						assert.include(result.content[0]?.text ?? "", "read-only", label);
					} else assert.notOk(result.isError, `${label}: ${result.content[0]?.text}`);
					assert.strictEqual(yield* treeDigest(dir), before, `${label} changed the read-only checkout`);
				}
				// Resources serve the own bundle only: reading each listed one, and asking for a concept of the mounted bundle, leaves it as it was.
				for (const resource of yield* harness.listResources) {
					yield* harness.readResource(resource.uri);
					assert.strictEqual(yield* treeDigest(dir), before, `reading ${resource.uri} changed the read-only checkout`);
				}
				const mounted = yield* harness.sendRequest("resources/read", { uri: "okf://concept/decisions/shared" });
				assert.isDefined(mounted.error, "a mounted bundle's concept is not a resource");
				assert.strictEqual(
					yield* treeDigest(dir),
					before,
					"asking for a mounted concept changed the read-only checkout",
				);
			}).pipe(Effect.scoped),
		30_000,
	);
});
