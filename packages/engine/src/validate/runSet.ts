import type { Diagnostic } from "@okfit/core";
import type { DateTime } from "effect";
import { Effect, Option, Path } from "effect";
import type { BundleEntry, BundleSet } from "../config/set.js";
import type { EngineServices } from "../engine/Engine.js";
import { makeGivenEngine } from "../engine/Engine.js";
import { givenFolder } from "../engine/given.js";
import type { SecretsStatus } from "../secrets/scanner.js";
import type { RevalidateError, RevalidateTier } from "../session/tier.js";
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
	 * The ids of the checks to leave out, `config-local-tracked`, `private-concept-named` and `checkout-unsettled` (the set's own findings) among them, whatever the tier.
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
	/** `set.issues` plus the findings of the run itself that belong to no bundle (`config-local-tracked`, `private-concept-named`, `checkout-unsettled`). */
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
 * Gives the engine the set as one folder and validates the requested present entries in one event, which reads the requested present
 * bundles and those their declared references point into, each once. The references of a referenced bundle are not
 * followed, and no other bundle of the set is read. The entry's own findings (`config-misplaced-key`) are appended to
 * its `report.lint`. A `not-mounted` or `invalid` entry is not run and has no result. A bundle in a declared checkout
 * whose own git config names a key okfit will not run git under has no result either, and carries one
 * `bundle-config-invalid` error finding (whatever the lint is set to) naming the bundle and the refused keys, so the
 * other bundles still report. A bundle that has to be read and cannot be, or a refusal in the consumer's own
 * repository, fails the whole run, with the first failure in the order of `bundles`. The `full` tier adds the set's
 * `config-local-tracked` and `private-concept-named` findings, and either tier its `checkout-unsettled`, unless they are
 * disabled.
 *
 * @public
 */
export const runSet = (options: SetRunOptions): Effect.Effect<SetRunResult, RevalidateError, EngineServices> =>
	Effect.scoped(
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const engine = yield* makeGivenEngine(
				options.disabledChecks === undefined ? {} : { disabledChecks: options.disabledChecks },
			);
			const folder = givenFolder(path.resolve(options.set.projectRoot), {
				set: withEntries(options.set, options.bundles),
			});
			const roots = options.bundles
				.filter((entry) => entry.state === "present")
				.map((entry) => path.resolve(entry.root));
			const outcome = yield* engine.dispatch({
				changes: [{ _tag: "FolderAdded", folder }],
				now: options.now,
				tier: options.tier ?? "full",
				validate: roots,
				...(options.target === undefined ? {} : { target: options.target }),
			});
			for (const root of roots) {
				const validated = outcome.bundles.get(root);
				if (validated?._tag === "Failed") return yield* Effect.fail(validated.error);
			}
			// The bundles' results with their entries' own findings, and the set's: what the event just published.
			const ran = yield* engine.setRun(folder.folder, options.bundles);
			if (Option.isNone(ran)) return yield* Effect.die(new Error("the engine gave no run for the set"));
			return ran.value;
		}),
	).pipe(Effect.withSpan("Validate.runSet", { attributes: { "okfit.bundles.count": options.bundles.length } }));

/** `set` with the entries that are to be validated in place of its own for the same root, and any it does not hold. */
const withEntries = (set: BundleSet, entries: ReadonlyArray<BundleEntry>): BundleSet => {
	if (entries.every((entry) => set.bundles.includes(entry))) return set;
	const given = new Map(entries.map((entry) => [entry.root, entry]));
	const kept = set.bundles.filter((entry) => !given.has(entry.root));
	return { ...set, bundles: [...given.values(), ...kept] };
};
