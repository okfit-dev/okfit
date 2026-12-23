import type { Diagnostic } from "@okfit/core";
import { RepositoryConfigRefusedError } from "@okfit/profiles";
import type { DateTime } from "effect";
import { Effect, Option, Path } from "effect";
import { localTrackedFindings } from "../config/localTracked.js";
import type { BundleEntry, BundleSet } from "../config/set.js";
import type { EngineServices } from "../engine/Engine.js";
import { make } from "../engine/Engine.js";
import { LOCAL_TRACKED } from "../engine/setStep.js";
import type { SecretsStatus } from "../secrets/scanner.js";
import type { RevalidateError, RevalidateTier } from "../session/tier.js";
import { refusedCheckoutFinding } from "./refusedCheckout.js";
import type { RunResult } from "./run.js";

/**
 * What to validate: the bundles of `set` that `bundles` names (from `selectBundles`), each by its own rules.
 *
 * @public
 */
export interface SetRunOptions {
	readonly set: BundleSet;
	readonly bundles: ReadonlyArray<BundleEntry>;
	readonly now: DateTime.Utc;
	/** How much of the validation is owed; `full` by default. `edit` makes no git command (`--skip-provenance`). */
	readonly tier?: RevalidateTier;
	/**
	 * The ids of the checks to leave out, `config-local-tracked` (the set's own finding) among them, whatever the tier.
	 *
	 * @internal
	 */
	readonly disabledChecks?: ReadonlySet<string>;
	readonly target?: string;
}

/**
 * One bundle's run. `result` is `None` for a bundle that is `not-mounted` or `invalid`: it has nothing to validate.
 *
 * @public
 */
export interface BundleRun {
	readonly entry: BundleEntry;
	readonly result: Option.Option<RunResult>;
	/** Whether the bundle was checked for secrets; absent for one with no result, `None` when its config turns the check off. */
	readonly secrets?: Option.Option<SecretsStatus>;
}

/**
 * The outcome of {@link runSet}: one {@link BundleRun} per requested bundle, in order, and the set's own findings.
 *
 * @public
 */
export interface SetRunResult {
	/** `set.projectRoot`: what a bundle's path is reported relative to. */
	readonly projectRoot: string;
	readonly runs: ReadonlyArray<BundleRun>;
	/** `set.issues` plus the findings of the run itself that belong to no bundle (`config-local-tracked`). */
	readonly issues: ReadonlyArray<Diagnostic>;
}

/**
 * The findings a bundle's run does not already carry: `entry.issues` for an entry with no result (an `invalid` config,
 * which has nothing to validate), and none otherwise, because `runSet` appends them to `report.lint` of a bundle that ran.
 *
 * @public
 */
export const diagnosticsOf = (bundleRun: BundleRun): ReadonlyArray<Diagnostic> =>
	Option.isSome(bundleRun.result) ? [] : bundleRun.entry.issues;

/**
 * Validates the requested bundles of a set by their own config, profile and project root: one batch on a fresh engine,
 * at `options.tier` (default `full`).
 *
 * @remarks
 * Pins each requested present entry on the engine and validates them all in one event, which reads the requested present
 * bundles and those their declared references point into, each once. The references of a referenced bundle are not
 * followed, and no other bundle of the set is read. The entry's own findings (`config-misplaced-key`) are appended to
 * its `report.lint`. A `not-mounted` or `invalid` entry is not run and has no result. A bundle in a declared checkout
 * whose own git config names a key okfit will not run git under has no result either, and carries one
 * `bundle-config-invalid` error finding (whatever the lint is set to) naming the bundle and the refused keys, so the
 * other bundles still report. A bundle that has to be read and cannot be, or a refusal in the consumer's own
 * repository, fails the whole run, with the first failure in the order of `bundles`. The `full` tier adds the set's
 * `config-local-tracked` finding unless it is disabled.
 *
 * @public
 */
export const runSet = (options: SetRunOptions): Effect.Effect<SetRunResult, RevalidateError, EngineServices> =>
	Effect.scoped(
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const tier = options.tier ?? "full";
			const engine = yield* make(
				options.disabledChecks === undefined ? {} : { disabledChecks: options.disabledChecks },
			);
			const entries = options.bundles.filter((entry) => entry.state === "present");
			const outcome = yield* engine.dispatch({
				changes: entries.map((entry) => ({
					_tag: "BundlePinned" as const,
					inputs: {
						root: entry.root,
						projectRoot: entry.projectRoot,
						config: entry.config,
						profile: entry.profile,
						configPath: entry.configPath,
						name: entry.name,
						checkout: entry.checkout,
						secretsPolicy: entry.secretsPolicy,
						entryIssues: entry.issues.length,
					},
				})),
				now: options.now,
				tier,
				validate: entries.map((entry) => entry.root),
				// A reference may land in a bundle that is not being validated: the engine reads those too, from the set.
				pinnedSet: options.set,
				...(options.target === undefined ? {} : { target: options.target }),
			});
			const runs: Array<BundleRun> = [];
			for (const entry of options.bundles) {
				const validated = outcome.bundles.get(path.resolve(entry.root));
				if (validated === undefined) {
					runs.push({ entry, result: Option.none() });
					continue;
				}
				if (validated._tag === "Failed") {
					// A checkout whose own git config names a refused key is that bundle's finding, never the run's failure: the
					// other bundles still report. A refusal in the consumer's own repository still fails the run.
					if (validated.error instanceof RepositoryConfigRefusedError && Option.isSome(entry.checkout)) {
						const finding = refusedCheckoutFinding({ bundle: entry.name, refused: validated.error });
						runs.push({ entry: { ...entry, issues: [...entry.issues, finding] }, result: Option.none() });
						continue;
					}
					return yield* Effect.fail(validated.error);
				}
				const ran = Option.getOrUndefined(yield* engine.result(entry.root));
				// A pinned bundle is never refused, and a step that did not fail published its result.
				if (ran === undefined) return yield* Effect.die(new Error("the engine gave no run for the bundle"));
				runs.push({
					entry,
					result: Option.some(withEntryIssues(ran, entry)),
					secrets: yield* engine.secretsStatus(entry.root),
				});
			}
			// The git tier: asking whether the local file is tracked is a finding of the full tier.
			const tracked =
				tier === "full" && options.disabledChecks?.has(LOCAL_TRACKED) !== true
					? yield* localTrackedFindings(options.set)
					: [];
			return { projectRoot: options.set.projectRoot, runs, issues: [...options.set.issues, ...tracked] };
		}),
	).pipe(Effect.withSpan("Validate.runSet", { attributes: { "okfit.bundles.count": options.bundles.length } }));

/** `ran` with the entry's own findings appended to `report.lint`. */
const withEntryIssues = (ran: RunResult, entry: BundleEntry): RunResult => ({
	...ran,
	report: { ...ran.report, lint: [...ran.report.lint, ...entry.issues] },
});
