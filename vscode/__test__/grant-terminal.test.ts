import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// `grant-terminal.ts` imports `vscode`, which exists only in the extension host: a fake records what the code does with it.
const host = vi.hoisted(() => ({
	trusted: true,
	folders: [] as Array<{ uri: { fsPath: string; toString(): string } }>,
	terminals: [] as Array<{
		options: { name?: string; cwd?: unknown };
		shown: number;
		sent: Array<{ text: string; addNewLine: boolean | undefined }>;
	}>,
	registered: new Map<string, (...args: Array<unknown>) => unknown>(),
	providers: [] as Array<{
		selector: unknown;
		provider: {
			provideCodeActions: (
				document: { uri: unknown },
				range: unknown,
				context: { diagnostics: Array<Record<string, unknown>> },
			) => Array<{ title: string; command?: { command: string; arguments?: Array<unknown> }; diagnostics?: unknown }>;
		};
	}>,
}));

vi.mock("vscode", () => ({
	workspace: {
		get isTrusted() {
			return host.trusted;
		},
		get workspaceFolders() {
			return host.folders;
		},
		getWorkspaceFolder: (uri: { toString(): string }) =>
			host.folders.find((folder) => uri.toString().startsWith(folder.uri.toString())),
	},
	Uri: { parse: (value: string) => ({ fsPath: value.replace("file://", ""), toString: () => value }) },
	CodeActionKind: { QuickFix: { value: "quickfix" } },
	CodeAction: class {
		command?: { command: string; arguments?: Array<unknown> };
		diagnostics?: unknown;
		constructor(
			readonly title: string,
			readonly kind: unknown,
		) {}
	},
	commands: {
		registerCommand: (id: string, callback: (...args: Array<unknown>) => unknown) => {
			host.registered.set(id, callback);
			return { dispose: () => host.registered.delete(id) };
		},
	},
	languages: {
		registerCodeActionsProvider: (selector: unknown, provider: never) => {
			host.providers.push({ selector, provider });
			return { dispose: () => undefined };
		},
	},
	window: {
		createTerminal: (options: { name?: string; cwd?: unknown }) => {
			const terminal = {
				options,
				shown: 0,
				sent: [] as Array<{ text: string; addNewLine: boolean | undefined }>,
			};
			host.terminals.push(terminal);
			return {
				show: () => {
					terminal.shown += 1;
				},
				sendText: (text: string, addNewLine?: boolean) => {
					terminal.sent.push({ text, addNewLine });
				},
			};
		},
	},
}));

const { GRANT_COMMAND_ID, registerGrantAction } = await import("../src/grant-terminal.js");

const folderUri = (path: string) => ({ fsPath: path, toString: () => `file://${path}` });
const diagnostic = (remedy: unknown) => ({
	code: "profile-code-skipped",
	source: "okfit",
	data: { held: { reason: "ungranted", remedy } },
});
const provide = (...diagnostics: Array<Record<string, unknown>>) => {
	const registration = host.providers[0];
	if (registration === undefined) throw new Error("no provider registered");
	return registration.provider.provideCodeActions({ uri: folderUri("/work/repo/okfit.toml") }, {}, { diagnostics });
};

describe("the profile-code grant action", () => {
	beforeEach(() => {
		host.trusted = true;
		host.folders = [{ uri: folderUri("/work/repo") }];
		host.terminals.length = 0;
		host.registered.clear();
		host.providers.length = 0;
		registerGrantAction();
	});

	it("registers one quick-fix provider over the markdown and config documents", () => {
		expect(host.providers).toHaveLength(1);
		expect(host.providers[0]?.selector).toEqual([
			{ scheme: "file", language: "markdown" },
			{ scheme: "file", pattern: "**/*.{md,markdown,mdx}" },
			{ scheme: "file", pattern: "**/{.okfit.toml,okfit.toml,.config/okfit.toml}" },
		]);
		expect(host.registered.has(GRANT_COMMAND_ID)).toBe(true);
	});

	it("offers the action for a held diagnostic, carrying the allow-listed key and the folder, never the command text", () => {
		const [action] = provide(diagnostic("okfit trust"));
		expect(action?.title).toBe("Review and allow this repository's okfit profile code in a terminal...");
		expect(action?.command).toMatchObject({ command: GRANT_COMMAND_ID });
		expect(action?.command?.arguments).toEqual(["trust", "file:///work/repo"]);
	});

	it("offers nothing in a workspace that is not trusted", () => {
		host.trusted = false;
		expect(provide(diagnostic("okfit trust"))).toEqual([]);
	});

	it("offers nothing for a remedy outside the allow-list, and one action per distinct key", () => {
		expect(provide(diagnostic("okfit trust --yes"))).toEqual([]);
		expect(provide(diagnostic("okfit trust"), diagnostic("okfit trust"))).toHaveLength(1);
		expect(provide(diagnostic("okfit trust"), diagnostic("okfit trust --foreign-owner"))).toHaveLength(2);
	});

	it("offers nothing for a document outside every workspace folder", () => {
		const registration = host.providers[0];
		const out = registration?.provider.provideCodeActions(
			{ uri: folderUri("/elsewhere/okfit.toml") },
			{},
			{
				diagnostics: [diagnostic("okfit trust")],
			},
		);
		expect(out).toEqual([]);
	});

	describe("running it", () => {
		const run = (...args: Array<unknown>) => host.registered.get(GRANT_COMMAND_ID)?.(...args);

		it("opens a terminal in the workspace folder and types the fixed command without pressing Enter", () => {
			run("trust", "file:///work/repo");
			expect(host.terminals).toHaveLength(1);
			expect(host.terminals[0]?.options.cwd).toMatchObject({ fsPath: "/work/repo" });
			expect(host.terminals[0]?.shown).toBe(1);
			expect(host.terminals[0]?.sent).toEqual([{ text: "okfit trust", addNewLine: false }]);
		});

		it("types the foreign-owner command for that key", () => {
			run("trust-foreign-owner", "file:///work/repo");
			expect(host.terminals[0]?.sent).toEqual([{ text: "okfit trust --foreign-owner", addNewLine: false }]);
		});

		describe("in a folder that installs okfit", () => {
			const installed = (lockfile: string | undefined) => {
				const dir = mkdtempSync(join(tmpdir(), "okfit-grant-terminal-"));
				mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
				writeFileSync(join(dir, "node_modules", ".bin", "okfit"), "#!/bin/sh\n");
				if (lockfile !== undefined) writeFileSync(join(dir, lockfile), "");
				host.folders = [{ uri: folderUri(dir) }];
				return dir;
			};

			it.each([
				["pnpm-lock.yaml", "pnpm exec okfit trust"],
				["yarn.lock", "yarn okfit trust"],
				["bun.lock", "bunx okfit trust"],
				["package-lock.json", "npx --no okfit trust"],
				[undefined, "npx --no okfit trust"],
			])("types the project's own invocation for the lockfile %s, still without Enter", (lockfile, typed) => {
				const dir = installed(lockfile);
				run("trust", `file://${dir}`);
				expect(host.terminals[0]?.sent).toEqual([{ text: typed, addNewLine: false }]);
			});

			it("types the foreign-owner form of the same invocation", () => {
				const dir = installed("pnpm-lock.yaml");
				run("trust-foreign-owner", `file://${dir}`);
				expect(host.terminals[0]?.sent).toEqual([{ text: "pnpm exec okfit trust --foreign-owner", addNewLine: false }]);
			});

			it("types nothing and opens nothing when the workspace is not trusted, installed or not", () => {
				const dir = installed("pnpm-lock.yaml");
				host.trusted = false;
				run("trust", `file://${dir}`);
				expect(host.terminals).toEqual([]);
			});
		});

		it("does nothing when the workspace is not trusted", () => {
			host.trusted = false;
			run("trust", "file:///work/repo");
			expect(host.terminals).toEqual([]);
		});

		it.each([
			["a command string in place of a key", "okfit trust; rm -rf ~"],
			["a prototype name", "toString"],
			["a number", 1],
			["nothing", undefined],
		])("does nothing for %s, however it got called", (_name, key) => {
			run(key, "file:///work/repo");
			expect(host.terminals).toEqual([]);
		});

		it.each([
			["a folder that is not a workspace folder", "file:///etc"],
			["a folder below one", "file:///work/repo/sub"],
			["not a string", { fsPath: "/work/repo" }],
			["nothing", undefined],
		])("does nothing for %s", (_name, folder) => {
			run("trust", folder);
			expect(host.terminals).toEqual([]);
		});
	});
});
