import { CliExit, Doc } from "@effected/cli-kit";
import type { Distribution } from "@effected/kit";
import type {
	BundleEntry,
	BundleSet,
	VerifyBundlePlan,
	VerifyEnvelopeRefusalReason,
	VerifySetPlan,
} from "@okfit/engine";
import {
	VerifyBatchEnvelope,
	VerifySelectionError,
	assertWritable,
	failureExitCode,
	loadPickerCandidates,
	loadStaleCandidates,
	planVerifySet,
	refusedBatchEnvelope,
	repositoryTrustFor,
	runVerifyBatch,
	runVerifyIds,
	verifyBatchEnvelope,
	writerFailureReason,
} from "@okfit/engine";
import type { DateTime } from "effect";
import { Console, Effect, Schema } from "effect";
import { printSkipped } from "../internal/bundle-set.js";
import { perBundle } from "../internal/per-bundle.js";
import { printJson } from "../internal/printJson.js";
import { failureMessage, reportFailure } from "../internal/report-failure.js";
import { dataRoot } from "../render/human.js";
import { oneLine } from "../render/text.js";
import { humanVerifyBatchDoc, refusalLine } from "../render/verify.js";
import { CLI_VERSION } from "../version.js";
import type { PickedBundle, PickedConcepts, PickerSource } from "./verify-picker.js";
import { pickConcepts } from "./verify-picker.js";

/** What a bundle's batch or id-list write gave. */
interface Written {
	readonly by: string;
	readonly at: string;
	readonly dryRun: boolean;
	readonly bundleRoot: string;
	readonly verified: ReadonlyArray<
		Parameters<typeof humanVerifyBatchDoc>[0]["verified"][number] & { readonly conceptPath: string }
	>;
	readonly skipped: Parameters<typeof humanVerifyBatchDoc>[0]["skipped"];
}

/** What a bundle's batch or id-list write printed, as the human text of a one-bundle run. */
const printWritten = (result: Written) =>
	Doc.print(
		humanVerifyBatchDoc({
			by: result.by,
			at: result.at,
			dryRun: result.dryRun,
			verified: result.verified,
			skipped: result.skipped,
		}),
	);

/** The distribution key of an envelope, omitted rather than set to undefined (exactOptionalPropertyTypes). */
const distributionKey = (distribution: Distribution | undefined) =>
	distribution === undefined ? {} : { distribution };

/** The JSON envelope of a bundle's write, encoded; `bundle` names it when the run covers several. */
const encodedBatchEnvelope = (
	result: Written,
	options: { readonly cwd: string; readonly distribution: Distribution | undefined; readonly bundle?: string },
) => {
	const root = dataRoot(options.cwd, result.bundleRoot);
	return Schema.encodeSync(VerifyBatchEnvelope)(
		verifyBatchEnvelope({
			okfitVersion: CLI_VERSION,
			by: result.by,
			at: result.at,
			concepts: result.verified.map(({ id, conceptPath, notRecorded }) => ({
				id,
				path: `${root}/${conceptPath}`,
				notRecorded,
			})),
			skipped: result.skipped,
			dryRun: result.dryRun,
			...(options.bundle === undefined ? {} : { bundle: options.bundle }),
			...distributionKey(options.distribution),
		}),
	);
};

/** A one-bundle run's result: the bare envelope under `--format json`, else the human text. */
export const printBatchResult = (
	result: Written,
	options: { readonly json: boolean; readonly cwd: string; readonly distribution: Distribution | undefined },
) => (options.json ? printJson(encodedBatchEnvelope(result, options)) : printWritten(result));

/** A bundle of a plan that refuses the user. */
type RefusedPlan = Extract<VerifyBundlePlan, { readonly _tag: "Refused" }>;

/**
 * What a run with no target plans over `entries`: who the user is in each bundle and what they could verify.
 *
 * @remarks
 * One bundle is the one-bundle run it always was, in the order it always failed in: the rows are read once, so an
 * identity or load failure is that typed failure with its exit code (never a refusal line); then, unless this is a
 * dry run, the read-only guard refuses a bundle the user may not write, before any screen opens. Several bundles are
 * planned for real by the engine: one that refuses the user is `Refused` and the others go on.
 */
export const planFor = (options: {
	readonly set: BundleSet;
	readonly entries: ReadonlyArray<BundleEntry>;
	readonly candidates: "unverified" | "stale";
	readonly dryRun: boolean;
	readonly at: DateTime.Utc;
	readonly now: DateTime.Utc;
}) =>
	Effect.gen(function* () {
		const [only, ...others] = options.entries;
		if (only === undefined || others.length > 0) return yield* planVerifySet(options);
		const input = {
			bundleRoot: only.root,
			projectRoot: only.projectRoot,
			config: only.config,
			entry: only,
			now: options.now,
			at: options.at,
		};
		const rows = yield* (
			options.candidates === "stale" ? loadStaleCandidates(input) : loadPickerCandidates(input)
		).pipe(repositoryTrustFor(only));
		if (!options.dryRun) yield* assertWritable(only);
		return { bundles: [{ _tag: "Ready", entry: only, ...rows }] } satisfies VerifySetPlan;
	});

/**
 * Picks over `plan`, then attests each bundle's picks in its own bundle, in set order, under a heading per bundle when
 * the plan covers several.
 *
 * @remarks
 * The picker never sets an exit code, so the refusals' codes are set here, once it has resolved (a read-only bundle's
 * is `0`). Each write carries the file texts of its own bundle's rows, so a concept that changed or was removed
 * since the list was drawn is skipped, never attested (#605). A bundle whose write fails is rendered under its heading
 * and the others are still written. Fails `Cancelled` on Esc or a "no" and `NotInteractive` when no screen can mount,
 * writing nothing.
 */
export const verifyPicked = (options: {
	readonly set: BundleSet;
	readonly plan: VerifySetPlan;
	readonly source: Pick<PickerSource, "empty" | "message">;
	readonly at: DateTime.Utc;
	readonly now: DateTime.Utc;
	readonly dryRun: boolean;
	/** `okfit stale --verify`: roll `stale_after` forward in the same write. */
	readonly refreshStaleAfter: boolean;
}) =>
	Effect.gen(function* () {
		const picked: PickedConcepts | undefined = yield* pickConcepts(
			{ set: options.set },
			{ plan: Effect.succeed(options.plan), ...options.source },
		);
		for (const bundle of options.plan.bundles) {
			if (bundle._tag === "Refused") yield* CliExit.set(bundle.exitCode);
		}
		if (picked === undefined) return;
		// What the picker showed of a bundle, by concept id. A several-bundle job is a copy of its entry, so it is matched
		// by name, which is unique in a set.
		const shownIn = (name: string): ReadonlyMap<string, string> =>
			new Map(
				options.plan.bundles.flatMap((bundle) =>
					bundle._tag === "Ready" && bundle.entry.name === name
						? bundle.candidates.map((row) => [row.id, row.source] as const)
						: [],
				),
			);
		const write = (entry: BundleEntry, { ids, shownCited }: Pick<PickedBundle, "ids" | "shownCited">) =>
			runVerifyIds({
				entry,
				bundleRoot: entry.root,
				projectRoot: entry.projectRoot,
				config: entry.config,
				at: options.at,
				now: options.now,
				dryRun: options.dryRun,
				ids,
				promote: picked.promote,
				shown: shownIn(entry.name),
				...(shownCited === undefined ? {} : { shownCited }),
				...(options.refreshStaleAfter ? { refreshStaleAfter: true } : {}),
			});
		const [only] = picked.bundles;
		if (options.plan.bundles.length === 1 && only !== undefined) {
			// The one-bundle run it always was: a failed write is the program's failure, with its own exit code.
			yield* printWritten(yield* write(only.entry, only));
			return;
		}
		// Each picked bundle carries its own ids, so a write can never run with another bundle's (or no) ids.
		yield* perBundle({
			set: options.set,
			entries: picked.bundles.map((bundle) => ({ ...bundle.entry, picked: bundle })),
			// A plan over several names its bundle even when one was picked.
			grouped: options.plan.bundles.length > 1,
			run: (job) => write(job, job.picked),
			print: (_job, result) => printWritten(result),
			onFailure: (_job, error, heading) =>
				Effect.andThen(heading === undefined ? Effect.void : Console.error(heading), reportFailure(error)),
		});
	});

/** The first of `types` that `entry`'s config does not declare, else `undefined`. */
const undeclaredType = (entry: BundleEntry, types: ReadonlyArray<string>): string | undefined =>
	types.find((type) => !Object.hasOwn(entry.config.types ?? {}, type));

/**
 * The bundles of a several-bundle `--type` run that declare every named type. A bundle that does not is skipped with
 * one `note: skipped bundle "<name>": type "<T>" is not declared` line on stderr (and has no JSON envelope), and the
 * rest are acted on; when none declares them the run is the usage error a one-bundle run gives (exit 64).
 */
const declaringBundles = (entries: ReadonlyArray<BundleEntry>, types: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const missing = entries.map((entry) => ({ entry, type: undeclaredType(entry, types) }));
		const kept = missing.flatMap(({ entry, type }) => (type === undefined ? [entry] : []));
		if (kept.length === entries.length) return entries;
		if (kept.length === 0) {
			return yield* new VerifySelectionError({ reason: "unknown-type", detail: missing[0]?.type ?? "" });
		}
		for (const { entry, type } of missing) {
			if (type !== undefined) {
				yield* Console.error(`note: skipped bundle "${oneLine(entry.name)}": type "${oneLine(type)}" is not declared`);
			}
		}
		return kept;
	});

/** The marker `verifyBatched` fails a bundle's run with when the plan refused that bundle. */
class Refusal {
	readonly _tag = "Refusal";
	constructor(readonly plan: RefusedPlan) {}
}

/**
 * `okfit verify --all` / `--type` over `entries`: one run of the one-bundle batch writer per bundle that accepts the
 * user, in set order.
 *
 * @remarks
 * One bundle is the one-bundle run it always was (its failure is the program's failure; its JSON is the bare object).
 * Several are planned first (`candidates: "none"`, so no bundle is read yet): a bundle that refuses the user is
 * skipped and reported with {@link refusalLine} and its exit code (a read-only one with `printSkipped`'s note and no
 * failure), and a bundle whose writer fails (one the plan called ready can still fail to load) is reported under its
 * heading; either way the later bundles still run and the highest code ends the process. With `--format json` several
 * bundles print an array of envelopes in set order, each naming its `bundle`, a refused or failed one as a refused
 * envelope carrying that bundle's own `exit_code`.
 */
export const verifyBatched = (options: {
	readonly set: BundleSet;
	readonly entries: ReadonlyArray<BundleEntry>;
	readonly types: ReadonlyArray<string>;
	readonly at: DateTime.Utc;
	readonly now: DateTime.Utc;
	readonly dryRun: boolean;
	readonly json: boolean;
	readonly cwd: string;
	readonly distribution: Distribution | undefined;
}) =>
	Effect.gen(function* () {
		const many = options.entries.length > 1;
		const write = (entry: BundleEntry) =>
			runVerifyBatch({
				entry,
				bundleRoot: entry.root,
				projectRoot: entry.projectRoot,
				config: entry.config,
				at: options.at,
				now: options.now,
				dryRun: options.dryRun,
				types: options.types,
			});
		if (!many) {
			const [entry] = options.entries;
			if (entry === undefined) return;
			const result = yield* write(entry);
			yield* printBatchResult(result, options);
			return;
		}
		const entries = yield* declaringBundles(options.entries, options.types);

		const plan = yield* planVerifySet({
			entries,
			candidates: "none",
			dryRun: options.dryRun,
			at: options.at,
			now: options.now,
		});
		const planOf = new Map(plan.bundles.map((bundle) => [bundle.entry, bundle]));
		const refusedEnvelope = (
			entry: BundleEntry,
			refused: { reason: VerifyEnvelopeRefusalReason; message: string; exitCode: number },
		) =>
			Schema.encodeSync(VerifyBatchEnvelope)(
				refusedBatchEnvelope({
					okfitVersion: CLI_VERSION,
					bundle: entry.name,
					refused,
					dryRun: options.dryRun,
					...distributionKey(options.distribution),
				}),
			);

		if (options.json) {
			const envelopes: Array<unknown> = [];
			for (const bundle of plan.bundles) {
				if (bundle._tag === "Refused") {
					envelopes.push(
						refusedEnvelope(bundle.entry, {
							reason: bundle.reason,
							message: bundle.message,
							exitCode: bundle.exitCode,
						}),
					);
					yield* CliExit.set(bundle.exitCode);
					continue;
				}
				const outcome = yield* Effect.result(write(bundle.entry));
				if (outcome._tag === "Success") {
					envelopes.push(encodedBatchEnvelope(outcome.success, { ...options, bundle: bundle.entry.name }));
					continue;
				}
				// A writer's failure is data too: the bundle could not be verified in, and the others still were.
				const exitCode = failureExitCode(outcome.failure);
				envelopes.push(
					refusedEnvelope(bundle.entry, {
						reason: writerFailureReason(outcome.failure),
						message: failureMessage(outcome.failure),
						exitCode,
					}),
				);
				yield* CliExit.set(exitCode);
			}
			yield* printJson(envelopes);
			return;
		}

		yield* perBundle({
			set: options.set,
			entries,
			// The run covers several bundles even when `--type` leaves one of them.
			grouped: true,
			run: (entry) =>
				Effect.gen(function* () {
					const planned = planOf.get(entry);
					if (planned?._tag === "Refused") return yield* Effect.fail(new Refusal(planned));
					return yield* write(entry);
				}),
			print: (_entry, result) => printWritten(result),
			onFailure: (entry, error, heading) => {
				// A bundle refused before it was written is one line on stderr that names it; a writer's failure is
				// rendered under its heading, also on stderr.
				if (error instanceof Refusal) {
					const line =
						error.plan.reason === "read-only"
							? printSkipped([entry])
							: Console.error(refusalLine(options.set, error.plan));
					return Effect.as(line, error.plan.exitCode);
				}
				return reportFailure(error, heading);
			},
		});
	});
