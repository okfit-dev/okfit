import { spawnSync } from "node:child_process";
import nodeFs, { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { AtomicFile } from "@effected/files";
import type { PlatformError, Scope } from "effect";
import { Effect, Fiber, FileSystem, Option, Stream } from "effect";
import { OkfitPlatform } from "../src/platform.js";
import { refuseSpecialFiles } from "../src/regularFiles.js";

const scene = Effect.acquireRelease(
	Effect.sync(() => {
		const dir = realpathSync(mkdtempSync(join(tmpdir(), "okfit-special-")));
		writeFileSync(join(dir, "plain.md"), "plain\n");
		mkdirSync(join(dir, "sub"));
		symlinkSync("plain.md", join(dir, "to-plain.md"));
		assert.strictEqual(spawnSync("mkfifo", [join(dir, "pipe")]).status, 0);
		symlinkSync("pipe", join(dir, "to-pipe"));
		return dir;
	}),
	(dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

/** The guarded Node file system, and every path the file system under it was asked to open or read. */
const guarded = Effect.map(FileSystem.FileSystem, (fs) => {
	const asked: Array<string> = [];
	const note = (path: string) => Effect.sync(() => asked.push(path));
	const recording = FileSystem.make({
		...fs,
		open: (path, options) => Effect.andThen(note(path), fs.open(path, options)),
		readFile: (path) => Effect.andThen(note(path), fs.readFile(path)),
	});
	return { fs: refuseSpecialFiles(recording), asked };
});

/**
 * For the length of the scope, what Linux answers a non-blocking open of a file another process holds a lease on (a
 * plain open waits for it), for every module that imports `node:fs/promises`.
 */
const leased = Effect.acquireRelease(
	Effect.sync(() => {
		const { open } = nodeFs.promises;
		nodeFs.promises.open = async (path, flags, mode) => {
			if (typeof flags !== "number" || (flags & nodeFs.constants.O_NONBLOCK) === 0) return open(path, flags, mode);
			throw Object.assign(new Error("EAGAIN: resource temporarily unavailable, open"), {
				code: "EAGAIN",
				syscall: "open",
			});
		};
		syncBuiltinESMExports();
		return open;
	}),
	(open) =>
		Effect.sync(() => {
			nodeFs.promises.open = open;
			syncBuiltinESMExports();
		}),
);

const descriptors = () => readdirSync("/dev/fd").length;

// A FIFO is a POSIX file; on Windows there is none to open and the file system is left as it is.
describe.skipIf(process.platform === "win32")("refuseSpecialFiles (#704)", () => {
	// A regression here blocks a thread of Node's pool for good, so the timeout is the assertion that no call waits.
	const live = (
		name: string,
		body: (dir: string) => Effect.Effect<void, unknown, FileSystem.FileSystem | Scope.Scope>,
	) =>
		it.live(name, () => Effect.scoped(Effect.flatMap(scene, body)).pipe(Effect.provide(NodeFileSystem.layer)), 10_000);

	live("refuses every read of a FIFO, itself and through a link, and never opens it blocking", (dir) =>
		Effect.gen(function* () {
			const { fs, asked } = yield* guarded;
			for (const target of [join(dir, "pipe"), join(dir, "to-pipe")]) {
				const reads: Record<string, Effect.Effect<unknown, unknown>> = {
					open: Effect.scoped(fs.open(target)),
					openRead: Effect.scoped(fs.open(target, { flag: "r" })),
					readFile: fs.readFile(target),
					readFileString: fs.readFileString(target),
					stream: Stream.runDrain(fs.stream(target)),
				};
				for (const [name, read] of Object.entries(reads)) {
					const error = yield* Effect.flip(read);
					assert.include(String(error), target, name);
					assert.include(String(error), "not a regular file", name);
				}
			}
			assert.deepStrictEqual(asked, []);
		}),
	);

	live("refuses a device, which would never end", () =>
		Effect.gen(function* () {
			const { fs } = yield* guarded;
			const error = yield* Effect.flip(fs.readFile("/dev/zero"));
			assert.strictEqual(error.reason._tag, "BadResource");
		}),
	);

	live("refuses a socket", (dir) =>
		Effect.gen(function* () {
			const { fs, asked } = yield* guarded;
			// The path of a socket holds about a hundred bytes, fewer than some temp directories leave.
			const socket = join(dir, "s");
			yield* Effect.acquireRelease(
				Effect.callback<ReturnType<typeof createServer>>((resume) => {
					const server = createServer();
					server.listen(socket, () => resume(Effect.succeed(server)));
				}),
				(server) => Effect.callback<void>((resume) => void server.close(() => resume(Effect.void))),
			);
			for (const read of [Effect.asVoid(fs.readFile(socket)), Effect.asVoid(Effect.scoped(fs.open(socket)))]) {
				const error = yield* Effect.flip(read);
				assert.strictEqual(error.reason._tag, "BadResource");
				assert.include(error.message, socket);
				assert.include(error.message, "not a regular file");
			}
			assert.deepStrictEqual(asked, []);
		}),
	);

	live("reads a regular file whose non-blocking open is refused, and still opens no FIFO", (dir) =>
		Effect.gen(function* () {
			const { fs, asked } = yield* guarded;
			yield* leased;
			const plain = join(dir, "plain.md");
			assert.strictEqual(yield* fs.readFileString(plain), "plain\n");
			const opened = yield* Effect.scoped(Effect.flatMap(fs.open(plain), (file) => file.readAlloc(64)));
			assert.deepStrictEqual(
				Option.map(opened, (bytes) => new TextDecoder().decode(bytes)),
				Option.some("plain\n"),
			);
			assert.deepStrictEqual(asked, [plain, plain]);
			const pipe = join(dir, "to-pipe");
			for (const read of [Effect.asVoid(fs.readFile(pipe)), Effect.asVoid(Effect.scoped(fs.open(pipe)))]) {
				const error = yield* Effect.flip(read);
				assert.include(error.message, "not a regular file");
			}
			assert.deepStrictEqual(asked, [plain, plain]);
		}),
	);

	live("readFile reads the file it checked, not what the path or the file system under it gives afterwards", (dir) =>
		Effect.gen(function* () {
			const { fs, asked } = yield* guarded;
			assert.strictEqual(yield* fs.readFileString(join(dir, "plain.md")), "plain\n");
			assert.deepStrictEqual(asked, []);
		}),
	);

	live("leaves no descriptor open, whatever a read ends on", (dir) =>
		Effect.gen(function* () {
			const { fs } = yield* guarded;
			const before = descriptors();
			for (let round = 0; round < 100; round++) {
				for (const name of ["plain.md", "sub", "pipe", "missing"]) {
					yield* Effect.exit(fs.readFile(join(dir, name)));
					yield* Effect.exit(Effect.scoped(fs.open(join(dir, name))));
				}
			}
			// Nothing else runs in this file, but the runner may open a file of its own: far below one per round.
			assert.isBelow(descriptors() - before, 20);
		}),
	);

	// Node's `fs.readFile(<descriptor>)` answers a read that fails with no bytes and no error; a directory fails one everywhere.
	live("a read that fails is an error, never an empty file", (dir) =>
		Effect.gen(function* () {
			const { fs } = yield* guarded;
			const error = yield* Effect.flip(fs.readFile(join(dir, "sub")));
			assert.strictEqual(error.reason._tag, "BadResource");
			assert.propertyVal(error.reason.cause, "code", "EISDIR");
		}),
	);

	live("an interrupted read leaves no descriptor open, and the reads after it give their own file", (dir) =>
		Effect.gen(function* () {
			const { fs } = yield* guarded;
			writeFileSync(join(dir, "big"), Buffer.alloc(8 * 1024 * 1024, "b"));
			const before = descriptors();
			for (let round = 0; round < 100; round++) {
				const fiber = yield* Effect.forkChild(fs.readFile(join(dir, "big")));
				yield* Effect.sleep(round % 4);
				yield* Fiber.interrupt(fiber);
				assert.strictEqual(yield* fs.readFileString(join(dir, "plain.md")), "plain\n");
			}
			assert.isBelow(descriptors() - before, 20);
		}),
	);

	live("a FIFO swapped in after the check is not opened: what is read is the file that was checked", (dir) =>
		Effect.gen(function* () {
			const target = join(dir, "plain.md");
			const node = yield* FileSystem.FileSystem;
			// The guard has checked its own open file by the time it asks the file system under it.
			const swapping = FileSystem.make({
				...node,
				open: (path, options) =>
					Effect.andThen(
						Effect.sync(() => {
							rmSync(target);
							assert.strictEqual(spawnSync("mkfifo", [target]).status, 0);
						}),
						node.open(path, options),
					),
			});
			const text = yield* Effect.scoped(
				Effect.gen(function* () {
					const file = yield* refuseSpecialFiles(swapping).open(target);
					assert.strictEqual((yield* file.stat).type, "File");
					return Option.map(yield* file.readAlloc(64), (bytes) => new TextDecoder().decode(bytes));
				}),
			);
			assert.deepStrictEqual(text, Option.some("plain\n"));
		}),
	);

	live("reads, opens and fails as the file system under it does for everything else", (dir) =>
		Effect.gen(function* () {
			const { fs } = yield* guarded;
			const node = yield* FileSystem.FileSystem;
			for (const name of ["plain.md", "to-plain.md"]) {
				assert.strictEqual(yield* fs.readFileString(join(dir, name)), "plain\n");
				assert.strictEqual(yield* Stream.mkString(Stream.decodeText(fs.stream(join(dir, name)))), "plain\n");
			}
			// Each call reads from the start, and a file stays open after the check's own descriptor closes.
			const [first, second] = yield* Effect.scoped(
				Effect.gen(function* () {
					const one = yield* fs.open(join(dir, "plain.md"));
					const two = yield* fs.open(join(dir, "plain.md"));
					return [yield* one.readAlloc(64), yield* two.readAlloc(64)];
				}),
			);
			assert.deepStrictEqual(
				[Option.isSome(first ?? Option.none()), Option.isSome(second ?? Option.none())],
				[true, true],
			);
			const failures: ReadonlyArray<
				(on: FileSystem.FileSystem) => Effect.Effect<unknown, PlatformError.PlatformError>
			> = [
				(on: FileSystem.FileSystem) => on.readFile(join(dir, "missing")),
				(on: FileSystem.FileSystem) => on.readFile(join(dir, "plain.md", "below")),
				(on: FileSystem.FileSystem) => on.readFile(join(dir, "sub")),
				(on: FileSystem.FileSystem) => Effect.scoped(on.open(join(dir, "missing"))),
				(on: FileSystem.FileSystem) => Effect.scoped(on.open(join(dir, "to-plain.md"), { noFollow: true })),
			];
			for (const [at, ask] of failures.entries()) {
				const [ours, theirs] = [yield* Effect.flip(ask(fs)), yield* Effect.flip(ask(node))];
				assert.strictEqual(ours.message, theirs.message, `failure ${at}`);
				assert.strictEqual(ours.reason._tag, theirs.reason._tag, `failure ${at}`);
			}
			// A directory opens (a caller syncs one), and a write is not looked at.
			assert.strictEqual(
				(yield* Effect.scoped(Effect.flatMap(fs.open(join(dir, "sub")), (file) => file.stat))).type,
				"Directory",
			);
			yield* fs.writeFileString(join(dir, "new.md"), "new\n");
			assert.strictEqual(yield* fs.readFileString(join(dir, "new.md")), "new\n");
		}),
	);

	live("OkfitPlatform's file system is the guarded one, and the kit's reads refuse a FIFO on it", (dir) =>
		Effect.gen(function* () {
			const pipe = join(dir, "pipe");
			const fs = yield* FileSystem.FileSystem;
			assert.include(String(yield* Effect.flip(fs.readFileString(pipe))), "not a regular file");
			const confined = yield* Effect.flip(AtomicFile.readText(pipe, { confineTo: dir }));
			assert.strictEqual(confined._tag, "AtomicFileReadError");
			const { text } = yield* AtomicFile.readText(join(dir, "plain.md"), { confineTo: dir });
			assert.strictEqual(text, "plain\n");
		}).pipe(Effect.provide(OkfitPlatform)),
	);
});
