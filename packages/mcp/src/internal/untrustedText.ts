import { UntrustedText } from "@effected/kit";
import { ToolFailure } from "@effected/mcp-kit";

import { untrustedLine } from "@okfit/engine";

/**
 * The engine's `untrustedLine` (prose from a bundle's files as one plain line, 500 characters). A name or path as an
 * agent can pass it back (a `file`, an id, a path) goes through the kit's `UntrustedText.verbatim` instead.
 *
 * @internal
 */
export { untrustedLine };

/**
 * Text that cannot be attributed to the project's own config: the errors and findings of the bundle set itself quote the
 * project's config but also a mounted checkout's root config verbatim, and a run error of a mounted bundle may name none
 * of its files. It is untrusted like any mounted text, so it is one plain line (`UntrustedText.line`), but
 * is cut at the kit's engine-echo limit (`ToolFailure.ENGINE_ECHO_LIMIT`, 2000) rather than 500.
 *
 * @internal
 */
export const unattributedLine = (text: string): string =>
	UntrustedText.line(text, { limit: ToolFailure.ENGINE_ECHO_LIMIT });

/**
 * The text of an error from loading or running a bundle: the project's own bundle is its own repository's content and
 * reads as the engine wrote it (all its lines, its full length); any other bundle is another repository's, so its
 * text is one plain capped line ({@link untrustedLine}).
 *
 * @internal
 */
export const bundleText = (text: string, own: boolean): string => (own ? text : untrustedLine(text));

/**
 * A finding of a run over a bundle with the text a bundle's files supplied made safe. `file` (a path inside the bundle,
 * whose name the bundle chose) goes through `UntrustedText.verbatim`. `message` is left as the engine wrote it for a finding
 * of the project's own bundle (`ownName`), goes through {@link unattributedLine} for a finding of the set itself (no
 * `bundle`), and through {@link untrustedLine} for a finding of any other bundle.
 *
 * @internal
 */
export const cleanFinding =
	(ownName: string | undefined) =>
	<Finding extends { readonly message: string; readonly file: string; readonly bundle?: string }>(
		finding: Finding,
	): Finding => ({
		...finding,
		message:
			finding.bundle === undefined
				? unattributedLine(finding.message)
				: bundleText(finding.message, finding.bundle === ownName),
		file: UntrustedText.verbatim(finding.file),
	});

/**
 * A report envelope (`validate_bundle`'s, `stale_report`'s with `all`) with the names it carries passed through
 * `UntrustedText.verbatim`: the paths it names (`root`, each bundle's and config source's `path`) and the ids of its stale
 * and malformed concepts, which a mounted checkout's directory and file names supply.
 *
 * @internal
 */
export const cleanEnvelopePaths = <
	Envelope extends {
		readonly root: string;
		readonly bundles?: ReadonlyArray<{ readonly path: string }> | undefined;
		readonly config_sources?: ReadonlyArray<{ readonly path: string }> | undefined;
		readonly items?: ReadonlyArray<{ readonly id: string }> | undefined;
		readonly malformed?: ReadonlyArray<{ readonly id: string; readonly stale_after: string }> | undefined;
	},
>(
	envelope: Envelope,
): Envelope => ({
	...envelope,
	root: UntrustedText.verbatim(envelope.root),
	...(envelope.bundles === undefined
		? {}
		: { bundles: envelope.bundles.map((bundle) => ({ ...bundle, path: UntrustedText.verbatim(bundle.path) })) }),
	...(envelope.config_sources === undefined
		? {}
		: {
				config_sources: envelope.config_sources.map((source) => ({
					...source,
					path: UntrustedText.verbatim(source.path),
				})),
			}),
	...(envelope.items === undefined
		? {}
		: { items: envelope.items.map((item) => ({ ...item, id: UntrustedText.verbatim(item.id) })) }),
	...(envelope.malformed === undefined
		? {}
		: {
				malformed: envelope.malformed.map((item) => ({
					...item,
					id: UntrustedText.verbatim(item.id),
					stale_after: UntrustedText.verbatim(item.stale_after),
				})),
			}),
});

/**
 * Whether `UntrustedText.verbatim` removes the code point: a control (C0, C1), a line or paragraph separator, a bidi
 * control, a TAG character. The four kit predicates cover the kit's private removal class exactly (the unit test
 * sweeps every code point to keep them in step), and only a character it removes can make two names collide.
 */
const isRemoved = (codePoint: number): boolean =>
	UntrustedText.isControl(codePoint) ||
	UntrustedText.isLineBreak(codePoint) ||
	UntrustedText.isBidiControl(codePoint) ||
	UntrustedText.isTag(codePoint);

/**
 * A name with each character `UntrustedText.verbatim` removes written as a `<U+XXXX>` marker, in one pass and whatever
 * letters stand beside it, so two names that clean to the same one read differently. The kit's `revealed` is not for
 * this: it keeps tab, line feed and carriage return as layout and keeps the first bidi mark of a run in a
 * right-to-left name, and a refusal is one line that must show them all. Joiners, selectors and the other
 * invisible characters `verbatim` keeps are left as written: they cannot make two names collide.
 *
 * Cut at `limit` UTF-16 code units (the kit's {@link ToolFailure.ECHO_LIMIT} by default) on a boundary of the marked
 * text, so a marker or a surrogate pair is never cut in half, and ended with an ellipsis.
 *
 * @internal
 */
export const markRemoved = (name: string, limit: number = ToolFailure.ECHO_LIMIT): string => {
	let out = "";
	for (const char of name) {
		const codePoint = char.codePointAt(0) as number;
		const piece = isRemoved(codePoint) ? UntrustedText.marker(codePoint) : char;
		if (out.length + piece.length > limit) return `${out}…`;
		out += piece;
	}
	return out;
};
