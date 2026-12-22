import type { FileKind, LintCode, MarkdownCode, ProfileCode, ProfileCodeDefaults, ScopedSeverity } from "@okfit/core";
import { OkfitConfig, Profile, coreNamespaceOf, isLintCode, severitiesOf } from "@okfit/core";

/**
 * A code whose severity the config sets: a core lint code, one of a family core owns, or one a profile owns.
 *
 * @internal
 */
export type ConfigurableCode = LintCode | MarkdownCode | ProfileCode;

/**
 * Whether `code` is a {@link ConfigurableCode}. A conformance code is not, nor is one that belongs to nobody.
 *
 * @internal
 */
export const isConfigurableCode = (code: string): code is ConfigurableCode =>
	isLintCode(code) || coreNamespaceOf(code) !== undefined || Profile.isProfileCode(code);

/**
 * What `config` gives `code` (a base severity and the overrides that set it), or `undefined` when config sets none for
 * it. `declared` is the `[codes]` table of the bundle's profile, keyed by local name. Only a profile's code reads it: a
 * core-owned family's code may share its local name with one of the profile's, and must not take that code's default.
 *
 * @internal
 */
export const configuredScope = (
	config: OkfitConfig,
	code: string,
	declared: ProfileCodeDefaults | undefined,
): ScopedSeverity | undefined =>
	isConfigurableCode(code)
		? OkfitConfig.scopedSeverityFor(config, code, Profile.isProfileCode(code) ? declared : undefined)
		: undefined;

/**
 * A code's scoped severity and what turns a bundle-relative path into the config's: `okf/` for a bundle at `okf`, `""`
 * for one at the project root.
 *
 * @internal
 */
export interface CodeScope extends ScopedSeverity {
	readonly prefix: string;
}

/**
 * Whether the code is `off` at its base and in every override that sets it: no file can have a finding of it.
 *
 * @internal
 */
export const offEverywhere = (scoped: ScopedSeverity): boolean =>
	severitiesOf(scoped).every((severity) => severity === "off");

/**
 * What a file of a bundle is, by its bundle-relative path. The reserved names come first, so a missing `index.md` has
 * its kind; `isConcept` says whether the bundle holds the file as a concept.
 *
 * @internal
 */
export const kindOf = (file: string, isConcept: boolean): FileKind => {
	const base = file.slice(file.lastIndexOf("/") + 1);
	if (base === "index.md") return "index";
	if (base === "log.md") return "log";
	return isConcept ? "concept" : "bundle-file";
};
