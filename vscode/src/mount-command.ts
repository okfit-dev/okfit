/** The names an okfit config accepts for a checkout (`Reference.NAME_PATTERN` of `@okfit/core`, copied): nothing in one means anything to a shell. */
const CHECKOUT_NAME = /^[a-z][a-z0-9-]{1,31}$/u;

/**
 * The command that mounts the checkout of the tree node `arg`, for the clipboard; `undefined` when `arg` is no such node.
 * A person pastes it in a shell, so a name the config would not accept is withheld, not quoted: quoting differs by shell.
 */
export const mountCommandFrom = (arg: unknown): string | undefined => {
	if (typeof arg !== "object" || arg === null) return undefined;
	const { kind, mount } = arg as Record<string, unknown>;
	if (kind !== "absent" || typeof mount !== "string" || !CHECKOUT_NAME.test(mount)) return undefined;
	return `okfit bundles mount ${mount}`;
};
