import type { Diagnostic, DiagnosticRange, DiagnosticSeverity } from "@okfit/core";
import { coreNamespaceOf } from "@okfit/core";
import type { MigrationFinding, MigrationFixKind } from "../migrate/findings.js";
import type { DiagnosticSource } from "./source.js";

/**
 * The one shape both renderers consume. `file` is the bundle-relative posix
 * path core produced, `""` for a bundle-level finding. `range` is core's own
 * zero-based `DiagnosticRange` instance, passed through untouched (K-21).
 * `code` is widened to `string`: core's `DiagnosticCode` is core's closed codes and every profile's namespaced ones, and this
 * carries any of them.
 *
 * @public
 */
export interface RenderedDiagnostic {
	readonly source: DiagnosticSource;
	readonly file: string;
	readonly range?: DiagnosticRange;
	readonly code: string;
	readonly severity: DiagnosticSeverity;
	readonly message: string;
	/** Set on a `migrate` entry a safe fix would apply to. */
	readonly fix?: MigrationFixKind;
	/** The bundle the finding is in; absent for a finding that belongs to no bundle. */
	readonly bundle?: string;
}

const toRendered =
	(source: DiagnosticSource, bundle?: string) =>
	(entry: {
		readonly file: string;
		readonly range?: DiagnosticRange;
		readonly code: string;
		readonly severity: DiagnosticSeverity;
		readonly message: string;
		readonly fix?: MigrationFixKind;
	}): RenderedDiagnostic => ({
		source,
		file: entry.file,
		code: entry.code,
		severity: entry.severity,
		message: entry.message,
		// exactOptionalPropertyTypes: omit the key rather than set it to undefined (CORE/internal/lintRules.ts:40).
		...(entry.range === undefined ? {} : { range: entry.range }),
		...(entry.fix === undefined ? {} : { fix: entry.fix }),
		...(bundle === undefined ? {} : { bundle }),
	});

/** A lint finding's source: its core-owned family's when its code is in one, and `core.lint` for every other code. */
const lintSource = (code: string): DiagnosticSource => coreNamespaceOf(code)?.source ?? "core.lint";

/**
 * Tag core's two arrays, the profile's one (the findings whose code a profile owns) and, when given, the migration
 * findings, in producer order. Each list gives its entries their source, except that a lint finding whose code is in a
 * family core owns (`markdown/<alias>`) takes the family's. With `bundle`, each entry names the bundle it came from.
 * Not named `merge`: `OkfitConfig.merge` already owns that word in this codebase.
 *
 * @public
 */
export const collect = (
	conformance: ReadonlyArray<Diagnostic>,
	lint: ReadonlyArray<Diagnostic>,
	profile: ReadonlyArray<Diagnostic>,
	migration: ReadonlyArray<MigrationFinding> = [],
	bundle?: string,
): ReadonlyArray<RenderedDiagnostic> => [
	...conformance.map(toRendered("core.conformance", bundle)),
	...lint.map((entry) => toRendered(lintSource(entry.code), bundle)(entry)),
	...profile.map(toRendered("profile", bundle)),
	...migration.map(toRendered("migrate", bundle)),
];

/** Range-less entries sort before ranged ones within the same file; ranged entries by `offset`. */
const compareRange = (a: RenderedDiagnostic, b: RenderedDiagnostic): number => {
	if (a.range === undefined && b.range === undefined) return 0;
	if (a.range === undefined) return -1;
	if (b.range === undefined) return 1;
	return a.range.offset - b.range.offset;
};

/**
 * Findings of no bundle lead, then each bundle by name, and within one K-17: `file` ascending (so `""` — the bundle-level finding — leads), then
 * range-less before ranged within a file, then `range.offset` ascending, then
 * `code`. Plain code-unit comparison, never locale-dependent. Stable:
 * implemented with `toSorted`, which is specified as stable.
 *
 * @public
 */
export const sort = (diagnostics: ReadonlyArray<RenderedDiagnostic>): ReadonlyArray<RenderedDiagnostic> =>
	diagnostics.toSorted((a, b) => {
		if (a.bundle !== b.bundle) {
			if (a.bundle === undefined) return -1;
			if (b.bundle === undefined) return 1;
			return a.bundle < b.bundle ? -1 : 1;
		}
		if (a.file !== b.file) return a.file < b.file ? -1 : 1;
		const byRange = compareRange(a, b);
		if (byRange !== 0) return byRange;
		if (a.code !== b.code) return a.code < b.code ? -1 : 1;
		return 0;
	});
