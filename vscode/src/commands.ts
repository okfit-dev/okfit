import { useCommand } from "reactive-vscode";
import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import { mountCommandFrom } from "./mount-command.js";
import { plainLabel } from "./plain-label.js";
import { finishEditCommand } from "./save-after-apply.js";
import { runRefresh } from "./server-commands.js";
import { conceptUriFrom, statusPicks } from "./status-picks.js";
import type { Status } from "./tree/model.js";
import { writtenStatus } from "./tree/model.js";
import type { ConceptsProvider } from "./tree/provider.js";

/**
 * `ApplyWorkspaceEditResult`'s shape, copied rather than imported from
 * `vscode-languageserver` (only `vscode-languageclient` is a dependency of
 * this extension) -- the server's `okfit.lsp.setStatus`, `okfit.lsp.markVerified` and `okfit.lsp.verifyAndMarkStable` answer with
 * this verbatim (`packages/lsp/src/features/commands.ts`).
 */
interface ApplyWorkspaceEditResult {
	readonly applied: boolean;
	readonly failureReason?: string;
}

const activeDocumentUri = (): string | undefined => vscode.window.activeTextEditor?.document.uri.toString();

/** Whether `client` advertises `command` in `executeCommandProvider.commands`. */
const supportsCommand = (client: LanguageClient, command: string): boolean =>
	client.initializeResult?.capabilities.executeCommandProvider?.commands?.includes(command) ?? false;

const executeOnServer = <R>(client: LanguageClient, command: string, args: ReadonlyArray<unknown>): Promise<R> =>
	client.sendRequest<R>("workspace/executeCommand", { command, arguments: [...args] });

/**
 * Runs a server-applied edit command and surfaces a failure -- `applied: false` or a transport error -- as one error dialog. Shared by `okfit.setStatus`, `okfit.markVerified` and `okfit.verifyAndMarkStable`, the extension's commands with this shape.
 *
 * These commands are the tree and palette entry points, so an applied edit is saved straight away (#182): there is no open editor to show the dirty state, and the server never writes files. A lightbulb code action does not pass through here and stays dirty.
 */
const runEditCommand = async (
	client: LanguageClient,
	command: string,
	args: ReadonlyArray<unknown>,
	fallbackMessage: string,
): Promise<void> => {
	try {
		const result = await executeOnServer<ApplyWorkspaceEditResult>(client, command, args);
		await finishEditCommand(result, args, fallbackMessage, {
			open: (target) => vscode.workspace.openTextDocument(vscode.Uri.parse(target)),
			showError: (message) => void vscode.window.showErrorMessage(message),
			showWarning: (message) => void vscode.window.showWarningMessage(message),
		});
	} catch (error) {
		void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
	}
};

const statusOf = (provider: ConceptsProvider | undefined, uri: string): Status | undefined => {
	const target = vscode.Uri.parse(uri).toString();
	for (const bundle of provider?.current.bundles ?? []) {
		for (const concept of bundle.concepts) {
			if (vscode.Uri.parse(concept.uri).toString() === target) {
				return writtenStatus(concept);
			}
		}
	}
	return undefined;
};

/**
 * Registers `okfit.copyMountCommand` and `okfit.openConcept`, which stay in the editor, and `okfit.validateBundle`, `okfit.refresh`, `okfit.setStatus`,
 * `okfit.markVerified` and `okfit.verifyAndMarkStable`, which call the server's `okfit.lsp.*` commands
 * (`tree/wire.ts`'s `OKFIT_COMMANDS`) -- never the same ids. `getClient` and `getProvider` are read fresh on
 * every invocation rather than captured once -- both are rebuilt on every
 * language-client restart (`extension.ts`).
 */
export const registerCommands = (
	getProvider: () => ConceptsProvider | undefined,
	getClient: () => LanguageClient | undefined,
	log: (message: string) => void,
): void => {
	/**
	 * The concept URI an edit command acts on, or `undefined` when there is none or its bundle is read-only, which is said
	 * in a dialog. The menus hide the commands there, but a keybinding or another extension reaches the handler anyway.
	 */
	const editableUri = (arg: unknown): string | undefined => {
		const uri = conceptUriFrom(arg, activeDocumentUri());
		const reason = uri === undefined ? undefined : getProvider()?.readOnlyReason(uri);
		if (reason === undefined) return uri;
		void vscode.window.showWarningMessage(plainLabel(reason));
		return undefined;
	};

	/** The server revalidates on watched-file and document events already; this re-requests the concept list and re-publishes the tree. When the server advertises `okfit.lsp.revalidate` (LSP roadmap phase 5), it is asked to run a fresh `full` revalidate first; an older server that does not falls back to the refresh-only behaviour. */
	useCommand("okfit.validateBundle", async () => {
		const client = getClient();
		if (client === undefined) {
			// `client` is undefined while a restart is in flight (or once the
			// extension has been deactivated) -- `extension.ts` clears it
			// right after stopping the old one, before starting the next.
			// Quiet log line, no dialog: the tree refresh below is still a
			// reasonable no-op response to an otherwise-disabled command.
			log("okfit language server is not running -- Validate Bundle only refreshes the tree.");
		} else if (supportsCommand(client, "okfit.lsp.revalidate")) {
			try {
				await executeOnServer(client, "okfit.lsp.revalidate", []);
			} catch (error) {
				void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
			}
		} else {
			log("okfit language server does not advertise okfit.lsp.revalidate -- Validate Bundle only refreshes the tree.");
		}
		await getProvider()?.refresh();
	});

	/** Asks the server to rerun the checks that read git or the disk, plus any opaque check (`okfit.lsp.refresh`, #656), then re-requests the concept list; `runRefresh` holds the logic. */
	useCommand("okfit.refresh", async () => {
		const client = getClient();
		await runRefresh({
			execute: client === undefined ? undefined : (command, args) => executeOnServer(client, command, args),
			supports: (command) => client !== undefined && supportsCommand(client, command),
			log,
			showError: (message) => void vscode.window.showErrorMessage(message),
			refreshTree: async () => getProvider()?.refresh(),
		});
	});

	useCommand("okfit.openConcept", async () => {
		const current = getProvider()?.current;
		if (current === undefined) return;
		const items = current.bundles.flatMap((b) =>
			b.concepts.map((c) => ({ label: c.title, description: c.type, detail: c.id, uri: c.uri })),
		);
		const picked = await vscode.window.showQuickPick(items, {
			matchOnDescription: true,
			matchOnDetail: true,
			placeHolder: "Open an OKF concept",
		});
		if (picked) await vscode.window.showTextDocument(vscode.Uri.parse(picked.uri));
	});

	/** Copies `okfit bundles mount <name>` for a bundle that is not mounted: mounting clones a repository, so a person runs it. */
	useCommand("okfit.copyMountCommand", async (arg?: unknown) => {
		const command = mountCommandFrom(arg);
		if (command === undefined) {
			log("Copy Mount Command needs a bundle of the OKF Concepts view whose checkout okfit can mount.");
			return;
		}
		await vscode.env.clipboard.writeText(command);
		void vscode.window.showInformationMessage(`Copied: ${command}`);
	});

	/** Quick pick over the statuses the concept does not already have (`status-picks.ts`), then `workspace/executeCommand` `okfit.lsp.setStatus [uri, status]`. */
	useCommand("okfit.setStatus", async (arg?: unknown) => {
		const client = getClient();
		if (client === undefined) {
			// See `okfit.validateBundle` above: undefined during a restart or
			// after deactivation. The `when` clause already disables this
			// command's palette/menu entries on `okfit.hasActions`, so an
			// invocation here only happens via a direct
			// `commands.executeCommand` call -- a quiet log line, not a dialog.
			log("okfit language server is not running -- Set Status is unavailable.");
			return;
		}
		const uri = editableUri(arg);
		if (uri === undefined) return;
		const picks = statusPicks(statusOf(getProvider(), uri));
		const picked = await vscode.window.showQuickPick(
			picks.map((pick) => ({ label: pick.label, description: pick.description })),
			{ placeHolder: "Set status" },
		);
		if (picked === undefined) return;
		await runEditCommand(client, "okfit.lsp.setStatus", [uri, picked.label], "okfit.setStatus failed.");
	});

	/** `workspace/executeCommand` `okfit.lsp.markVerified [uri]`; the server resolves the human actor and computes the edit. */
	useCommand("okfit.markVerified", async (arg?: unknown) => {
		const client = getClient();
		if (client === undefined) {
			log("okfit language server is not running -- Mark Verified is unavailable.");
			return;
		}
		const uri = editableUri(arg);
		if (uri === undefined) return;
		await runEditCommand(client, "okfit.lsp.markVerified", [uri], "okfit.markVerified failed.");
	});

	/** `workspace/executeCommand` `okfit.lsp.verifyAndMarkStable [uri]`; promotes a draft to stable and attests it in one write, as `okfit verify --stable` does. */
	useCommand("okfit.verifyAndMarkStable", async (arg?: unknown) => {
		const client = getClient();
		if (client === undefined) {
			log("okfit language server is not running -- Mark Verified and Stable is unavailable.");
			return;
		}
		const uri = editableUri(arg);
		if (uri === undefined) return;
		await runEditCommand(client, "okfit.lsp.verifyAndMarkStable", [uri], "okfit.verifyAndMarkStable failed.");
	});
};
