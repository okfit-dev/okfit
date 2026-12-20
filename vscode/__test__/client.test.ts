import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// `client.ts` imports `vscode` and `vscode-languageclient/node`, which exist only in the extension host: both are replaced
// here by fakes that record what the client was built with, so the real `startClient` runs against them.
const host = vi.hoisted(() => ({
	trusted: true,
	folders: [] as Array<string>,
	serverPath: "" as string,
	built: [] as Array<{ server: unknown; options: { initializationOptions?: unknown } }>,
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
		createFileSystemWatcher: () => ({ dispose: () => undefined }),
	},
	Uri: { joinPath: (base: { fsPath: string }, ...parts: Array<string>) => ({ fsPath: join(base.fsPath, ...parts) }) },
	window: { showErrorMessage: () => Promise.resolve(undefined) },
}));

vi.mock("vscode-languageclient/node", () => ({
	TransportKind: { stdio: 0 },
	LanguageClient: class {
		readonly initializeResult = { capabilities: { experimental: { okfitConcepts: true } } };
		constructor(_id: string, _name: string, server: unknown, options: { initializationOptions?: unknown }) {
			host.built.push({ server, options });
		}
		start() {
			return Promise.resolve();
		}
		stop() {
			return Promise.resolve();
		}
	},
}));

const { startClient } = await import("../src/client.js");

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
