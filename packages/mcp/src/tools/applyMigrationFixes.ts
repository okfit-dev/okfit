import type { Git } from "@effected/git";
import { UntrustedText } from "@effected/kit";
import { ToolRefusal } from "@effected/mcp-kit";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { PluginResolver, ProfileResolver } from "@okfit/engine";
import { TargetResolutionError, Targets, applyMigrationFixes, migrationRefusalText } from "@okfit/engine";

import type { FileSystem, Path, Semaphore } from "effect";
import { Effect } from "effect";

import { Tool } from "effect/ai";

import type { Digest } from "effect/crypto";
import { McpToolError } from "../errors.js";

import { answeredRoots } from "../internal/answeredRoots.js";
import { isBundleRefusal } from "../internal/bundleRefusal.js";

import { resolveNow } from "../internal/resolveNow.js";

import { loadContext } from "../internal/servedSet.js";

import { bundleText } from "../internal/untrustedText.js";
import type { ApplyMigrationFixesParams, ApplyMigrationFixesSuccess as Success } from "../schema/tools.js";
import { ApplyMigrationFixesSuccess, ApplyMigrationFixesParams as Params } from "../schema/tools.js";

const DESCRIPTION =
	"Writes the two safe fixes `okfit validate --target 0.3 --fix` makes to one bundle (bundle, default the project's own; read-only ones allow only dry_run): root-only references and okf_version. Call validate_bundle with target first, then this with dry_run: true. Refusals and drifts come back as data. Writes stay in the bundle root; a link swapped in at the last instant can redirect one.";

/**
 * The one tool that writes. Annotated `Destructive` false explicitly (it defaults to true unless `Readonly`):
 * both fixes only add text and change no meaning under the target. `Idempotent`: a second call plans no edits.
 * No `ToolReplay`: a replayed first result would be wrong once the bundle changed.
 *
 * @internal
 */
export const applyMigrationFixesTool = Tool.make("apply_migration_fixes", {
	description: DESCRIPTION,
	parameters: Params,
	success: ApplyMigrationFixesSuccess,
	failure: McpToolError,
})
	.annotate(Tool.Title, "Apply the OKF migration fixes")
	.annotate(Tool.Readonly, false)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

/**
 * Plans the fixes over disk for the chosen bundle and, unless `dry_run`, writes them through the engine's `applyMigrationFixes`, inside
 * `lock` so two calls never interleave. A refusal (the version hold, a lost computation, a file that links out, a
 * file changed since the plan, a file changed during the load) is data in `refused`, never an `isError`. A bad
 * `files` entry, a failure while planning, and a failure while writing are `isError` failures: a write failure
 * names the files already written (nothing is rolled back), a planning failure says nothing was written.
 *
 * @internal
 */
export const handleApplyMigrationFixes = (
	projectRoot: string,
	params: ApplyMigrationFixesParams,
	lock: Semaphore.Semaphore,
): Effect.Effect<
	Success,
	ToolRefusal,
	FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | ProfileResolver | PluginResolver | Digest.Digest
> =>
	lock.withPermit(
		Effect.gen(function* () {
			// A selection the set cannot answer is data, as for the read tools; a read-only bundle is refused below.
			const ctx = yield* loadContext(projectRoot, params.bundle);
			if (isBundleRefusal(ctx)) return ctx;
			const now = yield* resolveNow(undefined);
			const dryRun = params.dry_run ?? false;
			const files =
				params.files === undefined
					? undefined
					: (yield* Targets.resolve(params.files, ctx.bundle, projectRoot, { files: true }).pipe(
							Effect.mapError((cause) =>
								cause instanceof TargetResolutionError
									? ToolRefusal.refuse(bundleText(cause.message, ctx.own), {
											hint: "Give concept ids or project-relative paths of files in the bundle.",
											suggestedTool: "list_concepts",
										})
									: ToolRefusal.refuse(bundleText(String(cause), ctx.own), {
											hint: "The targets could not be resolved.",
										}),
							),
						)).map((target) => target.path);
			const plan = yield* applyMigrationFixes({
				bundle: ctx.bundle,
				config: ctx.config,
				target: params.target,
				now,
				dryRun,
				// The engine's own write guard: a bundle with `access = "read"` is refused (a dry run is not), as for the CLI.
				entry: ctx.entry,
				...(files === undefined ? {} : { files }),
				...(params.only === undefined ? {} : { only: params.only }),
			}).pipe(
				Effect.mapError((cause) =>
					cause._tag === "BundleReadOnlyError"
						? ToolRefusal.refuse(`${bundleText(cause.message, ctx.own).replace(/\.$/, "")}; no file was written`, {
								hint:
									cause.ceiling === undefined
										? "Run apply_migration_fixes with dry_run: true to see the plan, or change the checkout's access."
										: cause.ceiling === "unread"
											? "Run apply_migration_fixes with dry_run: true to see the plan. Whether this project may write the bundle is not known until its own config can be read, so ask the user to have it repaired."
											: "Run apply_migration_fixes with dry_run: true to see the plan. The bundle's own config makes it read-only, so the fixes belong in the repository that holds it.",
							})
						: ToolRefusal.refuse(
								// `ToolFailure` ends the reason with a period where the hint follows it.
								// The messages name the bundle's files.
								cause._tag === "MigrationWriteError"
									? bundleText(cause.message, ctx.own)
									: `${bundleText(cause.message, ctx.own)}; no file was written`,
								{
									hint: "Fix the cause, then call apply_migration_fixes again: it plans only what remains.",
									suggestedTool: "validate_bundle",
								},
							),
				),
			);
			return {
				ok: true as const,
				bundle: ctx.name,
				...answeredRoots(ctx, ctx.bundleRoot),
				root: UntrustedText.verbatim(ctx.bundleRoot),
				target: params.target,
				applied: plan.edits.map((edit) => ({ path: UntrustedText.verbatim(edit.path), fixes: edit.fixes })),
				refused: plan.refused.map((refusal) => ({
					code: refusal.code,
					file: UntrustedText.verbatim(refusal.file),
					// A reason can name the file (a link, a change during the read).
					reason: bundleText(migrationRefusalText(refusal), ctx.own),
				})),
				drifts: plan.drifts.map(UntrustedText.verbatim),
				dry_run: dryRun,
			};
		}),
	);
