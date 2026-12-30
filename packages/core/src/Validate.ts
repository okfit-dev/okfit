import type { LoadedBundle } from "./Bundle.js";
import type { DiagnosticSeverity, LintCode } from "./Diagnostic.js";
import { Diagnostic } from "./Diagnostic.js";
import { loadFindings } from "./internal/checks/load.js";

/** Both tiers. Non-empty `conformance` means CLI exit 2; any `error` in `lint` means exit 1 (spec 3.4). @public */
export interface ValidationReport {
	readonly conformance: ReadonlyArray<Diagnostic>;
	readonly lint: ReadonlyArray<Diagnostic>;
}

/**
 * The codes of core's lint checks (`CoreChecks`), in the order a report lists a file's findings. `generated-at-drift` is not
 * a check of core and is not listed.
 *
 * @public
 */
export const LINT_CODE_ORDER: ReadonlyArray<LintCode> = [
	"config-unknown-key",
	"config-okf-version-stale",
	"override-unmatched",
	"scaffold-invalid",
	"unknown-type",
	"required-key-missing",
	"field-value-unknown",
	"require-verified-unmet",
	"verified-before-change",
	"status-missing",
	"non-concept-unlisted",
	"generated-missing",
	"computation-missing",
	"generated-at-future",
	"actor-prefix-unknown",
	"actor-email",
	"verified-actor-unknown",
	"footnote-source-unknown",
	"footnote-undefined",
	"broken-links",
	"superseded-by-orphan",
	"superseded-by-unresolved",
	"missing-index",
	"path-hidden-character",
	"stale",
	"shape-section-missing",
	"shape-section-order",
	"shape-section-content",
	"shape-section-unexpected",
	"shape-section-duplicate",
	"shape-lead-missing",
	"shape-section-words",
	"style-avoid",
	"style-sentence-length",
	"style-paragraph-length",
	"hard-wrapped-paragraph",
	"cited-concept-missing",
	"suppression-unused",
	"suppression-invalid",
];

/**
 * The lint-coded diagnostics a load gave (`bundle.diagnostics`), in load order, each at the severity `severity` names
 * for its code (`off` drops it). These are the findings the engine's `load-walk` and `load-document` checks give, for a
 * caller that holds a loaded bundle and wants them without running a check; a report lists them ahead of every check's
 * findings.
 *
 * @public
 */
export const loadTimeLint = (
	bundle: LoadedBundle,
	severity: (code: LintCode) => DiagnosticSeverity | "off",
): ReadonlyArray<Diagnostic> => {
	const loadTime: Array<Diagnostic> = [];
	for (const entry of loadFindings(bundle.diagnostics, () => true)) {
		const resolved = severity(entry.code as LintCode);
		if (resolved === "off") {
			continue;
		}
		loadTime.push(resolved === entry.severity ? entry : Diagnostic.make({ ...entry, severity: resolved }));
	}
	return loadTime;
};

/** The conformance tier over a {@link LoadedBundle}; pure (D-35). The lint tier is the engine's checks. @public */
export class Validate {
	private constructor() {}

	/** The conformance-coded entries of `bundle.diagnostics`; always severity `error` (D-33). */
	static readonly conformance = (bundle: LoadedBundle): ReadonlyArray<Diagnostic> =>
		bundle.diagnostics.filter(Diagnostic.isConformance);
}
