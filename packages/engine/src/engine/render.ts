import type { ResolvedSeverity } from "@okfit/core";
import { DiagnosticRange } from "@okfit/core";
import { Option } from "effect";
import type { RenderedDiagnostic } from "../render/sort.js";
import { collect, sort } from "../render/sort.js";
import { FILE_START, withFallbackRange } from "../session/range.js";
import type { StepResult } from "./bundleStep.js";
import type { Rejection } from "./configFiles.js";

/**
 * Every finding of one step as the session renders it: core's two tiers, the profile's, then the migration findings
 * (the step's own list, or the run's when that is empty), range-less ones pointed at their frontmatter, in sorted order.
 * Pure, so it can be a fact's compute.
 *
 * @internal
 */
export const renderDiagnostics = (step: StepResult): ReadonlyArray<RenderedDiagnostic> => {
	const { run } = step;
	const migration = step.migration.length > 0 ? step.migration : run.migration;
	return sort(
		collect(run.report.conformance, run.report.lint, run.profileDiagnostics, migration).map((diagnostic) =>
			withFallbackRange(run.bundle, diagnostic),
		),
	);
};

/**
 * A rejection as the one diagnostic a front end shows on the file: `file` the absolute path, `source: "core.lint"`,
 * `message` the rejection's. `range` is core's `DiagnosticRange.fromOffset` over the rejected text with the parser's own
 * offset and length, so a failure at a line break or at the end of the text keeps its length; a rejection with no
 * position points at the start of the file, as the session points a finding that names no place. Roles `project` and
 * `local`: `code: "config-invalid"`, `severity: "error"`. Role `bundle`: `code: "bundle-config-invalid"` at
 * `bundleSeverity`, what the projects that mount the bundle configure, and no diagnostic when that is `"off"`.
 *
 * @internal
 */
export const rejectionDiagnostics = (
	rejection: Option.Option<Rejection>,
	bundleSeverity: ResolvedSeverity,
): ReadonlyArray<RenderedDiagnostic> => {
	if (Option.isNone(rejection)) return [];
	const { path, role, text, message, location } = rejection.value;
	const severity = role === "bundle" ? bundleSeverity : ("error" as const);
	if (severity === "off") return [];
	return [
		{
			source: "core.lint",
			file: path,
			range: Option.match(location, {
				onNone: () => FILE_START,
				onSome: ({ offset, length }) => DiagnosticRange.fromOffset(text, offset, length),
			}),
			code: role === "bundle" ? "bundle-config-invalid" : "config-invalid",
			severity,
			message,
		},
	];
};
