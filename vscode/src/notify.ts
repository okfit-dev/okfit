import * as vscode from "vscode";
import { plainLabel } from "./plain-label.js";

/**
 * The extension's only way to raise a notification: a message can quote the server, and the server can quote another
 * repository's files, so every one goes through {@link plainLabel}. Each answers the action the user chose.
 */
export const notify = {
	error: (message: unknown, ...actions: ReadonlyArray<string>) =>
		vscode.window.showErrorMessage(
			plainLabel(message instanceof Error ? message.message : String(message)),
			...actions,
		),
	warning: (message: string, ...actions: ReadonlyArray<string>) =>
		vscode.window.showWarningMessage(plainLabel(message), ...actions),
	info: (message: string, ...actions: ReadonlyArray<string>) =>
		vscode.window.showInformationMessage(plainLabel(message), ...actions),
};
