import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { OkfitConfig } from "@okfit/core";
import { DateTime, Effect, Layer } from "effect";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { applySyncPlan, planSync, runSync } from "../../src/sync/run.js";
import { writeConfined } from "../../src/sync/write.js";
import { entryOf } from "../utils/entry.js";
import { TestPlatform } from "../utils/platform.js";

/**
 * #534: no sync writer writes through a symbolic link. Real files and real links in a temp directory, since the rule
 * is the kit's own confinement over a real file system (the memfs doubles cover the read side in index.test.ts).
 */

const STAMP = DateTime.makeUnsafe("2026-09-16T10:00:00Z");
const gitEnv = GitFixture.envOver(process.env, { strict: true });
const git = (cwd: string, args: ReadonlyArray<string>): string =>
	execFileSync("git", [...args], { cwd, env: gitEnv, encoding: "utf8" });
const live = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));

const CONCEPT = (title: string): string =>
	`---\ntype: Module\ntitle: ${title}\ngenerated:\n  by: human:ada\n---\n\n# ${title}\n`;

/** A git repository with an `okf/` bundle, a real temp path, removed with `done`. */
const repo = Effect.acquireRelease(
	Effect.promise(async () => {
		const root = await realpath(await mkdtemp(join(tmpdir(), "okfit-sync-links-")));
		git(root, ["init", "-q", "-b", "main"]);
		git(root, ["config", "user.name", "Ada"]);
		git(root, ["config", "user.email", "ada@example.com"]);
		git(root, ["config", "commit.gpgsign", "false"]);
		await mkdir(join(root, "okf"));
		await writeFile(join(root, "okf", "index.md"), "# Index\n");
		return root;
	}),
	(root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
);

const outsideDir = Effect.acquireRelease(
	Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-sync-links-outside-"))),
	(dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
);

const isLink = (path: string) => Effect.promise(() => lstat(path)).pipe(Effect.map((stat) => stat.isSymbolicLink()));

describe("sync never writes through a link (#534)", () => {
	for (const dryRun of [false, true]) {
		it.effect(`skips an alias concept as symlinked and stamps the file it points to as itself (dryRun ${dryRun})`, () =>
			Effect.scoped(
				Effect.gen(function* () {
					const root = yield* repo;
					const real = join(root, "okf", "real.md");
					const alias = join(root, "okf", "alias.md");
					yield* Effect.promise(() => writeFile(real, CONCEPT("Real")));
					yield* Effect.promise(() => symlink("real.md", alias));
					git(root, ["add", "okf/real.md", "okf/alias.md"]);
					const result = yield* runSync({
						bundleRoot: join(root, "okf"),
						entry: entryOf(join(root, "okf"), "read-write"),
						config: OkfitConfig.DEFAULTS,
						modes: new Set(["generated"]),
						dryRun,
						staged: { at: STAMP },
					});
					// Control: the real file, reached under its own name, is stamped (planned under a dry run).
					assert.deepStrictEqual(result.generated.written, ["real"]);
					assert.deepStrictEqual(result.generated.skipped, [{ id: "alias", reason: "symlinked" }]);
					const text = yield* Effect.promise(() => readFile(real, "utf8"));
					assert.strictEqual(text.includes("at: 2026-09-16T10:00:00Z"), !dryRun);
					// Stamped once, as itself: never a second time under the alias's name.
					assert.strictEqual(text.split("at: 2026-09-16T10:00:00Z").length - 1, dryRun ? 0 : 1);
					assert.isTrue(yield* isLink(alias));
					assert.strictEqual(yield* Effect.promise(() => readlink(alias)), "real.md");
				}).pipe(Effect.provide(live)),
			),
		);
	}

	for (const dryRun of [false, true]) {
		it.effect(
			`skips a subdirectory index.md that links to a file inside the bundle as symlinked (dryRun ${dryRun})`,
			() =>
				Effect.scoped(
					Effect.gen(function* () {
						const root = yield* repo;
						yield* Effect.promise(async () => {
							await mkdir(join(root, "okf", "linked"));
							await mkdir(join(root, "okf", "plain"));
							await writeFile(join(root, "okf", "elsewhere.md"), "# Stale\n");
							await symlink("../elsewhere.md", join(root, "okf", "linked", "index.md"));
							await writeFile(join(root, "okf", "linked", "a.md"), CONCEPT("A"));
							await writeFile(join(root, "okf", "plain", "b.md"), CONCEPT("B"));
						});
						git(root, ["add", "okf/linked/a.md", "okf/plain/b.md"]);
						const result = yield* runSync({
							bundleRoot: join(root, "okf"),
							entry: entryOf(join(root, "okf"), "read-write"),
							config: OkfitConfig.DEFAULTS,
							modes: new Set(["index"]),
							dryRun,
							staged: { at: STAMP },
						});
						assert.deepStrictEqual(result.index.skipped, [{ id: "linked/index.md", reason: "symlinked" }]);
						// Control: the plain sibling's index is written (planned under a dry run).
						assert.include(result.index.written, "plain/index.md");
						assert.strictEqual(
							yield* Effect.promise(() => readFile(join(root, "okf", "elsewhere.md"), "utf8")),
							"# Stale\n",
						);
						assert.isTrue(yield* isLink(join(root, "okf", "linked", "index.md")));
					}).pipe(Effect.provide(live)),
				),
		);
	}

	describe("a file swapped for a link after the plan was made", () => {
		const planAndSwap = (kind: "outside" | "inside") =>
			Effect.scoped(
				Effect.gen(function* () {
					const root = yield* repo;
					const outside = yield* outsideDir;
					const sub = join(root, "okf", "sub");
					const index = join(sub, "index.md");
					const stale = "# Stale\n";
					yield* Effect.promise(async () => {
						await mkdir(sub);
						await writeFile(join(sub, "a.md"), CONCEPT("A"));
						await writeFile(index, stale);
					});
					// `--only index` runs no git, so the plan needs no commit.
					const plan = yield* planSync({
						bundleRoot: join(root, "okf"),
						entry: entryOf(join(root, "okf"), "read-write"),
						config: OkfitConfig.DEFAULTS,
						modes: new Set(["index"]),
						dryRun: false,
					});
					assert.include(plan.result.index.written, "sub/index.md");
					// The link's destination holds the very text the plan was built from, so the stale check cannot tell.
					const destination = kind === "outside" ? join(outside, "index.md") : join(root, "okf", "copy.md");
					yield* Effect.promise(async () => {
						await writeFile(destination, stale);
						await rm(index);
						await symlink(destination, index);
					});
					const result = yield* applySyncPlan(plan);
					assert.strictEqual(yield* Effect.promise(() => readFile(destination, "utf8")), stale);
					assert.isTrue(yield* isLink(index));
					assert.notInclude(result.index.written, "sub/index.md");
					assert.deepStrictEqual(
						result.index.skipped.filter((entry) => entry.id === "sub/index.md"),
						[{ id: "sub/index.md", reason: kind === "outside" ? "symlink-escape" : "symlinked" }],
					);
					// Control: the plan's other writes still land.
					assert.include(result.index.written, "index.md");
				}).pipe(Effect.provide(live)),
			);
		it.effect("refuses a link out of the bundle and reports it as symlink-escape", () => planAndSwap("outside"));
		it.effect("refuses a link that stays inside the bundle and reports it as symlinked", () => planAndSwap("inside"));

		it.effect("a --staged run does not git add a file whose write was refused, and still adds the others", () =>
			Effect.scoped(
				Effect.gen(function* () {
					const root = yield* repo;
					const outside = yield* outsideDir;
					const a = join(root, "okf", "a.md");
					const b = join(root, "okf", "b.md");
					yield* Effect.promise(async () => {
						await writeFile(a, CONCEPT("A"));
						await writeFile(b, CONCEPT("B"));
					});
					git(root, ["add", "okf/a.md", "okf/b.md"]);
					const plan = yield* planSync({
						bundleRoot: join(root, "okf"),
						entry: entryOf(join(root, "okf"), "read-write"),
						config: OkfitConfig.DEFAULTS,
						modes: new Set(["generated"]),
						dryRun: false,
						staged: { at: STAMP },
					});
					assert.deepStrictEqual(plan.result.generated.written, ["a", "b"]);
					const destination = join(outside, "b.md");
					yield* Effect.promise(async () => {
						await writeFile(destination, await readFile(b, "utf8"));
						await rm(b);
						await symlink(destination, b);
					});
					const result = yield* applySyncPlan(plan);
					assert.deepStrictEqual(result.generated.written, ["a"]);
					assert.deepStrictEqual(result.generated.skipped, [{ id: "b", reason: "symlink-escape" }]);
					// Control: the written file's stamp is staged. The refused one is not re-added as a link (mode 120000).
					assert.include(git(root, ["show", ":okf/a.md"]), "at: 2026-09-16T10:00:00Z");
					assert.match(git(root, ["ls-files", "-s", "okf/b.md"]), /^100644 /);
				}).pipe(Effect.provide(live)),
			),
		);
	});
});

describe("writeConfined (#534)", () => {
	const withRoot = <A, E, R>(use: (root: string, outside: string) => Effect.Effect<A, E, R>) =>
		Effect.scoped(
			Effect.gen(function* () {
				const root = yield* Effect.acquireRelease(
					Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "okfit-write-confined-")))),
					(dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
				);
				const outside = yield* outsideDir;
				return yield* use(root, outside);
			}),
		).pipe(Effect.provide(TestPlatform));

	it.effect("control: a regular file under the root is replaced", () =>
		withRoot((root) =>
			Effect.gen(function* () {
				const target = join(root, "a.md");
				yield* Effect.promise(() => writeFile(target, "old\n"));
				assert.strictEqual(yield* writeConfined(root, target, "new\n"), undefined);
				assert.strictEqual(yield* Effect.promise(() => readFile(target, "utf8")), "new\n");
			}),
		),
	);

	it.effect("refuses a link out of the root, leaving the link and its destination as they were", () =>
		withRoot((root, outside) =>
			Effect.gen(function* () {
				const target = join(root, "a.md");
				const destination = join(outside, "a.md");
				yield* Effect.promise(async () => {
					await writeFile(destination, "outside\n");
					await symlink(destination, target);
				});
				assert.strictEqual(yield* writeConfined(root, target, "new\n"), "symlink-escape");
				assert.strictEqual(yield* Effect.promise(() => readFile(destination, "utf8")), "outside\n");
				assert.isTrue(yield* isLink(target));
			}),
		),
	);

	it.effect("refuses a link that stays inside the root as symlinked", () =>
		withRoot((root) =>
			Effect.gen(function* () {
				const real = join(root, "real.md");
				const target = join(root, "a.md");
				yield* Effect.promise(async () => {
					await writeFile(real, "real\n");
					await symlink(real, target);
				});
				assert.strictEqual(yield* writeConfined(root, target, "new\n"), "symlinked");
				assert.strictEqual(yield* Effect.promise(() => readFile(real, "utf8")), "real\n");
			}),
		),
	);

	it.effect("refuses a dangling link without creating what it points at", () =>
		withRoot((root, outside) =>
			Effect.gen(function* () {
				const target = join(root, "a.md");
				const destination = join(outside, "missing.md");
				yield* Effect.promise(() => symlink(destination, target));
				assert.strictEqual(yield* writeConfined(root, target, "new\n"), "symlink-escape");
				const exists = yield* Effect.promise(() =>
					lstat(destination).then(
						() => true,
						() => false,
					),
				);
				assert.isFalse(exists);
			}),
		),
	);

	it.effect("refuses a file under a directory that is a link out of the root", () =>
		withRoot((root, outside) =>
			Effect.gen(function* () {
				yield* Effect.promise(async () => {
					await mkdir(join(outside, "dir"));
					await symlink(join(outside, "dir"), join(root, "dir"));
				});
				assert.strictEqual(yield* writeConfined(root, join(root, "dir", "a.md"), "new\n"), "symlink-escape");
				const written = yield* Effect.promise(() =>
					readFile(join(outside, "dir", "a.md"), "utf8").then(
						() => true,
						() => false,
					),
				);
				assert.isFalse(written);
			}),
		),
	);

	it.effect("a symlinked bundle root is fine: the files under it are written", () =>
		withRoot((root, outside) =>
			Effect.gen(function* () {
				const linkedRoot = join(outside, "root-link");
				yield* Effect.promise(() => symlink(root, linkedRoot));
				yield* Effect.promise(() => writeFile(join(root, "a.md"), "old\n"));
				assert.strictEqual(yield* writeConfined(linkedRoot, join(linkedRoot, "a.md"), "new\n"), undefined);
				assert.strictEqual(yield* Effect.promise(() => readFile(join(root, "a.md"), "utf8")), "new\n");
			}),
		),
	);
});
