import { Schema } from "effect";
import { LOCAL_NAME_PATTERN, RESERVED_LOCAL_NAMES } from "./ProfileCode.js";

/**
 * The code families core owns, `<name>/<local>`, each with the report source its findings carry. The order is the report
 * order, so a later family is appended. Every name here is also a reserved namespace, so no profile can take one.
 *
 * @public
 */
export const CORE_CODE_NAMESPACES = Object.freeze([
	Object.freeze({ name: "markdown", source: "markdown" } as const),
] as const);

/**
 * One entry of {@link CORE_CODE_NAMESPACES}.
 *
 * @public
 */
export type CoreCodeNamespace = (typeof CORE_CODE_NAMESPACES)[number];

/**
 * Where a code comes from, as a report's `source` spells it: core's conformance and lint codes, a profile's, or one of
 * the families core owns.
 *
 * @public
 */
export type CodeSource = "core.conformance" | "core.lint" | "profile" | CoreCodeNamespace["source"];

/**
 * The core-owned family `code` belongs to, or `undefined`. A malformed code (`markdown/`, `markdown/MD013`,
 * `markdown/default`) belongs to none.
 *
 * @public
 */
export const coreNamespaceOf = (code: string): CoreCodeNamespace | undefined => {
	const slash = code.indexOf("/");
	if (slash <= 0) return undefined;
	const local = code.slice(slash + 1);
	if (!LOCAL_NAME_PATTERN.test(local) || RESERVED_LOCAL_NAMES.includes(local)) return undefined;
	const name = code.slice(0, slash);
	return CORE_CODE_NAMESPACES.find((namespace) => namespace.name === name);
};

/**
 * A code of core's `markdown` family: `markdown/<alias>`.
 *
 * @public
 */
export const MarkdownCode = Schema.TemplateLiteral(["markdown/", Schema.String])
	.check(
		Schema.makeFilter(
			(value: string) =>
				coreNamespaceOf(value)?.name === "markdown" ||
				`Expected a markdown code "markdown/<alias>" (a lower-case alias that is not "default"), got ${JSON.stringify(value)}`,
		),
	)
	.annotate({
		title: "Markdown code",
		description: 'A code of the markdown family core owns: "markdown/<alias>".',
	});

/**
 * The type of {@link (MarkdownCode:variable)}.
 *
 * @public
 */
export type MarkdownCode = typeof MarkdownCode.Type;
