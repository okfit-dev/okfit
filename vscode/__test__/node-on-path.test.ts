import * as NodePath from "@effect/platform-node/NodePath";
import { assert, describe, it } from "@effect/vitest";
import type { MemoryFileSystemSeed } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import { ByteSize, Effect, FileSystem, Layer, Option, PlatformError } from "effect";
import { nodeOnPath } from "../src/node-on-path.js";

/** A `node` that can be executed. */
const node = MemoryFileSystem.file("", { mode: 0o755 });

const find = (
	seed: MemoryFileSystemSeed,
	PATH: string | undefined,
	workspaceFolders: ReadonlyArray<string> = ["/home/me/work"],
) =>
	nodeOnPath({ env: { PATH }, workspaceFolders }).pipe(
		Effect.provide(MemoryFileSystem.layerWithPath({ "/home/me/work/README.md": "", ...seed })),
	);

const cases: ReadonlyArray<
	readonly [name: string, found: ReturnType<typeof find>, node: string | undefined, rejected: number]
> = [
	[
		"the first PATH entry that holds a node, as an absolute path",
		find({ "/usr/local/bin/node": node, "/usr/bin/node": node }, "/usr/local/bin:/usr/bin"),
		"/usr/local/bin/node",
		0,
	],
	[
		"the next entry when the first holds none",
		find({ "/usr/bin/node": node }, "/usr/local/bin:/usr/bin"),
		"/usr/bin/node",
		0,
	],
	["nothing when PATH is unset", find({ "/usr/bin/node": node }, undefined), undefined, 0],
	["nothing when PATH holds no node", find({}, "/usr/local/bin:/usr/bin"), undefined, 0],
	[
		"nothing from the current directory: empty and relative entries are skipped",
		find({ "/node": node, "/bin/node": node, "/usr/bin/node": node }, ":.:bin:./node_modules/.bin:/usr/bin"),
		"/usr/bin/node",
		0,
	],
	[
		"a node past one that cannot be executed",
		find({ "/a/node": MemoryFileSystem.file("", { mode: 0o644 }), "/usr/bin/node": node }, "/a:/usr/bin"),
		"/usr/bin/node",
		0,
	],
	[
		"a node past one inside a workspace folder, which it counts",
		find({ "/home/me/work/bin/node": node, "/usr/bin/node": node }, "/home/me/work/bin:/usr/bin"),
		"/usr/bin/node",
		1,
	],
	[
		"no node of a workspace folder that is the PATH entry itself",
		find({ "/home/me/work/node": node }, "/home/me/work"),
		undefined,
		1,
	],
	[
		"no node that is a link into the workspace",
		find(
			{ "/home/me/work/planted/node": node, "/usr/bin/node": MemoryFileSystem.symlink("/home/me/work/planted/node") },
			"/usr/bin",
		),
		undefined,
		1,
	],
	[
		"no node of a PATH entry that is a link into the workspace",
		find(
			{ "/home/me/work/shims/node": node, "/opt/shims": MemoryFileSystem.symlink("/home/me/work/shims") },
			"/opt/shims",
		),
		undefined,
		1,
	],
	[
		"no node when the workspace folder itself is reached through a link",
		find({ "/real/work/bin/node": node, "/linked": MemoryFileSystem.symlink("/real/work") }, "/real/work/bin", [
			"/linked",
		]),
		undefined,
		1,
	],
	[
		"a node in a sibling directory that shares the folder's name prefix",
		find({ "/home/me/work-tools/bin/node": node }, "/home/me/work-tools/bin"),
		"/home/me/work-tools/bin/node",
		0,
	],
	[
		"no node that lies in any of several workspace folders",
		find({ "/a/bin/node": node, "/b/bin/node": node }, "/b/bin:/a/bin", ["/a", "/b"]),
		undefined,
		2,
	],
	[
		"no node at all when a workspace folder has no absolute path",
		find({ "/usr/bin/node": node }, "/usr/bin", ["work"]),
		undefined,
		0,
	],
];

describe("nodeOnPath", () => {
	for (const [name, found, expected, rejected] of cases) {
		it.effect(`finds ${name}`, () =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* found, { node: expected, rejected });
			}),
		);
	}

	describe("on Windows", () => {
		const nodejs = "C:\\Program Files\\nodejs";
		const files = new Set(["c:\\work\\bin\\node.exe", "c:\\work\\node.exe", `${nodejs}\\node.exe`.toLowerCase()]);
		/** A Windows disk: `files` and nothing else, no links, and no letter case. */
		const Disk = FileSystem.layerNoop({
			realPath: (path) => Effect.succeed(path),
			stat: (path) => {
				const key = path.toLowerCase();
				const isFile = files.has(key);
				if (!isFile && ![...files].some((file) => file.startsWith(key.endsWith("\\") ? key : `${key}\\`))) {
					return Effect.fail(PlatformError.systemError({ _tag: "NotFound", module: "FileSystem", method: "stat" }));
				}
				return Effect.succeed({
					type: isFile ? "File" : "Directory",
					mtime: Option.none(),
					atime: Option.none(),
					birthtime: Option.none(),
					dev: 1n,
					ino: Option.none(),
					mode: 0o666,
					nlink: Option.none(),
					uid: Option.none(),
					gid: Option.none(),
					rdev: Option.none(),
					size: ByteSize.bytes(0),
					blksize: Option.none(),
					blocks: Option.none(),
				});
			},
		});
		const findWin = (Path: string, workspaceFolders: ReadonlyArray<string> = ["C:\\work"]) =>
			nodeOnPath({ env: { Path }, workspaceFolders }).pipe(Effect.provide(Layer.merge(Disk, NodePath.layerWin32)));
		const outside = `${nodejs}\\node.exe`;

		it.effect("looks for node.exe, skips a workspace copy, and compares paths without case", () =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* findWin(`C:\\work\\bin;${nodejs}`), { node: outside, rejected: 1 });
				assert.strictEqual((yield* findWin(`C:\\work\\bin;${nodejs}`, ["c:\\WORK"])).rejected, 1);
			}),
		);

		it.effect("never resolves the current directory, and reads an entry in quotes", () =>
			Effect.gen(function* () {
				assert.strictEqual((yield* findWin(`.;${nodejs}`)).node, outside);
				assert.strictEqual((yield* findWin(`"${nodejs}"`)).node, outside);
			}),
		);
	});
});
