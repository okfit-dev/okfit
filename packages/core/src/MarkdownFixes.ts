import { LintDiagnostic, MarkdownLint, PositionMapping } from "@effected/markdown-lint";
import { Option } from "effect";
import type { Diagnostic } from "./Diagnostic.js";
import { MARKDOWN_FIX_GROUP, ruleNameOf } from "./internal/checks/markdown.js";

const compose = (text: string, diagnostics: ReadonlyArray<Diagnostic>): string => {
	const grouped = diagnostics.flatMap(({ code, range, fix }) =>
		fix?.group === MARKDOWN_FIX_GROUP ? [{ code, line: range?.line ?? 0, edits: fix.edits }] : [],
	);
	// The kit writes one line ending throughout even when it applies nothing.
	if (grouped.length === 0) return text;
	const mark = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	const mapping = PositionMapping.of(text.slice(mark));
	return MarkdownLint.applyFixes(
		text,
		grouped.flatMap(({ code, line, edits }) =>
			edits.map((edit) =>
				LintDiagnostic.make({
					ruleNames: [ruleNameOf(code)],
					lineNumber: line + 1,
					column: 1,
					severity: "error",
					detail: Option.none(),
					context: Option.none(),
					range: Option.none(),
					fixInfo: mapping.fixInfo({ ...edit, offset: edit.offset - mark }, line + 1),
					edit: Option.some(edit),
				}),
			),
		),
	);
};

/**
 * The fixes of the markdown rules, which often meet (two headings each asking for the blank line between them), so they
 * are applied together under markdownlint's own policy and not edit by edit.
 *
 * @public
 */
export const MarkdownFixes: {
	/** The `group` of a fix that {@link MarkdownFixes.compose} applies. */
	readonly group: "markdown";
	/**
	 * `text` with the fixes of the group among `diagnostics` applied, as `markdownlint --fix` applies them: one of several
	 * identical fixes, at most one where fixes run into each other, a whole-line delete over any other fix on its line. The
	 * others wait for the next lint. The result has one line ending throughout, the one `text` uses most; a leading byte
	 * order mark is kept. With no fix of the group, `text` comes back as it is.
	 */
	readonly compose: (text: string, diagnostics: ReadonlyArray<Diagnostic>) => string;
} = { group: MARKDOWN_FIX_GROUP, compose };
