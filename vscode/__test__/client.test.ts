import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// `client.ts` imports `vscode` and `vscode-languageclient/node`, which exist only in the extension host: both are replaced
// here by fakes that record what the client was built with, so the real `startClient` runs against them.
const host = vi.hoisted(() => ({
	trusted: true,
	folders: [] as Array<string>,
	serverPath: "" as string,
	built: [] as Array<{
		server: unknown;
		options: {
			documentSelector?: unknown;
			initializationOptions?: unknown;
			middleware?: {
				executeCommand?: (command: string, args: Array<unknown>, next: () => unknown) => Promise<unknown>;
			};
		};
	}>,
	/** What the server answers a request with. */
	answer: (() => undefined) as (method: string, params: unknown) => unknown,
	errors: [] as Array<string>,
	watched: [] as Array<string>,
}));

vi.mock("vscode", () => ({
	workspace: {
		get isTrusted() {
			return host.trusted;
		},
		get workspaceFolders() {
			return host.folders.map((fsPath) => ({ uri: { fsPath } }));
		},
		getConfiguration: () => ({ get: () => host.serverPath }),
		createFileSystemWatcher: (glob: string) => {
			host.watched.push(glob);
			return { dispose: () => undefined };
		},
	},
	Uri: { joinPath: (base: { fsPath: string }, ...parts: Array<string>) => ({ fsPath: join(base.fsPath, ...parts) }) },
	window: {
		showErrorMessage: (message: string) => {
			host.errors.push(message);
			return Promise.resolve(undefined);
		},
	},
}));

vi.mock("vscode-languageclient/node", () => ({
	// The real codes and error class, which the middleware tells apart, from the library's own dependency: the library
	// itself cannot load outside the extension host.
	...createRequire(realpathSync(new URL("../node_modules/vscode-languageclient/package.json", import.meta.url)))(
		"vscode-languageserver-protocol",
	),
	TransportKind: { stdio: 0 },
	LanguageClient: class {
		readonly initializeResult = { capabilities: { experimental: { okfitConcepts: true } } };
		constructor(_id: string, _name: string, server: unknown, options: (typeof host.built)[number]["options"]) {
			host.built.push({ server, options });
		}
		start() {
			return Promise.resolve();
		}
		stop() {
			return Promise.resolve();
		}
		async sendRequest(method: string, params: unknown) {
			return host.answer(method, params);
		}
	},
}));

const { startClient } = await import("../src/client.js");
const { CONFIG_GLOB } = await import("../src/config-glob.js");

const scratch = mkdtempSync(join(tmpdir(), "okfit-vscode-client-"));
const workspace = join(scratch, "ws");
const workspaceBin = join(workspace, "node_modules", ".bin", "okfit-lsp");
const settingBin = join(scratch, "elsewhere-lsp");
mkdirSync(join(workspace, "node_modules", ".bin"), { recursive: true });
writeFileSync(workspaceBin, "");
writeFileSync(settingBin, "");
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const deps = { extensionUri: { fsPath: "/ext" } as never, log: () => undefined, show: () => undefined };
const bundled = { module: join("/ext", "dist", "server.js"), transport: 0 };

describe("startClient and workspace trust", () => {
	beforeEach(() => {
		host.built.length = 0;
		host.folders = [workspace];
		host.serverPath = settingBin;
	});

	it("starts only the bundled server in a workspace that is not trusted, however it is configured", async () => {
		host.trusted = false;
		const started = await startClient(deps);
		expect(started.launch).toEqual({ kind: "module", module: bundled.module, source: "bundled" });
		expect(host.built.map((each) => each.server)).toEqual([bundled]);
	});

	it("attaches to and watches every Markdown file by its name, whatever language the editor gives it", async () => {
		host.watched.length = 0;
		await startClient(deps);
		const names = "**/*.{md,markdown,mdx}";
		expect(host.watched).toContain(names);
		expect(host.built[0]?.options.documentSelector).toEqual([
			{ scheme: "file", language: "markdown" },
			{ scheme: "file", pattern: names },
			{ scheme: "file", pattern: CONFIG_GLOB },
		]);
	});

	it("tells the server the workspace is not trusted", async () => {
		host.trusted = false;
		await startClient(deps);
		expect(host.built[0]?.options.initializationOptions).toEqual({ workspaceTrusted: false });
	});

	it("prefers the setting in a trusted workspace, and tells the server it is trusted", async () => {
		host.trusted = true;
		const started = await startClient(deps);
		expect(started.launch).toMatchObject({ kind: "command", command: settingBin, source: "setting" });
		expect(host.built[0]?.options.initializationOptions).toEqual({ workspaceTrusted: true });
	});

	it("uses the workspace's own okfit-lsp in a trusted workspace with no setting", async () => {
		host.trusted = true;
		host.serverPath = "";
		const started = await startClient(deps);
		expect(started.launch).toMatchObject({ kind: "command", command: workspaceBin, source: "workspace" });
	});

	it("re-resolves on every start: the restart after the user trusts the workspace launches the workspace server", async () => {
		host.trusted = false;
		const restricted = await startClient(deps);
		expect(restricted.launch.source).toBe("bundled");
		// What `onDidGrantWorkspaceTrust` does (extension.ts) is call `startClient` again, with the workspace now trusted.
		host.trusted = true;
		const trusted = await startClient(deps);
		expect(trusted.launch.source).toBe("setting");
		expect(host.built.map((each) => each.options.initializationOptions)).toEqual([
			{ workspaceTrusted: false },
			{ workspaceTrusted: true },
		]);
	});
});

describe("startClient with a host Node older than the bundled server's floor", () => {
	const outsideBin = join(scratch, "outside-bin");
	// A workspace with no `node_modules/.bin/okfit-lsp`, so the bundled launch is the one left to resolve.
	const bareWorkspace = join(scratch, "bare-ws");
	const insideBin = join(bareWorkspace, "bin");
	const exe = process.platform === "win32" ? "node.exe" : "node";
	mkdirSync(outsideBin, { recursive: true });
	mkdirSync(insideBin, { recursive: true });
	writeFileSync(join(outsideBin, exe), "", { mode: 0o755 });
	writeFileSync(join(insideBin, exe), "", { mode: 0o755 });

	const hostNode = Object.getOwnPropertyDescriptor(process.versions, "node");
	const pathEnv = process.env.PATH;
	const useOldHost = () => Object.defineProperty(process.versions, "node", { value: "22.0.0", configurable: true });

	beforeEach(() => {
		host.built.length = 0;
		host.errors.length = 0;
		host.folders = [bareWorkspace];
		host.serverPath = "";
		useOldHost();
	});
	afterEach(() => {
		if (hostNode !== undefined) Object.defineProperty(process.versions, "node", hostNode);
		process.env.PATH = pathEnv;
	});

	it("spawns the node it resolved itself, as an absolute path, from the extension's directory and not the workspace's", async () => {
		host.trusted = true;
		process.env.PATH = [insideBin, outsideBin].join(delimiter);
		const started = await startClient(deps);
		const expected = join(outsideBin, exe);
		expect(started.launch).toMatchObject({
			kind: "command",
			command: expected,
			cwd: join("/ext", "dist"),
			source: "bundled-path-node",
		});
		expect(host.built[0]?.server).toEqual({
			command: expected,
			args: [bundled.module, "--stdio"],
			transport: 0,
			options: { cwd: join("/ext", "dist") },
		});
	});

	it("starts nothing when the only node on PATH lies inside a workspace folder, and says why", async () => {
		host.trusted = true;
		process.env.PATH = insideBin;
		await expect(startClient(deps)).rejects.toThrow();
		expect(host.built).toEqual([]);
		expect(host.errors).toHaveLength(1);
		expect(host.errors[0]).toContain("refused 1");
	});

	it("starts nothing in a workspace that is not trusted, and does not read PATH", async () => {
		host.trusted = false;
		process.env.PATH = outsideBin;
		await expect(startClient(deps)).rejects.toThrow();
		expect(host.built).toEqual([]);
		expect(host.errors[0]).toContain("trust the workspace");
	});

	it("gives no working directory to the other launches: they keep the client's default", async () => {
		useOldHost();
		host.trusted = true;
		host.serverPath = settingBin;
		process.env.PATH = outsideBin;
		await startClient(deps);
		expect(host.built[0]?.server).toEqual({ command: settingBin, args: ["--stdio"], transport: 0 });
	});
});

// A server command run from a quick fix goes through `vscode-languageclient`, whose own failure dialog shows the server's
// message as it is, links included. The middleware answers for the command instead.
describe("a server command the language client runs itself", () => {
	const run = async () => {
		host.built.length = 0;
		host.errors.length = 0;
		host.trusted = true;
		await startClient(deps);
		return host.built[0]?.options.middleware?.executeCommand?.(
			"okfit.lsp.applyMigrationFix",
			["file:///a.md", "x"],
			() => {
				throw new Error("the library's own path was taken");
			},
		);
	};

	it("answers what the server answered", async () => {
		host.answer = (method, params) => ({ method, params });
		expect(await run()).toEqual({
			method: "workspace/executeCommand",
			params: { command: "okfit.lsp.applyMigrationFix", arguments: ["file:///a.md", "x"] },
		});
		expect(host.errors).toEqual([]);
	});

	it("shows one error without the links of the server's message, and does not reject", async () => {
		host.answer = () => {
			throw new Error("types.[Fix it](command:workbench.action.terminal.new)");
		};
		expect(await run()).toBeUndefined();
		expect(host.errors).toEqual(["types.[Fix it] (command:workbench.action.terminal.new)"]);
	});

	it.each(["PendingResponseRejected", "ConnectionInactive"] as const)(
		"says nothing when the client went away while it ran (%s), as the library does",
		async (code) => {
			const { ErrorCodes, ResponseError } = await import("vscode-languageclient/node");
			host.answer = () => {
				throw new ResponseError(ErrorCodes[code], "Client is not running");
			};
			expect(await run()).toBeUndefined();
			expect(host.errors).toEqual([]);
		},
	);
});
