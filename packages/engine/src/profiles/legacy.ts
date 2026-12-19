// LEGACY, the one place Task 5 deletes (with `LegacyParts`, `LoadedProfile.legacy`, `ProfileSource.legacy`,
// `BuiltinProfile.legacy` and the two readers marked `LEGACY(task-5)`): today's `@okfit/profiles` `Profile` loaded
// through the contract's loader, so the profile contract can land before the default profile is rewritten on it.
//
// The adapter builds a manifest from a `Profile`'s data: its definition tables, its layout, and its five codes, each
// declared `legacy` under the bare spelling the reports have always used. Nothing in it is new behaviour: the checks,
// the Project rule and the docs presets ride along unchanged, so no stored report and no `context` envelope moves.
import type { ProfileManifest } from "@okfit/core";
import { Profile as CoreProfile, OkfitConfig } from "@okfit/core";
import type { Profile } from "@okfit/profiles";
import { Profiles } from "@okfit/profiles";
import type { BuiltinProfile } from "./resolver.js";

/** What each of the five bare codes means; the severity is the table's own, read from `LEGACY_CODES` and the defaults. */
const LEGACY_DESCRIPTIONS = {
	"publication-drift": "A Publication's rendered page no longer matches the concepts it renders.",
	"publication-orphan": "A Publication names a source that no longer exists.",
	"project-missing": "The bundle has no Project concept.",
	"project-multiple": "The bundle has more than one Project concept.",
	"project-not-at-root": "A Project concept is not at the bundle root.",
} as const;

/** The five codes as `[codes]` declarations, each at the default severity it has today. */
const legacyCodes = (): NonNullable<ProfileManifest["codes"]> =>
	Object.fromEntries(
		(Object.keys(LEGACY_DESCRIPTIONS) as ReadonlyArray<keyof typeof LEGACY_DESCRIPTIONS>).map((code) => {
			const key = CoreProfile.LEGACY_CODES[code].lintKey;
			const set = key === null ? undefined : OkfitConfig.DEFAULTS.lint?.[key];
			const level = typeof set === "string" ? set : "error";
			return [code, { description: LEGACY_DESCRIPTIONS[code], default: level, legacy: true }] as const;
		}),
	);

/** A `Profile` as a built-in of the contract. */
export const adaptLegacyProfile = (profile: Profile): BuiltinProfile => ({
	manifest: {
		profile: { name: profile.name, contract: CoreProfile.CONTRACT.current },
		...(profile.config.concepts === undefined ? {} : { concepts: profile.config.concepts }),
		...(profile.config.bundle?.non_concepts === undefined
			? {}
			: { bundle: { non_concepts: profile.config.bundle.non_concepts } }),
		...(profile.config.types === undefined ? {} : { types: profile.config.types }),
		...(profile.config.tags === undefined ? {} : { tags: profile.config.tags }),
		...(profile.config.lint === undefined ? {} : { lint: profile.config.lint }),
		codes: legacyCodes(),
		checks: {
			publications: { codes: ["publication-drift", "publication-orphan"], scope: "bundle", kind: "memoized" },
		},
		layout: { directories: profile.layout.directories.map(({ directory, type }) => ({ directory, type })) },
	},
	legacy: { checks: profile.checks ?? [], check: profile.check, docsPresets: profile.docsPresets },
});

/**
 * The built-ins the front ends pass to `ProfileResolver.layer`: today `software-project` through the legacy adapter.
 * Task 5 replaces it with `BUILTIN_PROFILES` from `@okfit/profiles`.
 *
 * @public
 */
export const legacyBuiltins: ReadonlyArray<BuiltinProfile> = [adaptLegacyProfile(Profiles.softwareProject)];
