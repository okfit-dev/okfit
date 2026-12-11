import type { DateTime } from "effect";
import type { LoadedBundle } from "./Bundle.js";
import type { DiagnosticSeverity, LintCode } from "./Diagnostic.js";
import { Diagnostic } from "./Diagnostic.js";
import { Graph } from "./Graph.js";
import { loadFindings } from "./internal/checks/load.js";
import type { LintContext } from "./internal/lintRules.js";
import { LINT_RULES } from "./internal/lintRules.js";
import { OkfitConfig } from "./OkfitConfig.js";

/** Options for {@link Validate.lint}; `stale` fires only when `now` is supplied (D-34). @public */
export interface ValidateOptions {
	readonly now?: DateTime.Utc;
	/** The config file's path, printed in messages that name it; core reads nothing from it. */
	readonly configPath?: string;
	/** Rules whose code is in this set do not run; load-time diagnostics are unaffected. @internal */
	readonly skip?: ReadonlySet<LintCode>;
}

/** Both tiers. Non-empty `conformance` means CLI exit 2; any `error` in `lint` means exit 1 (spec 3.4). @public */
export interface ValidationReport {
	readonly conformance: ReadonlyArray<Diagnostic>;
	readonly lint: ReadonlyArray<Diagnostic>;
}

const NO_SKIP: ReadonlySet<LintCode> = new Set();

/**
 * The codes of {@link Validate.lint}'s rules, in the order the rules run (and so the order their findings come in).
 * `generated-at-drift` is not a rule of core and is not listed.
 *
 * @public
 */
export const LINT_CODE_ORDER: ReadonlyArray<LintCode> = [
	"config-unknown-key",
	"config-okf-version-stale",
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
	"stale",
];

/**
 * The lint-coded diagnostics a load gave (`bundle.diagnostics`), in load order, each at the severity `severity` names
 * for its code (`off` drops it), leaving out the codes in `skip`: the ones the engine runs as checks (`load-walk` and
 * `load-document`). The first step of {@link Validate.lint}, ahead of every rule's output.
 *
 * @public
 */
export const loadTimeLint = (
	bundle: LoadedBundle,
	severity: (code: LintCode) => DiagnosticSeverity | "off",
	skip: ReadonlySet<LintCode> = NO_SKIP,
): ReadonlyArray<Diagnostic> => {
	const loadTime: Array<Diagnostic> = [];
	for (const entry of loadFindings(bundle.diagnostics, (code) => !skip.has(code))) {
		const resolved = severity(entry.code as LintCode);
		if (resolved === "off") {
			continue;
		}
		loadTime.push(resolved === entry.severity ? entry : Diagnostic.make({ ...entry, severity: resolved }));
	}
	return loadTime;
};

/** Conformance and lint tiers over a {@link LoadedBundle}; pure (D-35). @public */
export class Validate {
	private constructor() {}

	/** The conformance-coded entries of `bundle.diagnostics`; always severity `error` (D-33). */
	static readonly conformance = (bundle: LoadedBundle): ReadonlyArray<Diagnostic> =>
		bundle.diagnostics.filter(Diagnostic.isConformance);

	/** Load-time lint diagnostics re-severitied via `OkfitConfig.severityFor` (`off` drops), then every rule (D-34). */
	static readonly lint = (
		bundle: LoadedBundle,
		config: OkfitConfig,
		options: ValidateOptions = {},
	): ReadonlyArray<Diagnostic> => {
		const severity = (code: LintCode) => OkfitConfig.severityFor(config, code);
		const skip = options.skip ?? NO_SKIP;
		const context: LintContext = {
			bundle,
			config,
			graph: Graph.fromBundle(bundle),
			now: options.now,
			configPath: options.configPath,
			severity,
		};
		return [
			...loadTimeLint(bundle, severity, skip),
			...LINT_RULES.flatMap((rule) => (skip.has(rule.code) ? [] : rule(context))),
		];
	};

	/** Runs both tiers (D-35). */
	static readonly all = (bundle: LoadedBundle, config: OkfitConfig, options?: ValidateOptions): ValidationReport => ({
		conformance: Validate.conformance(bundle),
		lint: Validate.lint(bundle, config, options),
	});
}
