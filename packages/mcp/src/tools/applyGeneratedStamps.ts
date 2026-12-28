import type { Git } from "@effected/git";
import { UntrustedText } from "@effected/kit";
import { ToolOutcome, ToolRefusal } from "@effected/mcp-kit";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { ConceptId } from "@okfit/core";
import type { PluginResolver, ProfileResolver } from "@okfit/engine";
import { ConceptQuery, stampConcepts, syncSkipText } from "@okfit/engine";
import type { GitHistory } from "@okfit/profiles";
import type { FileSystem, Path, Semaphore } from "effect";
import { Effect } from "effect";
import { Tool } from "effect/ai";
import type { Digest } from "effect/crypto";
import { McpToolError } from "../errors.js";
import { answeredRoots } from "../internal/answeredRoots.js";
import { isBundleRefusal, readOnlyRefusal } from "../internal/bundleRefusal.js";
import { conceptNotFound } from "../internal/conceptNotFound.js";
import { resolveNow } from "../internal/resolveNow.js";
import { loadContext } from "../internal/servedSet.js";
import { bundleText } from "../internal/untrustedText.js";
import type { ApplyGeneratedStampsParams, ApplyGeneratedStampsSuccess as Success } from "../schema/tools.js";
import { ApplyGeneratedStampsSuccess, ApplyGeneratedStampsParams as Params } from "../schema/tools.js";

const DESCRIPTION =
	"Refreshes the generated stamp of the concepts ids names, in one bundle, as `okfit sync --only generated` does: generated.at from git and the body's digest. Commit the edit first: an uncommitted concept is refused. A read-only bundle allows only dry_run; call it with dry_run: true first. Never writes verified or the config; drifts names the verified concepts it changed: a human re-verifies.";

/**
 * Writes derived values only, so it is not destructive, and a second call finds nothing to stamp. No `ToolReplay`: a
 * replayed first result would be wrong once the files changed.
 *
 * @internal
 */
export const applyGeneratedStampsTool = Tool.make("apply_generated_stamps", {
	description: DESCRIPTION,
	parameters: Params,
	success: ApplyGeneratedStampsSuccess,
	failure: McpToolError,
})
	.annotate(Tool.Title, "Refresh generated stamps")
	.annotate(Tool.Readonly, false)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

/**
 * Stamps the named concepts of the chosen bundle through the engine's own sync (`stampConcepts`), inside `lock` so no two
 * writing calls interleave.
 *
 * @remarks
 * A read-only bundle, an id that names no concept (nothing is written then, whatever the other ids are) and a concept sync
 * declines to stamp are data. A git query that fails and a write that fails are `isError` failures; the last names the
 * files already written, since nothing is rolled back.
 *
 * @internal
 */
export const handleApplyGeneratedStamps = (
	projectRoot: string,
	params: ApplyGeneratedStampsParams,
	lock: Semaphore.Semaphore,
): Effect.Effect<
	Success,
	ToolRefusal,
	| FileSystem.FileSystem
	| Path.Path
	| AppDirs
	| Xdg
	| Git
	| GitHistory
	| ProfileResolver
	| PluginResolver
	| Digest.Digest
> =>
	lock.withPermit(
		Effect.gen(function* () {
			const ctx = yield* loadContext(projectRoot, params.bundle);
			if (isBundleRefusal(ctx)) return ctx;
			const concepts = new Set<ConceptId>();
			for (const id of params.ids) {
				const asked = yield* ConceptQuery.get(ctx.bundle, id).pipe(
					ToolOutcome.catchAsEnvelope({ QueryConceptNotFoundError: (error) => conceptNotFound(id, error, ctx) }),
				);
				if (ToolOutcome.isFailure(asked)) return asked;
				concepts.add(asked.concept.id);
			}
			const dryRun = params.dry_run ?? false;
			const done = yield* stampConcepts({ entry: ctx.entry, concepts, now: yield* resolveNow(undefined), dryRun }).pipe(
				Effect.catchTag("BundleReadOnlyError", (cause) =>
					Effect.succeed(
						readOnlyRefusal(cause, { tool: "apply_generated_stamps", own: ctx.own, projectRoot: ctx.projectRoot }),
					),
				),
				Effect.mapError((cause) =>
					ToolRefusal.refuse(
						cause._tag === "FixWriteError"
							? bundleText(cause.message, ctx.own)
							: `${bundleText(cause.message, ctx.own).replace(/\.$/, "")}; no file was written`,
						{ hint: "Fix the cause, then call apply_generated_stamps again: it stamps only what remains." },
					),
				),
			);
			if ("error" in done) return done;
			return {
				ok: true as const,
				bundle: ctx.name,
				...answeredRoots(ctx, ctx.bundleRoot),
				applied: done.stamped.map(({ id, path, generatedAt }) => ({
					id: UntrustedText.verbatim(id),
					path: UntrustedText.verbatim(path),
					generated_at: generatedAt,
				})),
				unchanged: done.unchanged.map(UntrustedText.verbatim),
				refused: done.skipped.map((skip) => ({
					id: UntrustedText.verbatim(skip.id),
					code: skip.reason,
					reason: syncSkipText(skip, "call apply_generated_stamps again"),
				})),
				drifts: done.drifts.map(UntrustedText.verbatim),
				dry_run: dryRun,
			};
		}),
	);
