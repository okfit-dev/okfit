/**
 * Whether `value`, which a plugin's code gave where okfit takes no promise, is one, or anything else with a `then`. Its
 * rejection is then handled, since whoever asks is about to refuse it: a rejection that nobody handles ends the process.
 *
 * Total: reading `then` may run the plugin's own code.
 *
 * @internal
 */
export const refusedPromise = (value: unknown): boolean => {
	try {
		if ((typeof value !== "object" && typeof value !== "function") || value === null) return false;
		if (typeof (value as { readonly then?: unknown }).then !== "function") return false;
		Promise.resolve(value).then(undefined, () => undefined);
		return true;
	} catch {
		return false;
	}
};
