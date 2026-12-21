import { Effect, Layer } from "effect";
import type { GrantLookup, ProfileGrantsValue } from "../../src/grants/reference.js";
import { ProfileGrants, grantsNothing } from "../../src/grants/reference.js";

/** A path-only grant for `root`, as a lookup answers it: what a hand-built `ProfileScope` carries in a test that is not about grants. */
export const trackedGrant = (root: string): GrantLookup => ({
	state: "track",
	root,
	owner: null,
	covers: new Map(),
	at: "2026-12-20T22:00:00Z",
});

/**
 * The one seam existing engine tests use for profile-code grants: a `ProfileGrants` that answers `track` for every root,
 * as if the user had granted every repository path-only. A test that sets `[profiles] allow_code = true` and is not about
 * grants runs on this; the production default grants nothing.
 */
export const grantAllValue: ProfileGrantsValue = {
	lookup: (root) => Effect.succeed(trackedGrant(root)),
};

/** {@link grantAllValue} as a layer. */
export const grantAll: Layer.Layer<never> = Layer.succeed(ProfileGrants, grantAllValue);

/** A `ProfileGrants` that grants nothing: what the engine does by default, spelled out. */
export const grantNoneValue: ProfileGrantsValue = {
	lookup: (root) => Effect.succeed(grantsNothing(root)),
};

/** {@link grantNoneValue} as a layer. */
export const grantNone: Layer.Layer<never> = Layer.succeed(ProfileGrants, grantNoneValue);

/**
 * A grant for `root` over `pins` (manifest relative to the root, to digest), pinned unless `mode` is `track`, optionally
 * recording a foreign owner. Every other root is ungranted.
 */
export const grantPinnedValue = (
	root: string,
	pins: Readonly<Record<string, string>>,
	options: { readonly owner?: number | null; readonly mode?: "pinned" | "track" } = {},
): ProfileGrantsValue => ({
	lookup: (asked) =>
		Effect.succeed<GrantLookup>(
			asked === root
				? {
						state: options.mode === "track" ? "track" : "granted",
						root,
						owner: options.owner ?? null,
						covers: new Map(Object.entries(pins)),
						at: "2026-12-20T22:00:00Z",
					}
				: grantsNothing(asked),
		),
});

/** {@link grantPinnedValue} as a layer. */
export const grantPinned = (...args: Parameters<typeof grantPinnedValue>): Layer.Layer<never> =>
	Layer.succeed(ProfileGrants, grantPinnedValue(...args));

/** A `ProfileGrants` whose grants file at `file` cannot be trusted, for every root. */
export const grantsUnreadableValue = (file: string, why: string): ProfileGrantsValue => ({
	lookup: (root) => Effect.succeed<GrantLookup>({ ...grantsNothing(root), state: "unreadable", file, why }),
});

/** The lookup a grant over `pins` answers for `root`: pinned (`granted`) unless `mode` is `track`. */
export const pinnedGrant = (
	root: string,
	pins: Readonly<Record<string, string>>,
	mode: "pinned" | "track" = "pinned",
): GrantLookup => ({
	state: mode === "track" ? "track" : "granted",
	root,
	owner: null,
	covers: new Map(Object.entries(pins)),
	at: "2026-12-20T22:00:00Z",
});
