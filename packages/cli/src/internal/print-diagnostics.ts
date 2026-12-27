import { Doc } from "@effected/cli-kit";
import type { RenderedDiagnostic } from "@okfit/engine";
import { Console, Effect } from "effect";
import type { Counts } from "../render/human.js";
import { annotationDir, displayRoot, humanDoc, summary } from "../render/human.js";

/**
 * The human half of `validate` and `lint`: the diagnostics `Doc` on stdout,
 * then the `Counts` summary on stderr. GitHub resolves an annotation `file`
 * against `GITHUB_WORKSPACE`, which the caller reads once through `Config`
 * (never `process.env`).
 *
 * @internal
 */
export const printDiagnostics = Effect.fn("Cli.printDiagnostics")(function* (options: {
	readonly diagnostics: ReadonlyArray<RenderedDiagnostic>;
	readonly cwd: string;
	readonly bundleRoot: string;
	/** `GITHUB_WORKSPACE` as the run read it (once): the base annotation files resolve against, else `cwd`. */
	readonly workspace: string | undefined;
	readonly concepts: number;
	/** The bundle's path as the heading above these lines gives it; without one, it is shown from `cwd`. */
	readonly shownRoot?: string;
	/** The `--target` version: migrate findings then get their own summary line and stay out of the counts. */
	readonly target?: string;
	/** The `file` and `code` of each fix an un-narrowed `--fix` would refuse; those findings are not "fixable". */
	readonly refused?: ReadonlyArray<{ readonly file: string; readonly code: string }>;
	/** `--fix` was given: the refusals are printed above the summary, so it does not point at `--fix --dry-run`. */
	readonly fix?: boolean;
}) {
	const { diagnostics, cwd, bundleRoot } = options;
	const migrate = diagnostics.filter((d) => d.source === "migrate");
	const checked = diagnostics.filter((d) => d.source !== "migrate");
	yield* Doc.print(
		humanDoc(diagnostics, {
			root: bundleRoot,
			annotationDir: annotationDir(cwd, bundleRoot, options.workspace),
		}),
	);
	const counts: Counts = {
		errors: checked.filter((d) => d.severity === "error").length,
		warnings: checked.filter((d) => d.severity === "warning").length,
		info: checked.filter((d) => d.severity === "info").length,
		concepts: options.concepts,
	};
	yield* Console.error(summary(counts, options.shownRoot ?? displayRoot(cwd, bundleRoot)));
	if (options.target !== undefined) {
		const refusals = options.refused ?? [];
		const withFix = migrate.filter((d) => d.fix !== undefined);
		const refused = withFix.filter((d) => refusals.some((r) => r.file === d.file && r.code === d.code)).length;
		const refusedPart =
			refused > 0
				? `, ${refused} refused by --fix${options.fix === true ? "" : " (run with --fix --dry-run to see why)"}`
				: "";
		yield* Console.error(
			`OKF ${options.target}: ${migrate.length} finding(s), ${withFix.length - refused} fixable with --fix${refusedPart}`,
		);
	}
});
