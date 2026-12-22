import { Schema } from "effect";
import type { SyncResult } from "../sync/run.js";
import { SkipReason } from "../sync/run.js";
import { ENGINE_VERSION } from "../version.js";
import type { Distribution } from "./distribution.js";
import { DistributionField } from "./distribution.js";
import { JsonBundle, JsonConfigSource, SetDiagnosticsField, copyConfigSources } from "./json.js";

/** @public */
export const SyncModeEnvelope = Schema.Struct({
	selected: Schema.Boolean,
	written: Schema.Array(Schema.String),
	unchanged: Schema.Array(Schema.String),
	migrated: Schema.Array(Schema.String),
	skipped: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			reason: SkipReason,
			/** Only `verified-after-now`: the `generated.at` left in place. */
			generated_at: Schema.optionalKey(Schema.String),
			/** Only `verified-after-now`: the earliest verification a re-stamp would have made current. */
			verified_at: Schema.optionalKey(Schema.String),
		}),
	),
});
/** @public */
export type SyncModeEnvelope = typeof SyncModeEnvelope.Type;

/**
 * One `okfit sync --publication` result: the Publication id, whether its
 * file changed, and the digest of each rendered source, in the order of its `renders`.
 *
 * @public
 */
export const PublicationEnvelope = Schema.Struct({
	id: Schema.String,
	written: Schema.Boolean,
	digests: Schema.Array(
		Schema.Struct({
			path: Schema.String,
			/** The digest stamped, or the one kept for a source that is not mounted; absent when that one was never stamped. */
			body: Schema.optionalKey(Schema.String),
			/** Set when the source's bundle is not mounted here: its entry was left as it is. */
			state: Schema.optionalKey(Schema.Literal("not-mounted")),
		}),
	),
});
/** @public */
export type PublicationEnvelope = typeof PublicationEnvelope.Type;

const ClockBehind = Schema.Struct({ now: Schema.String, latest: Schema.String, concepts: Schema.Array(Schema.String) });

/**
 * One bundle's own `sync` result in a run over a bundle set: the same three mode blocks as the top level, under the
 * bundle's name (a concept id repeats across bundles, so the lists cannot be merged).
 *
 * @public
 */
export const SyncBundleEnvelope = Schema.Struct({
	bundle: Schema.String,
	generated: SyncModeEnvelope,
	index: SyncModeEnvelope,
	log: SyncModeEnvelope,
	clock_behind: Schema.optionalKey(ClockBehind),
});
/** @public */
export type SyncBundleEnvelope = typeof SyncBundleEnvelope.Type;

/**
 * Contract §14 note 5: `schema: 1` is INFERRED, not in the design's own
 * §2 JSON example — every other envelope in this codebase
 * (`JsonEnvelope`, `VerifyEnvelope`, `ContextEnvelope`) opens with it, so
 * this one does too. `exit_code` is the process's own exit code: `0`, or the code
 * the severity of an invalid bundle's finding gives (`1` or `2`, as `validate`
 * gives it) when the run met one; the bundle is never written. A failure produces
 * `JsonErrorEnvelope` (K-22) instead, unchanged.
 *
 * @public
 */
export const SyncEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	/** The findings of the set itself, when it has some (see `SetDiagnosticsField`). */
	diagnostics: SetDiagnosticsField,
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	root: Schema.String,
	dry_run: Schema.Boolean,
	exit_code: Schema.Literals([0, 1, 2]),
	generated: SyncModeEnvelope,
	index: SyncModeEnvelope,
	log: SyncModeEnvelope,
	/** Present only for `okfit sync --publication`; then the three modes are all `selected: false`. */
	publication: Schema.optionalKey(PublicationEnvelope),
	/**
	 * Present only when the run saw a `generated.at` or commit date more than the tolerance later than its clock (#509):
	 * the clock may be behind. `now` and `latest` are timestamps, `concepts` the affected ids.
	 */
	clock_behind: Schema.optionalKey(ClockBehind),
	/** Every bundle of the run. Present only for a run over a bundle set. */
	bundles: Schema.optionalKey(Schema.Array(JsonBundle)),
	/** The config files that were loaded. Present only for a run over a bundle set. */
	config_sources: Schema.optionalKey(Schema.Array(JsonConfigSource)),
	/** Each bundle's own result, in the order of the run. Present only for a run over a bundle set. */
	by_bundle: Schema.optionalKey(Schema.Array(SyncBundleEnvelope)),
});
/** @public */
export type SyncEnvelope = typeof SyncEnvelope.Type;

const NOT_SELECTED: SyncModeEnvelope = { selected: false, written: [], unchanged: [], migrated: [], skipped: [] };

const toClockBehind = (clock: NonNullable<SyncResult["clockBehind"]>) => ({
	now: clock.now,
	latest: clock.latest,
	concepts: [...clock.concepts],
});

const toModeEnvelope = (mode: SyncResult["generated"]): SyncModeEnvelope => ({
	selected: mode.selected,
	written: [...mode.written],
	unchanged: [...mode.unchanged],
	migrated: [...mode.migrated],
	skipped: mode.skipped.map((entry) => ({
		id: entry.id,
		reason: entry.reason,
		...(entry.generatedAt === undefined ? {} : { generated_at: entry.generatedAt }),
		...(entry.verifiedAt === undefined ? {} : { verified_at: entry.verifiedAt }),
	})),
});

/**
 * `root` alone goes through `displayRoot` at the call site
 * (`commands/sync.ts`) — `generated`/`index`/`log`'s own lists are
 * already bundle-relative and need no cwd-relativisation (contract §9.1).
 *
 * @public
 */
export const syncEnvelope = (input: {
	readonly okfitVersion: string;
	readonly root: string;
	readonly dryRun: boolean;
	readonly result?: SyncResult;
	readonly publication?: PublicationEnvelope;
	readonly distribution?: Distribution;
	readonly bundles?: ReadonlyArray<JsonBundle>;
	readonly configSources?: ReadonlyArray<JsonConfigSource>;
	/** Each bundle's own result; `result` stays what the caller reports at the top level. */
	readonly perBundle?: ReadonlyArray<{ readonly bundle: string; readonly result: SyncResult }>;
	/** The code the process exits with: an invalid bundle's finding gives it; `0` when absent. */
	readonly exitCode?: 0 | 1 | 2;
}): SyncEnvelope => ({
	schema: 1,
	okfit_version: input.okfitVersion,
	engine_version: ENGINE_VERSION,
	distribution: input.distribution ?? null,
	root: input.root,
	dry_run: input.dryRun,
	exit_code: input.exitCode ?? 0,
	generated: input.result === undefined ? NOT_SELECTED : toModeEnvelope(input.result.generated),
	index: input.result === undefined ? NOT_SELECTED : toModeEnvelope(input.result.index),
	log: input.result === undefined ? NOT_SELECTED : toModeEnvelope(input.result.log),
	...(input.publication === undefined ? {} : { publication: input.publication }),
	...(input.result?.clockBehind === undefined ? {} : { clock_behind: toClockBehind(input.result.clockBehind) }),
	...(input.bundles === undefined ? {} : { bundles: input.bundles }),
	...(input.configSources === undefined ? {} : { config_sources: copyConfigSources(input.configSources) }),
	...(input.perBundle === undefined
		? {}
		: {
				by_bundle: input.perBundle.map(({ bundle, result }) => ({
					bundle,
					generated: toModeEnvelope(result.generated),
					index: toModeEnvelope(result.index),
					log: toModeEnvelope(result.log),
					...(result.clockBehind === undefined ? {} : { clock_behind: toClockBehind(result.clockBehind) }),
				})),
			}),
});
