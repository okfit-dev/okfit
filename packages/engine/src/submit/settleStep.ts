import { Effect, Option } from "effect";
import type { BundleSet, CheckoutEntry } from "../config/set.js";
import type { SettleOutcome, SettleReport } from "../settle/outcome.js";
import { settleWithSession, signInBackground } from "../settle/run.js";
import { printable } from "./edits.js";
import type { PullRequestStanding } from "./github.js";
import type { ConflictedPath, InFlightEntry } from "./inflight.js";
import { isTopic } from "./policy.js";
import type { GitHubSession } from "./preflight.js";

/**
 * The foreground settle a pull-request submit runs for its own checkout before its in-flight check, inside the lock the
 * submit already holds (`lockHeld`) and over the submit's own GitHub `session`. Never a drop. Its reports are read only
 * to explain an entry it could not move.
 *
 * @internal
 */
export const settleFirst = (set: BundleSet, checkout: CheckoutEntry, session: GitHubSession) =>
	settleWithSession(
		set,
		{
			names: [checkout.name],
			mode: "foreground",
			signInBackground: signInBackground(set),
			lockHeld: true,
		},
		session,
	).pipe(
		// The name is the set's own, so it is always declared.
		Effect.catchTag("UnknownCheckoutError", () => Effect.succeed<ReadonlyArray<SettleReport>>([])),
	);

/**
 * What a submit's settle step did to the checkout, from the settle report: the pull requests it landed and withdrew
 * (with the withdrawn change's patch, relative to the git directory), the patch files it kept (`saved`), the paths whose
 * edit it could not confirm is in the working tree (`unapplied`: saved, check it), the backups earlier runs left
 * (`leftover`), the paths it wrote conflict markers into (`conflicted`) and the generated files whose working edits its
 * move replaced (`overwrittenGenerated`). `putBack`, present only when it names something, is the files a stopped
 * run's edits were put back into. The values are the settle report's own, as safe to print as it says
 * ({@link SettleReport}). `outside`, present only when it names something, is the submit's own:
 * the conflict paths it no longer waits for because a directory above them leads out of the checkout, as `printable` text.
 *
 * @public
 */
export interface SubmitSettled {
	readonly landed: ReadonlyArray<{ readonly topic: string; readonly pr: number }>;
	readonly withdrawn: ReadonlyArray<{ readonly topic: string; readonly pr: number; readonly patch: string }>;
	readonly saved: ReadonlyArray<string>;
	readonly unapplied: ReadonlyArray<string>;
	readonly leftover: ReadonlyArray<string>;
	readonly conflicted: ReadonlyArray<string>;
	readonly overwrittenGenerated: ReadonlyArray<string>;
	readonly putBack?: ReadonlyArray<string>;
	readonly outside?: ReadonlyArray<string>;
}

/**
 * A settle step with nothing to report: what a submit adds its own `outside` note to when the step had none.
 *
 * @internal
 */
export const NOTHING_SETTLED: SubmitSettled = {
	landed: [],
	withdrawn: [],
	saved: [],
	unapplied: [],
	leftover: [],
	conflicted: [],
	overwrittenGenerated: [],
};

/**
 * What the settle step did, from its reports and the record's conflicted paths before it ran (a path listed then is
 * not news); none when it did nothing a submit should report.
 *
 * @internal
 */
export const settledBy = (
	reports: ReadonlyArray<SettleReport>,
	before: ReadonlyArray<ConflictedPath>,
): Option.Option<SubmitSettled> => {
	const report = reports[0];
	if (report?._tag !== "Settled") return Option.none();
	const listed = new Set(before.map(({ path }) => printable(path)));
	const settled: SubmitSettled = {
		landed: report.outcomes.flatMap((outcome) =>
			outcome._tag === "Landed" ? [{ topic: outcome.topic, pr: outcome.pr }] : [],
		),
		withdrawn: report.outcomes.flatMap((outcome) =>
			outcome._tag === "Withdrawn" ? [{ topic: outcome.topic, pr: outcome.pr, patch: outcome.patch }] : [],
		),
		saved: report.saved,
		unapplied: report.unapplied,
		leftover: report.leftover,
		conflicted: report.conflicted.filter((path) => !listed.has(path)),
		overwrittenGenerated: report.overwrittenGenerated,
		...(report.putBack === undefined ? {} : { putBack: report.putBack }),
	};
	const empty = Object.values(settled).every((list: ReadonlyArray<unknown>) => list.length === 0);
	return empty ? Option.none() : Option.some(settled);
};

/**
 * The `unsettled` refusal's message while the record still names working edits a stopped move took out of the checkout.
 * What the checkout holds may be only a part of a change, so nothing goes out, whatever the topic.
 *
 * @internal
 */
export const stoppedMoveMessage = (checkout: string): string =>
	`an earlier okfit run stopped while it moved this checkout, and the working edits it had set aside are not all back in the files, so nothing was pushed; run okfit bundles settle ${printable(checkout)}, which puts them back or says what keeps it from that, then submit again`;

/** Why settle left an entry: its own fixed reason, or the step that failed. */
const reasonOf = (report: SettleReport | undefined, outcome: SettleOutcome | undefined): string => {
	if (outcome?._tag === "NeedsResolution") return outcome.reason;
	if (outcome?._tag === "Failed") return printable(outcome.operation);
	if (outcome?._tag === "NeedsForeground") return `it needs a foreground run to ${outcome.action}`;
	if (report?._tag === "Refused") return `settle was refused (${report.code})`;
	if (report?._tag === "Busy") return "another okfit run holds the checkout";
	return "settle reported nothing for it";
};

/**
 * The `unsettled` refusal's message: each entry whose pull request merged or closed and that the settle step left in
 * the record, with settle's reason (its fixed phrase, or the failed step), and the command that shows the rest.
 *
 * @internal
 */
export const unsettledMessage = (
	checkout: string,
	stuck: ReadonlyArray<{ readonly entry: InFlightEntry; readonly standing: PullRequestStanding }>,
	reports: ReadonlyArray<SettleReport>,
): string => {
	const report = reports[0];
	const outcomes = report?._tag === "Settled" ? report.outcomes : [];
	const each = stuck.map(({ entry, standing }) => {
		const named = isTopic(entry.topic) ? entry.topic : "an entry whose topic is not a topic";
		const outcome = isTopic(entry.topic) ? outcomes.find((candidate) => candidate.topic === entry.topic) : undefined;
		const pr = Option.match(entry.pr, { onNone: () => "", onSome: (n) => ` #${n}` });
		const move = standing === "merged" ? "land" : "withdraw";
		return `the pull request${pr} of ${named} is ${standing} but still in flight: settle could not ${move} it (${reasonOf(report, outcome)})`;
	});
	return `${each.join("; ")}; run okfit bundles settle ${printable(checkout)} to see why, then submit again`;
};
