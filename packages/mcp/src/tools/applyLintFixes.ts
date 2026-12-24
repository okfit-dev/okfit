import type { Git } from "@effected/git";
import { UntrustedText } from "@effected/kit";
import { ToolFailure, ToolOutcome, ToolRefusal } from "@effected/mcp-kit";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { BundleEntry, BundleReadOnlyError, BundleSet, Engine, ProfileResolver } from "@okfit/engine";
import {
	Targets,
	applyFixes,
	assertWritable,
	fixRepository,
	lintsRepositoryFiles,
	makeEngine,
	repositoryFiles,
	runEntries,
	unknownFixCodes,
} from "@okfit/engine";
import type { GitHistory } from "@okfit/profiles";
import type { DateTime, FileSystem, Path, Semaphore } from "effect";
import { Effect, Option } from "effect";
import { Tool } from "effect/ai";
import type { Digest } from "effect/crypto";
import { McpToolError } from "../errors.js";
import { answeredRoots } from "../internal/answeredRoots.js";
import { conflictingInputs, isBundleRefusal } from "../internal/bundleRefusal.js";
import { resolveNow } from "../internal/resolveNow.js";
import { isOwnName, ownNameOf, resolveServedFolder, selectEntry } from "../internal/servedSet.js";
import { bundleText, unattributedLine } from "../internal/untrustedText.js";
import type { ApplyLintFixesParams, ApplyLintFixesSuccess as Success } from "../schema/tools.js";
import { ApplyLintFixesSuccess, ApplyLintFixesParams as Params } from "../schema/tools.js";
import { runRefusal } from "./validateBundle.js";

const DESCRIPTION =
	"Writes the safe lint fixes `okfit lint --fix` makes, in one bundle (default the project's own; read-only ones allow only dry_run) or, with outside: true, in the [markdown] files outside every bundle. Call it with dry_run: true first. Never writes verified or the config; drifts names the verified concepts it changed: a human re-verifies. A link swapped in at the last instant can redirect a write.";

/**
 * Writes safe fixes only: how a file is written, never what it says, so it is not destructive, and a second call plans no
 * edits. No `ToolReplay`: a replayed first result would be wrong once the files changed.
 *
 * @internal
 */
export const applyLintFixesTool = Tool.make("apply_lint_fixes", {
	description: DESCRIPTION,
	parameters: Params,
	success: ApplyLintFixesSuccess,
	failure: McpToolError,
})
	.annotate(Tool.Title, "Apply the safe lint fixes")
	.annotate(Tool.Readonly, false)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

/** A list of names a call gave, quoted back. */
const echoed = (names: ReadonlyArray<string>): string => ToolFailure.truncate(names.join(", "));

/** The refusal of a read-only bundle: data, since the caller can still ask for the plan. */
const readOnly = (set: BundleSet, cause: BundleReadOnlyError) =>
	ToolOutcome.failure("BundleReadOnly", {
		message: `${bundleText(cause.message, isOwnName(set, cause.bundle)).replace(/\.$/, "")}; no file was written`,
		remediation: {
			hint: "Call apply_lint_fixes with dry_run: true to see the plan. The fixes belong in the repository that holds the bundle; only the user changes its access.",
		},
		bundle: cause.bundle,
		project_root: UntrustedText.verbatim(set.projectRoot),
	});

const failedWrite = (message: string) =>
	ToolRefusal.refuse(message, {
		hint: "Fix the cause, then call apply_lint_fixes again: it plans only what remains.",
	});

/** The fixes of one bundle, over the engine that resolved the folder. */
const inBundle = (options: {
	readonly engine: Engine;
	readonly projectRoot: string;
	readonly set: BundleSet;
	readonly entry: BundleEntry;
	readonly params: ApplyLintFixesParams;
	readonly now: DateTime.Utc;
	readonly dryRun: boolean;
}) =>
	Effect.gen(function* () {
		const { engine, projectRoot, set, entry, params, now, dryRun } = options;
		const own = isOwnName(set, entry.name);
		if (!dryRun) yield* assertWritable(entry);
		const { runs } = yield* runEntries(engine, projectRoot, [entry], { now, tier: "full" }).pipe(
			Effect.mapError(runRefusal(set)),
		);
		const result = Option.getOrUndefined(runs[0]?.result ?? Option.none());
		if (result === undefined) {
			return yield* ToolRefusal.refuse(`bundle "${entry.name}" could not be loaded; no file was written`, {
				hint: "validate_bundle says why.",
				suggestedTool: "validate_bundle",
			});
		}
		const files =
			params.files === undefined
				? undefined
				: yield* Targets.resolve(params.files, result.bundle, projectRoot, { files: true }).pipe(
						Effect.mapError((cause) =>
							ToolRefusal.refuse(bundleText(cause.message, own), {
								hint: "Give concept ids or project-relative paths of files in the bundle; for a file outside every bundle, pass outside: true.",
								suggestedTool: "list_concepts",
							}),
						),
					);
		return yield* applyFixes({
			engine,
			entry,
			now,
			tier: "full",
			dryRun,
			...(files === undefined ? {} : { files: new Set(files.map(({ path }) => path)) }),
			...(params.codes === undefined ? {} : { codes: params.codes }),
		}).pipe(
			Effect.catchTag("FixWriteError", (cause) => failedWrite(bundleText(cause.message, own))),
			Effect.catchIf(
				(cause) => cause._tag !== "BundleReadOnlyError" && cause._tag !== "ToolRefusal",
				(cause) => failedWrite(`${bundleText(cause.message, own)}; no file was written`),
			),
		);
	}).pipe(Effect.catchTag("BundleReadOnlyError", (cause) => Effect.succeed(readOnly(options.set, cause))));

/** The fixes of the files outside every bundle. */
const outsideBundles = (set: BundleSet, params: ApplyLintFixesParams, dryRun: boolean) =>
	Effect.gen(function* () {
		if (!lintsRepositoryFiles(set)) {
			return yield* ToolRefusal.refuse(
				"This project lints no file outside its bundles: its config does not set [markdown] files",
				{ hint: "Leave outside out to fix a bundle. Only the user widens [markdown] files." },
			);
		}
		const listed = yield* repositoryFiles(set).pipe(
			Effect.mapError((cause) =>
				ToolRefusal.refuse(unattributedLine(cause.message), {
					hint: "Fix the cause, then call the tool again. No file was written.",
				}),
			),
		);
		const asked = params.files?.map((file) => file.replace(/^(?:\.\/+)+/, ""));
		const unknown = (asked ?? []).filter((file) => !listed.files.includes(file));
		if (unknown.length > 0) {
			return yield* ToolRefusal.refuse(
				`Not among the files of [markdown] files: ${echoed(unknown)}. No file was written`,
				{ hint: "Give paths relative to the project root of files [markdown] files selects and git does not ignore." },
			);
		}
		const done = yield* fixRepository({
			set,
			listed: asked === undefined ? listed : { ...listed, files: listed.files.filter((file) => asked.includes(file)) },
			dryRun,
			...(params.codes === undefined ? {} : { codes: params.codes }),
		}).pipe(Effect.mapError((cause) => failedWrite(unattributedLine(cause.message))));
		return { ...done, drifts: [] };
	});

/**
 * Applies the safe lint fixes of the chosen bundle, or with `outside` of the files `[markdown] files` names, through the
 * engine's one planner and writer (`applyFixes`, `fixRepository`), inside `lock` so no two writing calls interleave.
 *
 * @remarks
 * A read-only bundle, a link and a file that changed since the plan are data. A `files` or `codes` entry that names nothing
 * and a write that fails are `isError` failures; the last names the files already written, since nothing is rolled back.
 *
 * @internal
 */
export const handleApplyLintFixes = (
	projectRoot: string,
	params: ApplyLintFixesParams,
	lock: Semaphore.Semaphore,
): Effect.Effect<
	Success,
	ToolRefusal,
	FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | GitHistory | ProfileResolver | Digest.Digest
> =>
	lock.withPermit(
		Effect.gen(function* () {
			const outside = params.outside === true;
			if (outside && params.bundle !== undefined) return conflictingInputs(["outside", "bundle"]);
			const dryRun = params.dry_run ?? false;
			const engine = yield* makeEngine({});
			const now = yield* resolveNow(undefined);
			const { set } = yield* resolveServedFolder(engine, projectRoot, { now, tier: "full" });
			const chosen = outside ? undefined : yield* selectEntry(set, params.bundle);
			if (chosen !== undefined && isBundleRefusal(chosen)) return chosen;
			const entry: BundleEntry | undefined = chosen;
			const own = entry === undefined || ownNameOf(set) === entry.name;
			const judging = entry === undefined ? Option.toArray(set.own) : [entry];
			const unknown = unknownFixCodes(params.codes ?? [], judging, own ? set.ruleModules : undefined);
			if (unknown.length > 0) {
				return yield* ToolRefusal.refuse(`No lint code or namespace is named ${echoed(unknown)}. No file was written`, {
					hint: 'A code is written as validate_bundle or lint_text prints it, a namespace as "markdown".',
				});
			}
			const done = yield* entry === undefined
				? outsideBundles(set, params, dryRun)
				: inBundle({ engine, projectRoot, set, entry, params, now, dryRun });
			if ("error" in done) return done;
			return {
				ok: true as const,
				bundle: entry?.name ?? null,
				...answeredRoots(set, entry?.root ?? null),
				applied: done.edits.map(({ path, codes }) => ({ path: UntrustedText.verbatim(path), codes })),
				refused: done.refused.map(({ file, codes, reason }) => ({
					file: UntrustedText.verbatim(file),
					codes,
					reason: bundleText(reason, own),
				})),
				drifts: done.drifts.map(UntrustedText.verbatim),
				settled: done.settled,
				dry_run: dryRun,
			};
		}).pipe(Effect.scoped),
	);
