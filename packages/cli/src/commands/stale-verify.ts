import type { BundleEntry, BundleSet } from "@okfit/engine";
import type { DateTime } from "effect";
import { Effect } from "effect";
import { planFor, verifyPicked } from "./verify-set.js";

/**
 * Issue #228: the interactive half of `okfit stale --verify`. Plans the stale concepts of every bundle in `entries`,
 * opens the verify picker over them, then attests the picks in their own bundles and rolls each `stale_after` forward
 * in the same write. A bundle that refuses the user is a line in the picker and its code is the exit; one whose write
 * fails is reported under its heading and the others are still written. Fails `Cancelled` on Esc, `q`, Ctrl-C or a
 * "no" answer, and `NotInteractive` when no screen can mount; writes nothing in either case.
 *
 * @internal
 */
export const reverifyStale = (options: {
	/** The set the bundles belong to, for the picker's headings. */
	readonly set: BundleSet;
	/** The present bundles the run acts on, in set order: each is written through the engine's read-only guard. */
	readonly entries: ReadonlyArray<BundleEntry>;
	readonly now: DateTime.Utc;
	readonly at: DateTime.Utc;
	readonly dryRun: boolean;
}) =>
	Effect.gen(function* () {
		const plan = yield* planFor({
			set: options.set,
			entries: options.entries,
			candidates: "stale",
			dryRun: options.dryRun,
			at: options.at,
			now: options.now,
		});
		yield* verifyPicked({
			set: options.set,
			plan,
			source: {
				empty: () => "nothing to re-verify: no stale concepts",
				message: "Re-verify which stale concepts?",
			},
			at: options.at,
			now: options.now,
			dryRun: options.dryRun,
			refreshStaleAfter: true,
		});
	});
