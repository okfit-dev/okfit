import { Option, Schema, Struct } from "effect";
import type { ProfileScope } from "../profiles/external.js";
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
 * is another repository's and no trusted checkout holds it), `ungranted` (the user has not granted this repository),
 * `grant-stale` (the profile changed since it was granted) and `changed-while-loading` (the code module changed between the
 * read that was judged and the import, so code from it has already run; nothing more of it is used).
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
	"changed-while-loading",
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
 * The hold on a config's profile code, and what it covers. `project`: every profile the config governs (its own bundle's, and
 * that of each bundle it declares), decided before any profile was read. `profile`: the profile the config itself names and no
 * other, decided from that profile's files (one is owned by another user, or the grant does not cover them as they are now).
 *
 * @public
 */
export interface CodeHold extends ProfileHeld {
	readonly covers: "project" | "profile";
	/**
	 * On a `grants-unreadable` hold alone: ownership holds the code as well (see `owner`), so repairing the grants file does not
	 * lift the hold by itself.
	 */
	readonly insteadOfOwner?: true;
}

/** The reasons that switch profile code off, as against the ones that say it is not trusted. */
const SWITCHED_OFF: ReadonlySet<HeldReason> = new Set(["host", "config-false", "config-unset", "not-project"]);

/**
 * What a scope lets a profile's code do under `hold`: nothing held runs, and the reason says whether it is off or not trusted.
 *
 * @internal
 */
export const scopeCodeOf = (hold: ProfileHeld | undefined): ProfileScope["code"] =>
	hold === undefined ? "run" : SWITCHED_OFF.has(hold.reason) ? "disallowed" : "untrusted";

/** The hold as a bundle reports it, without what only the project's own resolution knows of it. */
export const heldOf = (hold: CodeHold): ProfileHeld => Struct.omit(hold, ["covers", "insteadOfOwner"]);

/** The words that follow an ownership hold that a `--foreign-owner` grant could lift. */
export const FOREIGN_OWNER_HINT = "; if you trust this repository, run `okfit trust --foreign-owner` in it";

/** The remedy of an ownership hold that a `--foreign-owner` grant could lift. */
export const FOREIGN_OWNER_REMEDY = "okfit trust --foreign-owner";

/** `because`, followed by {@link FOREIGN_OWNER_HINT} when a `--foreign-owner` grant could lift the hold. */
export const withForeignOwnerHint = (because: string, foreignOwner: boolean | undefined): string =>
	foreignOwner === true ? `${because}${FOREIGN_OWNER_HINT}` : because;

const REMEDIES: Readonly<Record<HeldReason, string | null>> = {
	"changed-while-loading": null,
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

/**
 * The code module changed while it was loading. `ran` says the import finished; one that failed or timed out may have run a
 * part. `subject` names what the code is (`profile "x"`). No grant lifts it: what ran is not what was read, and the import cannot be made again in this process.
 */
export const changedHold = (subject: string, ran: boolean): ProfileHeld =>
	heldFor(
		"changed-while-loading",
		`the code module of ${subject} changed while it was loading: code from it ${ran ? "has already run" : "may already have run"} and may not be the code that was read, and nothing more of it is used; review the file, then run okfit again (restart an editor or a server)`,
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
 * The standing of `profile` (as loaded for a bundle) under the grants: `hold` is what held its code (the bundle's scope before
 * the loader, or the loader when the scope said `run`), `digestMatches` what the loader found when it compared a digest, and
 * `grant` the lookup the bundle was judged against. A profile whose code was not held stands clear whatever `hold` says.
 *
 * @internal
 */
export const standingOf = (input: {
	readonly profile: Option.Option<LoadedProfile>;
	readonly hold: ProfileHeld | undefined;
	readonly digestMatches: boolean | null | undefined;
	readonly grant: GrantLookup;
}): ProfileStanding => {
	if (Option.isNone(input.profile)) return NO_STANDING;
	const { code, origin, manifest } = input.profile.value;
	if (origin === "builtin" || manifest.profile.checks === undefined) return NO_STANDING;
	return {
		held: code === "disallowed" || code === "untrusted" ? input.hold : undefined,
		grant: grantViewOf(input.grant, input.digestMatches ?? null),
	};
};
