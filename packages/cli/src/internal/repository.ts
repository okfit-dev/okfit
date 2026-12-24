import { Doc } from "@effected/cli-kit";
import { GlobPattern } from "@effected/glob";
import type { BundleSet, RenderedDiagnostic, RepositoryFiles, RepositoryRun } from "@okfit/engine";
import { TargetResolutionError, lintsRepositoryFiles, repositoryFiles } from "@okfit/engine";
import { Console, Effect, FileSystem, Option, Path, Result } from "effect";
import { annotationDir, displayRoot, humanDoc } from "../render/human.js";
import { oneLine } from "../render/text.js";
import type { ProjectSet } from "./bundle-set.js";
import { usageError } from "./validate-usage.js";

/** A path as a disk that finds it in any case and any Unicode form compares it. */
const folded = (file: string): string => file.normalize("NFC").toLowerCase();

/** What a `lint` run asks of the Markdown files outside every bundle, and what is left to ask of the bundles. */
export interface RepositoryAsk {
	/** The files to lint; absent when the run is about bundles alone. */
	readonly listed?: RepositoryFiles;
	/** The positional targets that are the bundles' to resolve. */
	readonly targets: ReadonlyArray<string>;
	/** Every target is a file outside the bundles, so no bundle is asked about. */
	readonly only: boolean;
	/** The project lints files outside its bundles and the run may take them in, so a target may name one. */
	readonly scoped: boolean;
}

/**
 * Sorts the positional targets of `lint` into files the project lints outside its bundles (`[markdown] files`) and the rest.
 *
 * @remarks
 * A target is such a file when it is a path to one (absolute, or relative to `cwd`, in any spelling the disk finds it by)
 * or a glob, relative to `cwd`, that matches one or more. A path wins over an id a bundle has of the same spelling. With no `files` in the config, or with
 * `--bundle`, nothing is listed and every target is the bundles'. A target that is neither, in a project that holds no
 * bundle to resolve it, is a usage error.
 *
 * @internal
 */
export const askRepository = (project: ProjectSet, targets: ReadonlyArray<string>, cwd: string) =>
	Effect.gen(function* () {
		if (project.named || !lintsRepositoryFiles(project.set))
			return { targets, only: false, scoped: false } satisfies RepositoryAsk;
		const asOnly: RepositoryAsk = { targets, only: false, scoped: true };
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
		const identity = (at: string) =>
			fs.stat(at).pipe(
				Effect.map(({ dev, ino }) => Option.map(ino, (inode) => `${dev}:${inode}`)),
				Effect.orElseSucceed(() => Option.none<string>()),
			);
		/** The listed file a path is another spelling of: the disk may find a name in any case and any Unicode form. */
		const respelled = (file: string) =>
			Effect.gen(function* () {
				const alike = listed.files.filter((one) => folded(one) === folded(file));
				if (alike.length === 0) return [];
				const wanted = Option.getOrUndefined(yield* identity(path.join(root, file)));
				return wanted === undefined
					? []
					: yield* Effect.filter(alike, (one) =>
							Effect.map(
								identity(path.join(root, one)),
								Option.exists((held) => held === wanted),
							),
						);
			});
		for (const target of targets) {
			const file = slashed(path.relative(root, yield* real(path.resolve(cwd, target))));
			const glob = GlobPattern.compileResult(target.replace(/^(?:\.\/+)+/, "").normalize("NFC"), {
				magicalBraces: true,
			});
			const spelled = files.has(file) ? [file] : yield* respelled(file);
			const found =
				// A target with no wildcard is a path, and the disk alone says which file a path names.
				spelled.length > 0 || Result.isFailure(glob) || !glob.success.hasMagic
					? spelled
					: listed.files.filter((one) =>
							glob.success.matches(slashed(path.relative(from, path.join(root, one))).normalize("NFC")),
						);
			if (found.length === 0) rest.push(target);
			for (const one of found) named.add(one);
		}
		const [unknown] = rest;
		if (unknown !== undefined && !project.selected.some(({ state }) => state === "present")) {
			return yield* usageError(`${unknown}: no file of [markdown] files, and no bundle to look for it in`);
		}
		return named.size === 0
			? asOnly
			: ({
					listed: { ...listed, files: listed.files.filter((file) => named.has(file)) },
					targets: rest,
					only: rest.length === 0,
					scoped: true,
				} satisfies RepositoryAsk);
	});

/**
 * Words the refusal of targets that are files of no bundle for a project that lints files outside its bundles: each is
 * there, and the config does not take it in.
 *
 * @internal
 */
export const namingScope =
	(ask: RepositoryAsk) =>
	<A, E, R>(self: Effect.Effect<A, E | TargetResolutionError, R>) =>
		Effect.catchIf(
			self,
			(error): error is TargetResolutionError =>
				error instanceof TargetResolutionError &&
				ask.scoped &&
				error.failures.every(({ reason }) => reason === "outside-bundle"),
			(error) =>
				usageError(
					`${error.failures.map(({ arg }) => arg).join(", ")}: in no bundle, and not among the files that [markdown] files, exclude and git leave in`,
				),
		);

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
