import type { SettleNext, SettleOutcome, SettleReport, SubmitSettled } from "@okfit/engine";
import {
	REASONS,
	SettleDropRefusalCode,
	SubmitRefusalCode,
	backupTopic,
	isTopic,
	settleNext,
	withoutTrailingSlashes,
} from "@okfit/engine";
import { Option, Schema } from "effect";
import { oneLine } from "./text.js";

/**
 * What a settle report may print. Every value of a report that came from the in-flight record or from GitHub is
 * attacker-controllable text, so nothing is printed as it is: a reason only when it equals one of okfit's own, a topic
 * only when it is a topic (or `#<n>`, an entry's position), a pull request as a number, a check name as one short line,
 * a path through `oneLine` and relative to the checkout. `Failed.message` and `Refused.message` are diagnostic text for
 * a person: the human renderer's stderr only, never stdout and never JSON.
 */
const INVALID_TOPIC = "(invalid topic)";
const UNKNOWN_REASON = "(okfit does not recognise the recorded reason)";
const OUTSIDE = "<outside the checkout>";
const KNOWN_REASONS: ReadonlySet<string> = new Set(Object.values(REASONS));
/** An entry's position in the record, `#<n>` from 1: what an outcome names an entry whose topic is not a topic, and what `--drop` takes for it. */
export const POSITION = /^#[1-9][0-9]{0,8}$/;
const OPERATION = /^[A-Za-z0-9_.-]{1,40}$/;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** The checkout-level failure (the fetch, say) has no entry: its topic is empty. */
const NO_TOPIC = "";

/** The four {@link SettleNext} words: what a row's `next` holds, and the only ones any reader acts on. */
const NEXT_WORDS = ["submit", "drop", "settle", "none"] as const satisfies ReadonlyArray<SettleNext>;
const NextWord = Schema.Literals(NEXT_WORDS);
const isNext = Schema.is(NextWord);

/** The engine's next word for an outcome, checked against the four. */
const nextOf = (outcome: SettleOutcome): SettleNext => {
	const next = settleNext(outcome);
	return isNext(next) ? next : "settle";
};

/** Where a renderer finds what only the caller knows about a checkout. */
export interface SettleView {
	/** The checkout's git directory as the checkout-relative text a reader can open (`.git`); settle's patches live under it. */
	readonly gitDir?: (checkout: string) => string;
	/** The checkout's absolute directory, so an absolute path inside it prints relative to it. */
	readonly dir?: (checkout: string) => string | undefined;
}

const topicOf = (topic: string): string =>
	topic === NO_TOPIC || isTopic(topic) || POSITION.test(topic) ? topic : INVALID_TOPIC;

/** A count or pull request number as a positive safe integer, else `0`. */
const positive = (n: number): number => (Number.isSafeInteger(n) && n > 0 ? n : 0);

const reasonOf = (reason: string): string => (KNOWN_REASONS.has(reason) ? reason : UNKNOWN_REASON);

const operationOf = (operation: string): string => (OPERATION.test(operation) ? operation : "unknown");

/** A commit id as an object id, else `unknown`. */
const commitOf = (id: string): string => (OBJECT_ID.test(id) ? id : "unknown");

const checkOf = (name: string): string => oneLine(name).slice(0, 80);

const ABSOLUTE = /^(?:[/\\]|[A-Za-z]:)/;

/** A path as a checkout-relative, one-line text; one that is absolute outside the checkout, or climbs out of it, is not shown. */
const pathOf = (path: string, dir: string | undefined): string => {
	const text = oneLine(path);
	const inside = dir === undefined ? undefined : withoutTrailingSlashes(oneLine(dir));
	const relative = ABSOLUTE.test(text)
		? inside !== undefined && text.startsWith(`${inside}/`)
			? text.slice(inside.length + 1)
			: OUTSIDE
		: text;
	return relative === OUTSIDE || relative.split(/[/\\]/).includes("..") ? OUTSIDE : relative;
};

/** How a checkout's paths and its patches (kept under its git directory) are shown. */
const placed = (view: SettleView, checkout: string) => {
	const dir = view.dir?.(checkout);
	const gitDir = view.gitDir?.(checkout) ?? ".git";
	return {
		path: (path: string) => pathOf(path, dir),
		patch: (path: string) => `${gitDir}/${pathOf(path, dir)}`,
	};
};

type Placed = ReturnType<typeof placed>;

const KEBAB: Readonly<Record<SettleOutcome["_tag"], string>> = {
	Landed: "landed",
	Repaired: "repaired",
	Requeued: "requeued",
	Waiting: "waiting",
	NeedsResolution: "needs-resolution",
	Withdrawn: "withdrawn",
	NeedsForeground: "needs-foreground",
	Failed: "failed",
	Dropped: "dropped",
	Restored: "restored",
};

const OutcomeRow = Schema.Struct({
	status: Schema.String,
	topic: Schema.String,
	pr: Schema.optionalKey(Schema.Number),
	on: Schema.optionalKey(Schema.String),
	reason: Schema.optionalKey(Schema.String),
	paths: Schema.optionalKey(Schema.Array(Schema.String)),
	check: Schema.optionalKey(Schema.String),
	patch: Schema.optionalKey(Schema.String),
	action: Schema.optionalKey(Schema.String),
	operation: Schema.optionalKey(Schema.String),
	/** On a dropped row only: `true` when none of the entry's commits could be read, so nothing was saved. */
	unsaved: Schema.optionalKey(Schema.Boolean),
	/** On a dropped row only: the commit the patch was read from, when okfit did not make it. */
	from: Schema.optionalKey(Schema.String),
	/** On a restored row only: the files of `paths` that now hold conflict markers. */
	conflicted: Schema.optionalKey(Schema.Array(Schema.String)),
	/** What the agent does next, one of four fixed words: `submit`, `drop`, `settle` or `none`. */
	next: NextWord,
});

/**
 * One checkout's row of `okfit bundles settle --format json`: `status` is `settled`, `busy` or `refused`. A settled
 * row carries `outcomes` (one per in-flight entry, each with its kebab-case `status`, `topic`, `next` (what the agent
 * does next: `submit`, `drop`, `settle` or `none`) and the keys of its own kind) and the checkout's `behind`, `pin_drift`, `on_followed`, `conflicted`, `saved`, `unapplied`, `leftover` and
 * `overwritten_generated`, and `put_back` when an earlier run stopped with edits set aside and this one put them back
 * into those files; a refused row carries `code`. Never a free-form message.
 *
 * @internal
 */
export const SettleRow = Schema.Struct({
	checkout: Schema.String,
	status: Schema.Literals(["settled", "busy", "refused"]),
	code: Schema.optionalKey(Schema.String),
	outcomes: Schema.optionalKey(Schema.Array(OutcomeRow)),
	behind: Schema.optionalKey(Schema.Number),
	pin_drift: Schema.optionalKey(Schema.Boolean),
	on_followed: Schema.optionalKey(Schema.Boolean),
	conflicted: Schema.optionalKey(Schema.Array(Schema.String)),
	saved: Schema.optionalKey(Schema.Array(Schema.String)),
	unapplied: Schema.optionalKey(Schema.Array(Schema.String)),
	leftover: Schema.optionalKey(Schema.Array(Schema.String)),
	overwritten_generated: Schema.optionalKey(Schema.Array(Schema.String)),
	put_back: Schema.optionalKey(Schema.Array(Schema.String)),
});
/** @internal */
export type SettleRow = typeof SettleRow.Type;

/**
 * The document of `okfit bundles settle --format json`.
 *
 * @internal
 */
export const SettleEnvelope = Schema.Struct({
	schema: Schema.Literal("okfit.bundles.settle/1"),
	checkouts: Schema.Array(SettleRow),
});
/** @internal */
export type SettleEnvelope = typeof SettleEnvelope.Type;

const outcomeRow = (outcome: SettleOutcome, at: Placed): typeof OutcomeRow.Type => {
	const { path: pathIn, patch } = at;
	const base = { status: KEBAB[outcome._tag], topic: topicOf(outcome.topic), next: nextOf(outcome) };
	switch (outcome._tag) {
		case "Landed":
		case "Repaired":
		case "Requeued":
			return { ...base, pr: positive(outcome.pr) };
		case "Waiting":
			return { ...base, pr: positive(outcome.pr), on: outcome.on };
		case "NeedsResolution":
			return {
				...base,
				pr: positive(outcome.pr),
				reason: reasonOf(outcome.reason),
				paths: outcome.paths.map(pathIn),
				...Option.match(outcome.check, { onNone: () => ({}), onSome: (name) => ({ check: checkOf(name) }) }),
			};
		case "Withdrawn":
			return { ...base, pr: positive(outcome.pr), patch: patch(outcome.patch) };
		case "NeedsForeground":
			return { ...base, pr: positive(outcome.pr), action: outcome.action };
		case "Failed":
			return { ...base, operation: operationOf(outcome.operation) };
		case "Dropped":
			return {
				...base,
				...Option.match(outcome.patch, { onNone: () => ({}), onSome: (path) => ({ patch: patch(path) }) }),
				...(outcome.unsaved === undefined ? {} : { unsaved: outcome.unsaved }),
				...(outcome.from === undefined ? {} : { from: commitOf(outcome.from) }),
			};
		case "Restored":
			return {
				...base,
				pr: positive(outcome.pr),
				paths: outcome.paths.map(pathIn),
				conflicted: outcome.conflicted.map(pathIn),
			};
	}
};

const isRefusalCode = Schema.is(Schema.Union([SubmitRefusalCode, SettleDropRefusalCode]));

const rowOf = (report: SettleReport, view: SettleView): SettleRow => {
	const checkout = oneLine(report.checkout);
	switch (report._tag) {
		case "Busy":
			return { checkout, status: "busy" };
		case "Refused":
			return { checkout, status: "refused", code: isRefusalCode(report.code) ? report.code : "unknown" };
		case "Settled": {
			const at = placed(view, report.checkout);
			const { path, patch } = at;
			const paths = (list: ReadonlyArray<string>) => list.map(path);
			const patches = (list: ReadonlyArray<string>) => list.map(patch);
			return {
				checkout,
				status: "settled",
				outcomes: report.outcomes.map((outcome) => outcomeRow(outcome, at)),
				behind: positive(report.behind),
				pin_drift: report.pinDrift,
				on_followed: report.onFollowed,
				conflicted: paths(report.conflicted),
				saved: patches(report.saved),
				unapplied: paths(report.unapplied),
				leftover: patches(report.leftover),
				overwritten_generated: paths(report.overwrittenGenerated),
				...(report.putBack === undefined ? {} : { put_back: paths(report.putBack) }),
			};
		}
	}
};

/**
 * The JSON document for a run's reports.
 *
 * @internal
 */
export const settleEnvelope = (reports: ReadonlyArray<SettleReport>, view: SettleView = {}): SettleEnvelope => ({
	schema: "okfit.bundles.settle/1",
	checkouts: reports.map((report) => rowOf(report, view)),
});

/**
 * The run's exit code: `64` when any checkout was refused (a refusal wins), else `1` for an entry that needs resolution
 * or a failed step (a `--drop` that matched nothing included), else `0`: landed, repaired, requeued, waiting,
 * withdrawn, needs-foreground, dropped, busy, and nothing in flight.
 *
 * @internal
 */
export const settleExitCode = (reports: ReadonlyArray<SettleReport>): 0 | 1 | 64 => {
	if (reports.some((report) => report._tag === "Refused")) return 64;
	return reports.some(
		(report) =>
			report._tag === "Settled" &&
			report.outcomes.some((outcome) => outcome._tag === "NeedsResolution" || outcome._tag === "Failed"),
	)
		? 1
		: 0;
};

const WAITING: Readonly<Record<"queue" | "checks" | "approval", string>> = {
	queue: "in the merge queue",
	checks: "for its required checks",
	approval: "for a review",
};

const FOREGROUND: Readonly<Record<"land" | "resolve" | "withdraw" | "sign" | "finish", string>> = {
	land: "the pull request merged, and landing it changes the checkout",
	resolve: "the change conflicts, and resolving it changes the checkout",
	withdraw: "the pull request was closed, and withdrawing it changes the checkout",
	sign: "the repair commit needs a signature okfit could not make in the background",
	finish: "an earlier update's checkout move is unfinished",
};

const APPLY = "git apply <path> from the checkout to take it back, then delete the file";
/** A backup is no plain way back: some of its edits may be in the working tree again, so no command is offered for it. */
const MAY_HOLD = "may hold edits that are not in the checkout; okfit keeps these files until you delete them";

/** What the human renderer prints: `stdout` is okfit's own text, `stderr` the diagnostic detail lines. */
export interface HumanSettle {
	readonly stdout: ReadonlyArray<string>;
	readonly stderr: ReadonlyArray<string>;
}

/** A `--drop` flag for a name it can take: a topic, or a position quoted for the shell; none for anything else. */
const dropFlag = (topic: string): ReadonlyArray<string> =>
	isTopic(topic) ? [`--drop ${topic}`] : POSITION.test(topic) ? [`--drop '${topic}'`] : [];

/**
 * The line naming what to do next, chosen by the outcome's `next` alone: the submit of its topic, the drop of `drops`
 * (each a topic, or a position, `'#<n>'`, for an entry whose topic is not a topic), a foreground settle, or nothing.
 */
const nextLine = (
	next: SettleNext,
	topic: string,
	drops: ReadonlyArray<string>,
	here: string,
): ReadonlyArray<string> => {
	switch (next) {
		case "submit":
			return isTopic(topic) ? [`  next: okfit bundles submit${here} --topic ${topic} --title "<text>"`] : [];
		case "drop": {
			const flags = drops.flatMap(dropFlag);
			return flags.length === 0 ? [] : [`  next: okfit bundles settle${here} ${flags.join(" ")}`];
		}
		case "settle":
			return [`  next: okfit bundles settle${here}`];
		case "none":
			return [];
	}
};

/** The reasons whose rows one run drops together: settle moves the checkout off none of them while another stays. */
const DROPPED_TOGETHER: ReadonlySet<string> = new Set([
	REASONS.orphanCommit,
	REASONS.badEntry,
	REASONS.noNamespace,
	REASONS.untrustedCommit,
]);

const isDroppedTogether = (outcome: SettleOutcome): boolean =>
	outcome._tag === "NeedsResolution" && DROPPED_TOGETHER.has(outcome.reason);

/**
 * An outcome's lines, its next step kept apart so {@link humanSettled} prints each once. `together` names every
 * commit of an earlier update the checkout still holds, every invalid entry and every one whose commit is not trusted:
 * settle moves the checkout off them only when one run names them all, so each one's next step is the same command. An
 * unfinished entry goes only with all of them, but may need no drop once they are gone: its command names them and it.
 */
const humanOutcome = (
	outcome: SettleOutcome,
	name: string,
	here: string,
	together: ReadonlyArray<string>,
	at: Placed,
) => {
	const topic = topicOf(outcome.topic);
	const unfinished = outcome._tag === "NeedsResolution" && outcome.reason === REASONS.unfinished;
	const drops = isDroppedTogether(outcome) ? together : unfinished ? [...new Set([...together, topic])] : [topic];
	return { ...humanOwn(outcome, name, at), next: nextLine(nextOf(outcome), topic, drops, here) };
};

/** An outcome's own lines, before its next step. */
const humanOwn = (outcome: SettleOutcome, name: string, at: Placed): HumanSettle => {
	const { path: pathIn, patch } = at;
	const topic = topicOf(outcome.topic);
	const pr = "pr" in outcome ? positive(outcome.pr) : 0;
	const who = [topic, pr > 0 ? `(#${pr})` : ""].filter((part) => part !== "").join(" ");
	const head = (word: string, text = "") =>
		`${name}${word}${who === "" ? "" : ` ${who}`}${text === "" ? "" : `: ${text}`}`;
	switch (outcome._tag) {
		case "Landed":
			return { stdout: [head("landed", "merged; the change is on the followed branch")], stderr: [] };
		case "Repaired":
			return { stdout: [head("repaired", "rebuilt on the followed branch and pushed")], stderr: [] };
		case "Requeued":
			return { stdout: [head("requeued", "asked GitHub to merge it again")], stderr: [] };
		case "Waiting":
			return { stdout: [head("waiting", WAITING[outcome.on])], stderr: [] };
		case "NeedsResolution": {
			const paths = outcome.paths.map(pathIn);
			return {
				stdout: [
					head("needs-resolution"),
					`  reason: ${reasonOf(outcome.reason)}`,
					...(paths.length === 0 ? [] : [`  files: ${paths.join(", ")}`]),
					...Option.match(outcome.check, { onNone: () => [], onSome: (check) => [`  check: ${checkOf(check)}`] }),
				],
				stderr: [],
			};
		}
		case "Withdrawn":
			return {
				stdout: [head("withdrawn", `the pull request was closed; its change is saved as ${patch(outcome.patch)}`)],
				stderr: [],
			};
		case "NeedsForeground":
			return {
				stdout: [head("needs-foreground", FOREGROUND[outcome.action])],
				stderr: [],
			};
		case "Failed": {
			const operation = operationOf(outcome.operation);
			const subject = topic === NO_TOPIC ? "" : ` ${topic}`;
			return {
				stdout: [`${name}failed${subject} (${operation})`],
				stderr: [`${name}failed${subject} (${operation}): ${oneLine(outcome.message)}`],
			};
		}
		case "Dropped":
			return {
				stdout: [
					head(
						"dropped",
						Option.match(outcome.patch, {
							onNone: () =>
								`the pull request was left open${outcome.unsaved === true ? "; its commit could not be read, so nothing was saved" : ""}`,
							onSome: (path) =>
								`the pull request was left open; its change is saved as ${patch(path)}${
									outcome.from === undefined
										? ""
										: `, read from commit ${commitOf(outcome.from).slice(0, 12)}, which okfit did not make: check that it is yours`
								}`,
						}),
					),
				],
				stderr: [],
			};
		case "Restored":
			return {
				stdout: [
					outcome.paths.length === 0
						? head("nothing to restore", "the files hold the pull request's whole change")
						: head(
								"restored",
								`what the pull request changes is back in ${outcome.paths.map(pathIn).join(", ")}; check it before you submit`,
							),
				],
				stderr: [],
			};
	}
};

/** What a run that finished an earlier, stopped one says about the edits it put back. */
const putBackLine = (paths: string): string =>
	`edits an earlier run had set aside when it stopped are back in: ${paths}`;

const humanSettled = (report: Extract<SettleReport, { _tag: "Settled" }>, view: SettleView): HumanSettle => {
	const checkout = report.checkout;
	const name = checkout === "" ? "" : `${oneLine(checkout)}: `;
	const here = checkout === "" ? "" : ` ${oneLine(checkout)}`;
	const at = placed(view, checkout);
	const { path: pathIn, patch } = at;
	const paths = (list: ReadonlyArray<string>) => list.map(pathIn).join(", ");
	const patches = (list: ReadonlyArray<string>) =>
		list
			.map(
				(item) =>
					`${patch(item)}${Option.match(backupTopic(item), { onNone: () => "", onSome: (topic) => ` for ${topic}` })}`,
			)
			.join(", ");
	const together = [...new Set(report.outcomes.filter(isDroppedTogether).map((outcome) => topicOf(outcome.topic)))];
	// The rows that share a drop come first: while one of them stays, another entry's command may be refused.
	const ordered = [...report.outcomes].sort((a, b) => Number(isDroppedTogether(b)) - Number(isDroppedTogether(a)));
	const parts = ordered.map((outcome) => humanOutcome(outcome, name, here, together, at));
	// A command several outcomes ask for is printed once, under the last of them.
	const lastNext = (line: string, index: number) => !parts.slice(index + 1).some(({ next }) => next.includes(line));
	const behind = positive(report.behind);
	return {
		stdout: [
			...(report.putBack === undefined ? [] : [`${name}${putBackLine(paths(report.putBack))}`]),
			...parts.flatMap((part, index) => [...part.stdout, ...part.next.filter((line) => lastNext(line, index))]),
			...(report.conflicted.length === 0 ? [] : [`${name}conflict markers in: ${paths(report.conflicted)}`]),
			...(report.unapplied.length === 0
				? []
				: [
						`${name}saved, check it: ${paths(report.unapplied)} (okfit could not confirm the edit is fully in the working tree; the saved patch holds it)`,
					]),
			...(report.saved.length === 0 ? [] : [`${name}saved by this run: ${patches(report.saved)} (${APPLY})`]),
			...(report.leftover.length === 0
				? []
				: [`${name}backups left behind: ${patches(report.leftover)} (${MAY_HOLD})`]),
			...(report.overwrittenGenerated.length === 0
				? []
				: [`${name}generated files whose working edits were replaced: ${paths(report.overwrittenGenerated)}`]),
			...(behind === 0 ? [] : [`${name}${behind} commit${behind === 1 ? "" : "s"} behind the followed branch`]),
			...(report.pinDrift
				? [`${name}the checkout differs from the commit this project pins; run okfit bundles update${here}`]
				: []),
		],
		stderr: parts.flatMap((part) => part.stderr),
	};
};

const humanReport = (report: SettleReport, view: SettleView): HumanSettle => {
	switch (report._tag) {
		case "Settled":
			return humanSettled(report, view);
		case "Busy":
			return { stdout: [`${oneLine(report.checkout)}: busy: another okfit run holds this checkout`], stderr: [] };
		case "Refused": {
			const name = report.checkout === "" ? "" : `${oneLine(report.checkout)}: `;
			const code = isRefusalCode(report.code) ? report.code : "unknown";
			return {
				stdout: [`${name}refused (${code})`],
				stderr: [`${name}refused (${code}): ${oneLine(report.message)}`],
			};
		}
	}
};

/**
 * The human lines of a run: okfit's own text on `stdout` (one line per outcome, then the checkout's own notes), and the
 * diagnostic detail of a failed step or a refusal on `stderr`. No report is "nothing in flight".
 *
 * @internal
 */
export const humanSettle = (reports: ReadonlyArray<SettleReport>, view: SettleView = {}): HumanSettle => {
	if (reports.length === 0) return { stdout: ["nothing in flight"], stderr: [] };
	const parts = reports.map((report) => humanReport(report, view));
	return { stdout: parts.flatMap((part) => part.stdout), stderr: parts.flatMap((part) => part.stderr) };
};

/**
 * What `okfit bundles submit --format json` adds as `settled` when the settle step a submit runs first did something to
 * the checkout: the pull requests it `landed` and `withdrew` (`topic`, `pr`, and a withdrawn change's `patch`), and the
 * `saved`, `unapplied`, `leftover` and `conflicted` lists, each value checked and placed as a settle row's.
 * `overwritten_generated`, only when there is one, lists the generated files whose working edits the step's move
 * replaced. `outside`, only when there is one, lists the conflict paths the submit no longer waits for, since they lead
 * out of the checkout.
 *
 * @internal
 */
export const SettledStep = Schema.Struct({
	landed: Schema.Array(Schema.Struct({ topic: Schema.String, pr: Schema.Number })),
	withdrawn: Schema.Array(Schema.Struct({ topic: Schema.String, pr: Schema.Number, patch: Schema.String })),
	saved: Schema.Array(Schema.String),
	unapplied: Schema.Array(Schema.String),
	leftover: Schema.Array(Schema.String),
	conflicted: Schema.Array(Schema.String),
	overwritten_generated: Schema.optionalKey(Schema.Array(Schema.String)),
	outside: Schema.optionalKey(Schema.Array(Schema.String)),
	/** Only when an earlier run stopped with edits set aside: the files the step put them back into. */
	put_back: Schema.optionalKey(Schema.Array(Schema.String)),
});
/** @internal */
export type SettledStep = typeof SettledStep.Type;

/**
 * The `settled` object of a submit row: the settle step's notes through the settle report's own checks.
 *
 * @internal
 */
export const settledStepRow = (checkout: string, step: SubmitSettled, view: SettleView = {}): SettledStep => {
	const { path, patch } = placed(view, checkout);
	return {
		landed: step.landed.map(({ topic, pr }) => ({ topic: topicOf(topic), pr: positive(pr) })),
		withdrawn: step.withdrawn.map((item) => ({
			topic: topicOf(item.topic),
			pr: positive(item.pr),
			patch: patch(item.patch),
		})),
		saved: step.saved.map(patch),
		unapplied: step.unapplied.map(path),
		leftover: step.leftover.map(patch),
		conflicted: step.conflicted.map(path),
		...(step.overwrittenGenerated.length === 0 ? {} : { overwritten_generated: step.overwrittenGenerated.map(path) }),
		...(step.outside === undefined ? {} : { outside: step.outside.map(path) }),
		...(step.putBack === undefined ? {} : { put_back: step.putBack.map(path) }),
	};
};

/** The line for the conflict paths a submit no longer waits for, none when there is none. */
const outsideLines = (checkout: string, outside: ReadonlyArray<string>, view: SettleView): ReadonlyArray<string> => {
	if (outside.length === 0) return [];
	const { path } = placed(view, checkout);
	const lead = outside.length === 1 ? "it leads" : "they lead";
	return [
		`${oneLine(checkout)}: no longer waiting for a conflict in: ${outside.map(path).join(", ")} (${lead} out of the checkout)`,
	];
};

/**
 * The lines a submit prints under its own for what its settle step did, in the settle report's wording: a landed and a
 * withdrawn pull request each, then the conflicted, unapplied ("saved, check it"), saved, leftover and
 * replaced generated files lists, and last the conflict paths the submit no longer waits for because they lead out of
 * the checkout.
 *
 * @internal
 */
export const settledStepLines = (
	checkout: string,
	step: SubmitSettled,
	view: SettleView = {},
): ReadonlyArray<string> => [
	...humanSettled(
		{
			_tag: "Settled",
			checkout,
			outcomes: [
				...step.landed.map(({ topic, pr }): SettleOutcome => ({ _tag: "Landed", topic, pr })),
				...step.withdrawn.map(({ topic, pr, patch }): SettleOutcome => ({ _tag: "Withdrawn", topic, pr, patch })),
			],
			behind: 0,
			pinDrift: false,
			onFollowed: false,
			conflicted: step.conflicted,
			saved: step.saved,
			unapplied: step.unapplied,
			leftover: step.leftover,
			overwrittenGenerated: step.overwrittenGenerated,
			...(step.putBack === undefined ? {} : { putBack: step.putBack }),
		},
		view,
	).stdout,
	...outsideLines(checkout, step.outside ?? [], view),
];
