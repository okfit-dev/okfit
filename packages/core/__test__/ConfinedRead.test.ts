import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import type { FileSystem } from "effect";
import { Effect, Option, PlatformError } from "effect";
import {
	ConfinementError,
	changedWhileRead,
	readConfinedBytes,
	readConfinedPrefix,
	readConfinedString,
} from "../src/ConfinedRead.js";
import { MOUNT, platform } from "./utils/fixtures.js";
import { hangingSpecials, overridePlatform, platformWithFaults } from "./utils/memPlatform.js";

const seed = {
	[`${MOUNT}/real/a.md`]: "inside\n",
	[`${MOUNT}/bom.md`]: "﻿bom\n",
	[`${MOUNT}/leaf-out.md`]: MemoryFileSystem.symlink("/outside/secret.md"),
	[`${MOUNT}/leaf-dangling.md`]: MemoryFileSystem.symlink("/outside/nowhere.md"),
	[`${MOUNT}/leaf-in.md`]: MemoryFileSystem.symlink(`${MOUNT}/real/a.md`),
	[`${MOUNT}/dir-out`]: MemoryFileSystem.symlink("/outside/dir"),
	[`${MOUNT}/dir-dangling`]: MemoryFileSystem.symlink("/outside/nowhere"),
	[`${MOUNT}/dir-in`]: MemoryFileSystem.symlink(`${MOUNT}/real`),
	"/outside/secret.md": "SECRET\n",
	"/outside/dir/a.md": "SECRET\n",
};
const read = (relative: string) => readConfinedString(MOUNT, `${MOUNT}/${relative}`);

describe("readConfinedString (OKF 0.3 section 3.2)", () => {
	it.effect("reads a regular file, and one reached through a link that stays inside", () =>
		Effect.gen(function* () {
			assert.strictEqual(yield* read("real/a.md"), "inside\n");
			assert.strictEqual(yield* read("leaf-in.md"), "inside\n");
			assert.strictEqual(yield* read("dir-in/a.md"), "inside\n");
		}).pipe(Effect.provide(platform(seed))),
	);

	it.effect(
		"drops a leading BOM from the string, as Effect's FileSystem.readFileString does, and keeps it in the bytes",
		() =>
			Effect.gen(function* () {
				assert.strictEqual(yield* read("bom.md"), "bom\n");
				assert.strictEqual((yield* readConfinedBytes(MOUNT, `${MOUNT}/bom.md`)).length, 7);
			}).pipe(Effect.provide(platform(seed))),
	);

	const refused: ReadonlyArray<readonly [string, string, string]> = [
		["a leaf link out of the root", "leaf-out.md", "outside"],
		["a parent directory link out of the root", "dir-out/a.md", "outside"],
		["a missing file under a directory that links out", "dir-out/missing.md", "outside"],
		["a dangling leaf link", "leaf-dangling.md", "unresolvable"],
		["a file under a dangling directory link", "dir-dangling/a.md", "unresolvable"],
	];
	for (const [name, relative, reason] of refused) {
		it.effect(`refuses ${name} (${reason}) and never reads it`, () =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(read(relative));
				assert.instanceOf(error, ConfinementError);
				assert.strictEqual((error as ConfinementError).reason, reason);
			}).pipe(Effect.provide(platform(seed))),
		);
	}

	it.effect("a missing file inside the root is the PlatformError NotFound, not a refusal", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(read("real/missing.md"));
			assert.strictEqual(error._tag, "PlatformError");
			if (error._tag === "PlatformError") assert.strictEqual(error.reason._tag, "NotFound");
		}).pipe(Effect.provide(platform(seed))),
	);

	it.effect("refuses a file swapped for another between the open and the identity compare", () => {
		const swap = MemoryFileSystem.interleave(
			(fs) =>
				Effect.gen(function* () {
					yield* fs.remove(`${MOUNT}/real/a.md`);
					yield* fs.writeFileString(`${MOUNT}/real/a.md`, "SWAPPED\n");
				}),
			{ path: `${MOUNT}/real/a.md` },
		);
		const layer = platformWithFaults(seed, { lstat: swap });
		return Effect.gen(function* () {
			const error = yield* Effect.flip(read("real/a.md"));
			assert.strictEqual(swap.ran, 1, "the swap must have run");
			assert.instanceOf(error, ConfinementError);
			assert.strictEqual((error as ConfinementError).reason, "changed");
			assert.include((error as ConfinementError).message, "changed while it was read; try again");
			assert.notInclude((error as ConfinementError).message, "outside");
			// control: with nothing swapping now, the same confined read succeeds on the new file
			assert.strictEqual(yield* read("real/a.md"), "SWAPPED\n");
		}).pipe(Effect.provide(layer));
	});

	it.effect("refuses a path replaced by a link to the file that is already open (lstat, not stat)", () => {
		const target = `${MOUNT}/real/a.md`;
		const swap = MemoryFileSystem.interleave(
			(fs) =>
				Effect.gen(function* () {
					yield* fs.rename(target, `${MOUNT}/real/moved.md`);
					yield* fs.symlink(`${MOUNT}/real/moved.md`, target);
				}),
			{ path: target },
		);
		const layer = platformWithFaults(seed, { lstat: swap });
		return Effect.gen(function* () {
			const error = yield* Effect.flip(read("real/a.md"));
			assert.strictEqual(swap.ran, 1, "the swap must have run");
			assert.strictEqual((error as ConfinementError).reason, "changed");
		}).pipe(Effect.provide(layer));
	});

	describe("what identity cannot be compared is refused as changed", () => {
		const target = `${MOUNT}/real/a.md`;
		const noIno = (info: FileSystem.File.Info): FileSystem.File.Info => ({ ...info, ino: Option.none() });
		const cases: ReadonlyArray<readonly [string, (fs: FileSystem.FileSystem) => Partial<FileSystem.FileSystem>]> = [
			[
				"the path's lstat has no ino",
				(fs) => ({ lstat: (p) => (p === target ? Effect.map(fs.lstat(p), noIno) : fs.lstat(p)) }),
			],
			[
				"the open file's stat has no ino",
				(fs) => ({
					open: (p, o) =>
						Effect.map(fs.open(p, o), (file) =>
							p === target ? { ...file, stat: Effect.map(file.stat, noIno) } : file,
						),
				}),
			],
			[
				"neither the open file nor the path has an ino (absent is refused, never equal)",
				(fs) => ({
					lstat: (p) => (p === target ? Effect.map(fs.lstat(p), noIno) : fs.lstat(p)),
					open: (p, o) =>
						Effect.map(fs.open(p, o), (file) =>
							p === target ? { ...file, stat: Effect.map(file.stat, noIno) } : file,
						),
				}),
			],
			[
				"the path's lstat is on another device",
				(fs) => ({
					lstat: (p) =>
						p === target ? Effect.map(fs.lstat(p), (info) => ({ ...info, dev: info.dev + 1n })) : fs.lstat(p),
				}),
			],
			[
				"the path's lstat is not a file",
				(fs) => ({
					lstat: (p) =>
						p === target ? Effect.map(fs.lstat(p), (info) => ({ ...info, type: "Directory" as const })) : fs.lstat(p),
				}),
			],
			[
				"the path stops resolving after confineReal resolved it (the real path must exist, not be a lexical tail)",
				(fs) => {
					let calls = 0;
					return {
						realPath: (p) =>
							p === target && ++calls > 1
								? Effect.fail(
										PlatformError.systemError({
											_tag: "NotFound",
											module: "FileSystem",
											method: "realPath",
											pathOrDescriptor: p,
										}),
									)
								: fs.realPath(p),
					};
				},
			],
			[
				"the second resolution lands somewhere else (a link above the file was swapped between the two)",
				(fs) => {
					let calls = 0;
					return {
						realPath: (p) => (p === target && ++calls > 1 ? Effect.succeed(`${MOUNT}/elsewhere/a.md`) : fs.realPath(p)),
					};
				},
			],
		];
		for (const [name, override] of cases) {
			it.effect(name, () =>
				Effect.gen(function* () {
					const error = yield* Effect.flip(read("real/a.md"));
					assert.instanceOf(error, ConfinementError);
					assert.strictEqual((error as ConfinementError).reason, "changed");
				}).pipe(Effect.provide(overridePlatform(seed, override))),
			);
		}
		it.effect("control: with no override the same read succeeds", () =>
			Effect.gen(function* () {
				assert.strictEqual(yield* read("real/a.md"), "inside\n");
			}).pipe(Effect.provide(overridePlatform(seed, () => ({})))),
		);
	});
});

// #524: a race through a directory above the file. `open` followed a link to an outside directory, the directory was
// swapped back before `confineReal` and `lstat` looked, and the file the link led to shares its identity with a file
// under the root (a hard link), so every path-based step answers "inside". Only the open file's own true path, which
// Linux gives at `/proc/self/fd/<fd>`, says where it really is.
describe("readConfinedBytes: the open file's true path (Linux /proc/self/fd, #524)", () => {
	const target = `${MOUNT}/real/a.md`;
	const FD = 999001;
	const procSeed = { ...seed, "/outside/dir/a.md": "SECRET\n" };
	const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
	/** `open` of the target opens the outside file but forges the identity of the file under the root, and reports an fd. */
	const raced = (
		trueName: string | undefined,
		withFd = true,
	): ((fs: FileSystem.FileSystem) => Partial<FileSystem.FileSystem>) => {
		return (fs) => ({
			open: (p, o) =>
				p !== target
					? fs.open(p, o)
					: Effect.gen(function* () {
							const outside = yield* fs.open("/outside/dir/a.md", o);
							const inside = yield* fs.stat(target);
							// A proxy, not a spread: the open file's methods live on its prototype.
							const overrides: Record<string | symbol, unknown> = {
								stat: Effect.map(outside.stat, (info) => ({ ...info, dev: inside.dev, ino: inside.ino })),
								fd: withFd ? FD : undefined,
							};
							return new Proxy(outside, {
								get: (held, key) => {
									if (key in overrides) return overrides[key];
									const value = Reflect.get(held, key, held);
									return typeof value === "function" ? value.bind(held) : value;
								},
							});
						}),
			readLink: (p) =>
				p === `/proc/self/fd/${FD}` && trueName !== undefined ? Effect.succeed(trueName) : fs.readLink(p),
		});
	};

	it.effect("refuses a file whose true path is outside the root, though every path-based check says inside", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(readConfinedBytes(MOUNT, target));
			assert.instanceOf(error, ConfinementError);
			assert.strictEqual((error as ConfinementError).reason, "outside");
		}).pipe(Effect.provide(overridePlatform(procSeed, raced("/outside/dir/a.md")))),
	);

	it.effect("control: the same open whose true path is under the root is read", () =>
		Effect.gen(function* () {
			assert.strictEqual(text(yield* readConfinedBytes(MOUNT, target)), "SECRET\n");
		}).pipe(Effect.provide(overridePlatform(procSeed, raced(target)))),
	);

	// The rule is a path prefix at a separator: a root `/a/b` does not contain `/a/bc/x`.
	it.effect("refuses a true path that only shares the root's spelling as a prefix (a sibling directory)", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(readConfinedBytes(MOUNT, target));
			assert.instanceOf(error, ConfinementError);
			assert.strictEqual((error as ConfinementError).reason, "outside");
		}).pipe(Effect.provide(overridePlatform(procSeed, raced(`${MOUNT}-sibling/real/a.md`)))),
	);

	// The kernel names a file another process replaced or removed `<path> (deleted)`: still the file under the root.
	it.effect("control: a true path under the root with the kernel's ' (deleted)' suffix is read", () =>
		Effect.gen(function* () {
			assert.strictEqual(text(yield* readConfinedBytes(MOUNT, target)), "SECRET\n");
		}).pipe(Effect.provide(overridePlatform(procSeed, raced(`${target} (deleted)`)))),
	);

	it.effect("control: the root itself counts as inside", () =>
		Effect.gen(function* () {
			assert.strictEqual(text(yield* readConfinedBytes(MOUNT, target)), "SECRET\n");
		}).pipe(Effect.provide(overridePlatform(procSeed, raced(MOUNT)))),
	);

	it.effect("a real root the caller already resolved is used as it is, and is not resolved again", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(readConfinedBytes(MOUNT, target, { realRoot: "/elsewhere" }));
			assert.strictEqual((error as ConfinementError).reason, "outside");
			// Control: the true root given as `realRoot` reads it.
			assert.strictEqual(text(yield* readConfinedBytes(MOUNT, target, { realRoot: MOUNT })), "SECRET\n");
		}).pipe(Effect.provide(overridePlatform(procSeed, raced(target)))),
	);

	it.effect("control: where the open file has no descriptor (the documented gap) the read proceeds as before", () =>
		Effect.gen(function* () {
			assert.strictEqual(text(yield* readConfinedBytes(MOUNT, target)), "SECRET\n");
		}).pipe(Effect.provide(overridePlatform(procSeed, raced("/outside/dir/a.md", false)))),
	);

	it.effect("control: where /proc/self/fd cannot be read (not Linux) the read proceeds as before", () =>
		Effect.gen(function* () {
			assert.strictEqual(text(yield* readConfinedBytes(MOUNT, target)), "SECRET\n");
		}).pipe(Effect.provide(overridePlatform(procSeed, raced(undefined)))),
	);
});

describe("readConfinedPrefix", () => {
	const big = `${MOUNT}/big.md`;
	const content = "0123456789".repeat(30_000);
	const prefix = (maxBytes: number) => readConfinedPrefix(MOUNT, big, maxBytes);

	it.effect("holds at most maxBytes of a larger file and reports the whole size", () =>
		Effect.gen(function* () {
			const read = yield* prefix(100_000);
			assert.strictEqual(read.bytes.length, 100_000);
			assert.strictEqual(new TextDecoder().decode(read.bytes), content.slice(0, 100_000));
			assert.strictEqual(read.size, 300_000);
		}).pipe(Effect.provide(platform({ [big]: content }))),
	);

	it.effect("never asks the open file for more than maxBytes in all", () => {
		const asked: Array<number> = [];
		const layer = overridePlatform({ [big]: content }, (base) => ({
			open: (path, options) =>
				Effect.map(base.open(path, options), (file) =>
					MemoryFileSystem.wrapFile(file, {
						readAlloc: (size) => {
							asked.push(Number(size));
							return undefined;
						},
					}),
				),
		}));
		return Effect.gen(function* () {
			yield* prefix(100_000);
			assert.isAbove(asked.length, 1, "the read went through the wrapped handle, in pieces");
			assert.isAtMost(
				asked.reduce((sum, size) => sum + size, 0),
				100_000 + asked.length,
			);
		}).pipe(Effect.provide(layer));
	});

	it.effect("control: a file smaller than maxBytes comes back whole, with its size", () =>
		Effect.gen(function* () {
			const read = yield* prefix(1_000_000);
			assert.strictEqual(read.bytes.length, 300_000);
			assert.strictEqual(read.size, 300_000);
		}).pipe(Effect.provide(platform({ [big]: content }))),
	);

	it.effect("refuses what readConfinedBytes refuses: a link out of the root is never read", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(readConfinedPrefix(MOUNT, `${MOUNT}/leaf-out.md`, 10));
			assert.instanceOf(error, ConfinementError);
			assert.strictEqual((error as ConfinementError).reason, "outside");
		}).pipe(Effect.provide(platform(seed))),
	);
});

describe("changedWhileRead", () => {
	it("quotes the subject, and is the wording ConfinementError uses for a changed file", () => {
		assert.strictEqual(changedWhileRead("a/b.md"), '"a/b.md" changed while it was read; try again');
		assert.strictEqual(
			new ConfinementError({ root: MOUNT, path: "/m/a.md", reason: "changed" }).message,
			changedWhileRead("/m/a.md"),
		);
	});
});

describe("a file that is not a regular file (#704)", () => {
	const pipe = `${MOUNT}/pipe.md`;
	const seeded = (type: Parameters<typeof MemoryFileSystem.special>[0]) => ({
		...seed,
		[pipe]: MemoryFileSystem.special(type),
		"/outside/pipe": MemoryFileSystem.special(type),
		[`${MOUNT}/to-pipe.md`]: MemoryFileSystem.symlink(pipe),
		[`${MOUNT}/to-outside-pipe.md`]: MemoryFileSystem.symlink("/outside/pipe"),
	});

	for (const type of ["FIFO", "Socket", "BlockDevice", "CharacterDevice"] as const) {
		it.effect(`refuses a ${type} without opening it, directly and through a link inside the root`, () => {
			const special = hangingSpecials(seeded(type));
			return Effect.gen(function* () {
				for (const relative of ["pipe.md", "to-pipe.md"]) {
					const error = yield* Effect.flip(read(relative));
					assert.instanceOf(error, ConfinementError);
					assert.strictEqual((error as ConfinementError).reason, "not-regular");
					assert.strictEqual(
						error.message,
						`"${MOUNT}/${relative}" is not a regular file (a FIFO, a socket or a device), so it is not read`,
					);
				}
				assert.deepStrictEqual(special.opened, []);
				// control: a regular file beside it is read through the same platform
				assert.strictEqual(yield* read("real/a.md"), "inside\n");
			}).pipe(Effect.provide(special.layer));
		});
	}

	it.effect("a link out of the root to a FIFO is still an escape", () => {
		const special = hangingSpecials(seeded("FIFO"));
		return Effect.gen(function* () {
			const error = yield* Effect.flip(read("to-outside-pipe.md"));
			assert.strictEqual((error as ConfinementError).reason, "outside");
			assert.deepStrictEqual(special.opened, []);
		}).pipe(Effect.provide(special.layer));
	});

	it.effect("one put there after the check is refused by the open handle's own type, before a byte is read", () => {
		const target = `${MOUNT}/real/a.md`;
		return Effect.gen(function* () {
			const error = yield* Effect.flip(read("real/a.md"));
			assert.strictEqual((error as ConfinementError).reason, "not-regular");
		}).pipe(
			Effect.provide(
				overridePlatform(seed, (fs) => ({
					open: (path, options) =>
						Effect.map(fs.open(path, options), (file) =>
							path === target
								? Object.create(file, {
										stat: { value: Effect.map(file.stat, (info) => ({ ...info, type: "FIFO" as const })) },
										readAlloc: { value: () => Effect.never },
									})
								: file,
						),
				})),
			),
		);
	});

	it.effect("one put there after the check, that the platform refuses to open, is the same refusal", () => {
		const swap = MemoryFileSystem.interleave(
			(fs) =>
				Effect.gen(function* () {
					yield* fs.remove(`${MOUNT}/real/a.md`);
					yield* fs.rename(pipe, `${MOUNT}/real/a.md`);
				}),
			{ path: `${MOUNT}/real/a.md` },
		);
		return Effect.gen(function* () {
			const error = yield* Effect.flip(read("real/a.md"));
			assert.strictEqual(swap.ran, 1, "the swap must have run");
			assert.strictEqual((error as ConfinementError).reason, "not-regular");
		}).pipe(Effect.provide(platformWithFaults(seeded("FIFO"), { open: swap })));
	});
});
