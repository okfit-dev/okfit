import type { CodeSource } from "@okfit/core";
import { Schema } from "effect";

/**
 * Which producer a diagnostic came from: the source of its code, or the check against a target OKF version. A typed set
 * of the sources this okfit writes (K-21), so code that must handle each one fails to compile when a source is added.
 *
 * @public
 */
export type DiagnosticSource = CodeSource | "migrate";

/** Every {@link DiagnosticSource}, with one sentence on what it holds. @public */
export const KNOWN_SOURCES: Readonly<Record<DiagnosticSource, string>> = {
	"core.conformance": "A break of the OKF format's own rules, always an error.",
	"core.lint": "A finding of okfit's own lint checks, whose severity the `[lint]` table sets.",
	profile: "A finding of a check the bundle's profile provides.",
	migrate: "A finding of the check against a target OKF version.",
	markdown: "A finding about the Markdown of a document, from okfit's own checks: its code is `markdown/<alias>`.",
};

/**
 * The `source` of a finding, a check and a code in published JSON: an open string, so a report from a later okfit, which
 * may hold a source this one does not know, still decodes. {@link KNOWN_SOURCES} lists the values okfit writes today.
 *
 * @public
 */
export const ReportSource = Schema.String.annotate({
	description: [
		"Where the finding, check or code comes from.",
		"An open string: a consumer must accept a value it does not know.",
		"Known values:",
		...Object.entries(KNOWN_SOURCES).map(([source, holds]) => `\`${source}\`: ${holds}`),
	].join(" "),
});
