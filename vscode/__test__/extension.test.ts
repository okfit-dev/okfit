import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ConceptsResult } from "../src/tree/wire.js";

// The extension's own setup, run against fakes of the editor and of a started client: what only `extension.ts` wires.
const host = vi.hoisted(() => ({
	contexts: new Map<string, unknown>(),
	editor: undefined as string | undefined,
	editorListeners: [] as Array<() => void>,
}));

vi.mock("reactive-vscode", () => ({
	defineExtension: (setup: (context: unknown) => Promise<void>) => ({ activate: setup, deactivate: () => undefined }),
	defineLogger: () => ({ info: () => undefined, error: () => undefined, show: () => undefined }),
	useCommand: () => undefined,
	useDisposable: (disposable: unknown) => disposable,
}));

vi.mock("vscode", () => {
	const disposable = { dispose: () => undefined };
	const uri = (value: string) => ({ toString: () => value, fsPath: value });
	class EventEmitter {
		private readonly listeners: Array<() => void> = [];
		readonly event = (listener: () => void) => {
			this.listeners.push(listener);
			return disposable;
		};
		fire() {
			for (const listener of this.listeners) listener();
		}
		dispose() {}
	}
	return {
		EventEmitter,
		LanguageStatusSeverity: { Information: 0, Warning: 1, Error: 2 },
		RelativePattern: class {},
		Uri: { parse: uri, file: uri },
		commands: {
			executeCommand: async (_command: string, key: string, value: unknown) => void host.contexts.set(key, value),
			registerCommand: () => disposable,
		},
		languages: {
			createLanguageStatusItem: () => ({ dispose: () => undefined }),
			getDiagnostics: () => [],
			onDidChangeDiagnostics: () => disposable,
			registerCodeActionsProvider: () => disposable,
		},
		CodeActionKind: { QuickFix: "quickfix" },
		window: {
			get activeTextEditor() {
				const { editor } = host;
				return editor === undefined ? undefined : { document: { uri: uri(editor) } };
			},
			createTreeView: () => ({ visible: true, onDidChangeVisibility: () => disposable, dispose: () => undefined }),
			onDidChangeActiveTextEditor: (listener: () => void) => {
				host.editorListeners.push(listener);
				return disposable;
			},
			registerFileDecorationProvider: () => disposable,
		},
		workspace: {
			onDidChangeConfiguration: () => disposable,
			onDidChangeWorkspaceFolders: () => disposable,
			onDidGrantWorkspaceTrust: () => disposable,
		},
	};
});

const concept = (uri: string) => ({
	id: "modules/a",
	uri,
	title: "A",
	type: "Module",
	status: "stable",
	rawStatus: undefined,
	stale: false,
	tier: "unverified" as const,
	integrity: "none" as const,
});
const bundle = (name: string, access: "read" | "read-write") => ({
	root: `/w/${name}`,
	rootUri: `file:///w/${name}`,
	name,
	own: access === "read-write",
	access,
	profile: undefined,
	concepts: [concept(`file:///w/${name}/a.md`)],
});
const answer: ConceptsResult = { bundles: [bundle("okf", "read-write"), bundle("infra", "read")] };

vi.mock("../src/client.js", () => ({
	startClient: async () => ({
		client: {
			initializeResult: { capabilities: { experimental: { okfitConcepts: true } } },
			onNotification: () => ({ dispose: () => undefined }),
			sendRequest: async () => answer,
			stop: async () => undefined,
		},
		watchers: [],
		outdated: [],
		launch: { kind: "module", module: "server.js", source: "bundled" },
	}),
}));

const { activate } = (await import("../src/extension.js")) as unknown as {
	readonly activate: (context: unknown) => Promise<void>;
};

describe("the extension's activation", () => {
	beforeAll(() => activate({ extensionUri: {} }));

	it("keeps okfit.isConcept in step with the active editor", async () => {
		expect(host.editorListeners).toHaveLength(1);
		const show = (editor: string | undefined) => {
			host.contexts.delete("okfit.isConcept");
			host.editor = editor;
			for (const listener of host.editorListeners) listener();
		};
		const isConcept = () => host.contexts.get("okfit.isConcept");
		// The first answer of `okfit/concepts` arrives after the activation.
		await vi.waitFor(() => {
			show("file:///w/okf/a.md");
			expect(isConcept()).toBe(true);
		});
		show("file:///w/infra/a.md");
		expect(isConcept()).toBe(false);
		show(undefined);
		expect(isConcept()).toBe(false);
	});
});
