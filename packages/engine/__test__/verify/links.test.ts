import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import type { MemoryFileSystemInterleave } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import type { ActorPattern } from "@okfit/core";
import { OkfitConfig } from "@okfit/core";
import type { Path } from "effect";
import { DateTime, Effect, FileSystem, Layer } from "effect";
import { runRevoke, runRevokeIds, runVerify, runVerifyBatch, runVerifyIds } from "../../src/verify/run.js";
import { ROOT, seedPlatform } from "../utils/bundle.js";
import { entryOf } from "../utils/entry.js";
import { identityConfigGet } from "../utils/gitIdentity.js";
import { TestPlatform } from "../utils/platform.js";

/**
 * #534: no verify writer writes through a link. Real files and a real in-bundle link in a temp directory; the alias is
 * a concept of its own, and verifying it must neither write through it nor record a verification on the file it names.
 */

const AT = DateTime.makeUnsafe("2026-09-16T12:00:00Z");
const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
	types: { Decision: { require_verified: true } },
	actors: { humans: ["human:ada" as ActorPattern] },
	extensions: {},
});
const platform = Layer.mergeAll(Git.layerTest({ configGet: identityConfigGet }), TestPlatform);
const TestPlatformDigest = NodeCrypto.layerDigest;
const DECISION = "---\ntype: Decision\ntitle: Real\n---\n\n# Real\n";
const VERIFIED = "verified:\n  - by: human:ada\n    at: 2026-09-01T00:00:00Z\n";

/** A bundle with `real.md` and `alias.md -> real.md`, removed afterwards. */
const withAlias = <A, E, R>(
	use: (root: string, files: { readonly real: string; readonly alias: string }) => Effect.Effect<A, E, R>,
	real: string = DECISION,
) =>
	Effect.acquireUseRelease(
		Effect.promise(async () => {
			const root = await realpath(await mkdtemp(join(tmpdir(), "okfit-verify-links-")));
			await writeFile(join(root, "real.md"), real);
			await symlink("real.md", join(root, "alias.md"));
			return root;
		}),
		(root) => use(root, { real: join(root, "real.md"), alias: join(root, "alias.md") }),
		(root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
	).pipe(Effect.provide(platform));

const options = (root: string, dryRun: boolean) => ({
	bundleRoot: root,
	entry: entryOf(root, "read-write"),
	projectRoot: root,
	config,
	at: AT,
	dryRun,
});
const unchanged = (file: string, text: string) =>
	Effect.promise(() => readFile(file, "utf8")).pipe(Effect.map((now) => assert.strictEqual(now, text)));

describe("verify never writes through a link (#534)", () => {
	for (const dryRun of [false, true]) {
		it.effect(
			`refuses to verify an alias, leaves the file it points to alone, and verifies that file as itself (dryRun ${dryRun})`,
			() =>
				withAlias((root, files) =>
					Effect.gen(function* () {
						const refusal = yield* Effect.flip(runVerify({ ...options(root, dryRun), id: "alias" }));
						assert.strictEqual(refusal._tag, "VerifyConceptNotFoundError");
						if (refusal._tag === "VerifyConceptNotFoundError") assert.strictEqual(refusal.reason, "symlinked");
						yield* unchanged(files.real, DECISION);
						assert.isTrue((yield* Effect.promise(() => lstat(files.alias))).isSymbolicLink());
						// Control: the same call by the file's own id succeeds, and writes unless it is a dry run.
						const verified = yield* runVerify({ ...options(root, dryRun), id: "real" });
						assert.strictEqual(verified.id, "real");
						const text = yield* Effect.promise(() => readFile(files.real, "utf8"));
						assert.strictEqual(text.includes("by: human:ada"), !dryRun);
					}),
				),
		);
	}

	it.effect("an id list skips the alias as symlinked and verifies the file it points to once", () =>
		withAlias((root, files) =>
			Effect.gen(function* () {
				const result = yield* runVerifyIds({ ...options(root, false), ids: ["alias", "real"] });
				assert.deepStrictEqual(result.skipped, [{ id: "alias", reason: "symlinked" }]);
				assert.deepStrictEqual(
					result.verified.map((entry) => entry.id),
					["real"],
				);
				const text = yield* Effect.promise(() => readFile(files.real, "utf8"));
				assert.strictEqual(text.split("  - by: human:ada").length - 1, 1);
				assert.isTrue((yield* Effect.promise(() => lstat(files.alias))).isSymbolicLink());
			}),
		),
	);

	it.effect("a batch skips the alias as symlinked and still verifies the file it points to", () =>
		withAlias((root, files) =>
			Effect.gen(function* () {
				const result = yield* runVerifyBatch({ ...options(root, false), types: [] });
				assert.deepStrictEqual(result.skipped, [{ id: "alias", reason: "symlinked" }]);
				assert.deepStrictEqual(
					result.verified.map((entry) => entry.id),
					["real"],
				);
				const text = yield* Effect.promise(() => readFile(files.real, "utf8"));
				assert.strictEqual(text.split("  - by: human:ada").length - 1, 1);
			}),
		),
	);

	it.effect("revoking an alias is refused, and the file it points to keeps its verification", () =>
		withAlias(
			(root, files) =>
				Effect.gen(function* () {
					const base = {
						bundleRoot: root,
						entry: entryOf(root, "read-write"),
						projectRoot: root,
						config,
						dryRun: false,
					};
					const one = yield* Effect.flip(runRevoke({ ...base, id: "alias" }));
					assert.strictEqual(one._tag, "VerifyConceptNotFoundError");
					const many = yield* Effect.flip(runRevokeIds({ ...base, ids: ["real", "alias"] }));
					assert.strictEqual(many._tag, "VerifyConceptNotFoundError");
					yield* unchanged(files.real, `---\ntype: Decision\ntitle: Real\n${VERIFIED}---\n\n# Real\n`);
					// Control: the file's own id revokes.
					const revoked = yield* runRevoke({ ...base, id: "real" });
					assert.deepStrictEqual(revoked.removed, ["2026-09-01T00:00:00Z"]);
					yield* unchanged(files.real, DECISION);
				}),
			`---\ntype: Decision\ntitle: Real\n${VERIFIED}---\n\n# Real\n`,
		),
	);

	it.effect("a file under a directory that is a link is refused too", () =>
		Effect.acquireUseRelease(
			Effect.promise(async () => {
				const root = await realpath(await mkdtemp(join(tmpdir(), "okfit-verify-links-")));
				await mkdir(join(root, "real"));
				await writeFile(join(root, "real", "a.md"), DECISION);
				await symlink("real", join(root, "alias"));
				return root;
			}),
			(root) =>
				Effect.gen(function* () {
					// The walker never enters a linked directory, so the file is not a concept at all: not-a-concept, nothing written.
					const refusal = yield* Effect.flip(runVerify({ ...options(root, false), id: "alias/a" }));
					assert.strictEqual(refusal._tag, "VerifyConceptNotFoundError");
					yield* unchanged(join(root, "real", "a.md"), DECISION);
				}),
			(root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
		).pipe(Effect.provide(platform)),
	);
});

describe("verify reads the file it edits confined (#524)", () => {
	const target = `${ROOT}/decisions/d.md`;
	const seed = { [target]: DECISION, "/outside/d.md": DECISION };
	const memPlatform = (layer: Layer.Layer<FileSystem.FileSystem | Path.Path>) =>
		Layer.mergeAll(Git.layerTest({ configGet: identityConfigGet }), layer, TestPlatformDigest);

	it.effect(
		"a file swapped for a link out between the load and the read is refused by the read itself (a dry run writes nothing)",
		() => {
			// The load opens the file first, so the read under test is the second `open`.
			const swap = MemoryFileSystem.interleave(
				(fs) =>
					Effect.gen(function* () {
						yield* fs.remove(target);
						yield* fs.symlink("/outside/d.md", target);
					}),
				{ path: target, nth: 2 },
			);
			return Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const refusal = yield* Effect.flip(runVerify({ ...options(ROOT, true), id: "decisions/d" }));
				assert.strictEqual(swap.ran, 1, "the swap must have run");
				assert.strictEqual(refusal._tag, "VerifyConceptNotFoundError");
				assert.strictEqual(yield* fs.readFileString("/outside/d.md"), DECISION);
			}).pipe(Effect.provide(memPlatform(seedPlatform(seed, { open: swap }))));
		},
	);

	it.effect("control: with nothing swapping, the same verify reads and writes the file", () => {
		const swap = MemoryFileSystem.interleave(() => Effect.void, { path: target, nth: 2 });
		return Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const result = yield* runVerify({ ...options(ROOT, false), id: "decisions/d" });
			assert.strictEqual(swap.ran, 1, "the read was reached, and nothing was swapped");
			assert.strictEqual(result.id, "decisions/d");
			assert.include(yield* fs.readFileString(target), "by: human:ada");
			assert.strictEqual(yield* fs.readFileString("/outside/d.md"), DECISION);
		}).pipe(Effect.provide(memPlatform(seedPlatform(seed, { open: swap }))));
	});
});

describe("a link that appears after the verify plan moves that file to skipped (#534)", () => {
	// The first `rename` is the atomic replacement of the first written file: run `swap` just before it, so the second
	// file is a link by the time its own write is reached. The interleave sits in `layerFaulty` over the real file system.
	const swapBeforeFirstRename = (swap: MemoryFileSystemInterleave) =>
		Effect.provide(MemoryFileSystem.layerFaulty({ rename: swap }));
	const swapping = (swap: () => Promise<void>) => MemoryFileSystem.interleave(() => Effect.promise(swap));
	const withTwo = <A, E, R>(use: (root: string, outside: string) => Effect.Effect<A, E, R>, text: string = DECISION) =>
		Effect.acquireUseRelease(
			Effect.promise(async () => {
				const root = await realpath(await mkdtemp(join(tmpdir(), "okfit-verify-swap-")));
				await writeFile(join(root, "a.md"), text);
				await writeFile(join(root, "b.md"), text);
				await writeFile(join(root, "..", `${root.split("/").pop()}-outside.md`), "outside\n");
				return root;
			}),
			(root) => use(root, join(root, "..", `${root.split("/").pop()}-outside.md`)),
			(root) =>
				Effect.promise(() =>
					Promise.all([
						rm(root, { recursive: true, force: true }),
						rm(join(root, "..", `${root.split("/").pop()}-outside.md`), { force: true }),
					]),
				),
		).pipe(Effect.provide(platform));
	const swapB = (root: string, outside: string) => async () => {
		await rm(join(root, "b.md"));
		await symlink(outside, join(root, "b.md"));
	};
	// The same swap to a file that stays inside the bundle: an alias.
	const swapBToA = (root: string) => async () => {
		await rm(join(root, "b.md"));
		await symlink("a.md", join(root, "b.md"));
	};

	const cases = [
		["a batch", (root: string) => runVerifyBatch({ ...options(root, false), types: [] })],
		["an id list", (root: string) => runVerifyIds({ ...options(root, false), ids: ["a", "b"] })],
	] as const;
	for (const [name, run] of cases) {
		it.effect(
			`${name}: a file swapped for a link out of the bundle is skipped as symlink-escape, the other is written, nothing is thrown`,
			() =>
				withTwo((root, outside) =>
					Effect.gen(function* () {
						const swap = swapping(swapB(root, outside));
						const result = yield* run(root).pipe(swapBeforeFirstRename(swap));
						assert.strictEqual(swap.ran, 1, "the swap must have run");
						assert.deepStrictEqual(
							result.verified.map((entry) => entry.id),
							["a"],
						);
						assert.deepStrictEqual(
							result.skipped.filter((entry) => entry.id === "b"),
							[{ id: "b", reason: "symlink-escape" }],
						);
						assert.include(yield* Effect.promise(() => readFile(join(root, "a.md"), "utf8")), "by: human:ada");
						yield* unchanged(outside, "outside\n");
					}),
				),
		);
		it.effect(`${name}: a file swapped for a link that stays inside the bundle is skipped as symlinked`, () =>
			withTwo((root, outside) =>
				Effect.gen(function* () {
					const swap = swapping(swapBToA(root));
					const result = yield* run(root).pipe(swapBeforeFirstRename(swap));
					assert.strictEqual(swap.ran, 1, "the swap must have run");
					assert.deepStrictEqual(
						result.skipped.filter((entry) => entry.id === "b"),
						[{ id: "b", reason: "symlinked" }],
					);
					assert.isTrue((yield* Effect.promise(() => lstat(join(root, "b.md")))).isSymbolicLink());
					yield* unchanged(outside, "outside\n");
				}),
			),
		);
		it.effect(`${name}, control: with nothing swapped both files are written`, () =>
			withTwo((root) =>
				Effect.gen(function* () {
					const swap = swapping(() => Promise.resolve());
					const result = yield* run(root).pipe(swapBeforeFirstRename(swap));
					assert.strictEqual(swap.ran, 1, "the write was reached, and nothing was swapped");
					assert.deepStrictEqual(
						result.verified.map((entry) => entry.id),
						["a", "b"],
					);
				}),
			),
		);
	}

	const VERIFIED_DECISION = `---\ntype: Decision\ntitle: Real\n${VERIFIED}---\n\n# Real\n`;
	const revokeIds = (root: string) => runRevokeIds({ ...options(root, false), ids: ["a", "b"] });

	it.effect(
		"a revoke id list: a file swapped for a link out of the bundle is skipped as symlink-escape, the other is revoked, nothing is thrown",
		() =>
			withTwo(
				(root, outside) =>
					Effect.gen(function* () {
						const swap = swapping(swapB(root, outside));
						const result = yield* revokeIds(root).pipe(swapBeforeFirstRename(swap));
						assert.strictEqual(swap.ran, 1, "the swap must have run");
						assert.deepStrictEqual(
							result.revoked.map((entry) => entry.id),
							["a"],
						);
						assert.deepStrictEqual(result.skipped, [{ id: "b", reason: "symlink-escape" }]);
						assert.notInclude(yield* Effect.promise(() => readFile(join(root, "a.md"), "utf8")), "verified:");
						yield* unchanged(outside, "outside\n");
					}),
				VERIFIED_DECISION,
			),
	);

	it.effect("a revoke id list: a file swapped for a link that stays inside the bundle is skipped as symlinked", () =>
		withTwo(
			(root, outside) =>
				Effect.gen(function* () {
					const swap = swapping(swapBToA(root));
					const result = yield* revokeIds(root).pipe(swapBeforeFirstRename(swap));
					assert.strictEqual(swap.ran, 1, "the swap must have run");
					assert.deepStrictEqual(result.skipped, [{ id: "b", reason: "symlinked" }]);
					yield* unchanged(outside, "outside\n");
				}),
			VERIFIED_DECISION,
		),
	);

	it.effect("a revoke id list, control: with nothing swapped both files are revoked and nothing is skipped", () =>
		withTwo(
			(root) =>
				Effect.gen(function* () {
					const swap = swapping(() => Promise.resolve());
					const result = yield* revokeIds(root).pipe(swapBeforeFirstRename(swap));
					assert.strictEqual(swap.ran, 1, "the write was reached, and nothing was swapped");
					assert.deepStrictEqual(
						result.revoked.map((entry) => entry.id),
						["a", "b"],
					);
					assert.deepStrictEqual(result.skipped, []);
				}),
			VERIFIED_DECISION,
		),
	);
});

/**
 * A link that leaves the bundle is told from an alias that stays inside it, as sync tells them apart: the loader drops the
 * link out (a `symlink-escape` finding, not a concept), so a verify path that is asked for it answers `symlink-escape`, not
 * `not-a-concept`, and one that merely walks the bundle never lists it.
 */
describe("verify tells a link out of the bundle from an alias", () => {
	const OUTSIDE = "outside\n";
	/** A bundle with `real.md`, `alias.md -> real.md` and `out.md -> a file beside the bundle`. */
	const withLinks = <A, E, R>(
		use: (root: string, outside: string) => Effect.Effect<A, E, R>,
		text: string = DECISION,
	) =>
		Effect.acquireUseRelease(
			Effect.promise(async () => {
				const parent = await realpath(await mkdtemp(join(tmpdir(), "okfit-verify-escape-")));
				const root = join(parent, "bundle");
				await mkdir(root);
				await writeFile(join(root, "real.md"), text);
				await symlink("real.md", join(root, "alias.md"));
				await writeFile(join(parent, "outside.md"), OUTSIDE);
				await symlink("../outside.md", join(root, "out.md"));
				return root;
			}),
			(root) => use(root, join(root, "..", "outside.md")),
			(root) => Effect.promise(() => rm(join(root, ".."), { recursive: true, force: true })),
		).pipe(Effect.provide(platform));
	const reasonOf = <E extends { readonly _tag: string }>(error: E) =>
		error._tag === "VerifyConceptNotFoundError" ? (error as unknown as { reason: string }).reason : error._tag;
	const base = (root: string) => ({
		bundleRoot: root,
		entry: entryOf(root, "read-write"),
		projectRoot: root,
		config,
		dryRun: false,
	});
	const VERIFIED_DECISION = `---\ntype: Decision\ntitle: Real\n${VERIFIED}---\n\n# Real\n`;

	for (const dryRun of [false, true]) {
		it.effect(`a single id: a link out is symlink-escape, an alias is symlinked (dryRun ${dryRun})`, () =>
			withLinks((root, outside) =>
				Effect.gen(function* () {
					const out = yield* Effect.flip(runVerify({ ...options(root, dryRun), id: "out" }));
					assert.strictEqual(reasonOf(out), "symlink-escape");
					assert.notInclude(out.message, "name the file it points to");
					const alias = yield* Effect.flip(runVerify({ ...options(root, dryRun), id: "alias" }));
					assert.strictEqual(reasonOf(alias), "symlinked");
					yield* unchanged(outside, OUTSIDE);
				}),
			),
		);
	}

	it.effect(
		"an id list: a link out fails the call as symlink-escape with nothing written, an alias is skipped as symlinked",
		() =>
			withLinks((root, outside) =>
				Effect.gen(function* () {
					const out = yield* Effect.flip(runVerifyIds({ ...options(root, false), ids: ["real", "out"] }));
					assert.strictEqual(reasonOf(out), "symlink-escape");
					yield* unchanged(join(root, "real.md"), DECISION);
					yield* unchanged(outside, OUTSIDE);
					const alias = yield* runVerifyIds({ ...options(root, false), ids: ["alias", "real"] });
					assert.deepStrictEqual(alias.skipped, [{ id: "alias", reason: "symlinked" }]);
				}),
			),
	);

	it.effect(
		"a batch: a link out is not a candidate and is never written through, an alias is skipped as symlinked",
		() =>
			withLinks((root, outside) =>
				Effect.gen(function* () {
					const result = yield* runVerifyBatch({ ...options(root, false), types: [] });
					assert.deepStrictEqual(result.skipped, [{ id: "alias", reason: "symlinked" }]);
					assert.deepStrictEqual(
						result.verified.map((entry) => entry.id),
						["real"],
					);
					yield* unchanged(outside, OUTSIDE);
					assert.isTrue((yield* Effect.promise(() => lstat(join(root, "out.md")))).isSymbolicLink());
				}),
			),
	);

	it.effect("a revoke of one id and of an id list: a link out is symlink-escape, an alias is symlinked", () =>
		withLinks(
			(root, outside) =>
				Effect.gen(function* () {
					const one = yield* Effect.flip(runRevoke({ ...base(root), id: "out" }));
					assert.strictEqual(reasonOf(one), "symlink-escape");
					const many = yield* Effect.flip(runRevokeIds({ ...base(root), ids: ["real", "out"] }));
					assert.strictEqual(reasonOf(many), "symlink-escape");
					const alias = yield* Effect.flip(runRevokeIds({ ...base(root), ids: ["real", "alias"] }));
					assert.strictEqual(reasonOf(alias), "symlinked");
					yield* unchanged(join(root, "real.md"), VERIFIED_DECISION);
					yield* unchanged(outside, OUTSIDE);
				}),
			VERIFIED_DECISION,
		),
	);
});
