import { existsSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { DOCUMENT_SELECTOR } from "./config-glob.js";
import { grantActionFor, isGrantCommandKey, terminalCommandFor } from "./grant-action.js";

/**
 * The extension's own command behind the code action. It is not contributed in `package.json` (no palette entry), and it
 * re-checks everything its arguments claim, because any extension can execute a command id with any arguments.
 */
export const GRANT_COMMAND_ID = "okfit.openGrantTerminal";

/**
 * Registers the profile-code grant action: a quick fix on a held `profile-code-skipped` diagnostic that opens an
 * integrated terminal in the workspace folder with the fixed command typed and not run: the project's own invocation
 * (`pnpm exec okfit trust`) where it installs okfit, else the bare `okfit trust`, picked from a fixed table by the folder's
 * lockfile. The extension writes no grant file
 * and presses no Enter: the user reads `okfit trust`'s own review of what would run and answers it there.
 */
export const registerGrantAction = (): ReadonlyArray<vscode.Disposable> => [
	vscode.commands.registerCommand(GRANT_COMMAND_ID, (key?: unknown, folderUri?: unknown) => {
		if (!vscode.workspace.isTrusted || !isGrantCommandKey(key) || typeof folderUri !== "string") return;
		const folder = vscode.workspace.workspaceFolders?.find((candidate) => candidate.uri.toString() === folderUri);
		if (folder === undefined) return;
		const terminal = vscode.window.createTerminal({ name: "okfit: allow profile code", cwd: folder.uri });
		terminal.show();
		terminal.sendText(
			terminalCommandFor(key, { exists: (relative) => existsSync(join(folder.uri.fsPath, relative)) }),
			false,
		);
	}),
	vscode.languages.registerCodeActionsProvider(
		[...DOCUMENT_SELECTOR],
		{
			provideCodeActions: (document, _range, context) => {
				const folder = vscode.workspace.getWorkspaceFolder(document.uri);
				if (folder === undefined) return [];
				const actions = new Map<string, vscode.CodeAction>();
				for (const diagnostic of context.diagnostics) {
					const offered = grantActionFor(
						{ code: diagnostic.code, source: diagnostic.source, data: (diagnostic as { data?: unknown }).data },
						vscode.workspace.isTrusted,
					);
					if (offered === undefined || actions.has(offered.key)) continue;
					const action = new vscode.CodeAction(offered.title, vscode.CodeActionKind.QuickFix);
					action.diagnostics = [diagnostic];
					action.command = {
						command: GRANT_COMMAND_ID,
						title: offered.title,
						arguments: [offered.key, folder.uri.toString()],
					};
					actions.set(offered.key, action);
				}
				return [...actions.values()];
			},
		},
		{ providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
	),
];
