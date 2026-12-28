import { Context } from "effect";

/**
 * Why the host holds all plugins, when it does: a front end whose host runs it in a restricted mode (an editor whose
 * workspace the user has not trusted) provides one line that says so, and no module a config names is imported in any
 * project, whatever the config says. `reason` is read at each resolution, so a host that learns its state after the engine
 * was built still holds them; `undefined` means the host holds nothing back, which is the default.
 *
 * @public
 */
export const HostRestriction = Context.Reference<{ readonly reason: () => string | undefined }>(
	"okfit/HostRestriction",
	{ defaultValue: () => ({ reason: () => undefined }) },
);
