import { Schema } from "effect";

/** Which producer a diagnostic came from: the sources this okfit writes, as a typed set (K-21). @public */
export type DiagnosticSource = "core.conformance" | "core.lint" | "profile" | "migrate";

/** Every {@link DiagnosticSource}, with one sentence on what it holds. @public */
export const KNOWN_SOURCES: Readonly<Record<DiagnosticSource, string>> = {
	"core.conformance": "A break of the OKF format's own rules, always an error.",
	"core.lint": "A finding of okfit's own lint checks, whose severity the `[lint]` table sets.",
	profile: "A finding of a check the bundle's profile provides.",
	migrate: "A finding of the check against a target OKF version.",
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
