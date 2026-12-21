import { posix, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { findNodeOnPath } from "../src/node-on-path.js";

const files = (...paths: ReadonlyArray<string>) => {
	const set = new Set(paths);
	return (path: string) => set.has(path);
};
const identity = (path: string) => path;

const posixBase = {
	path: posix,
	platform: "linux",
	pathEnv: "/usr/local/bin:/usr/bin",
	workspaceFolders: ["/home/me/work"],
	isFile: files("/usr/bin/node"),
	realPath: identity,
} as const;

describe("findNodeOnPath", () => {
	it("resolves node to an absolute path: the first PATH entry that holds a file", () => {
		expect(findNodeOnPath({ ...posixBase, isFile: files("/usr/local/bin/node", "/usr/bin/node") })).toEqual({
			node: "/usr/local/bin/node",
			rejected: 0,
		});
		expect(findNodeOnPath(posixBase)).toEqual({ node: "/usr/bin/node", rejected: 0 });
	});

	it("finds nothing when PATH is unset or holds no node", () => {
		expect(findNodeOnPath({ ...posixBase, pathEnv: undefined })).toEqual({ node: undefined, rejected: 0 });
		expect(findNodeOnPath({ ...posixBase, isFile: files() })).toEqual({ node: undefined, rejected: 0 });
	});

	it("never looks in the current directory: empty and relative PATH entries are skipped, and never counted as found", () => {
		const looked: Array<string> = [];
		const result = findNodeOnPath({
			...posixBase,
			pathEnv: ":.:bin:./node_modules/.bin:/usr/bin",
			isFile: (path) => {
				looked.push(path);
				return path === "/usr/bin/node";
			},
		});
		expect(result.node).toBe("/usr/bin/node");
		expect(looked).toEqual(["/usr/bin/node"]);
	});

	it("refuses a node inside a workspace folder, counts it, and moves on to the next entry", () => {
		const result = findNodeOnPath({
			...posixBase,
			pathEnv: "/home/me/work/bin:/usr/bin",
			isFile: files("/home/me/work/bin/node", "/usr/bin/node"),
		});
		expect(result).toEqual({ node: "/usr/bin/node", rejected: 1 });
	});

	it("refuses the node of a workspace folder that is the PATH entry itself", () => {
		const result = findNodeOnPath({
			...posixBase,
			pathEnv: "/home/me/work",
			isFile: files("/home/me/work/node"),
		});
		expect(result).toEqual({ node: undefined, rejected: 1 });
	});

	it("refuses a node outside the workspace that is a link into it (the real path decides)", () => {
		const result = findNodeOnPath({
			...posixBase,
			pathEnv: "/usr/bin",
			isFile: files("/usr/bin/node"),
			realPath: (path) => (path === "/usr/bin/node" ? "/home/me/work/planted/node" : path),
		});
		expect(result).toEqual({ node: undefined, rejected: 1 });
	});

	it("refuses a PATH entry that is a link into the workspace", () => {
		const result = findNodeOnPath({
			...posixBase,
			pathEnv: "/opt/shims",
			isFile: files("/opt/shims/node"),
			realPath: (path) => (path === "/opt/shims" ? "/home/me/work/shims" : path),
		});
		expect(result).toEqual({ node: undefined, rejected: 1 });
	});

	it("refuses a node when the workspace folder itself is reached through a link", () => {
		const result = findNodeOnPath({
			...posixBase,
			pathEnv: "/linked/bin",
			workspaceFolders: ["/home/me/work"],
			isFile: files("/linked/bin/node"),
			realPath: (path) => (path === "/linked/bin" ? "/real/work/bin" : path === "/home/me/work" ? "/real/work" : path),
		});
		expect(result).toEqual({ node: undefined, rejected: 1 });
	});

	it("does not mistake a sibling directory that shares the folder's name prefix for the workspace", () => {
		const result = findNodeOnPath({
			...posixBase,
			pathEnv: "/home/me/work-tools/bin",
			isFile: files("/home/me/work-tools/bin/node"),
		});
		expect(result).toEqual({ node: "/home/me/work-tools/bin/node", rejected: 0 });
	});

	it("refuses every candidate while it lies in any of several workspace folders", () => {
		const result = findNodeOnPath({
			...posixBase,
			pathEnv: "/b/bin:/a/bin",
			workspaceFolders: ["/a", "/b"],
			isFile: files("/a/bin/node", "/b/bin/node"),
		});
		expect(result).toEqual({ node: undefined, rejected: 2 });
	});

	describe("on Windows", () => {
		const winBase = {
			path: win32,
			platform: "win32",
			pathEnv: "C:\\work\\bin;C:\\Program Files\\nodejs",
			workspaceFolders: ["C:\\work"],
			isFile: files("C:\\work\\bin\\node.exe", "C:\\Program Files\\nodejs\\node.exe"),
			realPath: identity,
		} as const;

		it("looks for node.exe, skips a workspace copy, and compares paths without case", () => {
			expect(findNodeOnPath(winBase)).toEqual({ node: "C:\\Program Files\\nodejs\\node.exe", rejected: 1 });
			expect(findNodeOnPath({ ...winBase, workspaceFolders: ["c:\\WORK"] }).rejected).toBe(1);
		});

		it("never resolves the current directory first: it spawns the absolute path and ignores a bare ./node.exe", () => {
			const result = findNodeOnPath({
				...winBase,
				pathEnv: ".;C:\\Program Files\\nodejs",
				workspaceFolders: ["C:\\work"],
			});
			expect(result.node).toBe("C:\\Program Files\\nodejs\\node.exe");
		});

		it("strips the quotes a PATH entry may carry", () => {
			expect(findNodeOnPath({ ...winBase, pathEnv: '"C:\\Program Files\\nodejs"' }).node).toBe(
				"C:\\Program Files\\nodejs\\node.exe",
			);
		});
	});
});
