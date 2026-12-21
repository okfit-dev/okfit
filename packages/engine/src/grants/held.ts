import { Option, Schema } from "effect";
import type { LoadedProfile } from "../profiles/load.js";
import { untrustedLine } from "../render/plainLine.js";
import type { GrantLookup } from "./reference.js";
import { FILE_FIX } from "./store.js";

/**
 * Why a profile's code did not run, as a word a program can match: `host` (the editor holds all code), `config-false` (a config
 * says `allow_code = false`), `config-unset` (no config says `true`), `not-project` (the governing config is not a project's),
 * `outside-repository` (the config lies outside the working repository), `grants-unreadable` (the grants file cannot be trusted),
 * `repository-marker` (the working repository's `.git` is a link or cannot be inspected, so it is not trusted as a repository
 * root, and no grant lifts that), `owner` (a file is owned by another user, or the owner could not be established), `checkout` and `nested-repository` (the code
 * is another repository's and no trusted checkout holds it), `ungranted` (the user has not granted this repository) and
 * `grant-stale` (the profile changed since it was granted).
 *
 * @public
 */
export const HeldReason = Schema.Literals([
	"host",
	"config-false",
	"config-unset",
	"not-project",
	"outside-repository",
	"grants-unreadable",
	"repository-marker",
	"owner",
	"checkout",
	"nested-repository",
	"ungranted",
	"grant-stale",
]);
/** @public */
export type HeldReason = typeof HeldReason.Type;

/**
 * Why one bundle's profile code was held and what to do about it. `because` is the words a finding gives; `remedy` is the exact
 * command (`okfit trust`, `okfit trust --foreign-owner`) or the config edit that lifts the hold, `null` when the user has no
 * remedy to run (the editor holds the code).
 *
 * @public
 */
export interface ProfileHeld {
	readonly reason: HeldReason;
	readonly because: string;
	readonly remedy: string | null;
}

/**
 * The reasons whose code state is `disallowed` (the switch is off, or the host or the governing config holds all code); every
 * other reason is `untrusted`.
 */
const DISALLOWED: ReadonlySet<HeldReason> = new Set(["host", "config-false", "config-unset", "not-project"]);

/** The code state a held reason gives a profile. */
export const codeStateOf = (reason: HeldReason): "disallowed" | "untrusted" =>
	DISALLOWED.has(reason) ? "disallowed" : "untrusted";

/** The words that follow an ownership hold that a `--foreign-owner` grant could lift. */
export const FOREIGN_OWNER_HINT = "; if you trust this repository, run `okfit trust --foreign-owner` in it";

/** What a `config-unset` hold says when no more specific words came from the config. */
export const CODE_UNSET_BECAUSE = "[profiles] allow_code is not set in the project's config";

/** The remedy of an ownership hold that a `--foreign-owner` grant could lift. */
export const FOREIGN_OWNER_REMEDY = "okfit trust --foreign-owner";

/** `because`, followed by {@link FOREIGN_OWNER_HINT} when a `--foreign-owner` grant could lift the hold. */
export const withForeignOwnerHint = (because: string, foreignOwner: boolean | undefined): string =>
	foreignOwner === true ? `${because}${FOREIGN_OWNER_HINT}` : because;

const REMEDIES: Readonly<Record<HeldReason, string | null>> = {
	host: null,
	"config-false": "remove allow_code = false from the config that sets it",
	"config-unset": "set [profiles] allow_code = true in the project's config",
	"not-project": "name the profile in the project's own config (okfit.toml), not in a user-level or system config",
	"outside-repository": "run okfit from the repository that holds the config, or use a config inside it",
	"grants-unreadable": "move the grants file aside or delete it, then run `okfit trust`",
	"repository-marker": null,
	owner: null,
	checkout: "set trusted = true on the checkout in the project's config",
	"nested-repository": "declare the repository under [checkouts] and set trusted = true on it",
	ungranted: "okfit trust",
	"grant-stale": "okfit trust",
};

/** A hold with its remedy. `foreignOwner` says a `--foreign-owner` grant would lift an ownership hold. */
export const heldFor = (
	reason: HeldReason,
	because: string,
	options: { readonly foreignOwner?: boolean } = {},
): ProfileHeld => ({
	reason,
	because,
	remedy: reason === "owner" && options.foreignOwner === true ? FOREIGN_OWNER_REMEDY : REMEDIES[reason],
});

/**
 * Row 6: the grants file is present but cannot be trusted, so no grant counts. The remedy is the one for the cause: the file is
 * deleted, but a directory others can write has its write permission removed.
 */
export const unreadableHold = (grant: GrantLookup): ProfileHeld => {
	const held = heldFor(
		"grants-unreadable",
		`the profile-code grants file ${untrustedLine(grant.file ?? "(unknown path)")} ${grant.why ?? "cannot be read"}, so no grant counts`,
	);
	return grant.fix === undefined || grant.fix === FILE_FIX
		? held
		: { ...held, remedy: `${grant.fix}, then run \`okfit trust\`` };
};

/** Row 9: nothing grants this repository's profile code on this machine. */
export const ungrantedHold = (root: string): ProfileHeld =>
	heldFor(
		"ungranted",
		`this repository has not been granted profile code on this machine; run \`okfit trust\` in ${untrustedLine(root)} to review and allow it`,
	);

/** The hold a grant alone makes (rows 6 and 9), or `undefined` when the grant lets the code reach the loader. */
export const grantHoldOf = (grant: GrantLookup): ProfileHeld | undefined =>
	grant.state === "unreadable"
		? unreadableHold(grant)
		: grant.state === "absent"
			? ungrantedHold(grant.root)
			: undefined;

/**
 * The state a bundle's grant is in, for the context envelope: `granted` (a pinned grant whose digest matches), `track`, `stale`
 * (a pinned grant whose digest does not match what the profile is now), `absent`, `environment` or `unreadable`.
 *
 * @public
 */
export const ProfileGrantState = Schema.Literals(["granted", "track", "stale", "absent", "environment", "unreadable"]);
/** @public */
export type ProfileGrantState = typeof ProfileGrantState.Type;

/**
 * What a bundle reports of the grant that covers (or does not cover) its profile: the state, when the grant was made, and, for a
 * `track` grant, whether the profile's digest still matches what was recorded (`null` when no digest was compared).
 *
 * @public
 */
export interface ProfileGrantView {
	readonly state: ProfileGrantState;
	readonly at: string | null;
	readonly digestMatches: boolean | null;
}

/** The view of `grant` for a profile whose digest `matches` the grant's pin (`null` when it was not compared). */
export const grantViewOf = (grant: GrantLookup, matches: boolean | null): ProfileGrantView => ({
	state: grant.state === "granted" && matches === false ? "stale" : grant.state,
	at: grant.at,
	digestMatches: grant.state === "track" ? matches : null,
});

/**
 * What a bundle reports of its profile's code: why it did not run (`undefined` when it did, or there was nothing to hold) and the
 * state of the grant that covers it (`null` for a built-in profile and one with no code module, which no grant is about).
 *
 * @public
 */
export interface ProfileStanding {
	readonly held: ProfileHeld | undefined;
	readonly grant: ProfileGrantView | null;
}

/** The standing of a profile that needs no grant: built in, or without a code module, or none at all. */
export const NO_STANDING: ProfileStanding = { held: undefined, grant: null };

/**
 * The standing of `profile` (as loaded for a bundle) under the grants: `code` is the hold the bundle's scope made before the
 * loader (`undefined` when the scope said `run`), `loaded` what the loader found when the scope said `run`, and `grant` the
 * lookup the bundle was judged against.
 *
 * @internal
 */
export const standingOf = (input: {
	readonly profile: Option.Option<LoadedProfile>;
	readonly code: ProfileHeld | undefined;
	readonly loaded: {
		readonly because: string | undefined;
		readonly reason: HeldReason | undefined;
		readonly matches: boolean | null | undefined;
	};
	readonly grant: GrantLookup;
}): ProfileStanding => {
	if (Option.isNone(input.profile)) return NO_STANDING;
	const { code, origin, manifest } = input.profile.value;
	if (origin === "builtin" || manifest.profile.checks === undefined) return NO_STANDING;
	const { loaded } = input;
	const held =
		code !== "disallowed" && code !== "untrusted"
			? undefined
			: (input.code ??
				(loaded.because === undefined || loaded.reason === undefined
					? undefined
					: heldFor(loaded.reason, loaded.because, { foreignOwner: loaded.because.includes(FOREIGN_OWNER_HINT) })));
	return { held, grant: grantViewOf(input.grant, loaded.matches ?? null) };
};
