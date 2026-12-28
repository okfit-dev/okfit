import type { AnyCheck, Diagnostic, LoadedBundle, PluginApi } from "@okfit/core";

const PROJECT_TYPE = "Project";
/** The bundle's root files: `okfit init` writes them and this check names them. */
const ROOT_INDEX = "index.md";
const ROOT_PROJECT = "project.md";

/** The ids and codes of the check, in the plugin's namespace. */
const MISSING = "okfit/project-missing";
const MULTIPLE = "okfit/project-multiple";
const NOT_AT_ROOT = "okfit/project-not-at-root";

/** Plain code-unit order on `file` then `code`; never locale-dependent. */
const compare = (a: Diagnostic, b: Diagnostic): number => {
	if (a.file < b.file) return -1;
	if (a.file > b.file) return 1;
	if (a.code < b.code) return -1;
	if (a.code > b.code) return 1;
	return 0;
};

/**
 * Exactly one `Project`, at the bundle root. Pure over `bundle.concepts`. The rules are independent: two Projects with
 * one nested yield three diagnostics. The file name `project.md` is layout guidance, not checked. `project-multiple`
 * and `project-not-at-root` range at the misplaced concept's `type` value; `project-missing` is bundle-level (`file:
 * ""`) and stays range-less. Output is sorted by `file` then `code`. The severity a finding carries here is `error`; the
 * runner sets the configured one (the code's `default`, `[lint.okfit]`).
 */
const findings = (okfit: PluginApi, bundle: LoadedBundle): ReadonlyArray<Diagnostic> => {
	const projects = [...bundle.concepts.values()].filter((concept) => concept.frontmatter.type === PROJECT_TYPE);
	const out: Array<Diagnostic> = [];
	if (projects.length === 0) {
		out.push(
			okfit.Diagnostic.make({
				file: "",
				code: MISSING,
				severity: "error",
				message: `No Project concept in the bundle; software-project expects exactly one at the bundle root (${ROOT_PROJECT})`,
			}),
		);
	}
	if (projects.length > 1) {
		for (const project of projects) {
			const others = projects
				.filter((other) => other !== project)
				.map((other) => other.path)
				.sort();
			const range = okfit.DiagnosticRange.forFrontmatterPath(project.document, ["type"]);
			out.push(
				okfit.Diagnostic.make({
					file: project.path,
					code: MULTIPLE,
					severity: "error",
					message: `Project concept "${project.path}" is one of ${projects.length}; software-project expects exactly one (others: ${others.join(", ")})`,
					...(range === undefined ? {} : { range }),
				}),
			);
		}
	}
	for (const project of projects) {
		if (project.path.includes("/")) {
			const range = okfit.DiagnosticRange.forFrontmatterPath(project.document, ["type"]);
			out.push(
				okfit.Diagnostic.make({
					file: project.path,
					code: NOT_AT_ROOT,
					severity: "error",
					message: `Project concept "${project.path}" is below the bundle root; software-project expects it beside ${ROOT_INDEX}`,
					...(range === undefined ? {} : { range }),
				}),
			);
		}
	}
	return out.sort(compare);
};

/**
 * `okfit/project`: the one-Project-at-the-root rule as a check of the whole bundle. Memoized over the
 * assembled bundle, so it reads nothing on disk and reruns when any document moves.
 */
export const projectCheck = (okfit: PluginApi): AnyCheck =>
	okfit.Check.make({
		id: "okfit/project",
		codes: [MISSING, MULTIPLE, NOT_AT_ROOT],
		source: "profile",
		scope: "bundle",
		status: "implemented",
		kind: "memoized",
		reads: { bundle: okfit.Facts.Bundle },
		run: ({ values: { bundle } }) => okfit.Effect.succeed(findings(okfit, bundle)),
	});
