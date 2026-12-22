import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Derivation } from "@okfit/profiles";
import type { Path } from "effect";
import { Effect, FileSystem, Layer, Runtime } from "effect";
import type { Digest } from "effect/crypto";
import { UnsupportedFrontmatterError } from "../../src/edits/FrontmatterEdits.js";
import { SyncPlanStaleError } from "../../src/errors.js";
import { NotAPublicationError, PublicationNotFoundError, stampPublication } from "../../src/sync/publication.js";
import { ROOT, seedPlatform } from "../utils/bundle.js";
import { entryOf } from "../utils/entry.js";
import { TestPlatform } from "../utils/platform.js";

const withBundle = <A, E>(
	files: Record<string, string>,
	use: (root: string) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Digest.Digest>,
) =>
	Effect.gen(function* () {
		const root = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-stamp-")));
		return yield* Effect.gen(function* () {
			for (const [name, text] of Object.entries(files)) {
				yield* Effect.promise(async () => {
					await mkdir(join(root, name, ".."), { recursive: true });
					await writeFile(join(root, name), text);
				});
			}
			return yield* use(root);
		}).pipe(Effect.ensuring(Effect.promise(() => rm(root, { recursive: true, force: true }))));
	}).pipe(Effect.provide(TestPlatform));

const MOD_A = "---\ntype: Module\ntitle: A\n---\n\n# A\n";
const MOD_B = "---\ntype: Module\ntitle: B\n---\n\n# B\n";
const pubFile = (renders: string): string =>
	`---\ntype: Publication\nresource: page.md\nx-okfit-surface: surfaces/s\nx-okfit-renders:\n${renders}\n---\n\nNotes.\n`;
const PUB = pubFile("  - path: ../modules/a.md\n  - path: ../modules/b.md");
const files = { "modules/a.md": MOD_A, "modules/b.md": MOD_B, "publications/p.md": PUB };

describe("stampPublication", () => {
	it.effect("keeps a leading BOM on the Publication it rewrites", () =>
		withBundle({ ...files, "publications/p.md": `\uFEFF${PUB}` }, (root) =>
			Effect.gen(function* () {
				const result = yield* stampPublication({
					bundleRoot: root,
					entry: entryOf(root, "read-write"),
					id: "publications/p",
					dryRun: false,
				});
				assert.isTrue(result.written);
				const bytes = yield* Effect.promise(() => readFile(join(root, "publications/p.md")));
				assert.deepStrictEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
			}),
		),
	);

	it.effect("stamps every entry, then is a no-op on the second run", () =>
		withBundle(files, (root) =>
			Effect.gen(function* () {
				const da = yield* Derivation.bodyDigest(MOD_A);
				const db = yield* Derivation.bodyDigest(MOD_B);
				const first = yield* stampPublication({
					bundleRoot: root,
					entry: entryOf(root, "read-write"),
					id: "publications/p",
					dryRun: false,
				});
				assert.strictEqual(first.written, true);
				assert.deepStrictEqual(first.digests, [
					{ path: "../modules/a.md", body: da },
					{ path: "../modules/b.md", body: db },
				]);
				const after = yield* Effect.promise(() => readFile(join(root, "publications/p.md"), "utf8"));
				assert.ok(after.includes(`body: ${da}`) && after.includes(`body: ${db}`));
				const second = yield* stampPublication({
					bundleRoot: root,
					entry: entryOf(root, "read-write"),
					id: "publications/p",
					dryRun: false,
				});
				assert.strictEqual(second.written, false);
				assert.strictEqual(yield* Effect.promise(() => readFile(join(root, "publications/p.md"), "utf8")), after);
			}),
		),
	);

	it.effect("turns a legacy renders[].body_sha256 into a 16-hex renders[].body", () =>
		withBundle(
			{
				...files,
				"publications/p.md": pubFile(
					`  - path: ../modules/a.md\n    body_sha256: ${"f".repeat(64)}\n  - path: ../modules/b.md`,
				),
			},
			(root) =>
				Effect.gen(function* () {
					const da = yield* Derivation.bodyDigest(MOD_A);
					const result = yield* stampPublication({
						bundleRoot: root,
						entry: entryOf(root, "read-write"),
						id: "publications/p",
						dryRun: false,
					});
					assert.strictEqual(result.written, true);
					const after = yield* Effect.promise(() => readFile(join(root, "publications/p.md"), "utf8"));
					assert.notInclude(after, "body_sha256");
					assert.match(da, /^[0-9a-f]{16}$/u);
					assert.include(after, `    body: ${da}\n`);
				}),
		),
	);

	it.effect("writes nothing on dryRun but reports written: true", () =>
		withBundle(files, (root) =>
			Effect.gen(function* () {
				const result = yield* stampPublication({
					bundleRoot: root,
					entry: entryOf(root, "read-write"),
					id: "publications/p",
					dryRun: true,
				});
				assert.strictEqual(result.written, true);
				assert.strictEqual(yield* Effect.promise(() => readFile(join(root, "publications/p.md"), "utf8")), PUB);
			}),
		),
	);

	it.effect("fails UnsupportedFrontmatterError (shape malformed) for a non-list renders, writing nothing", () => {
		const bad =
			"---\ntype: Publication\nresource: page.md\nx-okfit-surface: surfaces/s\nx-okfit-renders: nope\n---\n\nNotes.\n";
		return withBundle({ ...files, "publications/p.md": bad }, (root) =>
			Effect.gen(function* () {
				const e = yield* Effect.flip(
					stampPublication({
						bundleRoot: root,
						entry: entryOf(root, "read-write"),
						id: "publications/p",
						dryRun: false,
					}),
				);
				assert.ok(e instanceof UnsupportedFrontmatterError);
				assert.strictEqual(e.key, "x-okfit-renders");
				assert.strictEqual(e.shape, "malformed");
				assert.strictEqual(yield* Effect.promise(() => readFile(join(root, "publications/p.md"), "utf8")), bad);
			}),
		);
	});

	it.effect("fails PublicationNotFoundError for an unknown id", () =>
		withBundle(files, (root) =>
			Effect.map(
				Effect.flip(
					stampPublication({
						bundleRoot: root,
						entry: entryOf(root, "read-write"),
						id: "publications/nope",
						dryRun: false,
					}),
				),
				(e) => {
					assert.ok(e instanceof PublicationNotFoundError);
					assert.strictEqual(e.id, "publications/nope");
					assert.strictEqual(e[Runtime.errorExitCode], 64);
				},
			),
		),
	);

	it.effect("fails NotAPublicationError for a Module", () =>
		withBundle(files, (root) =>
			Effect.map(
				Effect.flip(
					stampPublication({ bundleRoot: root, entry: entryOf(root, "read-write"), id: "modules/a", dryRun: false }),
				),
				(e) => {
					assert.ok(e instanceof NotAPublicationError);
					assert.strictEqual(e.type, "Module");
					assert.strictEqual(e[Runtime.errorExitCode], 64);
				},
			),
		),
	);

	it.effect(
		"fails PublicationNotFoundError naming the source id for an unresolvable renders path, writing nothing",
		() => {
			const bad = pubFile("  - path: ../modules/a.md\n  - path: ../modules/ghost.md");
			return withBundle({ ...files, "publications/p.md": bad }, (root) =>
				Effect.gen(function* () {
					const e = yield* Effect.flip(
						stampPublication({
							bundleRoot: root,
							entry: entryOf(root, "read-write"),
							id: "publications/p",
							dryRun: false,
						}),
					);
					assert.ok(e instanceof PublicationNotFoundError);
					assert.strictEqual(e.id, "modules/ghost");
					assert.strictEqual(e[Runtime.errorExitCode], 64);
					assert.ok(e.message.includes("modules/ghost") && e.message.includes("renders entry"));
					assert.strictEqual(yield* Effect.promise(() => readFile(join(root, "publications/p.md"), "utf8")), bad);
				}),
			);
		},
	);
});

/** A concept the load dropped because it changed under the read is answered as changed, never as missing. */
describe("stampPublication: a file that changed during the load", () => {
	const seed = {
		[`${ROOT}/modules/a.md`]: MOD_A,
		[`${ROOT}/modules/b.md`]: MOD_B,
		[`${ROOT}/publications/p.md`]: PUB,
	};
	const resaveOf = (file: string) => (fs: FileSystem.FileSystem) =>
		Effect.gen(function* () {
			const text = yield* fs.readFileString(file);
			yield* fs.remove(file);
			yield* fs.writeFileString(file, text);
		});
	const swapped = (file: string) => {
		const swap = MemoryFileSystem.interleave(resaveOf(file), { path: file, at: "after" });
		return [Layer.mergeAll(seedPlatform(seed, { open: swap }), NodeCrypto.layerDigest), swap] as const;
	};

	it.effect("the publication itself dropped as changed answers the transient wording", () => {
		const [layer, swap] = swapped(`${ROOT}/publications/p.md`);
		return Effect.gen(function* () {
			const error = yield* Effect.flip(
				stampPublication({ bundleRoot: ROOT, entry: entryOf(ROOT, "read-write"), id: "publications/p", dryRun: true }),
			);
			assert.strictEqual(swap.ran, 1, "the swap must have run during the load");
			assert.instanceOf(error, PublicationNotFoundError);
			assert.strictEqual(error.reason, "changed-during-read");
			assert.strictEqual(error.message, '"publications/p.md" changed while it was read; try again');
		}).pipe(Effect.provide(layer));
	});

	it.effect("a render source dropped as changed answers the transient wording, naming the source", () => {
		const [layer, swap] = swapped(`${ROOT}/modules/b.md`);
		return Effect.gen(function* () {
			const error = yield* Effect.flip(
				stampPublication({ bundleRoot: ROOT, entry: entryOf(ROOT, "read-write"), id: "publications/p", dryRun: true }),
			);
			assert.strictEqual(swap.ran, 1, "the swap must have run during the load");
			assert.instanceOf(error, PublicationNotFoundError);
			assert.strictEqual(error.reason, "changed-during-read");
			assert.strictEqual(error.id, "modules/b");
			assert.strictEqual(error.message, '"modules/b.md" changed while it was read; try again');
		}).pipe(Effect.provide(layer));
	});

	it.effect("control: a source that does not exist is still not found", () => {
		return Effect.gen(function* () {
			const error = yield* Effect.flip(
				stampPublication({
					bundleRoot: ROOT,
					entry: entryOf(ROOT, "read-write"),
					id: "publications/missing",
					dryRun: true,
				}),
			);
			assert.instanceOf(error, PublicationNotFoundError);
			assert.isUndefined(error.reason);
			assert.strictEqual(error.message, 'no concept "publications/missing" in the bundle');
		}).pipe(Effect.provide(Layer.mergeAll(seedPlatform(seed), NodeCrypto.layerDigest)));
	});
});

describe("stampPublication never writes through a link (#534)", () => {
	for (const dryRun of [false, true]) {
		it.effect(`refuses a Publication that is an alias and leaves the file it points to alone (dryRun ${dryRun})`, () =>
			withBundle({ ...files, "publications/real.md": PUB }, (root) =>
				Effect.gen(function* () {
					yield* Effect.promise(() => symlink("real.md", join(root, "publications/alias.md")));
					const refusal = yield* Effect.flip(
						stampPublication({
							bundleRoot: root,
							entry: entryOf(root, "read-write"),
							id: "publications/alias",
							dryRun,
						}),
					);
					assert.strictEqual(refusal._tag, "PublicationNotFoundError");
					if (refusal._tag === "PublicationNotFoundError") assert.strictEqual(refusal.reason, "symlinked");
					assert.strictEqual(yield* Effect.promise(() => readFile(join(root, "publications/real.md"), "utf8")), PUB);
					// Control: the file's own id is stamped (reported under a dry run).
					const result = yield* stampPublication({
						bundleRoot: root,
						entry: entryOf(root, "read-write"),
						id: "publications/real",
						dryRun,
					});
					assert.isTrue(result.written);
				}),
			),
		);
	}
});

describe("PublicationNotFoundError exit codes", () => {
	// A refused link is a file that exists and is refused: exit 3 as for verify, the rest are a bad request (64).
	const exitOf = (reason?: "changed-during-read" | "symlinked" | "symlink-escape") =>
		new PublicationNotFoundError({ id: "publications/x", ...(reason === undefined ? {} : { reason }) })[
			Runtime.errorExitCode
		];
	it("exits 3 for a refused link, in or out of the bundle, and 64 for everything else", () => {
		assert.strictEqual(exitOf("symlinked"), 3);
		assert.strictEqual(exitOf("symlink-escape"), 3);
		assert.strictEqual(exitOf(), 64);
		assert.strictEqual(exitOf("changed-during-read"), 64);
	});
});

describe("stampPublication tells a link out of the bundle from an alias", () => {
	for (const dryRun of [false, true]) {
		it.effect(
			`a Publication that is a link out of the bundle is symlink-escape, never read or written (dryRun ${dryRun})`,
			() =>
				withBundle({ ...files }, (root) =>
					Effect.gen(function* () {
						const outside = join(root, "..", `${root.split("/").pop()}-outside.md`);
						yield* Effect.promise(async () => {
							await writeFile(outside, PUB);
							await symlink(outside, join(root, "publications/out.md"));
						});
						const refusal = yield* Effect.flip(
							stampPublication({
								bundleRoot: root,
								entry: entryOf(root, "read-write"),
								id: "publications/out",
								dryRun,
							}),
						);
						assert.strictEqual(refusal._tag, "PublicationNotFoundError");
						if (refusal._tag === "PublicationNotFoundError") {
							assert.strictEqual(refusal.reason, "symlink-escape");
							assert.notInclude(refusal.message, "name the file it points to");
						}
						assert.strictEqual(yield* Effect.promise(() => readFile(outside, "utf8")), PUB);
						yield* Effect.promise(() => rm(outside, { force: true }));
					}),
				),
		);
	}
});

/** #526: the write takes its baseline from the text the load read, as `applySyncPlan` does, and refuses an edit made since. */
describe("stampPublication: a Publication edited between the load and the write", () => {
	const file = `${ROOT}/publications/p.md`;
	const seed = { [`${ROOT}/modules/a.md`]: MOD_A, [`${ROOT}/modules/b.md`]: MOD_B, [file]: PUB };
	const EDITED = `${PUB}\nA note the author typed while sync ran.\n`;
	// The load opens the file first, so the write's own confined read is the second `open` of it.
	const provide = (change: (fs: FileSystem.FileSystem) => Effect.Effect<void, unknown>) => {
		const swap = MemoryFileSystem.interleave(change, { path: file, nth: 2 });
		return [Layer.mergeAll(seedPlatform(seed, { open: swap }), NodeCrypto.layerDigest), swap] as const;
	};

	it.effect("fails SyncPlanStaleError naming the file, and the edit is still there", () => {
		const [layer, swap] = provide((fs) => fs.writeFileString(file, EDITED));
		return Effect.gen(function* () {
			const error = yield* Effect.flip(
				stampPublication({ bundleRoot: ROOT, entry: entryOf(ROOT, "read-write"), id: "publications/p", dryRun: false }),
			);
			assert.strictEqual(swap.ran, 1, "the edit must have landed before the write");
			assert.instanceOf(error, SyncPlanStaleError);
			assert.deepStrictEqual((error as SyncPlanStaleError).paths, [file]);
			assert.strictEqual(yield* (yield* FileSystem.FileSystem).readFileString(file), EDITED);
		}).pipe(Effect.provide(layer));
	});

	it.effect("control: with nothing editing the file, the same run stamps it", () => {
		const [layer, swap] = provide(() => Effect.void);
		return Effect.gen(function* () {
			const result = yield* stampPublication({
				bundleRoot: ROOT,
				entry: entryOf(ROOT, "read-write"),
				id: "publications/p",
				dryRun: false,
			});
			assert.strictEqual(swap.ran, 1, "the write's read was reached, and nothing was edited");
			assert.isTrue(result.written);
			assert.notStrictEqual(yield* (yield* FileSystem.FileSystem).readFileString(file), PUB);
		}).pipe(Effect.provide(layer));
	});
});
