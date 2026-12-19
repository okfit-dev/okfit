import { Schema } from "effect";
import { Reference } from "./Reference.js";

/**
 * The five profile codes that keep their bare spelling, and what each reports today (profile contract, R5). The table
 * is frozen: it names no profile and gains no entry. A profile manifest declares one of these with
 * `[codes.<code>] legacy = true`, which lends the spelling to that profile. Reach it as `Profile.LEGACY_CODES`.
 *
 * Two rules the loader must enforce in Task 4:
 *
 * 1. A legacy declaration's `default` must agree with the table: `error` for a code with no `[lint]` key, and the
 *    key's own default (`OkfitConfig.DEFAULTS.lint`) for the others. `Profile.Manifest` already refuses a
 *    disagreement, so a loader that decodes with it enforces this one; it must not decode around it.
 * 2. Two profiles in one set may not both lend the same bare code: a bare code names one profile's findings, and the
 *    report source and `[lint]` key it carries belong to one owner. The loader rejects the second profile whole.
 *
 * `source` is the JSON `source` the code's findings render under; `lintKey` is its snake-case key in the top-level
 * `[lint]` table, or `null` for a code that is always an `error`.
 *
 * @public
 */
export const LEGACY_CODES: Readonly<Record<LegacyCode, LegacyCodeEntry>> = Object.freeze({
	"publication-drift": Object.freeze({ source: "core.lint", lintKey: "publication_drift" }),
	"publication-orphan": Object.freeze({ source: "core.lint", lintKey: "publication_orphan" }),
	"project-missing": Object.freeze({ source: "profile", lintKey: null }),
	"project-multiple": Object.freeze({ source: "profile", lintKey: null }),
	"project-not-at-root": Object.freeze({ source: "profile", lintKey: null }),
});

/**
 * One legacy code: where its findings render and which `[lint]` key sets its severity.
 *
 * @public
 */
export interface LegacyCodeEntry {
	readonly source: "core.lint" | "profile";
	readonly lintKey: string | null;
}

/**
 * One of the five legacy profile codes.
 *
 * @public
 */
export const LegacyCode = Schema.Literals([
	"publication-drift",
	"publication-orphan",
	"project-missing",
	"project-multiple",
	"project-not-at-root",
]).annotate({
	title: "Legacy profile code",
	description:
		"A profile code that keeps its bare spelling: publication-drift, publication-orphan or a project-* code.",
});

/**
 * The type of {@link (LegacyCode:variable)}.
 *
 * @public
 */
export type LegacyCode = typeof LegacyCode.Type;

/**
 * Whether `value` is one of the five legacy profile codes. Reach it as `Profile.isLegacyCode`.
 *
 * @internal
 */
export const isLegacyCode = (value: unknown): value is LegacyCode =>
	typeof value === "string" && Object.hasOwn(LEGACY_CODES, value);

/**
 * The shape of the name after a namespace, in a code or a check id: a lower-case letter, then lower-case letters,
 * digits or hyphens, up to 64 characters. Unicode mode, so a JSON Schema `pattern` can be derived from it.
 *
 * @public
 */
export const LOCAL_NAME_PATTERN: RegExp = /^[a-z][a-z0-9-]{0,63}$/u;

/**
 * A namespaced name: `<namespace>/<name>`. The namespace has the shape of a reference name
 * (`Reference.NAME_PATTERN`); the name has the shape of `LOCAL_NAME_PATTERN`.
 *
 * @public
 */
export type NamespacedName = `${string}/${string}`;

/**
 * Whether `value` is a namespaced name: one `/`, a namespace of a reference name's shape before it and a local name
 * after it. The reserved URL schemes are not excluded: a namespace is not a link scheme. Reach it as
 * `Profile.isNamespacedName`.
 *
 * @internal
 */
export const isNamespacedName = (value: unknown): value is NamespacedName => {
	if (typeof value !== "string") return false;
	const slash = value.indexOf("/");
	return (
		slash > 0 && Reference.NAME_PATTERN.test(value.slice(0, slash)) && LOCAL_NAME_PATTERN.test(value.slice(slash + 1))
	);
};

/**
 * A code a profile owns: `<namespace>/<name>`, or one of the five legacy codes.
 *
 * @public
 */
export const ProfileCode = Schema.Union([
	LegacyCode,
	Schema.TemplateLiteral([Schema.String, "/", Schema.String]).check(
		Schema.makeFilter(
			(value: string) =>
				isNamespacedName(value) ||
				`Expected a profile code "<namespace>/<name>" (a lower-case namespace of two to 32 characters, then a lower-case name), got ${JSON.stringify(value)}`,
		),
	),
]).annotate({
	title: "Profile code",
	description: 'A code a profile owns: "<namespace>/<name>", or one of the five legacy profile codes.',
});

/**
 * The type of {@link (ProfileCode:variable)}.
 *
 * @public
 */
export type ProfileCode = typeof ProfileCode.Type;
