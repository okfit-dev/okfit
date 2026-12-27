import { Doc } from "@effected/cli-kit";
import type { BundleEntry, BundleRun, BundleSet, JsonBundle, RenderedDiagnostic } from "@okfit/engine";
import { Config, Console, Effect, Option } from "effect";
import { annotationDir, displayRoot, humanDoc } from "../render/human.js";
import { oneLine } from "../render/text.js";
import { bundleHeading, notMountedLine, relativeBundlePath } from "./bundle-set.js";
import { printDiagnostics } from "./print-diagnostics.js";
import type { RepositoryReport } from "./repository.js";
import { printRepository } from "./repository.js";

const counted = (count: number, word: string): ReadonlyArray<string> =>
	count === 0 ? [] : [`${count} ${word}${count === 1 ? "" : "s"}`];

/** The one line of a mounted code repository's bundle whose findings are not counted: how many there are, and what lists them. */
const uncountedLine = (
	set: BundleSet,
	entry: BundleEntry,
	{
		uncounted,
		reason,
	}: { readonly uncounted: NonNullable<JsonBundle["uncounted"]>; readonly reason?: string | undefined },
	command: string,
): string => {
	if (reason !== undefined) return `${bundleHeading(set, entry)}: read-only, not checked: ${oneLine(reason)}`;
	const { errors, warnings, info, migration_findings: migration = 0 } = uncounted;
	const parts = [
		...counted(errors, "error"),
		...counted(warnings, "warning"),
		...(errors + warnings === 0 && info > 0 ? [`${info} info`] : []),
		...counted(migration, "migration finding"),
	];
	const found = parts.length > 0 ? parts.join(", ") : "no findings";
	const lists = parts.length === 0 ? "" : ` (okfit ${command} --bundle ${oneLine(entry.name)} lists them)`;
	return `${bundleHeading(set, entry)}: read-only, ${found}${lists}`;
};

/**
 * The human half of `validate` and `lint` over a bundle set.
 *
 * @remarks
 * One bundle in the run (and no finding of the set itself) prints exactly what a single-bundle project always
 * printed. Otherwise the set's own findings come first under a `project` heading, then each bundle under a
 * `bundle <name> (<path>)` heading with its findings and its own summary line; a bundle that is not mounted is one
 * line, and so is a mounted code repository's own unless the run was asked about it. A bundle whose own config is invalid prints that finding and no summary.
 *
 * @internal
 */
export const printSetText = Effect.fn("Cli.printSetText")(function* (options: {
	readonly set: BundleSet;
	readonly runs: ReadonlyArray<BundleRun>;
	/** Every finding of the run, after any narrowing to targets; each names its bundle (or none). */
	readonly diagnostics: ReadonlyArray<RenderedDiagnostic>;
	/** The `bundles` of the same run (`collectSet`): which of them have findings that are not counted. */
	readonly bundles: ReadonlyArray<JsonBundle>;
	/** The command the user ran, to name in a line that says how to see more. */
	readonly command: "validate" | "lint";
	readonly named: boolean;
	readonly cwd: string;
	readonly target?: string;
	readonly fix?: boolean;
	/** The `no bundles: ...` line of a set that holds no bundle (see `noBundlesLine`), printed in place of the bundles. */
	readonly noBundles?: string | undefined;
	/** The findings of the files outside the bundles, printed last and not among `diagnostics`. */
	readonly outside?: RepositoryReport | undefined;
	/** The refusals an un-narrowed `--fix` would report, by bundle name. */
	readonly refused?: ReadonlyMap<string, ReadonlyArray<{ readonly file: string; readonly code: string }>>;
}) {
	const { set, runs, diagnostics, cwd } = options;
	// An empty value counts as unset; read once for the whole run.
	const workspace = Option.getOrUndefined(
		(yield* Config.String("GITHUB_WORKSPACE").pipe(Config.option)).pipe(Option.filter((value) => value !== "")),
	);
	const setLevel = diagnostics.filter((d) => d.bundle === undefined);
	const { outside } = options;
	const grouped =
		runs.length > 1 ||
		(!options.named && setLevel.length > 0) ||
		// A file of the bundle and one outside it can have the same name.
		(outside !== undefined && outside.diagnostics.length > 0);

	const uncounted = new Map(
		options.bundles.flatMap(({ name, uncounted, reason }) =>
			uncounted === undefined ? [] : [[name, { uncounted, reason }] as const],
		),
	);
	const command = options.target === undefined ? options.command : `${options.command} --target ${options.target}`;

	const printRun = (entry: BundleEntry, run: BundleRun) =>
		Effect.gen(function* () {
			const mine = diagnostics.filter((d) => d.bundle === entry.name);
			const left = uncounted.get(entry.name);
			if (left !== undefined) {
				yield* Console.log(uncountedLine(set, entry, left, command));
				return;
			}
			if (Option.isNone(run.result)) {
				if (entry.state === "not-mounted") {
					yield* Console.log(notMountedLine(set, entry));
					return;
				}
				if (entry.state === "present" && mine.length === 0) {
					yield* Console.log(`${bundleHeading(set, entry)}: not checked`);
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
				...(grouped ? { shownRoot: oneLine(relativeBundlePath(set, entry)) } : {}),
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
	if (outside !== undefined) yield* printRepository({ set, report: outside, cwd, workspace });

	// #493: a hint, once per run, on stderr; not a finding, so it never changes the exit code.
	const mine = runs.filter((run) => !uncounted.has(run.entry.name));
	const legacy = mine.reduce((n, run) => n + (Option.isSome(run.result) ? run.result.value.legacyKeys.length : 0), 0);
	if (legacy > 0) {
		yield* Console.error(
			`hint: ${legacy} concept(s) still use okfit's old frontmatter key names; run okfit sync to rename them`,
		);
	}
});
