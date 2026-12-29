import { Schema } from "effect";
import { LintTable } from "./LintTable.js";
import { Reference } from "./Reference.js";

/**
 * The shape of the name after a namespace, in a code or a check id: a lower-case letter, then lower-case letters,
 * digits or hyphens, up to 64 characters. Unicode mode, so a JSON Schema `pattern` can be derived from it.
 *
 * @public
 */
export const LOCAL_NAME_PATTERN: RegExp = /^[a-z][a-z0-9-]{0,63}$/u;

/**
 * The one held namespace that has codes a plugin declares: a plugin okfit ships may take it, and no other may. Core's own
 * codes have no namespace or one of `CORE_CODE_NAMESPACES`, so none of them is ever in it.
 *
 * @internal
 */
export const BUILTIN_NAMESPACE = "okfit";

/**
 * The namespaces okfit holds besides `none` and the bare core `[lint]` keys: a later core code family may take either
 * spelling (`markdown/<rule>` or a bare prefix), and a report source (`profile`, `migrate`) must never read like a
 * plugin.
 */
const HELD_SET: ReadonlySet<string> = new Set([
	"core",
	"okf",
	BUILTIN_NAMESPACE,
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
 * Why `name` cannot be the namespace of a plugin a config declares, or `undefined` when it can. Compared by lower casing
 * only, which assumes a name that already fits the namespace pattern (the pattern admits no upper case and no non-ASCII
 * letter, so a fold of `ＣＯＲＥ` is never needed: decode refuses it first).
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

/** Whether no plugin at all has codes in the namespace `name`. */
const isUnownable = (name: string): boolean =>
	name !== BUILTIN_NAMESPACE && reservedNamespaceReason(name) !== undefined;

/**
 * Local names no plugin may give a code or a check, in any namespace. `default` is the group key of a `[lint.<ns>]`
 * table, so a code of that name would make the key mean two things.
 *
 * @internal
 */
export const RESERVED_LOCAL_NAMES: ReadonlyArray<string> = Object.freeze(["default"]);

/**
 * Whether `value` is a code or a check id of a plugin: one `/`, a namespace of a reference name's shape that a plugin may
 * have before it, okfit's own included, and a local name that is not reserved after it. The reserved URL schemes are not
 * excluded: a namespace is not a link scheme. So `markdown/x` is never one: core holds `markdown`. Reach it as
 * `Plugin.isCode`.
 *
 * @internal
 */
export const isNamespacedCode = (value: unknown): value is `${string}/${string}` => {
	if (typeof value !== "string") return false;
	const slash = value.indexOf("/");
	if (slash <= 0) return false;
	const namespace = value.slice(0, slash);
	const local = value.slice(slash + 1);
	return (
		Reference.NAME_PATTERN.test(namespace) &&
		LOCAL_NAME_PATTERN.test(local) &&
		!isUnownable(namespace) &&
		!RESERVED_LOCAL_NAMES.includes(local)
	);
};

/** Why a string that reached the filter of {@link (NamespacedCode:variable)} is refused. */
const codeProblem = (value: string): string => {
	const slash = value.indexOf("/");
	const namespace = value.slice(0, Math.max(0, slash));
	const reason = isUnownable(namespace) ? reservedNamespaceReason(namespace) : undefined;
	return `Expected a plugin's code "<namespace>/<name>" (a lower-case namespace of two to 32 characters that is not reserved, then a lower-case name that is not "default"), got ${JSON.stringify(value)}${reason === undefined ? "" : `: ${reason}`}`;
};

/**
 * A code a plugin owns: `<namespace>/<name>`, where the namespace is the plugin's name.
 *
 * @public
 */
export const NamespacedCode = Schema.TemplateLiteral([Schema.String, "/", Schema.String])
	.check(Schema.makeFilter((value: string) => isNamespacedCode(value) || codeProblem(value)))
	.annotate({
		title: "Plugin code",
		description: 'A code a plugin owns: "<namespace>/<name>".',
	});

/**
 * The type of {@link (NamespacedCode:variable)}.
 *
 * @public
 */
export type NamespacedCode = typeof NamespacedCode.Type;
