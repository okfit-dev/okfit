/**
 * The profile-code grant action's decisions, with no `vscode` dependency so they are unit-testable.
 *
 * The language server marks a `profile-code-skipped` or `markdown-rules-skipped` diagnostic with `data.held.remedy`, the command that lifts the hold.
 * The extension never builds a command from that text: it matches the value against an allow-list of exactly two fixed
 * strings and carries only the key of the match. Anything else, a different flag or a different command, gets no action.
 *
 * @packageDocumentation
 */

/** The diagnostic codes the server gives a finding that holds code: a profile's, and that of a module of markdown rules. */
export const HELD_CODES: ReadonlyArray<unknown> = ["profile-code-skipped", "markdown-rules-skipped"];

/**
 * The only commands a diagnostic may ask for, by key: the remedy it carries must equal one of these exactly. `okfit trust` is
 * the grant a user reviews and confirms; `--foreign-owner` is the same review for a repository another user owns (`sudo`, a
 * mounted workspace). What is typed is {@link TERMINAL_COMMANDS}'s cell for the key.
 */
export const GRANT_COMMANDS = {
	trust: "okfit trust",
	"trust-foreign-owner": "okfit trust --foreign-owner",
} as const;

export type GrantCommandKey = keyof typeof GRANT_COMMANDS;

/**
 * The package managers whose way of running a project's own `okfit` the extension knows, and `bare` for the command on the
 * terminal's PATH. Typed text is one cell of {@link TERMINAL_COMMANDS}, never built from a name or a path of the workspace.
 */
export type OkfitRunner = "pnpm" | "npm" | "yarn" | "bun" | "bare";

/**
 * Every string the extension will type into a terminal, by runner and command key. A project that installs okfit locally has no
 * bare `okfit` on the terminal's PATH, so it runs through its package manager: `pnpm exec`, `npx --no` (never downloads),
 * `yarn` and `bunx`. Each cell is a literal; the remedy text of a diagnostic and the workspace's files only pick a cell.
 */
export const TERMINAL_COMMANDS: Readonly<Record<OkfitRunner, Readonly<Record<GrantCommandKey, string>>>> = {
	pnpm: { trust: "pnpm exec okfit trust", "trust-foreign-owner": "pnpm exec okfit trust --foreign-owner" },
	npm: { trust: "npx --no okfit trust", "trust-foreign-owner": "npx --no okfit trust --foreign-owner" },
	yarn: { trust: "yarn okfit trust", "trust-foreign-owner": "yarn okfit trust --foreign-owner" },
	bun: { trust: "bunx okfit trust", "trust-foreign-owner": "bunx okfit trust --foreign-owner" },
	bare: GRANT_COMMANDS,
};

/** What the extension may ask about a workspace folder: whether a path, relative to it, exists. Nothing is read. */
export interface WorkspaceFiles {
	readonly exists: (relative: string) => boolean;
}

/**
 * The project's package manager, by the lockfile it keeps (pnpm, then yarn, then bun; npm otherwise), the order the plugin's
 * `okfit_package_manager` uses when `package.json` names none.
 */
export const packageManagerOf = (files: WorkspaceFiles): Exclude<OkfitRunner, "bare"> => {
	if (files.exists("pnpm-lock.yaml")) return "pnpm";
	if (files.exists("yarn.lock")) return "yarn";
	if (files.exists("bun.lock") || files.exists("bun.lockb")) return "bun";
	return "npm";
};

/**
 * The text typed into the terminal for a grant command: the project's own invocation when `node_modules/.bin/okfit` exists in
 * the folder (the bare word is not on the PATH there), else the bare command. Always one cell of {@link TERMINAL_COMMANDS}.
 */
export const terminalCommandFor = (key: GrantCommandKey, files: WorkspaceFiles): string => {
	const installed = files.exists("node_modules/.bin/okfit") || files.exists("node_modules/.bin/okfit.cmd");
	return TERMINAL_COMMANDS[installed ? packageManagerOf(files) : "bare"][key];
};

/** Whether `value` is one of the two keys, by own property so a prototype name never passes. */
export const isGrantCommandKey = (value: unknown): value is GrantCommandKey =>
	typeof value === "string" && Object.hasOwn(GRANT_COMMANDS, value);

/** A diagnostic as the client hands it over: `data` is the server's, and `code` may carry a link target. */
export interface GrantDiagnostic {
	readonly code?: unknown;
	readonly source?: unknown;
	readonly data?: unknown;
}

const codeValueOf = (code: unknown): unknown =>
	typeof code === "object" && code !== null && "value" in code ? (code as { value: unknown }).value : code;

const remedyOf = (data: unknown): unknown => {
	if (typeof data !== "object" || data === null || !("held" in data)) return undefined;
	const { held } = data as { held: unknown };
	return typeof held === "object" && held !== null && "remedy" in held
		? (held as { remedy: unknown }).remedy
		: undefined;
};

/**
 * The key of the allow-listed command a held diagnostic (one of {@link HELD_CODES}) from okfit asks for, or `undefined`. The
 * remedy must equal one of the two fixed strings exactly; the message text is never read.
 */
export const grantCommandKeyOf = (diagnostic: GrantDiagnostic): GrantCommandKey | undefined => {
	if (diagnostic.source !== "okfit" || !HELD_CODES.includes(codeValueOf(diagnostic.code))) return undefined;
	const remedy = remedyOf(diagnostic.data);
	if (typeof remedy !== "string") return undefined;
	return (Object.keys(GRANT_COMMANDS) as ReadonlyArray<GrantCommandKey>).find((key) => GRANT_COMMANDS[key] === remedy);
};

export interface GrantAction {
	readonly key: GrantCommandKey;
	readonly title: string;
}

/**
 * The code action for `diagnostic`: offered only in a trusted workspace, since the terminal it opens runs under the
 * workspace's own shell settings, which a restricted workspace must not reach.
 */
export const grantActionFor = (diagnostic: GrantDiagnostic, trusted: boolean): GrantAction | undefined => {
	if (!trusted) return undefined;
	const key = grantCommandKeyOf(diagnostic);
	return key === undefined
		? undefined
		: { key, title: "Review and allow this repository's okfit code in a terminal..." };
};
