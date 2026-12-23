import { Doc } from "@effected/cli-kit";
import { GlobPattern } from "@effected/glob";
import type { BundleSet, RenderedDiagnostic, RepositoryFiles, RepositoryRun } from "@okfit/engine";
import { lintsRepositoryFiles, repositoryFiles } from "@okfit/engine";
import { Console, Effect, FileSystem, Path, Result } from "effect";
import { annotationDir, displayRoot, humanDoc } from "../render/human.js";
import { oneLine } from "../render/text.js";
import type { ProjectSet } from "./bundle-set.js";
import { usageError } from "./validate-usage.js";

/** What a `lint` run asks of the Markdown files outside every bundle, and what is left to ask of the bundles. */
export interface RepositoryAsk {
	/** The files to lint; absent when the run is about bundles alone. */
	readonly listed?: RepositoryFiles;
	/** The positional targets that are the bundles' to resolve. */
	readonly targets: ReadonlyArray<string>;
	/** Every target is a file outside the bundles, so no bundle is asked about. */
	readonly only: boolean;
}

/**
 * Sorts the positional targets of `lint` into files the project lints outside its bundles (`[markdown] files`) and the rest.
 *
 * @remarks
 * A target is such a file when it is a path to one (absolute, or relative to `cwd`) or a glob, relative to `cwd`, that
 * matches one or more. A path wins over an id a bundle has of the same spelling. With no `files` in the config, or with
 * `--bundle`, nothing is listed and every target is the bundles'. A target that is neither, in a project that holds no
 * bundle to resolve it, is a usage error.
 *
 * @internal
 */
export const askRepository = (project: ProjectSet, targets: ReadonlyArray<string>, cwd: string) =>
	Effect.gen(function* () {
		const asOnly: RepositoryAsk = { targets, only: false };
		if (project.named || !lintsRepositoryFiles(project.set)) return asOnly;
		const listed = yield* repositoryFiles(project.set);
		if (targets.length === 0) return { ...asOnly, listed } satisfies RepositoryAsk;
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const real = (at: string) => fs.realPath(at).pipe(Effect.orElseSucceed(() => at));
		const root = yield* real(project.set.projectRoot);
		const from = yield* real(cwd);
		const slashed = (relative: string) => relative.split(path.sep).join("/");
		const files = new Set(listed.files);
		const named = new Set<string>();
		const rest: Array<string> = [];
		for (const target of targets) {
			const file = slashed(path.relative(root, yield* real(path.resolve(cwd, target))));
			const glob = GlobPattern.compileResult(target);
			const found = files.has(file)
				? [file]
				: Result.isFailure(glob)
					? []
					: listed.files.filter((one) => glob.success.matches(slashed(path.relative(from, path.join(root, one)))));
			if (found.length === 0) rest.push(target);
			for (const one of found) named.add(one);
		}
		const [unknown] = rest;
		if (unknown !== undefined && !project.selected.some(({ state }) => state === "present")) {
			return yield* usageError(`${unknown}: no file of [markdown] files, and no bundle to look for it in`);
		}
		return named.size === 0
			? ({ targets, only: false } satisfies RepositoryAsk)
			: ({
					listed: { files: listed.files.filter((file) => named.has(file)), unread: [] },
					targets: rest,
					only: rest.length === 0,
				} satisfies RepositoryAsk);
	});

/** What a run found in the files outside the bundles, as a report shows it. */
export interface RepositoryReport {
	readonly run: RepositoryRun;
	readonly diagnostics: ReadonlyArray<RenderedDiagnostic>;
}

/**
 * The text of the files outside the bundles: the findings under their own heading, then on stderr one summary line and one
 * for each file that was not linted.
 *
 * @internal
 */
export const printRepository = Effect.fn("Cli.printRepository")(function* (options: {
	readonly set: BundleSet;
	readonly report: RepositoryReport;
	readonly cwd: string;
	readonly workspace: string | undefined;
}) {
	const { cwd, report } = options;
	const root = options.set.projectRoot;
	const shown = displayRoot(cwd, root);
	if (report.diagnostics.length > 0) {
		yield* Console.log(`files outside the bundles (${shown})`);
		yield* Doc.print(
			humanDoc(report.diagnostics, { root, annotationDir: annotationDir(cwd, root, options.workspace) }),
		);
	}
	const count = (severity: RenderedDiagnostic["severity"]) =>
		report.diagnostics.filter((diagnostic) => diagnostic.severity === severity).length;
	yield* Console.error(
		`${count("error")} errors, ${count("warning")} warnings, ${count("info")} info in ${report.run.files.length} files outside the bundles (${shown})`,
	);
	for (const { file, reason } of report.run.unread) yield* Console.error(oneLine(`not linted: ${file}: ${reason}`));
});
