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

/**
 * The one `vscode.workspace` member the restart wiring needs, so it can be driven by a fake in a test.
 */
export interface TrustGrantHost {
	/** Fires once when the user trusts a workspace that was restricted. */
	readonly onDidGrantWorkspaceTrust: (listener: () => unknown) => { dispose(): unknown };
}

/**
 * Restarts the language server when the user trusts the workspace. The server was started in restricted mode (the bundled
 * server only, told `workspaceTrusted: false`), so the restart re-resolves the candidates and tells the new server the
 * workspace is trusted. Returns the subscription to dispose with the extension.
 */
export const restartOnTrustGrant = (host: TrustGrantHost, restart: () => void): { dispose(): unknown } =>
	host.onDidGrantWorkspaceTrust(() => {
		restart();
	});
