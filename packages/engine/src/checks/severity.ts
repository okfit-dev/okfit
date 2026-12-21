import type { DiagnosticSeverity, LintCode, MarkdownCode, ProfileCode, ProfileCodeDefaults } from "@okfit/core";
import { OkfitConfig, Profile, coreNamespaceOf, isLintCode } from "@okfit/core";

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
 * The severity `config` gives `code`, or `undefined` when config sets none for it. `declared` is the `[codes]` table of
 * the bundle's profile, keyed by local name. Only a profile's code reads it: a core-owned family's code may share its
 * local name with one of the profile's, and must not take that code's default.
 *
 * @internal
 */
export const configuredSeverity = (
	config: OkfitConfig,
	code: string,
	declared: ProfileCodeDefaults | undefined,
): DiagnosticSeverity | "off" | undefined =>
	isConfigurableCode(code)
		? OkfitConfig.severityFor(config, code, Profile.isProfileCode(code) ? declared : undefined)
		: undefined;
