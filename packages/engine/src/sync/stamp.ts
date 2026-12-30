import type { ConceptId } from "@okfit/core";
import { Bundle, Timestamp } from "@okfit/core";
import type { DateTime } from "effect";
import { Effect, Path, Schema } from "effect";
import { guardFiles, guardWrite } from "../config/access.js";
import type { BundleEntry } from "../config/set.js";
import { BundleReadOnlyError, FixWriteError } from "../errors.js";
import { Trust } from "../provenance/Trust.js";
import type { SyncSkip } from "./run.js";
import { applySyncPlan, planSync } from "./run.js";

/**
 * Which concepts of one bundle to stamp and whether to write.
 *
 * @public
 */
export interface StampConceptsOptions {
	/** The bundle; its config names the agent that a `generated` block sync creates is attributed to. */
	readonly entry: BundleEntry;
	readonly concepts: ReadonlySet<ConceptId>;
	/** The run's clock, as `SyncOptions.now`: a stamp is never later than it. */
	readonly now: DateTime.Utc;
	/** Plan and write nothing: the one form a read-only bundle allows. */
	readonly dryRun: boolean;
}

/**
 * One concept {@link stampConcepts} wrote, or with `dryRun` would write.
 *
 * @public
 */
export interface StampedConcept {
	readonly id: string;
	/** Bundle-relative. */
	readonly path: string;
	/** The `generated.at` the file now has; `null` when only an old okfit key was renamed in a concept that has none. */
	readonly generatedAt: string | null;
}

/**
 * What {@link stampConcepts} did, or with `dryRun` would do.
 *
 * @public
 */
export interface StampedConcepts {
	readonly stamped: ReadonlyArray<StampedConcept>;
	/** The ids whose stamp is of the text they have. */
	readonly unchanged: ReadonlyArray<string>;
	/** The concepts sync declined to stamp, and why. One whose old okfit keys were renamed all the same is in `stamped` too. */
	readonly skipped: ReadonlyArray<SyncSkip>;
	/** The ids in `stamped` that a human verified and whose verification does not hold for them, sorted. */
	readonly drifts: ReadonlyArray<string>;
}

/**
 * `okfit sync --only generated` for the named concepts alone: the same plan and the same write, so a concept gets the
 * stamp a sync of the whole bundle would give it. One whose edit is not committed is skipped, as sync skips it.
 *
 * @remarks
 * Each file is written on its own: one that changed since the plan, or that a link now stands at, is skipped and the
 * others are written. A write that fails for another reason fails with {@link FixWriteError}, which names the files
 * already written: nothing is rolled back. A read-only bundle is refused before anything is planned, except with `dryRun`.
 *
 * @public
 */
export const stampConcepts = Effect.fn("Sync.stampConcepts")(function* (options: StampConceptsOptions) {
	const { entry, concepts, now, dryRun } = options;
	yield* guardWrite(entry, dryRun);
	const path = yield* Path.Path;
	const plan = yield* planSync({
		bundleRoot: entry.root,
		config: entry.config,
		modes: new Set(["generated"]),
		dryRun,
		now,
		entry,
		concepts,
	});
	yield* guardFiles(
		entry,
		plan.pending.map(({ target }) => target),
		dryRun,
	);
	// What the plan skipped is taken here, so that what the apply of one file skips is what refused that file.
	const unskipped = { ...plan.result, generated: { ...plan.result.generated, skipped: [] } };
	const stamped: Array<StampedConcept> = [];
	const skipped: Array<SyncSkip> = [...plan.result.generated.skipped];
	const drifts: Array<string> = [];
	for (const write of plan.pending) {
		const file = path.relative(entry.root, write.target).split(path.sep).join("/");
		const id = file.slice(0, -".md".length);
		if (!dryRun) {
			const refused = yield* applySyncPlan({ ...plan, result: unskipped, pending: [write] }).pipe(
				Effect.map(({ generated }) => generated.skipped),
				Effect.catchTag("SyncPlanStaleError", () => Effect.succeed([{ id, reason: "changed-during-read" as const }])),
				Effect.mapError((cause) =>
					// A refusal says that nothing was written, so one that comes after a write is a failure instead.
					cause instanceof BundleReadOnlyError && stamped.length === 0
						? cause
						: new FixWriteError({
								written: stamped.map((one) => one.path),
								file,
								reason: cause.message,
							}),
				),
			);
			if (refused.length > 0) {
				skipped.push(...refused);
				continue;
			}
		}
		const concept = Bundle.parseFile(file, write.contents).concept;
		const at = concept?.frontmatter.generated?.at;
		stamped.push({ id, path: file, generatedAt: at === undefined ? null : Schema.encodeSync(Timestamp)(at) });
		if (concept !== undefined && (yield* Trust.signal(concept, entry.config, now)).integrity === "drifted")
			drifts.push(id);
	}
	const { unchanged } = plan.result.generated;
	// A concept that went between the caller's read of the bundle and the plan's is in no list.
	const seen = new Set([...unchanged, ...skipped.map(({ id }) => id), ...stamped.map(({ id }) => id)]);
	for (const id of concepts) if (!seen.has(id)) skipped.push({ id, reason: "changed-during-read" });
	return { stamped, unchanged, skipped, drifts: drifts.sort() } satisfies StampedConcepts;
});
