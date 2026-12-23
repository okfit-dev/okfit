import * as vscode from "vscode";
import type { ConceptsProvider } from "./provider.js";

/**
 * Sets `okfit.isConcept`, which gates only the edit commands: true while the active editor's document is a concept of
 * `provider`'s tree that can be edited, false with no server running.
 */
export const updateIsConcept = async (provider: ConceptsProvider | undefined): Promise<void> => {
	const uri = vscode.window.activeTextEditor?.document.uri.toString();
	const isConcept = uri !== undefined && provider?.isEditableConcept(uri) === true;
	await vscode.commands.executeCommand("setContext", "okfit.isConcept", isConcept);
};
