import { OKFIT_COMMANDS, REFRESH_COMMAND, VERIFY_AND_MARK_STABLE_COMMAND } from "./tree/wire.js";

/**
 * The context keys the extension sets from the started client's
 * `executeCommandProvider.commands`: `hasActions` for `okfit.setStatus`, `okfit.markVerified` and the real
 * `okfit.validateBundle`, then one key each for the two commands newer than those, so a server that predates one
 * leaves the others enabled.
 */
export interface CommandSupport {
	/** Every `OKFIT_COMMANDS` id except the two newer ones is advertised. */
	readonly hasActions: boolean;
	/** `okfit.lsp.verifyAndMarkStable` is advertised, on a server that also has the actions (#215). */
	readonly hasVerifyAndMarkStable: boolean;
	/** `okfit.lsp.refresh` is advertised (#656). */
	readonly hasRefresh: boolean;
}

/** The ids `hasActions` requires: every `OKFIT_COMMANDS` id that has no key of its own. */
export const BASE_COMMANDS: ReadonlyArray<string> = OKFIT_COMMANDS.filter(
	(command) => command !== VERIFY_AND_MARK_STABLE_COMMAND && command !== REFRESH_COMMAND,
);

/** Reads the context keys from the commands a server advertised (`undefined` when it advertised none). */
export const commandSupport = (advertised: ReadonlyArray<string> | undefined): CommandSupport => {
	const isAdvertised = (command: string): boolean => advertised?.includes(command) ?? false;
	const hasActions = BASE_COMMANDS.every(isAdvertised);
	return {
		hasActions,
		hasVerifyAndMarkStable: hasActions && isAdvertised(VERIFY_AND_MARK_STABLE_COMMAND),
		hasRefresh: isAdvertised(REFRESH_COMMAND),
	};
};

/** What {@link runRefresh} needs, so it is tested without the extension host. */
export interface RefreshDeps {
	/** Sends `workspace/executeCommand`; `undefined` while the server is not running (a restart is in flight). */
	readonly execute: ((command: string, args: ReadonlyArray<unknown>) => PromiseLike<unknown>) | undefined;
	/** Whether the running server advertises `command`. */
	readonly supports: (command: string) => boolean;
	readonly log: (message: string) => void;
	readonly showError: (message: string) => void;
	/** Re-requests the concept list and re-publishes the tree. */
	readonly refreshTree: () => PromiseLike<unknown>;
}

/**
 * `okfit.refresh`: asks the server to rerun the checks that read git or the disk, plus any opaque check (`okfit.lsp.refresh`,
 * which also runs a fresh `full` revalidate), then refreshes the tree. A server that is not running or does not advertise the command is logged, not
 * reported in a dialog; a failed request is one error dialog. The tree is refreshed either way, as
 * `okfit.validateBundle` does.
 */
export const runRefresh = async (deps: RefreshDeps): Promise<void> => {
	if (deps.execute === undefined) {
		deps.log("okfit language server is not running -- Refresh Checks only refreshes the tree.");
	} else if (!deps.supports(REFRESH_COMMAND)) {
		deps.log(`okfit language server does not advertise ${REFRESH_COMMAND} -- Refresh Checks only refreshes the tree.`);
	} else {
		try {
			await deps.execute(REFRESH_COMMAND, []);
		} catch (error) {
			deps.showError(error instanceof Error ? error.message : String(error));
		}
	}
	await deps.refreshTree();
};
