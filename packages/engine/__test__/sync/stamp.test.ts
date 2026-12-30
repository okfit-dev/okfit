import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import type { ConceptId } from "@okfit/core";
import { DateTime, Effect, FileSystem, Layer, Option } from "effect";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { SkipReason, planSync } from "../../src/sync/run.js";
import { syncSkipText } from "../../src/sync/skipText.js";
import { stampConcepts } from "../../src/sync/stamp.js";
import { entryOf } from "../utils/entry.js";
import { TestPlatform } from "../utils/platform.js";

const AT = "2026-06-01T08:00:00Z";
const NOW = DateTime.makeUnsafe("2026-07-01T00:00:00Z");

const ids = (...names: ReadonlyArray<string>) => new Set(names as ReadonlyArray<ConceptId>);
const text = (title: string) =>
	`---\ntype: Module\ntitle: ${title}\ngenerated:\n  by: human:ada\n  at: 2026-01-01T00:00:00Z\n---\n\n# ${title}\n\nBody.\n`;

/** A bundle of `a`, `b` and `c`, each unstamped, and the paths whose history was asked for. `onHistory` runs on each question. */
const bundled = (onHistory: (path: string) => Promise<void> = async () => {}) =>
	Effect.gen(function* () {
		const root = yield* Effect.acquireRelease(
			Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-stamp-"))),
			(made) => Effect.promise(() => rm(made, { recursive: true, force: true })),
		);
		for (const name of ["a", "b", "c"]) {
			yield* Effect.promise(() => writeFile(join(root, `${name}.md`), text(name.toUpperCase())));
		}
		const asked: Array<string> = [];
		const git = Git.layerTest({
			repoRoot: () => Effect.succeed(root),
			show: (_cwd: string, _ref: string, path: string) =>
				Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					return Option.some(yield* fs.readFileString(join(root, path)));
				}).pipe(Effect.provide(TestPlatform), Effect.orDie),
		});
		const history = Layer.succeed(GitHistory, {
			pathLog: (_root: string, path: string) =>
				Effect.promise(async () => {
					asked.push(path);
					await onHistory(join(root, path));
					return [
						{
							sha: "0123456789abcdef0123456789abcdef01234567",
							path,
							authoredAt: DateTime.makeUnsafe(AT),
							committedAt: DateTime.makeUnsafe(AT),
							authorName: "Author",
							authorEmail: "author@example.com",
						},
					];
				}),
		} as unknown as GitHistory["Service"]);
		const read = (name: string) => Effect.promise(() => readFile(join(root, `${name}.md`), "utf8"));
		return { root, asked, read, layer: Layer.mergeAll(git, history, TestPlatform) };
	});

describe("stampConcepts", () => {
	it.effect("stamps the named concepts alone, and asks history about no other", () =>
		Effect.gen(function* () {
			const { root, asked, read, layer } = yield* bundled();
			const done = yield* stampConcepts({
				entry: entryOf(root, "read-write"),
				concepts: ids("a", "b"),
				now: NOW,
				dryRun: false,
			}).pipe(Effect.provide(layer));
			assert.deepStrictEqual(done, {
				stamped: ["a", "b"].map((id) => ({ id, path: `${id}.md`, generatedAt: AT })),
				unchanged: [],
				skipped: [],
				drifts: [],
			});
			assert.deepStrictEqual([...new Set(asked)], ["a.md", "b.md"]);
			assert.include(yield* read("a"), `at: ${AT}`);
			assert.strictEqual(yield* read("c"), text("C"));
		}).pipe(Effect.scoped),
	);

	it.effect("a file that changes or becomes a link after the plan is skipped, and the others are written", () =>
		Effect.gen(function* () {
			let raced = false;
			const { root, read, layer } = yield* bundled(async (path) => {
				// The bundle is loaded and the plan is being made: `a` is edited, `b` turns into a link to `c`.
				if (raced || !path.endsWith("c.md")) return;
				raced = true;
				await writeFile(join(root, "a.md"), `${text("A")}More.\n`);
				await rm(join(root, "b.md"));
				await symlink("c.md", join(root, "b.md"));
			});
			const done = yield* stampConcepts({
				entry: entryOf(root, "read-write"),
				concepts: ids("a", "b", "c"),
				now: NOW,
				dryRun: false,
			}).pipe(Effect.provide(layer));
			assert.deepStrictEqual(
				done.stamped.map(({ id }) => id),
				["c"],
			);
			assert.deepStrictEqual(done.skipped.map(({ id }) => id).sort(), ["a", "b"]);
			assert.strictEqual(yield* read("a"), `${text("A")}More.\n`);
			assert.include(yield* read("c"), `at: ${AT}`);
		}).pipe(Effect.scoped),
	);

	it.effect("a concept the plan's read of the bundle no longer holds is skipped, not left out", () =>
		Effect.gen(function* () {
			const { root, layer } = yield* bundled();
			const done = yield* stampConcepts({
				entry: entryOf(root, "read-write"),
				concepts: ids("gone"),
				now: NOW,
				dryRun: false,
			}).pipe(Effect.provide(layer));
			assert.deepStrictEqual(done.skipped, [{ id: "gone", reason: "changed-during-read" }]);
		}).pipe(Effect.scoped),
	);

	it.effect("refuses a read-only bundle before it asks anything; a dry run of it writes nothing", () =>
		Effect.gen(function* () {
			const { root, asked, read, layer } = yield* bundled();
			const options = { entry: entryOf(root, "read"), concepts: ids("a"), now: NOW };
			const error = yield* stampConcepts({ ...options, dryRun: false }).pipe(Effect.provide(layer), Effect.flip);
			assert.strictEqual(error._tag, "BundleReadOnlyError");
			assert.deepStrictEqual(asked, []);
			const plan = yield* stampConcepts({ ...options, dryRun: true }).pipe(Effect.provide(layer));
			assert.lengthOf(plan.stamped, 1);
			assert.strictEqual(yield* read("a"), text("A"));
		}).pipe(Effect.scoped),
	);
});

describe("planSync with concepts", () => {
	it.effect("narrows generated mode only: log mode still dates every concept", () =>
		Effect.gen(function* () {
			const { root, asked, layer } = yield* bundled();
			const entry = entryOf(root, "read-write");
			const plan = yield* planSync({
				bundleRoot: root,
				entry,
				config: entry.config,
				modes: new Set(["generated", "log"] as const),
				dryRun: true,
				concepts: ids("a"),
			}).pipe(Effect.provide(layer));
			assert.deepStrictEqual(plan.result.generated.written, ["a"]);
			assert.deepStrictEqual([...new Set(asked)], ["a.md", "b.md", "c.md"]);
		}).pipe(Effect.scoped),
	);
});

describe("syncSkipText", () => {
	it("words every reason, and ends with what the caller does to sync again", () => {
		for (const reason of SkipReason.literals) {
			const said = syncSkipText({ id: "a", reason }, "call the tool again");
			assert.isAbove(said.length, 0, reason);
			assert.notInclude(said, "run okfit sync again", reason);
		}
		assert.include(syncSkipText({ id: "a", reason: "dirty" }), "run okfit sync again");
		assert.include(syncSkipText({ id: "a", reason: "dirty" }, "call the tool again"), "call the tool again");
	});
});
