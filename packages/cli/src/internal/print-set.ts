import { Doc } from "@effected/cli-kit";
import type { BundleEntry, BundleRun, BundleSet, RenderedDiagnostic } from "@okfit/engine";
import { Config, Console, Effect, Option } from "effect";
import { annotationDir, displayRoot, humanDoc } from "../render/human.js";
import { bundleHeading, notMountedLine } from "./bundle-set.js";
import { printDiagnostics } from "./print-diagnostics.js";
import type { RepositoryReport } from "./repository.js";
import { printRepository } from "./repository.js";

/**
 * The human half of `validate` and `lint` over a bundle set.
 *
 * @remarks
 * One bundle in the run (and no finding of the set itself) prints exactly what a single-bundle project always
 * printed. Otherwise the set's own findings come first under a `project` heading, then each bundle under a
 * `bundle <name> (<path>)` heading with its findings and its own summary line; a bundle that is not mounted is one
 * line. A bundle whose own config is invalid prints that finding and no summary.
 *
 * @internal
 */
export const printSetText = Effect.fn("Cli.printSetText")(function* (options: {
	readonly set: BundleSet;
	readonly runs: ReadonlyArray<BundleRun>;
	/** Every finding of the run, after any narrowing to targets; each names its bundle (or none). */
	readonly diagnostics: ReadonlyArray<RenderedDiagnostic>;
	readonly named: boolean;
	readonly cwd: string;
	readonly target?: string;
	readonly fix?: boolean;
	/** The `no bundles: ...` line of a set that holds no bundle (see `noBundlesLine`), printed in place of the bundles. */
	readonly noBundles?: string | undefined;
	/** The findings of the files outside the bundles, printed last and not among `diagnostics`. */
	readonly repository?: RepositoryReport | undefined;
	/** The refusals an un-narrowed `--fix` would report, by bundle name. */
	readonly refused?: ReadonlyMap<string, ReadonlyArray<{ readonly file: string; readonly code: string }>>;
}) {
	const { set, runs, diagnostics, cwd } = options;
	// An empty value counts as unset; read once for the whole run.
	const workspace = Option.getOrUndefined(
		(yield* Config.String("GITHUB_WORKSPACE").pipe(Config.option)).pipe(Option.filter((value) => value !== "")),
	);
	const setLevel = diagnostics.filter((d) => d.bundle === undefined);
	const { repository } = options;
	const grouped =
		runs.length > 1 ||
		(!options.named && setLevel.length > 0) ||
		// A file of the bundle and one outside it can have the same name.
		(repository !== undefined && repository.diagnostics.length > 0);

	const printRun = (entry: BundleEntry, run: BundleRun) =>
		Effect.gen(function* () {
			const mine = diagnostics.filter((d) => d.bundle === entry.name);
			if (Option.isNone(run.result)) {
				if (entry.state === "not-mounted") {
					yield* Console.log(notMountedLine(set, entry));
					return;
				}
				if (grouped) yield* Console.log(bundleHeading(set, entry));
				yield* Doc.print(
					humanDoc(mine, {
						root: entry.root,
						annotationDir: annotationDir(cwd, entry.root, workspace),
					}),
				);
				return;
			}
			if (grouped) yield* Console.log(bundleHeading(set, entry));
			const refused = options.refused?.get(entry.name) ?? [];
			yield* printDiagnostics({
				diagnostics: mine,
				cwd,
				bundleRoot: entry.root,
				workspace,
				concepts: run.result.value.bundle.concepts.size,
				refused,
				fix: options.fix === true,
				...(options.target === undefined ? {} : { target: options.target }),
			});
		});

	if (grouped && setLevel.length > 0) {
		yield* Console.log(`project (${displayRoot(cwd, set.projectRoot)})`);
		yield* Doc.print(humanDoc(setLevel));
	}
	for (const run of runs) yield* printRun(run.entry, run);
	if (options.noBundles !== undefined) yield* Console.log(options.noBundles);
	if (repository !== undefined) yield* printRepository({ set, report: repository, cwd, workspace });

	// #493: a hint, once per run, on stderr; not a finding, so it never changes the exit code.
	const legacy = runs.reduce((n, run) => n + (Option.isSome(run.result) ? run.result.value.legacyKeys.length : 0), 0);
	if (legacy > 0) {
		yield* Console.error(
			`hint: ${legacy} concept(s) still use okfit's old frontmatter key names; run okfit sync to rename them`,
		);
	}
});
