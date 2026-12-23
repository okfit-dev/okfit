import type {
	FileKind,
	LintCode,
	MarkdownCode,
	ProfileCode,
	ProfileCodeDefaults,
	ResolvedSeverity,
	ScopedSeverity,
} from "@okfit/core";
import { OkfitConfig, Profile, coreNamespaceOf, isLintCode, severitiesOf } from "@okfit/core";
import type { SecretsPolicy } from "../secrets/policy.js";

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
	/** A second scope that holds over the same files: a file's level is the higher of the two. */
	readonly also?: CodeScope;
}

/** A scope and the one it is joined with. @internal */
export const scopesOf = (scoped: CodeScope): ReadonlyArray<CodeScope> =>
	scoped.also === undefined ? [scoped] : [scoped, ...scopesOf(scoped.also)];

const RANK: Readonly<Record<ResolvedSeverity, number>> = { off: 0, info: 1, warning: 2, error: 3 };

/** The higher of two levels. @internal */
export const stricterOf = (a: ResolvedSeverity, b: ResolvedSeverity): ResolvedSeverity => (RANK[b] > RANK[a] ? b : a);

/**
 * What decides the level of `secret-detected` in a bundle another project mounts, from `own` (what the bundle's config
 * gives it): the mounting project's level, joined with the bundle's when its checkout is trusted. The bundle's config can
 * raise it and never lower it. `prefix` turns a bundle-relative path into the project's; `undefined` for a bundle outside
 * the project, whose files no override of the project names.
 *
 * @internal
 */
export const mountedSecretScope = (policy: SecretsPolicy, prefix: string | undefined, own: CodeScope): CodeScope => {
	if (policy.standing === "own") return own;
	const { severity, overrides } = OkfitConfig.scopedSeverityFor(policy.config, "secret-detected");
	const scope: CodeScope = { severity, overrides: prefix === undefined ? [] : overrides, prefix: prefix ?? "" };
	return policy.standing === "trusted" ? { ...scope, also: own } : scope;
};

/**
 * Whether the code is `off` at its base and in every override that sets it: no file can have a finding of it.
 *
 * @internal
 */
export const offEverywhere = (scoped: CodeScope): boolean =>
	scopesOf(scoped).every((scope) => severitiesOf(scope).every((severity) => severity === "off"));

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
