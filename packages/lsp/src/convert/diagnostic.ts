/**
 * `RenderedDiagnostic` (from `@okfit/engine`) to LSP `Diagnostic` conversion,
 * plus the concept-text lookup a caller needs to compute end positions.
 *
 * @packageDocumentation
 */
import type { SourceIndex } from "@effected/source";
import type { LoadedBundle } from "@okfit/core";
import { ConceptId } from "@okfit/core";
import type { RenderedDiagnostic } from "@okfit/engine";
import { Option } from "effect";
import type { LspDiagnostic } from "../protocol/types.js";
import { toLspRange } from "./range.js";

/**
 * LSP `DiagnosticSeverity` values for `RenderedDiagnostic["severity"]`,
 * spelled out rather than imported from the library (the library entry is
 * off-limits outside the allowlisted seam files).
 *
 * @internal
 */
export const SEVERITY = { error: 1, warning: 2, info: 3 } as const;

const ZERO_RANGE: LspDiagnostic["range"] = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };

/**
 * `diagnostic` as an LSP `Diagnostic`. `text` is the source of the file the
 * diagnostic points at, or that source's line index; when given and
 * `diagnostic.range` is set, the end position is computed from it (via
 * `toLspRange`) so it lands correctly across a multi-line span. Without
 * `text`, the end is the start plus the range's length on the same line. A
 * range-less diagnostic gets the zero range. A caller converting every
 * diagnostic of one file passes the file's line index ({@link sourceIndexOf}),
 * so the file is scanned once, not once per diagnostic: a string is rescanned on
 * every call. For a `profile-code-skipped` finding, `held` is why the profile's code did not run (`reason`, a word a
 * program can match) and the command or edit that lifts it (`remedy`); both ride in `data.held`, so an editor can offer the
 * step without reading the message.
 *
 * @internal
 */
export const toLspDiagnostic = (
	diagnostic: RenderedDiagnostic,
	text: string | SourceIndex | undefined,
	held?: { readonly reason: string; readonly remedy: string | null },
): LspDiagnostic => {
	const { range } = diagnostic;
	let lspRange = ZERO_RANGE;
	if (range !== undefined) {
		lspRange =
			text === undefined
				? {
						start: { line: range.line, character: range.character },
						end: { line: range.line, character: range.character + range.length },
					}
				: toLspRange(text, range);
	}
	return {
		range: lspRange,
		severity: SEVERITY[diagnostic.severity],
		code: diagnostic.code,
		source: "okfit",
		message: diagnostic.message,
		data: {
			source: diagnostic.source,
			// A finding about the bundle is shown on the root index and is not about that file.
			...(diagnostic.file === "" ? { bundle: true } : {}),
			...(diagnostic.fix === undefined ? {} : { fix: diagnostic.fix }),
			...(held === undefined ? {} : { held: { reason: held.reason, remedy: held.remedy } }),
		},
	};
};

/**
 * The line index of the concept at bundle-relative `file`: the loaded document's own, built once by its parse and
 * shared by every call, so a caller converts all of the file's diagnostics without scanning its text again. `undefined`
 * when `file` is not a concept id or is not in `bundle`.
 *
 * @internal
 */
export const sourceIndexOf = (bundle: LoadedBundle, file: string): SourceIndex | undefined =>
	Option.match(ConceptId.fromPath(file), {
		onNone: () => undefined,
		onSome: (id) => bundle.concepts.get(id)?.document.lineIndex,
	});
