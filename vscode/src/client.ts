import { existsSync, readFileSync, realpathSync } from "node:fs";
import * as vscode from "vscode";
import type { LanguageClientOptions, ServerOptions } from "vscode-languageclient/node";
import { ErrorCodes, LanguageClient, ResponseError, TransportKind } from "vscode-languageclient/node";
import {
	CONFIG_GLOB,
	DOCUMENT_SELECTOR,
	LOCAL_CONFIG_GLOB,
	MARKDOWN_GLOB,
	SECRETS_CONFIG_GLOB,
} from "./config-glob.js";
import { nextCandidate } from "./next-candidate.js";
import { notify } from "./notify.js";
import type { ServerLaunch } from "./resolve-server.js";
import { resolveServer } from "./resolve-server.js";
import type { ServerVersionDeps } from "./server-version.js";
import { readWorkspaceServerVersion as pureReadWorkspaceServerVersion } from "./server-version.js";
import { MIN_SERVER_VERSION } from "./versions.js";
import { initializationOptionsOf } from "./workspace-trust.js";

// vscode-languageclient@10.1.1's package.json `exports` map only declares
// "./node" (types + a "node" condition), not "./node.js" -- so the bare
// specifier is "vscode-languageclient/node", no extension. This is a
// package import, not a relative one, so the repo's "relative imports use
// .js extensions" rule does not apply here (verified against
// node_modules/.pnpm/vscode-languageclient@10.1.1's package.json).

const serverOptions = (launch: ServerLaunch): ServerOptions =>
	launch.kind === "command"
		? {
				command: launch.command,
				args: [...launch.args],
				transport: TransportKind.stdio,
				// Only the PATH-node launch sets a working directory; the others keep the client's default (the workspace folder).
				...(launch.cwd === undefined ? {} : { options: { cwd: launch.cwd } }),
			}
		: { module: launch.module, transport: TransportKind.stdio };

/**
 * Four watchers: the config glob, its local-override glob and the secrets config (for the server's own config-driven
 * session rebuild) and every markdown file, `.mdx` and `.markdown` included (so a concept file created, deleted or
 * renamed outside an open editor -- Explorer, `git checkout`/`pull`, a
 * codegen run -- still reaches the server as a `didChangeWatchedFiles`
 * event; the server treats any non-config path as a `full` revalidate and
 * already debounces it). Built fresh per candidate attempt, and owned by
 * the caller rather than the `LanguageClient`: `vscode-languageclient`
 * 10.1.1's `FileSystemWatcherFeature.registerRaw` (invoked by
 * `hookFileEvents`, which only runs after a successful `start()`) disposes
 * only the `onDidCreate`/`onDidChange`/`onDidDelete` listeners it attaches
 * to a raw watcher passed through `synchronize.fileEvents` -- never the
 * `FileSystemWatcher` itself (contrast `register()`, used for
 * server-driven dynamic registration, which does push the watcher it
 * creates into its own disposables). A client whose `start()` throws never
 * reaches `hookFileEvents` at all. Either way the watchers this function
 * creates outlive the client unless the caller disposes them explicitly.
 */
const createWatchers = (): ReadonlyArray<vscode.FileSystemWatcher> => [
	vscode.workspace.createFileSystemWatcher(CONFIG_GLOB),
	vscode.workspace.createFileSystemWatcher(LOCAL_CONFIG_GLOB),
	vscode.workspace.createFileSystemWatcher(SECRETS_CONFIG_GLOB),
	vscode.workspace.createFileSystemWatcher(MARKDOWN_GLOB),
];

const disposeAll = (disposables: ReadonlyArray<vscode.Disposable>): void => {
	for (const disposable of disposables) disposable.dispose();
};

/** Whether a request failed because the client stopped or its connection closed, which the library says nothing about. */
const isClientGone = (error: unknown): boolean =>
	error instanceof ResponseError &&
	(error.code === ErrorCodes.PendingResponseRejected || error.code === ErrorCodes.ConnectionInactive);

const clientOptions = (
	fileEvents: ReadonlyArray<vscode.FileSystemWatcher>,
	trusted: boolean,
	send: (command: string, args: ReadonlyArray<unknown>) => Promise<unknown>,
): LanguageClientOptions => ({
	documentSelector: [...DOCUMENT_SELECTOR],
	synchronize: { fileEvents: [...fileEvents] },
	outputChannelName: "okfit language server",
	// A workspace in restricted mode is told to the server, which then runs no profile code (workspace-trust.ts).
	initializationOptions: initializationOptionsOf(trusted),
	middleware: {
		// A server command run by a quick fix. The library's own path (`next`) shows a refusal with the server's message as it
		// is, and that can quote a bundle's text, so the request is made here and its failure goes through `notify`.
		executeCommand: async (command, args) => {
			try {
				return await send(command, args);
			} catch (error) {
				if (!isClientGone(error)) void notify.error(error);
				return undefined;
			}
		},
	},
});

export interface ClientDeps {
	readonly extensionUri: vscode.Uri;
	readonly log: (message: string) => void;
	/** Reveals the "okfit" output channel; wired to `defineLogger`'s `show`. */
	readonly show: () => void;
}

const targetOf = (launch: ServerLaunch): string => (launch.kind === "command" ? launch.command : launch.module);

export interface StartedClient {
	readonly client: LanguageClient;
	readonly launch: ServerLaunch;
	/**
	 * This candidate's two `FileSystemWatcher`s -- never adopted for
	 * disposal by `LanguageClient` itself (see `createWatchers`). The
	 * caller must dispose these whenever it stops `client`, including on
	 * every later restart.
	 */
	readonly watchers: ReadonlyArray<vscode.Disposable>;
	/** Every `"workspace"` candidate `resolveServer` dropped for running an `@okfit/lsp` older than `MIN_SERVER_VERSION`. */
	readonly outdated: ReadonlyArray<{ readonly folder: string; readonly version: string }>;
}

/** Best-effort real path; a folder or bin that cannot be resolved (e.g. it does not exist) keeps its own path. */
const realPath = (path: string): string => {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
};

/**
 * `client.ts`'s own `node:fs` implementations of {@link ServerVersionDeps},
 * wired into the pure `readWorkspaceServerVersion` (`server-version.ts`) --
 * the module that does the actual `@okfit/lsp` version-resolution walk, unit
 * tested there against an in-memory file map. `readFile` folds "does not
 * exist" and "cannot be read" into `undefined`, matching the pure module's
 * contract; `realpath` mirrors `realPath` above (best-effort, falls back to
 * its own input on failure).
 */
const serverVersionDeps: ServerVersionDeps = {
	readFile: (path: string): string | undefined => {
		try {
			return readFileSync(path, "utf8");
		} catch {
			return undefined;
		}
	},
	realpath: realPath,
};

/**
 * Resolves the `@okfit/lsp` version a workspace folder's
 * `node_modules/.bin/okfit-lsp` would run, without spawning it (Part A step
 * 1). Thin wrapper over `server-version.ts`'s pure `readWorkspaceServerVersion`,
 * supplying `client.ts`'s own `node:fs`-backed {@link ServerVersionDeps}.
 */
const readWorkspaceServerVersion = (folderPath: string): string | undefined =>
	pureReadWorkspaceServerVersion(serverVersionDeps, folderPath);

/**
 * Builds and starts the one language client for this window. In a workspace
 * that is not trusted the only candidate is the bundled server, and it is told
 * so (`initializationOptions.workspaceTrusted`). Tries
 * `resolveServer`'s candidates in priority order: a candidate that throws
 * on `start()`, or a `"workspace"`-sourced candidate that starts but lacks
 * the `okfit/concepts` capability, is logged and abandoned in favor of the
 * next one -- except the last candidate, whose failure always surfaces (a
 * thrown error rethrows into the caller's dialog; a missing capability is
 * kept and left to the existing `okfit.serverTooOld` UI, same as any
 * `"setting"`-sourced candidate at any position). The caller owns disposal
 * of the returned client via `client.stop()` and, separately, of the
 * returned `watchers` -- `LanguageClient` never disposes a raw
 * `synchronize.fileEvents` watcher itself (see `createWatchers`).
 */
export const startClient = async (deps: ClientDeps): Promise<StartedClient> => {
	// Read at every start, never cached: trusting the workspace restarts the client (extension.ts), and that restart must
	// see the new answer both for the candidates and for the server's `initializationOptions`.
	const trusted = vscode.workspace.isTrusted;
	const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => ({
		path: folder.uri.fsPath,
		settingPath: vscode.workspace.getConfiguration("okfit.lsp", folder.uri).get<string>("serverPath"),
	}));
	const bundledModule = vscode.Uri.joinPath(deps.extensionUri, "dist", "server.js").fsPath;
	const { candidates, notes, outdated } = await resolveServer({
		trusted,
		folders,
		bundledModule,
		exists: existsSync,
		realPath,
		hostNode: process.versions.node,
		readVersion: readWorkspaceServerVersion,
		minServerVersion: MIN_SERVER_VERSION,
		// A `node` from PATH is looked up here, never left to the operating system: see `node-on-path.ts`. Imported on demand,
		// because only a host Node older than the floor needs it and it brings the Effect runtime with it.
		findNode: async () => {
			const { findNodeOnPath } = await import("./node-on-path.js");
			return findNodeOnPath({ env: process.env, workspaceFolders: folders.map((folder) => folder.path) });
		},
	});
	for (const note of notes) deps.log(note);
	if (candidates.length === 0) {
		// A host Node too old for the bundled server, with no `node` that is safe to use: nothing is started. Trusting the
		// workspace restarts the client (extension.ts), which looks again.
		void notify
			.error(`okfit language server did not start: ${notes.at(-1) ?? "no server could be resolved."}`, "Open Output")
			.then((selection) => {
				if (selection === "Open Output") deps.show();
			});
		throw new Error("okfit language server: no server candidate is safe to start.");
	}
	if (outdated.length > 0) {
		deps.log(
			`okfit language server: ${outdated.length} workspace folder(s) run @okfit/lsp older than ${MIN_SERVER_VERSION}: ${outdated.map((o) => `${o.folder} (${o.version})`).join(", ")}.`,
		);
	}

	for (let index = 0; index < candidates.length; index += 1) {
		const launch = candidates[index] as ServerLaunch;
		const isLast = index === candidates.length - 1;
		const watchers = createWatchers();
		const client: LanguageClient = new LanguageClient(
			"okfit.lsp",
			"okfit language server",
			serverOptions(launch),
			clientOptions(watchers, trusted, (command, args) =>
				client.sendRequest("workspace/executeCommand", { command, arguments: args }),
			),
		);
		try {
			await client.start();
		} catch (error) {
			disposeAll(watchers);
			const message = error instanceof Error ? error.message : String(error);
			deps.log(`okfit language server failed to start (${launch.source}: ${targetOf(launch)}): ${message}`);
			if (!isLast) continue;
			// `client.start()`'s own failure surfaces to the user only as a generic
			// vscode-languageclient error and VS Code's "activation failed" toast,
			// with no mention of which candidate it tried -- show exactly one
			// dialog with an action to open the channel that has that detail. Not
			// retried here: the caller (extension.ts) re-attempts on the next
			// explicit `okfit.lsp.serverPath` change, including after the very
			// first failed start -- its `onDidChangeConfiguration` listener is
			// registered before that first attempt runs.
			void notify
				.error(`okfit language server failed to start (${launch.source}: ${targetOf(launch)}).`, "Open Output")
				.then((selection) => {
					if (selection === "Open Output") deps.show();
				});
			throw error;
		}

		// Feature-detect `okfit/concepts` instead of assuming it: any
		// `"workspace"`-sourced candidate that resolves to `@okfit/lsp` <= 0.2.0
		// advertises no `experimental.okfitConcepts` capability -- it predates
		// the concept explorer -- so fall through to the next candidate rather
		// than settling for a stale server one folder happens to ship. A
		// `"setting"` source is the user's explicit choice and is kept
		// regardless, exactly as the last candidate always is.
		const supportsConcepts = client.initializeResult?.capabilities.experimental?.okfitConcepts === true;
		if (!isLast && nextCandidate(launch.source, supportsConcepts) === "try-next") {
			deps.log(
				`okfit language server (${launch.source}: ${targetOf(launch)}) predates the concept explorer -- trying the next candidate.`,
			);
			await client.stop();
			disposeAll(watchers);
			continue;
		}

		deps.log(`okfit language server: ${launch.source} (${targetOf(launch)})`);
		return { client, launch, watchers, outdated };
	}
	// Unreachable: `resolveServer` never returns an empty candidate list, and
	// the loop above always either `return`s or `throw`s on its last
	// iteration.
	throw new Error("okfit language server: no server candidates were resolved.");
};
