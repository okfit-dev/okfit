import { Schema } from "effect";
import { LintTable } from "./LintTable.js";
import { Reference } from "./Reference.js";

/**
 * The five profile codes that keep their bare spelling, and what each reports today (profile contract, R5). The table
 * is frozen: it names no profile and gains no entry. A profile manifest declares one of these with
 * `[codes.<code>] legacy = true`, which lends the spelling to that profile. Reach it as `Profile.LEGACY_CODES`.
 *
 * Two rules the loader enforces:
 *
 * 1. A legacy declaration's `default` must agree with the table: `error` for a code with no `[lint]` key, and the
 *    key's own default (`OkfitConfig.DEFAULTS.lint`) for the others. `Profile.Manifest` already refuses a
 *    disagreement, so a loader that decodes with it enforces this one; it must not decode around it.
 * 2. Two profiles in one set may not both lend the same bare code: a bare code names one profile's findings, and the
 *    report source and `[lint]` key it carries belong to one owner. The loader rejects the second profile whole: a set
 *    (the engine's `ProfileResolver`) hands `loadProfile` the codes its earlier profiles lend (`ProfileSource.lentBy`).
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
 * The namespaces okfit holds besides `none` and the bare core `[lint]` keys: a later core code family may take either
 * spelling (`markdown/<rule>` or a bare prefix), and a report source (`profile`, `migrate`) must never read like a
 * profile. Profile contract REC-1.
 */
const HELD_SET: ReadonlySet<string> = new Set([
	"core",
	"okf",
	"okfit",
	"markdown",
	"markdownlint",
	"shape",
	"style",
	"security",
	"profile",
	"migrate",
]);

/**
 * The bare core `[lint]` keys (no underscore, so a namespace pattern could spell them: today `stale`). Derived from the
 * lint table, so a later bare core key is reserved with no edit here.
 */
const BARE_LINT_KEYS: ReadonlySet<string> = new Set(Object.keys(LintTable.fields).filter((key) => !key.includes("_")));

/**
 * Why `name` cannot be a profile's namespace, or `undefined` when it can. Compared by lower casing only, which assumes a
 * name that already fits the namespace pattern (the pattern admits no upper case and no non-ASCII letter, so a fold of
 * `ＣＯＲＥ` is never needed: decode refuses it first). Reach it as `Profile.reservedNamespaceReason`.
 *
 * @internal
 */
export const reservedNamespaceReason = (name: string): string | undefined => {
	const lower = name.toLowerCase();
	if (lower === "none") return '"none" is reserved: `[bundle] profile = "none"` means no profile at all';
	if (BARE_LINT_KEYS.has(lower)) {
		return `"${name}" is a core [lint] key, so a [lint.${name}] sub-table could not exist beside it; choose another name`;
	}
	if (HELD_SET.has(lower)) {
		return `"${name}" is reserved: okfit holds it for its own codes and report sources; choose another name`;
	}
	return undefined;
};

/**
 * Whether `name` is a namespace no profile may take: `none`, a bare core `[lint]` key, or one of the ten names okfit
 * holds (`core`, `okf`, `okfit`, `markdown`, `markdownlint`, `shape`, `style`, `security`, `profile`, `migrate`).
 * Reach it as `Profile.isReservedNamespace`.
 *
 * @internal
 */
export const isReservedNamespace = (name: string): boolean => reservedNamespaceReason(name) !== undefined;

/**
 * Local names no profile may give a code or a check, in any namespace. `default` is the group key of a `[lint.<ns>]`
 * table (profile contract REC-2), so a code of that name would make the key mean two things.
 *
 * @internal
 */
export const RESERVED_LOCAL_NAMES: ReadonlyArray<string> = Object.freeze(["default"]);

/**
 * A namespaced name: `<namespace>/<name>`. The namespace has the shape of a reference name
 * (`Reference.NAME_PATTERN`) and is not reserved; the name has the shape of `LOCAL_NAME_PATTERN` and is not a reserved
 * local name.
 *
 * @public
 */
export type NamespacedName = `${string}/${string}`;

/**
 * Whether `value` is a namespaced name: one `/`, a namespace of a reference name's shape and not reserved before it, and
 * a local name that is not reserved after it. The reserved URL schemes are not excluded: a namespace is not a link
 * scheme. So `markdown/x` is never a profile code: core holds `markdown`. Reach it as `Profile.isNamespacedName`.
 *
 * @internal
 */
export const isNamespacedName = (value: unknown): value is NamespacedName => {
	if (typeof value !== "string") return false;
	const slash = value.indexOf("/");
	if (slash <= 0) return false;
	const namespace = value.slice(0, slash);
	const local = value.slice(slash + 1);
	return (
		Reference.NAME_PATTERN.test(namespace) &&
		LOCAL_NAME_PATTERN.test(local) &&
		!isReservedNamespace(namespace) &&
		!RESERVED_LOCAL_NAMES.includes(local)
	);
};

/** Why a string that reached the profile-code filter is refused. */
const profileCodeProblem = (value: string): string => {
	const slash = value.indexOf("/");
	const reason = slash > 0 ? reservedNamespaceReason(value.slice(0, slash)) : undefined;
	return `Expected a profile code "<namespace>/<name>" (a lower-case namespace of two to 32 characters that is not reserved, then a lower-case name that is not "default"), got ${JSON.stringify(value)}${reason === undefined ? "" : `: ${reason}`}`;
};

/**
 * A code a profile owns: `<namespace>/<name>`, or one of the five legacy codes.
 *
 * @public
 */
export const ProfileCode = Schema.Union([
	LegacyCode,
	Schema.TemplateLiteral([Schema.String, "/", Schema.String]).check(
		Schema.makeFilter((value: string) => isNamespacedName(value) || profileCodeProblem(value)),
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
