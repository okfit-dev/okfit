import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { ConfinementError, readConfinedBytes } from "@okfit/core";
import { Effect, FileSystem, Layer } from "effect";

/**
 * #524 on a real disk: the race through a directory above the file, and the Linux `/proc/self/fd` check that closes it.
 * The directory link is swapped in the instant after the file is opened, with a hard link under the root to the same
 * inode, so every path-based step (`confineReal`, `realPath`, the `dev`/`ino` compare) answers "inside". Only Linux
 * names an open file's true path, so elsewhere the race is the documented gap and these tests do not run.
 */
describe.skipIf(process.platform !== "linux")(
	"readConfinedBytes on Linux: a link swapped above the open file (#524)",
	() => {
		const scene = Effect.acquireRelease(
			Effect.promise(async () => {
				const base = await realpath(await mkdtemp(join(tmpdir(), "okfit-confined-proc-")));
				const root = join(base, "root");
				const out = join(base, "out");
				await mkdir(join(root, "real"), { recursive: true });
				await mkdir(out);
				await writeFile(join(out, "secret.md"), "SECRET\n");
				await link(join(out, "secret.md"), join(root, "real", "secret.md"));
				await writeFile(join(root, "plain.md"), "plain\n");
				return { base, root, out };
			}),
			({ base }) => Effect.promise(() => rm(base, { recursive: true, force: true })),
		);

		/** The node file system whose `open` of `at` runs `afterOpen` once the file is open. */
		const swappingOpen = (at: string, afterOpen: () => Promise<void>) =>
			Layer.mergeAll(
				Layer.effect(FileSystem.FileSystem)(
					Effect.map(
						FileSystem.FileSystem,
						(fs): FileSystem.FileSystem => ({
							...fs,
							open: (path, options) =>
								fs.open(path, options).pipe(Effect.tap(() => (path === at ? Effect.promise(afterOpen) : Effect.void))),
						}),
					),
				).pipe(Layer.provide(NodeFileSystem.layer)),
				NodePath.layer,
			);

		it.effect("refuses the outside file the open reached through a directory link that was swapped back", () =>
			Effect.scoped(
				Effect.gen(function* () {
					const { root, out } = yield* scene;
					const dir = join(root, "dir");
					yield* Effect.promise(() => symlink(out, dir));
					const target = join(dir, "secret.md");
					const error = yield* Effect.flip(readConfinedBytes(root, target)).pipe(
						Effect.provide(
							swappingOpen(target, async () => {
								await rm(dir);
								await symlink(join(root, "real"), dir);
							}),
						),
					);
					assert.instanceOf(error, ConfinementError);
					assert.strictEqual((error as ConfinementError).reason, "outside");
				}),
			),
		);

		it.effect("control: the same swap with no outside file behind it reads the file under the root", () =>
			Effect.scoped(
				Effect.gen(function* () {
					const { root } = yield* scene;
					const dir = join(root, "dir");
					yield* Effect.promise(() => symlink(join(root, "real"), dir));
					const target = join(dir, "secret.md");
					const bytes = yield* readConfinedBytes(root, target).pipe(
						Effect.provide(
							swappingOpen(target, async () => {
								await rm(dir);
								await symlink(join(root, "real"), dir);
							}),
						),
					);
					assert.strictEqual(new TextDecoder().decode(bytes), "SECRET\n");
					assert.strictEqual(yield* Effect.promise(() => readFile(join(root, "plain.md"), "utf8")), "plain\n");
				}),
			),
		);
	},
);
