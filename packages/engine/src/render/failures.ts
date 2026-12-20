import { isCheckFailure } from "../checkFailure.js";
import type { RenderedDiagnostic } from "./sort.js";

/**
 * Folds the findings a failed check, a core one or a profile's, left on several documents into one, on the first, for a report a front end has
 * already narrowed to the documents it was asked about.
 *
 * @remarks
 * A document-scope check that fails the same way for every document (git unreachable, a held `index.lock`) leaves one
 * finding per document, each with the same text. A front end calls this on the list it is about to show, after it has
 * applied its scope: the first document in the list's order keeps the finding and its message gains
 * `(and N more documents)`, so a run narrowed to one document still shows that document the failure, and an unnarrowed
 * run says it once. Findings that differ (another text, another check, another bundle, another severity) each keep
 * their own, and any other finding is left as it is, in its place.
 *
 * @public
 */
export const foldCheckFailures = (
	diagnostics: ReadonlyArray<RenderedDiagnostic>,
): ReadonlyArray<RenderedDiagnostic> => {
	const first = new Map<string, number>();
	const more = new Map<number, number>();
	const kept: Array<RenderedDiagnostic> = [];
	for (const diagnostic of diagnostics) {
		const ownsCheck = diagnostic.source === "core.lint" || diagnostic.source === "profile";
		if (!ownsCheck || diagnostic.file === "" || !isCheckFailure(diagnostic.message)) {
			kept.push(diagnostic);
			continue;
		}
		const key = [diagnostic.bundle ?? "", diagnostic.code, diagnostic.severity, diagnostic.message].join("\0");
		const at = first.get(key);
		if (at === undefined) {
			first.set(key, kept.length);
			kept.push(diagnostic);
		} else more.set(at, (more.get(at) ?? 0) + 1);
	}
	if (more.size === 0) return diagnostics;
	return kept.map((diagnostic, at) => {
		const count = more.get(at);
		return count === undefined
			? diagnostic
			: { ...diagnostic, message: `${diagnostic.message} (and ${count} more document${count === 1 ? "" : "s"})` };
	});
};
