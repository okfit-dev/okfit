import { UntrustedText } from "@effected/kit";
import { Schema } from "effect";
import type { MergedGrant, PinnedProfile, ProfileGrant } from "../grants/store.js";
import type { TrustProfile } from "../grants/trust.js";
import { ENGINE_VERSION } from "../version.js";
import type { Distribution } from "./distribution.js";
import { DistributionField } from "./distribution.js";
import { untrustedLine } from "./plainLine.js";

/**
 * One grant as `okfit trust --list` and `okfit untrust` report it: the repository's root, when it was granted, whether it pins
 * (`pinned`) or follows (`track`) the profiles, the user id of another owner it accepts (`null` for none) and the digests it
 * pins. A root is the exact stored path (the same rule as the CLI's `dataRoot`: an own-machine path a program reads back, so no character is
 * removed; a control character is escaped by JSON itself); the manifest and module paths are verbatim text.
 *
 * @public
 */
export const TrustGrantRow = Schema.Struct({
	root: Schema.String,
	at: Schema.String,
	mode: Schema.Literals(["pinned", "track"]),
	owner: Schema.NullOr(Schema.Int),
	profiles: Schema.Array(Schema.Struct({ manifest: Schema.String, module: Schema.String, digest: Schema.String })),
});
/** @public */
export type TrustGrantRow = typeof TrustGrantRow.Type;

/**
 * The envelope of `okfit trust` and `okfit untrust --format json`, schema 1, snake_case. `action` says what happened:
 * `recorded`, `unchanged` (the root already held exactly this grant), `dry-run` (a plan, nothing written), `nothing` (no profile
 * needs a grant), `listed`, `removed`, `absent` (no grant to remove) or `pruned`. `profiles` are the ones a grant covers or would
 * cover, a module of the project's own markdown rules among them (`kind` `markdown-rules`, with an empty `bundle` and the module as
 * both `manifest` and `module`); `pinned` says whether the grant records the profile's paths and digest, which it cannot for one
 * outside the repository (only a `track` grant lists such a one, and a `track` grant holds no code to a recorded digest). `skipped` are the ones left out, with why; `kept` the profiles of an earlier pinned grant of the root that this one leaves
 * unchanged, and `replaces` (`null` for none) why the earlier grant is replaced whole (its mode or owner differs); `grants` lists the grants a `--list` reports and `removed` the roots an
 * `untrust` took out.
 *
 * @public
 */
export const TrustEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	command: Schema.Literals(["trust", "untrust"]),
	root: Schema.NullOr(Schema.String),
	action: Schema.Literals(["recorded", "unchanged", "dry-run", "nothing", "listed", "removed", "absent", "pruned"]),
	mode: Schema.NullOr(Schema.Literals(["pinned", "track"])),
	profiles: Schema.Array(
		Schema.Struct({
			kind: Schema.Literals(["profile", "markdown-rules"]),
			bundle: Schema.String,
			name: Schema.String,
			manifest: Schema.String,
			module: Schema.String,
			digest: Schema.String,
			pinned: Schema.Boolean,
			bytes: Schema.Int,
		}),
	),
	skipped: Schema.Array(Schema.Struct({ bundle: Schema.String, because: Schema.String })),
	kept: Schema.Array(Schema.Struct({ manifest: Schema.String, module: Schema.String, digest: Schema.String })),
	replaces: Schema.NullOr(
		Schema.Struct({ reason: Schema.Literals(["mode", "owner"]), was: Schema.String, now: Schema.String }),
	),
	grants: Schema.Array(TrustGrantRow),
	removed: Schema.Array(Schema.String),
	exit_code: Schema.Literal(0),
});
/** @public */
export type TrustEnvelope = typeof TrustEnvelope.Type;

/**
 * A grant's row: its root exactly as stored, its profile paths verbatim.
 *
 * @public
 */
export const trustGrantRow = (grant: ProfileGrant): TrustGrantRow => ({
	root: grant.root,
	at: grant.at,
	mode: grant.mode,
	owner: grant.owner,
	profiles: grant.profiles.map((p) => ({
		manifest: UntrustedText.verbatim(p.manifest),
		module: UntrustedText.verbatim(p.module),
		digest: p.digest,
	})),
});

/**
 * Builds the envelope of one `okfit trust` or `okfit untrust` run. The roots (`root`, `removed`, a grant's `root`) are exact stored paths, every other path is verbatim text and every sentence one plain line.
 *
 * @public
 */
export const trustEnvelope = (input: {
	readonly okfitVersion: string;
	readonly command: "trust" | "untrust";
	readonly root: string | null;
	readonly action: TrustEnvelope["action"];
	readonly mode?: "pinned" | "track" | null;
	readonly profiles?: ReadonlyArray<TrustProfile>;
	readonly skipped?: ReadonlyArray<{ readonly bundle: string; readonly because: string }>;
	readonly kept?: ReadonlyArray<PinnedProfile>;
	readonly replaces?: MergedGrant["replaces"];
	readonly grants?: ReadonlyArray<ProfileGrant>;
	readonly removed?: ReadonlyArray<string>;
	readonly distribution?: Distribution;
}): TrustEnvelope => ({
	schema: 1,
	okfit_version: input.okfitVersion,
	engine_version: ENGINE_VERSION,
	distribution: input.distribution ?? null,
	command: input.command,
	root: input.root,
	action: input.action,
	mode: input.mode ?? null,
	profiles: (input.profiles ?? []).map((profile) => ({
		kind: profile.kind,
		bundle: UntrustedText.verbatim(profile.bundle),
		name: untrustedLine(profile.name),
		manifest: UntrustedText.verbatim(profile.manifest),
		module: UntrustedText.verbatim(profile.module),
		digest: profile.digest,
		pinned: profile.pin !== null,
		bytes: profile.bytes,
	})),
	skipped: (input.skipped ?? []).map((each) => ({
		bundle: UntrustedText.verbatim(each.bundle),
		because: untrustedLine(each.because),
	})),
	kept: (input.kept ?? []).map((profile) => ({
		manifest: UntrustedText.verbatim(profile.manifest),
		module: UntrustedText.verbatim(profile.module),
		digest: profile.digest,
	})),
	replaces: input.replaces ?? null,
	grants: (input.grants ?? []).map(trustGrantRow),
	removed: input.removed ?? [],
	exit_code: 0,
});
