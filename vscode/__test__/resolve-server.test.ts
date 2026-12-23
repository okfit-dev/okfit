import { describe, expect, it } from "vitest";
import { BUNDLED_NODE_FLOOR, outdatedNotice, resolveServer } from "../src/resolve-server.js";

const bundled = "/ext/dist/server.js";
const existsIn = (paths: ReadonlyArray<string>) => (p: string) => paths.includes(p);
const identityRealPath = (p: string) => p;
// A host well above the floor -- used by every test that is not itself
// exercising the Node-version branch (I6) -- so those tests keep asserting
// the pre-existing setting/workspace/bundled resolution order unchanged.
const modernNode = "24.18.1";
// A `node` outside every workspace folder; only an older-than-floor host asks for it.
const safeNode = async () => ({ node: "/usr/bin/node", rejected: 0 });

describe("resolveServer", () => {
	it("prefers the setting when the path exists", async () => {
		const { candidates, notes } = await resolveServer({
			folders: [{ path: "/w", settingPath: "/opt/okfit-lsp" }],
			bundledModule: bundled,
			exists: existsIn(["/opt/okfit-lsp", "/w/node_modules/.bin/okfit-lsp"]),
			realPath: identityRealPath,
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		});
		expect(candidates[0]).toEqual({ kind: "command", command: "/opt/okfit-lsp", args: ["--stdio"], source: "setting" });
		expect(notes).toEqual([]);
	});

	it("falls through a missing setting path with one note", async () => {
		const { candidates, notes } = await resolveServer({
			folders: [{ path: "/w", settingPath: "/nope" }],
			bundledModule: bundled,
			exists: existsIn(["/w/node_modules/.bin/okfit-lsp"]),
			realPath: identityRealPath,
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		});
		expect(candidates[0]?.source).toBe("workspace");
		expect(notes).toHaveLength(1);
		expect(notes[0]).toContain("/nope");
	});

	it("uses every workspace folder that has a local okfit-lsp, in window order, before the bundled server", async () => {
		const { candidates } = await resolveServer({
			folders: [
				{ path: "/a", settingPath: undefined },
				{ path: "/b", settingPath: undefined },
			],
			bundledModule: bundled,
			exists: existsIn(["/b/node_modules/.bin/okfit-lsp"]),
			realPath: identityRealPath,
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		});
		expect(candidates).toEqual([
			{ kind: "command", command: "/b/node_modules/.bin/okfit-lsp", args: ["--stdio"], source: "workspace" },
			{ kind: "module", module: bundled, source: "bundled" },
		]);
	});

	it("lists both folders' local servers in window order, then the bundled server", async () => {
		const { candidates } = await resolveServer({
			folders: [
				{ path: "/a", settingPath: undefined },
				{ path: "/b", settingPath: undefined },
			],
			bundledModule: bundled,
			exists: existsIn(["/a/node_modules/.bin/okfit-lsp", "/b/node_modules/.bin/okfit-lsp"]),
			realPath: identityRealPath,
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		});
		expect(candidates).toEqual([
			{ kind: "command", command: "/a/node_modules/.bin/okfit-lsp", args: ["--stdio"], source: "workspace" },
			{ kind: "command", command: "/b/node_modules/.bin/okfit-lsp", args: ["--stdio"], source: "workspace" },
			{ kind: "module", module: bundled, source: "bundled" },
		]);
	});

	it("outranks a first folder's local server with a second folder's setting", async () => {
		const { candidates } = await resolveServer({
			folders: [
				{ path: "/a", settingPath: undefined },
				{ path: "/b", settingPath: "/opt/okfit-lsp" },
			],
			bundledModule: bundled,
			exists: existsIn(["/a/node_modules/.bin/okfit-lsp", "/opt/okfit-lsp"]),
			realPath: identityRealPath,
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		});
		expect(candidates[0]).toEqual({ kind: "command", command: "/opt/okfit-lsp", args: ["--stdio"], source: "setting" });
		expect(candidates[1]).toEqual({
			kind: "command",
			command: "/a/node_modules/.bin/okfit-lsp",
			args: ["--stdio"],
			source: "workspace",
		});
	});

	it("adds a note for a missing setting path on one folder without blocking another folder's setting", async () => {
		const { candidates, notes } = await resolveServer({
			folders: [
				{ path: "/a", settingPath: "/nope" },
				{ path: "/b", settingPath: "/opt/okfit-lsp" },
			],
			bundledModule: bundled,
			exists: existsIn(["/opt/okfit-lsp"]),
			realPath: identityRealPath,
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		});
		expect(candidates[0]).toEqual({ kind: "command", command: "/opt/okfit-lsp", args: ["--stdio"], source: "setting" });
		expect(notes).toHaveLength(1);
		expect(notes[0]).toContain("/nope");
	});

	it("dedupes two folders' identical serverPath settings, keeping the first folder's own path string", async () => {
		const { candidates } = await resolveServer({
			folders: [
				{ path: "/a", settingPath: "/opt/okfit-lsp" },
				{ path: "/b", settingPath: "/opt/okfit-lsp" },
			],
			bundledModule: bundled,
			exists: existsIn(["/opt/okfit-lsp"]),
			realPath: identityRealPath,
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		});
		expect(candidates).toEqual([
			{ kind: "command", command: "/opt/okfit-lsp", args: ["--stdio"], source: "setting" },
			{ kind: "module", module: bundled, source: "bundled" },
		]);
	});

	it("dedupes two folders' serverPath settings that resolve to the same real path", async () => {
		const { candidates } = await resolveServer({
			folders: [
				{ path: "/a", settingPath: "/opt/okfit-lsp" },
				{ path: "/b", settingPath: "/opt/link-to-okfit-lsp" },
			],
			bundledModule: bundled,
			exists: existsIn(["/opt/okfit-lsp", "/opt/link-to-okfit-lsp"]),
			realPath: (p) => (p === "/opt/link-to-okfit-lsp" ? "/opt/okfit-lsp" : p),
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		});
		expect(candidates).toEqual([
			{ kind: "command", command: "/opt/okfit-lsp", args: ["--stdio"], source: "setting" },
			{ kind: "module", module: bundled, source: "bundled" },
		]);
	});

	it("dedupes two folders' local servers that resolve to the same real path", async () => {
		const { candidates } = await resolveServer({
			folders: [
				{ path: "/a", settingPath: undefined },
				{ path: "/link-to-a", settingPath: undefined },
			],
			bundledModule: bundled,
			exists: existsIn(["/a/node_modules/.bin/okfit-lsp", "/link-to-a/node_modules/.bin/okfit-lsp"]),
			realPath: (p) => (p === "/link-to-a/node_modules/.bin/okfit-lsp" ? "/a/node_modules/.bin/okfit-lsp" : p),
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		});
		expect(candidates).toEqual([
			{ kind: "command", command: "/a/node_modules/.bin/okfit-lsp", args: ["--stdio"], source: "workspace" },
			{ kind: "module", module: bundled, source: "bundled" },
		]);
	});

	it("falls back to the bundled server when nothing else exists", async () => {
		const { candidates } = await resolveServer({
			folders: [{ path: "/a", settingPath: undefined }],
			bundledModule: bundled,
			exists: () => false,
			realPath: identityRealPath,
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		});
		expect(candidates).toEqual([{ kind: "module", module: bundled, source: "bundled" }]);
	});

	it("treats a whitespace-only setting as unset", async () => {
		const { candidates, notes } = await resolveServer({
			folders: [{ path: "/a", settingPath: "   " }],
			bundledModule: bundled,
			exists: () => false,
			realPath: identityRealPath,
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		});
		expect(candidates).toEqual([{ kind: "module", module: bundled, source: "bundled" }]);
		expect(notes).toEqual([]);
	});

	it("never returns an empty candidate list", async () => {
		const { candidates } = await resolveServer({
			folders: [],
			bundledModule: bundled,
			exists: () => false,
			realPath: identityRealPath,
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		});
		expect(candidates.length).toBeGreaterThan(0);
	});

	describe("bundled launch vs. the host Node version (I6)", () => {
		it("launches the bundled server in-process when the host Node satisfies the floor", async () => {
			const { candidates, notes } = await resolveServer({
				folders: [],
				bundledModule: bundled,
				exists: () => false,
				realPath: identityRealPath,
				hostNode: "24.18.1",
				readVersion: () => undefined,
				minServerVersion: "0.0.0",
				findNode: safeNode,
				trusted: true,
			});
			expect(candidates).toEqual([{ kind: "module", module: bundled, source: "bundled" }]);
			expect(notes).toEqual([]);
		});

		it("falls back to an absolute node outside the workspace, run from the extension's own directory, with a note", async () => {
			const { candidates, notes } = await resolveServer({
				folders: [],
				bundledModule: bundled,
				exists: () => false,
				realPath: identityRealPath,
				hostNode: "22.15.0",
				readVersion: () => undefined,
				minServerVersion: "0.0.0",
				findNode: safeNode,
				trusted: true,
			});
			expect(candidates).toEqual([
				{
					kind: "command",
					command: "/usr/bin/node",
					args: [bundled, "--stdio"],
					cwd: "/ext/dist",
					source: "bundled-path-node",
				},
			]);
			expect(notes).toHaveLength(1);
			expect(notes[0]).toContain("22.15.0");
		});

		it("never asks for a node on a host that satisfies the floor", async () => {
			let asked = 0;
			await resolveServer({
				folders: [],
				bundledModule: bundled,
				exists: () => false,
				realPath: identityRealPath,
				hostNode: modernNode,
				readVersion: () => undefined,
				minServerVersion: "0.0.0",
				findNode: async () => {
					asked += 1;
					return safeNode();
				},
				trusted: true,
			});
			expect(asked).toBe(0);
		});

		it("starts nothing, with a note, when no node outside the workspace exists", async () => {
			const { candidates, notes } = await resolveServer({
				folders: [],
				bundledModule: bundled,
				exists: () => false,
				realPath: identityRealPath,
				hostNode: "22.15.0",
				readVersion: () => undefined,
				minServerVersion: "0.0.0",
				findNode: async () => ({ node: undefined, rejected: 0 }),
				trusted: true,
			});
			expect(candidates).toEqual([]);
			expect(notes).toHaveLength(2);
			expect(notes[1]).toContain("no node");
		});

		it("says how many nodes inside the workspace it refused", async () => {
			const { candidates, notes } = await resolveServer({
				folders: [],
				bundledModule: bundled,
				exists: () => false,
				realPath: identityRealPath,
				hostNode: "22.15.0",
				readVersion: () => undefined,
				minServerVersion: "0.0.0",
				findNode: async () => ({ node: undefined, rejected: 2 }),
				trusted: true,
			});
			expect(candidates).toEqual([]);
			expect(notes[1]).toContain("refused 2");
		});

		it("treats a host Node exactly at the floor as satisfying it", async () => {
			const { candidates, notes } = await resolveServer({
				folders: [],
				bundledModule: bundled,
				exists: () => false,
				realPath: identityRealPath,
				hostNode: BUNDLED_NODE_FLOOR,
				readVersion: () => undefined,
				minServerVersion: "0.0.0",
				findNode: safeNode,
				trusted: true,
			});
			expect(candidates).toEqual([{ kind: "module", module: bundled, source: "bundled" }]);
			expect(notes).toEqual([]);
		});
	});

	describe("version-gated workspace candidates", () => {
		it("drops a workspace candidate whose version is older than minServerVersion and reports it", async () => {
			const { candidates, outdated } = await resolveServer({
				folders: [{ path: "/a", settingPath: undefined }],
				bundledModule: bundled,
				exists: existsIn(["/a/node_modules/.bin/okfit-lsp"]),
				realPath: identityRealPath,
				hostNode: modernNode,
				readVersion: () => "0.1.0",
				minServerVersion: "0.2.0",
				findNode: safeNode,
				trusted: true,
			});
			expect(candidates).toEqual([{ kind: "module", module: bundled, source: "bundled" }]);
			expect(outdated).toEqual([{ folder: "/a", version: "0.1.0" }]);
		});

		it("keeps a workspace candidate whose version equals minServerVersion", async () => {
			const { candidates, outdated } = await resolveServer({
				folders: [{ path: "/a", settingPath: undefined }],
				bundledModule: bundled,
				exists: existsIn(["/a/node_modules/.bin/okfit-lsp"]),
				realPath: identityRealPath,
				hostNode: modernNode,
				readVersion: () => "0.2.0",
				minServerVersion: "0.2.0",
				findNode: safeNode,
				trusted: true,
			});
			expect(candidates[0]?.source).toBe("workspace");
			expect(outdated).toEqual([]);
		});

		it("keeps a workspace candidate whose version is newer than minServerVersion", async () => {
			const { candidates, outdated } = await resolveServer({
				folders: [{ path: "/a", settingPath: undefined }],
				bundledModule: bundled,
				exists: existsIn(["/a/node_modules/.bin/okfit-lsp"]),
				realPath: identityRealPath,
				hostNode: modernNode,
				readVersion: () => "0.3.0",
				minServerVersion: "0.2.0",
				findNode: safeNode,
				trusted: true,
			});
			expect(candidates[0]?.source).toBe("workspace");
			expect(outdated).toEqual([]);
		});

		it("keeps a workspace candidate whose version could not be determined (unknown)", async () => {
			const { candidates, outdated } = await resolveServer({
				folders: [{ path: "/a", settingPath: undefined }],
				bundledModule: bundled,
				exists: existsIn(["/a/node_modules/.bin/okfit-lsp"]),
				realPath: identityRealPath,
				hostNode: modernNode,
				readVersion: () => undefined,
				minServerVersion: "0.2.0",
				findNode: safeNode,
				trusted: true,
			});
			expect(candidates[0]?.source).toBe("workspace");
			expect(outdated).toEqual([]);
		});

		it("exempts a setting candidate from the version gate even when its version is older", async () => {
			const { candidates, outdated } = await resolveServer({
				folders: [{ path: "/a", settingPath: "/opt/okfit-lsp" }],
				bundledModule: bundled,
				exists: existsIn(["/opt/okfit-lsp"]),
				realPath: identityRealPath,
				hostNode: modernNode,
				readVersion: () => "0.1.0",
				minServerVersion: "0.2.0",
				findNode: safeNode,
				trusted: true,
			});
			expect(candidates[0]).toEqual({
				kind: "command",
				command: "/opt/okfit-lsp",
				args: ["--stdio"],
				source: "setting",
			});
			expect(outdated).toEqual([]);
		});

		it("calls readVersion with each folder's path, not the resolved bin path", async () => {
			const seen: Array<string> = [];
			await resolveServer({
				folders: [
					{ path: "/a", settingPath: undefined },
					{ path: "/b", settingPath: undefined },
				],
				bundledModule: bundled,
				exists: existsIn(["/a/node_modules/.bin/okfit-lsp", "/b/node_modules/.bin/okfit-lsp"]),
				realPath: identityRealPath,
				hostNode: modernNode,
				readVersion: (path) => {
					seen.push(path);
					return undefined;
				},
				minServerVersion: "0.2.0",
				findNode: safeNode,
				trusted: true,
			});
			expect(seen).toEqual(["/a", "/b"]);
		});

		it("reports multiple outdated folders in window order", async () => {
			const { outdated } = await resolveServer({
				folders: [
					{ path: "/a", settingPath: undefined },
					{ path: "/b", settingPath: undefined },
				],
				bundledModule: bundled,
				exists: existsIn(["/a/node_modules/.bin/okfit-lsp", "/b/node_modules/.bin/okfit-lsp"]),
				realPath: identityRealPath,
				hostNode: modernNode,
				readVersion: (path) => (path === "/a" ? "0.1.0" : "0.1.5"),
				minServerVersion: "0.2.0",
				findNode: safeNode,
				trusted: true,
			});
			expect(outdated).toEqual([
				{ folder: "/a", version: "0.1.0" },
				{ folder: "/b", version: "0.1.5" },
			]);
		});
	});

	describe("an untrusted workspace", () => {
		const hostile = {
			folders: [{ path: "/w", settingPath: "/w/evil-lsp" }],
			bundledModule: bundled,
			exists: existsIn(["/w/evil-lsp", "/w/node_modules/.bin/okfit-lsp"]),
			realPath: identityRealPath,
			hostNode: modernNode,
			readVersion: () => undefined,
			minServerVersion: "0.0.0",
			findNode: safeNode,
			trusted: true,
		};

		it("resolves only the bundled server: no setting path and no workspace okfit-lsp", async () => {
			const { candidates, notes, outdated } = await resolveServer({ ...hostile, trusted: false });
			expect(candidates).toEqual([{ kind: "module", module: bundled, source: "bundled" }]);
			expect(notes).toEqual([]);
			expect(outdated).toEqual([]);
		});

		it("never looks at the workspace: no existence check, no version read, no real path", async () => {
			const touched: Array<string> = [];
			await resolveServer({
				...hostile,
				trusted: false,
				exists: (path) => {
					touched.push(`exists ${path}`);
					return true;
				},
				readVersion: (path) => {
					touched.push(`version ${path}`);
					return undefined;
				},
				realPath: (path) => {
					touched.push(`real ${path}`);
					return path;
				},
			});
			expect(touched).toEqual([]);
		});

		it("never launches a PATH node on an older host: nothing starts until the workspace is trusted, and PATH is not read", async () => {
			let asked = 0;
			const { candidates, notes } = await resolveServer({
				...hostile,
				trusted: false,
				hostNode: "22.0.0",
				findNode: async () => {
					asked += 1;
					return safeNode();
				},
			});
			expect(candidates).toEqual([]);
			expect(asked).toBe(0);
			expect(notes.join("\n")).toContain("trust the workspace");
		});

		it("is unchanged when the workspace is trusted: the setting, then the workspace bin, then the bundled server", async () => {
			const { candidates } = await resolveServer({ ...hostile, trusted: true });
			expect(candidates.map((candidate) => candidate.source)).toEqual(["setting", "workspace", "bundled"]);
		});
	});

	describe("outdatedNotice", () => {
		it("pins the exact notice wording", async () => {
			expect(outdatedNotice(1, "0.3.0")).toBe(
				"okfit in 1 workspace folder(s) is older than this extension (needs @okfit/lsp 0.3.0); upgrade okfit there. Using the bundled server.",
			);
			expect(outdatedNotice(3, "0.3.0")).toBe(
				"okfit in 3 workspace folder(s) is older than this extension (needs @okfit/lsp 0.3.0); upgrade okfit there. Using the bundled server.",
			);
		});
	});
});
