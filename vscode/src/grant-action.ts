/**
 * The profile-code grant action's decisions, with no `vscode` dependency so they are unit-testable.
 *
 * The language server marks a `profile-code-skipped` diagnostic with `data.held.remedy`, the command that lifts the hold.
 * The extension never builds a command from that text: it matches the value against an allow-list of exactly two fixed
 * strings and carries only the key of the match. Anything else, a different flag or a different command, gets no action.
 *
 * @packageDocumentation
 */

/** The diagnostic `code` the server gives a finding that holds a profile's code. */
export const PROFILE_CODE_SKIPPED = "profile-code-skipped";

/**
 * The only commands the extension will type into a terminal, by key. `okfit trust` is the grant a user reviews and
 * confirms; `--foreign-owner` is the same review for a repository another user owns (`sudo`, a mounted workspace).
 */
export const GRANT_COMMANDS = {
	trust: "okfit trust",
	"trust-foreign-owner": "okfit trust --foreign-owner",
} as const;

export type GrantCommandKey = keyof typeof GRANT_COMMANDS;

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
 * The key of the allow-listed command a held `profile-code-skipped` diagnostic from okfit asks for, or `undefined`. The
 * remedy must equal one of the two fixed strings exactly; the message text is never read.
 */
export const grantCommandKeyOf = (diagnostic: GrantDiagnostic): GrantCommandKey | undefined => {
	if (diagnostic.source !== "okfit" || codeValueOf(diagnostic.code) !== PROFILE_CODE_SKIPPED) return undefined;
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
		: { key, title: "Review and allow this repository's okfit profile code in a terminal..." };
};
