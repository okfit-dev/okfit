import type { SubmitOutcome } from "@okfit/engine";
import { isTopic } from "@okfit/engine";
import { Option, Schema } from "effect";
import type { SettleView } from "./settle.js";
import { SettledStep, settledStepLines, settledStepRow } from "./settle.js";
import { oneLine } from "./text.js";

/** Every outcome word the JSON envelope carries. */
const OutcomeName = Schema.Literals([
	"submitted",
	"updated",
	"already-open",
	"held",
	"nothing-to-submit",
	"refused",
	"conflict",
	"invalid",
	"failed",
]);

/**
 * One checkout's row of `okfit bundles submit --format json`: `path` is the checkout's directory relative to the project
 * root, `outcome` is the word, the rest is whatever that outcome
 * carries (`pr` for a pull request opened or already open or held behind, `branch` and `paths` for a submit, `pushed` for
 * the commit a push-flow submit pushed, `checkout_moved` for whether a submit left the checkout holding the change as a
 * commit (absent for a `--check` run's would-submit), `code` and `message` for a refusal or a failure, `paths` for a
 * conflict, `waiting_on_approval` for a pull request that needs a review, `not_carried` for changed paths a submit or a
 * nothing-to-submit left in place because they sit outside every bundle the consumer may write, present only when
 * there are some, `overwritten_generated` for the generated files whose local content a move replaced, `checkout_kept_by` with `remediation` when such paths kept the checkout from moving, and on a
 * nothing-to-submit, `already_on` with `remediation` when the followed branch already holds the checkout's edits, and on an update,
 * `removed` for every file whose change left the pull request (`--confirm-removed`), and `title_kept` when GitHub did not confirm the pull request's new title, with a `remediation` for that and for a checkout
 * that was left as it is).
 * An already-open or nothing-to-submit whose own entry settle marked needs-resolution has a `remediation` too: how to
 * resolve it, or drop it.
 * On any outcome, `settled` says what the settle step a submit runs first did to the checkout (it lands merged and
 * withdraws closed pull requests); absent when it did nothing.
 *
 * @internal
 */
export const SubmitRow = Schema.Struct({
	checkout: Schema.String,
	/** The checkout's directory relative to the project root, POSIX, `.` for the root itself. */
	path: Schema.optionalKey(Schema.String),
	outcome: OutcomeName,
	pr: Schema.optionalKey(Schema.Struct({ number: Schema.Number, url: Schema.optionalKey(Schema.String) })),
	branch: Schema.optionalKey(Schema.String),
	/** The commit a push-flow submit pushed to the followed branch. */
	pushed: Schema.optionalKey(Schema.String),
	/** Whether the checkout now holds the submitted change as a commit; `false` when it was left as it is. */
	checkout_moved: Schema.optionalKey(Schema.Boolean),
	code: Schema.optionalKey(Schema.String),
	message: Schema.optionalKey(Schema.String),
	paths: Schema.optionalKey(Schema.Array(Schema.String)),
	/** Changed paths outside every bundle the consumer may write: left in place, never carried. */
	not_carried: Schema.optionalKey(Schema.Array(Schema.String)),
	/** The generated `index.md` and `log.md` files whose local content the move replaced with the regenerated ones. */
	overwritten_generated: Schema.optionalKey(Schema.Array(Schema.String)),
	/** On an update: GitHub did not confirm the pull request's new title; the pushed commit has it. */
	title_kept: Schema.optionalKey(Schema.Boolean),
	/** On an update under `--confirm-removed`: every file whose change left the pull request. */
	removed: Schema.optionalKey(Schema.Array(Schema.String)),
	/** The not-carried paths a move of the checkout could have changed, so it was left as it is. */
	checkout_kept_by: Schema.optionalKey(Schema.Array(Schema.String)),
	/**
	 * What to do: about edits still in the checkout (submitted ones, or ones already merged), an update whose checkout
	 * move is unfinished, a title GitHub did not confirm, or a marked entry with nothing to push.
	 */
	remediation: Schema.optionalKey(Schema.String),
	/** On a nothing-to-submit: the followed branch that already holds the checkout's edits, and their paths. */
	already_on: Schema.optionalKey(Schema.Struct({ branch: Schema.String, paths: Schema.Array(Schema.String) })),
	waiting_on_approval: Schema.optionalKey(Schema.Boolean),
	/** On a held change that waits behind an entry settle marked needs-resolution: that entry's topic, which a submit of it resolves. */
	resolve_topic: Schema.optionalKey(Schema.String),
	/** What the settle step a submit runs first did to the checkout; absent when it did nothing. */
	settled: Schema.optionalKey(SettledStep),
});
/** @internal */
export type SubmitRow = typeof SubmitRow.Type;

/**
 * The document of `okfit bundles submit --format json`.
 *
 * @internal
 */
export const SubmitEnvelope = Schema.Struct({
	schema: Schema.Literal("okfit.bundles.submit/1"),
	outcomes: Schema.Array(SubmitRow),
});
/** @internal */
export type SubmitEnvelope = typeof SubmitEnvelope.Type;

/** What an `Invalid` outcome says in one sentence: how many errors, in which bundles, and the first one. */
const invalidMessage = (outcome: Extract<SubmitOutcome, { readonly _tag: "Invalid" }>): string => {
	const { blocking } = outcome.verdict;
	const diagnostics = blocking.flatMap((entry) => entry.diagnostics);
	const bundles = blocking.map((entry) => (entry.bundle === "" ? "the set" : entry.bundle));
	const first = diagnostics[0];
	const errors = `${diagnostics.length} error${diagnostics.length === 1 ? "" : "s"} in ${bundles.join(", ")}`;
	return first === undefined ? errors : `${errors}: ${first.file}: ${first.message}`;
};

const invalidPaths = (outcome: Extract<SubmitOutcome, { readonly _tag: "Invalid" }>): ReadonlyArray<string> => [
	...new Set(outcome.verdict.blocking.flatMap((entry) => entry.diagnostics.map((diagnostic) => diagnostic.file))),
];

const notCarriedOf = (paths: ReadonlyArray<string>) => (paths.length === 0 ? {} : { not_carried: paths });

type Submitted = Extract<SubmitOutcome, { readonly _tag: "Submitted" }>;

/** What to do about a checkout the paths outside the bundles kept in place: drop the edits it already submitted. */
const keptRemediation = (outcome: Submitted): string => {
	const kept = `(keep ${outcome.keptBy.map(oneLine).join(", ")})`;
	const after = Option.match(outcome.pr, {
		onNone: () => `they are already on ${oneLine(outcome.branch)}, so discard them`,
		onSome: (pr) => `discard them once #${pr.number} merges`,
	});
	return `the submitted edits are still working changes in the checkout; ${after} ${kept}`;
};

/** What to do about an update whose new title GitHub did not confirm. */
const titleRemediation = (pr: number): string =>
	`the commit has the new title, but GitHub did not confirm it for #${pr}: check the pull request's title`;

type Updated = Extract<SubmitOutcome, { readonly _tag: "Updated" }>;

/** What to do about a checkout an update left as it is: the settle that finishes the move, or, when none does, the wait. */
const leftRemediation = (outcome: Updated): string => {
	const settle = `okfit bundles settle ${oneLine(outcome.checkout)}`;
	const next =
		outcome.editsStay === true
			? `the submitted edits are still working changes there, so keep them until #${outcome.pr} is merged; the ${settle} after that clears them`
			: `the next ${settle} finishes it`;
	return `the pull request was updated but the checkout was left as it is: ${next}`;
};

/** Everything to do after an update: about the checkout first, then the title. */
const updatedRemediation = (outcome: Updated): string | undefined => {
	const parts = [
		...(outcome.checkoutMoved ? [] : [leftRemediation(outcome)]),
		...(outcome.titleKept === true ? [titleRemediation(outcome.pr)] : []),
	];
	return parts.length === 0 ? undefined : parts.join("; ");
};

type Nothing = Extract<SubmitOutcome, { readonly _tag: "NothingToSubmit" }>;

/** What to do about edits the followed branch already holds that the checkout still carries as working changes. */
const mergedRemediation = (on: { readonly branch: string; readonly paths: ReadonlyArray<string> }): string =>
	`the checkout still holds edits ${oneLine(on.branch)} already has, as working changes; discard them (${on.paths.map(oneLine).join(", ")})`;

/**
 * What to do when a submit pushed nothing for its own entry settle marked: nothing when `dropTopic` is absent or not a
 * topic (it is read from the in-flight record). The saved patches come before the drop, since one may hold the only copy
 * of an edit. The text sends the user to their directory: a settle names a backup again only while its move is
 * unfinished, so it is silent about one an earlier run reported.
 */
const dropRemediation = (outcome: Nothing | Extract<SubmitOutcome, { readonly _tag: "AlreadyOpen" }>) => {
	const topic = outcome.dropTopic;
	if (topic === undefined || !isTopic(topic)) return undefined;
	const settle = `okfit bundles settle ${oneLine(outcome.checkout)}`;
	// Commits made by hand may be the resolution, so the engine's sentence about them replaces the plain "edit the files".
	const unrecorded = outcome._tag === "AlreadyOpen" ? outcome.unrecorded : undefined;
	const how = unrecorded === undefined ? "edit the files and submit the topic again" : oneLine(unrecorded);
	return `nothing was pushed, and the pull request of ${topic} still needs its change resolved: ${how} (${settle} says why it waits); a patch an earlier run saved under okfit-settle/ in the checkout's git directory may hold edits the files lack, so look there first; ${settle} --restore ${topic} puts back what the pull request changes and the files lack; giving it up is the user's call: ${settle} --drop ${topic}, which leaves the pull request open`;
};

/** Everything to do about a nothing-to-submit: the edits the followed branch already holds, then the marked entry. */
const nothingRemediation = (outcome: Nothing): string | undefined => {
	const parts = [
		Option.getOrUndefined(Option.map(outcome.alreadyOn, mergedRemediation)),
		dropRemediation(outcome),
	].filter((part) => part !== undefined);
	return parts.length === 0 ? undefined : parts.join("; ");
};

const remediationOf = (text: string | undefined) => (text === undefined ? {} : { remediation: text });

const alreadyOnOf = (outcome: Nothing) => ({
	...Option.match(outcome.alreadyOn, {
		onNone: () => ({}),
		onSome: (on) => ({ already_on: { branch: on.branch, paths: on.paths } }),
	}),
	...remediationOf(nothingRemediation(outcome)),
});

const keptOf = (outcome: Submitted) =>
	outcome.keptBy.length === 0 ? {} : { checkout_kept_by: outcome.keptBy, remediation: keptRemediation(outcome) };

type Held = Extract<SubmitOutcome, { readonly _tag: "Held" }>;

/** A held change's `resolveTopic`, only when it is a topic: it is read from the in-flight record. */
const resolveTopicOf = (outcome: Held): string | undefined =>
	outcome.resolveTopic !== undefined && isTopic(outcome.resolveTopic) ? outcome.resolveTopic : undefined;

const resolveTopicRow = (outcome: Held) => {
	const topic = resolveTopicOf(outcome);
	return topic === undefined ? {} : { resolve_topic: topic };
};

const rowOf = (outcome: SubmitOutcome): SubmitRow => {
	const checkout = outcome.checkout;
	switch (outcome._tag) {
		case "Submitted": {
			const pr = Option.getOrUndefined(outcome.pr);
			// A `--check` run pushed nothing: it carries neither a pushed commit nor a move.
			const ran = outcome.pushed !== "";
			return {
				checkout,
				outcome: "submitted",
				...(pr === undefined ? {} : { pr: { number: pr.number, url: pr.url } }),
				...(outcome.branch === "" ? {} : { branch: outcome.branch }),
				...(ran && pr === undefined ? { pushed: outcome.pushed } : {}),
				paths: outcome.paths,
				...notCarriedOf(outcome.notCarried),
				waiting_on_approval: outcome.waitingOnApproval,
				...(ran ? { checkout_moved: outcome.checkoutMoved } : {}),
				...(ran ? keptOf(outcome) : {}),
				...(outcome.overwrittenGenerated.length === 0 ? {} : { overwritten_generated: outcome.overwrittenGenerated }),
			};
		}
		case "Updated":
			return {
				checkout,
				outcome: "updated",
				pr: { number: outcome.pr },
				branch: outcome.branch,
				paths: outcome.paths,
				checkout_moved: outcome.checkoutMoved,
				...(outcome.titleKept === true ? { title_kept: true } : {}),
				...(outcome.removed === undefined ? {} : { removed: outcome.removed }),
				...remediationOf(updatedRemediation(outcome)),
			};
		case "AlreadyOpen":
			return {
				checkout,
				outcome: "already-open",
				pr: { number: outcome.pr },
				...remediationOf(dropRemediation(outcome)),
			};
		case "Held":
			return {
				checkout,
				outcome: "held",
				pr: { number: outcome.behind },
				...resolveTopicRow(outcome),
			};
		case "NothingToSubmit":
			return { checkout, outcome: "nothing-to-submit", ...notCarriedOf(outcome.notCarried), ...alreadyOnOf(outcome) };
		case "Refused":
			return { checkout, outcome: "refused", code: outcome.code, message: outcome.message };
		case "Conflict":
			return { checkout, outcome: "conflict", paths: outcome.paths };
		case "Invalid":
			return { checkout, outcome: "invalid", message: invalidMessage(outcome), paths: invalidPaths(outcome) };
		case "Failed":
			return { checkout, outcome: "failed", code: outcome.operation, message: outcome.message };
	}
};

/**
 * The JSON document for a run's outcomes. `pathOf` names each checkout's directory relative to the project root; a row
 * whose checkout it does not know carries no `path`.
 *
 * @internal
 */
export const submitEnvelope = (
	outcomes: ReadonlyArray<SubmitOutcome>,
	pathOf: (checkout: string) => string | undefined = () => undefined,
	view: SettleView = {},
): SubmitEnvelope => ({
	schema: "okfit.bundles.submit/1",
	outcomes: outcomes.map((outcome) => {
		const row = {
			...rowOf(outcome),
			...(outcome.settled === undefined ? {} : { settled: settledStepRow(outcome.checkout, outcome.settled, view) }),
		};
		const path = pathOf(outcome.checkout);
		return path === undefined ? row : { ...row, path };
	}),
});

/**
 * The run's exit code: `64` when any checkout was refused (a refused request wins), else `1` for a conflict, an invalid
 * tree or a failure, else `0` (submitted, already open, held, nothing to submit).
 *
 * @internal
 */
export const submitExitCode = (outcomes: ReadonlyArray<SubmitOutcome>): 0 | 1 | 64 => {
	if (outcomes.some((outcome) => outcome._tag === "Refused")) return 64;
	return outcomes.some(
		(outcome) => outcome._tag === "Conflict" || outcome._tag === "Invalid" || outcome._tag === "Failed",
	)
		? 1
		: 0;
};

const shortSha = (sha: string): string => sha.slice(0, 12);

/**
 * One line per checkout, then, under it, what the settle step a submit runs first did to that checkout (the settle
 * report's lines). Every value from git or GitHub passes through `oneLine`.
 *
 * @internal
 */
export const humanSubmit = (outcomes: ReadonlyArray<SubmitOutcome>, view: SettleView = {}): ReadonlyArray<string> =>
	outcomes.flatMap((outcome) => [
		submitLine(outcome),
		...(outcome.settled === undefined ? [] : settledStepLines(outcome.checkout, outcome.settled, view)),
	]);

/** A checkout's own submit line. */
const submitLine = (outcome: SubmitOutcome): string => {
	const line = humanLine(outcome);
	const left = outcome._tag === "Submitted" || outcome._tag === "NothingToSubmit" ? outcome.notCarried : [];
	const replaced = outcome._tag === "Submitted" ? outcome.overwrittenGenerated : [];
	return [
		line,
		...(left.length === 0
			? []
			: [`left in place (outside the bundles okfit may write): ${left.map(oneLine).join(", ")}`]),
		...(replaced.length === 0
			? []
			: [`local generated files replaced by the regenerated ones: ${replaced.map(oneLine).join(", ")}`]),
	].join("; ");
};

/**
 * What to do about the refusals the settle step added: okfit's own text, by code. `unresolved-conflict` has none: the
 * engine's message already ends with the remedy. One the message already gives (`unsettled` over a merged or closed pull
 * request) is not printed again.
 */
const REFUSAL_HINTS: Readonly<Partial<Record<string, (checkout: string) => string>>> = {
	busy: () => "run it again once the other okfit run is done",
	unsettled: (checkout) => `run okfit bundles settle ${checkout}`,
	"foreign-commit": (checkout) =>
		`a person pushed to the pull request's branch and okfit will not overwrite it: resolve it by hand, or okfit bundles settle ${checkout} --drop <topic>`,
	"in-merge-queue": () => "the pull request is in the merge queue; submit again once it leaves the queue",
	"pull-request-not-open": (checkout) => `run okfit bundles settle ${checkout} to land or withdraw it`,
};

const humanLine = (outcome: SubmitOutcome): string => {
	const name = oneLine(outcome.checkout);
	switch (outcome._tag) {
		case "Submitted": {
			const files = `${outcome.paths.length} file${outcome.paths.length === 1 ? "" : "s"}`;
			if (outcome.pushed === "") return `${name}: would submit ${files}`;
			const left = outcome.checkoutMoved
				? ""
				: outcome.keptBy.length === 0
					? " (checkout left as it is)"
					: ` (checkout left as it is: moving it would change ${outcome.keptBy.map(oneLine).join(", ")}; ${keptRemediation(outcome)})`;
			if (Option.isSome(outcome.pr)) {
				const waiting = outcome.waitingOnApproval ? " (waiting on a review)" : "";
				return `${name}: submitted #${outcome.pr.value.number} ${oneLine(outcome.pr.value.url)}${waiting}${left}`;
			}
			return `${name}: pushed ${shortSha(oneLine(outcome.pushed))} to ${oneLine(outcome.branch)} (${files})${left}`;
		}
		case "Updated": {
			const files = `${outcome.paths.length} file${outcome.paths.length === 1 ? "" : "s"}`;
			const todo = updatedRemediation(outcome);
			const removed =
				outcome.removed === undefined
					? ""
					: `; the pull request no longer changes, or changes less of: ${outcome.removed.map(oneLine).join(", ")}`;
			return `${name}: updated #${outcome.pr} on ${oneLine(outcome.branch)} (${files})${removed}${todo === undefined ? "" : `; ${todo}`}`;
		}
		case "AlreadyOpen": {
			const drop = dropRemediation(outcome);
			return `${name}: already open as #${outcome.pr}${drop === undefined ? "" : ` (${drop})`}`;
		}
		case "Held": {
			const topic = resolveTopicOf(outcome);
			return topic === undefined
				? `${name}: held behind #${outcome.behind} (one change in flight at a time; submit again once it is merged)`
				: `${name}: held behind #${outcome.behind} (its change needs resolving: edit its files, then okfit bundles submit ${name} --topic ${topic} --title "<text>")`;
		}
		case "NothingToSubmit": {
			const todo = nothingRemediation(outcome);
			return `${name}: nothing to submit${todo === undefined ? "" : ` (${todo})`}`;
		}
		case "Refused": {
			const message = oneLine(outcome.message);
			const hint = REFUSAL_HINTS[outcome.code]?.(name);
			return `${name}: refused (${outcome.code}): ${message}${hint === undefined || message.includes(hint) ? "" : `; ${hint}`}`;
		}
		case "Conflict":
			return outcome.paths.length === 0
				? `${name}: conflict: the remote branch moved while okfit pushed, so nothing was pushed; submit again later`
				: `${name}: conflict in ${outcome.paths.map(oneLine).join(", ")}`;
		case "Invalid":
			return `${name}: invalid: ${oneLine(invalidMessage(outcome))}`;
		case "Failed":
			return `${name}: failed (${oneLine(outcome.operation)}): ${oneLine(outcome.message)}`;
	}
};
