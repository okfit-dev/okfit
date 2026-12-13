import type { LoadedConcept } from "../../Bundle.js";
import type { DiagnosticRange } from "../../Diagnostic.js";
import { frontmatterPathRange } from "../frontmatter.js";

/**
 * One finding of a per-document check before it becomes a `Diagnostic`: its message and where it points. The lint rule
 * and the check both build a `Diagnostic` from it, so the two cannot drift.
 */
export interface Located {
	readonly message: string;
	readonly range: DiagnosticRange | undefined;
}

/**
 * A finding anchored at the frontmatter path that names the offending value (default `[]`, the frontmatter block), and
 * falling back to that block when the path's leaf is absent (decision 2: absent-key rules have nothing more precise
 * to point at).
 */
export const atPath = (
	concept: LoadedConcept,
	message: string,
	path: ReadonlyArray<string | number> = [],
): Located => ({
	message,
	range: frontmatterPathRange(concept.document, path),
});
