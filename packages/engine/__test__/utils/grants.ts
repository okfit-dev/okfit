import { Effect, Layer } from "effect";
import type { GrantLookup, ProfileGrantsValue } from "../../src/grants/reference.js";
import { ProfileGrants, grantsNothing } from "../../src/grants/reference.js";

/**
 * The one seam existing engine tests use for profile-code grants: a `ProfileGrants` that answers `track` for every root,
 * as if the user had granted every repository path-only. A test that sets `[profiles] allow_code = true` and is not about
 * grants runs on this; the production default grants nothing.
 */
export const grantAllValue: ProfileGrantsValue = {
	lookup: (root) =>
		Effect.succeed<GrantLookup>({
			state: "track",
			root,
			owner: null,
			pins: new Map(),
			at: "2026-12-20T22:00:00Z",
		}),
};

/** {@link grantAllValue} as a layer. */
export const grantAll: Layer.Layer<never> = Layer.succeed(ProfileGrants, grantAllValue);

/** A `ProfileGrants` that grants nothing: what the engine does by default, spelled out. */
export const grantNone: Layer.Layer<never> = Layer.succeed(ProfileGrants, {
	lookup: (root) => Effect.succeed(grantsNothing(root)),
});

/** A pinned grant for `root` over `pins` (manifest relative to the root, to digest), optionally recording a foreign owner. */
export const grantPinned = (
	root: string,
	pins: Readonly<Record<string, string>>,
	options: { readonly owner?: number | null; readonly mode?: "pinned" | "track" } = {},
): Layer.Layer<never> =>
	Layer.succeed(ProfileGrants, {
		lookup: (asked) =>
			Effect.succeed<GrantLookup>(
				asked === root
					? {
							state: options.mode === "track" ? "track" : "granted",
							root,
							owner: options.owner ?? null,
							pins: new Map(Object.entries(pins)),
							at: "2026-12-20T22:00:00Z",
						}
					: grantsNothing(asked),
			),
	});

/** A `ProfileGrants` whose grants file cannot be trusted, for every root. */
export const grantsUnreadable = (why: string): Layer.Layer<never> =>
	Layer.succeed(ProfileGrants, {
		lookup: (root) => Effect.succeed<GrantLookup>({ ...grantsNothing(root), state: "unreadable", why }),
	});
