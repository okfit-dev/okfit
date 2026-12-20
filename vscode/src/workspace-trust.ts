/**
 * What the extension tells the language server about the workspace, with no `vscode` dependency so it is unit-testable.
 *
 * @packageDocumentation
 */

/**
 * The `initializationOptions` the client sends: `workspaceTrusted` is `false` for a workspace in restricted mode, and the
 * server then holds the code of every path or package profile whatever the config says. The key is always sent, so a server
 * that never reads it and one that does see the same options.
 */
export const initializationOptionsOf = (trusted: boolean): { readonly workspaceTrusted: boolean } => ({
	workspaceTrusted: trusted,
});
