import { isRecord } from "../guard/roots.js";
import { CHECKOUT_NAME, isTopic } from "../stop/record.js";

/**
 * The lines the settle monitor prints. The monitor's stdout reaches the model as a notification, so every line is
 * composed here from fixed phrases and three validated values: a checkout name (one `okfit context` reported, in
 * okfit's name shape), a topic (okfit's slug shape, or `#<n>`, an entry's position, for an entry settle could not
 * read, or empty for a failure of the checkout itself) and a pull request number (a positive safe integer), and chosen
 * by the row's status and its `next` word (one of four fixed words, any other value read as `settle`). Nothing else
 * of the settle document ever reaches a line: not a reason, a path, a check name, an operation, a message or any key
 * this module does not name. An entry that fails validation prints nothing.
 */

const MAX_ROWS = 200;
const MAX_OUTCOMES = 1000;
const MAX_ENTRIES = 1000;

/** What the monitor says about one entry, or `undefined` when it has nothing to say: the line and the state it stands for. */
interface Verdict {
	readonly state: string;
	readonly line: string | undefined;
}

const isPr = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/**
 * How a line shows a pull request number, or `undefined` for one it must not say anything about. `0` is what settle's
 * document holds when it knows none (a commit of an update whose entry is gone, an entry with no pull request
 * recorded): such a row still needs the user, so its line goes without a number.
 */
const numberOf = (value: unknown): string | undefined => (value === 0 ? "" : isPr(value) ? ` (#${value})` : undefined);

const settleCommand = (checkout: string): string => `run okfit bundles settle ${checkout}`;

/** The four `next` words settle decides; a row's `next` that is not one of them reads as `settle`. */
type Next = "submit" | "drop" | "settle" | "none";
const NEXT: ReadonlySet<unknown> = new Set<Next>(["submit", "drop", "settle", "none"]);
const nextOf = (value: unknown): Next => (NEXT.has(value) ? (value as Next) : "settle");

/**
 * What a row's `topic` names, once validated: an entry by its topic (okfit's slug shape), an entry settle could not
 * read by its 1-based position in the record (`#<n>`, what `--drop` takes for it), or no entry at all (a failure of the
 * checkout itself, such as the fetch, whose topic is empty).
 */
type Subject =
	| { readonly kind: "topic"; readonly topic: string }
	| { readonly kind: "position"; readonly position: string }
	| { readonly kind: "none" };

const POSITION = /^#[1-9][0-9]{0,8}$/;

const subjectOf = (topic: string): Subject | undefined =>
	topic === ""
		? { kind: "none" }
		: isTopic(topic)
			? { kind: "topic", topic }
			: POSITION.test(topic)
				? { kind: "position", position: topic }
				: undefined;

/** How a line names an entry: its topic, or `entry <n>` for one known only by its position. */
const entryOf = (subject: Subject): string =>
	subject.kind === "topic" ? subject.topic : subject.kind === "position" ? `entry ${subject.position.slice(1)}` : "";

/** Whether a row asks for a drop, its other fields unread. */
const asksForDrop = (row: unknown): boolean =>
	isRecord(row) && row.status === "needs-resolution" && nextOf(row.next) === "drop";

/**
 * What a needs-resolution entry is told to do, by its `next` word alone. Dropping is advised, never ordered: it is the
 * user's call. A `drop` reaches here only for the one such entry of its checkout: with several, one drop alone may be
 * refused, so the caller passes `settle`, whose output gives the commands in the order to run them.
 */
const resolutionStep = (next: Next, subject: Subject, checkout: string): string => {
	if (next === "submit" && subject.kind === "topic") {
		return `resolve it, then run okfit bundles submit ${checkout} --topic ${subject.topic} --title "<text>"`;
	}
	// The reason is not told here (an unfinished checkout move reads as any other), so every drop line says how to see it first.
	const advice = `a submit cannot fix it; ${settleCommand(checkout)} to see why, or dropping it is the user's call:`;
	if (next === "drop" && subject.kind === "topic") {
		return `${advice} okfit bundles settle ${checkout} --drop ${subject.topic}`;
	}
	if (next === "drop" && subject.kind === "position") {
		return `${advice} okfit bundles settle ${checkout} --drop '${subject.position}'`;
	}
	return settleCommand(checkout);
};

/** What each foreground action says; `pr` is {@link numberOf}'s text. */
const FOREGROUND = {
	land: (topic: string, checkout: string, pr: string) =>
		`okfit: the pull request for ${topic} in ${checkout} merged${pr}; ${settleCommand(checkout)}`,
	withdraw: (topic: string, checkout: string, pr: string) =>
		`okfit: the pull request for ${topic} in ${checkout} was closed${pr}; ${settleCommand(checkout)}`,
	resolve: (topic: string, checkout: string, pr: string) =>
		`okfit: the pull request for ${topic} in ${checkout}${pr} conflicts with the followed branch; ${settleCommand(checkout)}`,
	sign: (topic: string, checkout: string, pr: string) =>
		`okfit: the repair for ${topic} in ${checkout}${pr} needs a signature okfit cannot make in the background; ${settleCommand(checkout)}`,
	finish: (topic: string, checkout: string, pr: string) =>
		`okfit: an earlier update's checkout move for ${topic} in ${checkout}${pr} is unfinished; ${settleCommand(checkout)}`,
} as const satisfies Record<string, (topic: string, checkout: string, pr: string) => string>;

type ForegroundAction = keyof typeof FOREGROUND;

const isForegroundAction = (value: unknown): value is ForegroundAction =>
	typeof value === "string" && Object.hasOwn(FOREGROUND, value);

/** The verdict on one outcome row of a settled checkout, or `undefined` for a row that is not the expected shape. */
const verdictOf = (
	checkout: string,
	row: unknown,
	manyDrops: boolean,
): { key: string; verdict: Verdict } | undefined => {
	if (!isRecord(row) || typeof row.status !== "string" || typeof row.topic !== "string") return undefined;
	const subject = subjectOf(row.topic);
	if (subject === undefined) return undefined;
	const key = `${checkout}/${row.topic}`;
	if (row.status === "failed") {
		const where = subject.kind === "none" ? checkout : `${entryOf(subject)} in ${checkout}`;
		return {
			key,
			verdict: { state: "failed", line: `okfit: okfit could not settle ${where}; ${settleCommand(checkout)}` },
		};
	}
	if (row.status === "needs-resolution" && subject.kind === "position") {
		const number = numberOf(row.pr);
		if (number === undefined) return undefined;
		const next = nextOf(row.next);
		return {
			key,
			verdict: {
				state: `needs-resolution:${next}:${row.pr}`,
				line: `okfit: the pull request${number} for ${entryOf(subject)} in ${checkout} needs your resolution; ${resolutionStep(manyDrops && next === "drop" ? "settle" : next, subject, checkout)}`,
			},
		};
	}
	if (row.status === "needs-foreground" && subject.kind !== "none") {
		const number = numberOf(row.pr);
		// Only an unfinished move stands for something with no topic: a commit, or an entry settle could not read.
		if (number === undefined || (subject.kind === "position" && row.action !== "finish")) return undefined;
		const known = isForegroundAction(row.action) ? row.action : undefined;
		return {
			key,
			verdict: {
				state: `needs-foreground${known === undefined ? "" : `:${known}`}:${row.pr}`,
				line: known === undefined ? undefined : FOREGROUND[known](entryOf(subject), checkout, number),
			},
		};
	}
	// Every other status is about an entry settle read: one with a topic.
	if (subject.kind !== "topic") return undefined;
	const topic = subject.topic;
	const quiet = (state: string) => ({ key, verdict: { state, line: undefined } });
	if (row.status === "needs-resolution") {
		const number = numberOf(row.pr);
		if (number === undefined) return undefined;
		const next = nextOf(row.next);
		return {
			key,
			verdict: {
				state: `needs-resolution:${next}:${row.pr}`,
				line: `okfit: the pull request for ${topic} in ${checkout}${number} needs your resolution; ${resolutionStep(manyDrops && next === "drop" ? "settle" : next, subject, checkout)}`,
			},
		};
	}
	if (!isPr(row.pr)) return undefined;
	const pr = row.pr;
	const state = (kind: string) => `${kind}:${pr}`;
	switch (row.status) {
		case "repaired":
			return {
				key,
				verdict: {
					state: state("repaired"),
					line: `okfit: okfit rebuilt the pull request for ${topic} in ${checkout} (#${pr}) on the followed branch and pushed it`,
				},
			};
		case "waiting":
			return row.on === "approval"
				? {
						key,
						verdict: {
							state: state("waiting:approval"),
							line: `okfit: the pull request for ${topic} in ${checkout} (#${pr}) is waiting for a review`,
						},
					}
				: quiet(state("waiting"));
		case "requeued":
		case "landed":
		case "withdrawn":
		case "dropped":
		case "restored":
			return quiet(state(row.status));
		default:
			return undefined;
	}
};

/**
 * The lines to print for a change from the previous poll's statuses to this one's, and the statuses to remember.
 *
 * `reports` is the `checkouts` array of the `okfit bundles settle --format json` document, untrusted; `allowed` is the
 * checkout names `okfit context` reported (the document's own `checkout` field is never trusted on its own). The key of
 * an entry is `<checkout>/<topic>`; its state includes the pull request number, so a new pull request for a topic is a
 * change. A line prints when its entry's state differs from `previous`'s. Pure.
 */
export const linesFor = (
	previous: ReadonlyMap<string, string>,
	reports: ReadonlyArray<unknown>,
	allowed: ReadonlySet<string>,
): { readonly lines: ReadonlyArray<string>; readonly next: ReadonlyMap<string, string> } => {
	const lines: Array<string> = [];
	const printed = new Set<string>();
	const next = new Map<string, string>();
	for (const report of reports.slice(0, MAX_ROWS)) {
		if (!isRecord(report) || report.status !== "settled" || !Array.isArray(report.outcomes)) continue;
		const checkout = report.checkout;
		if (typeof checkout !== "string" || !CHECKOUT_NAME.test(checkout) || !allowed.has(checkout)) continue;
		const outcomes: ReadonlyArray<unknown> = report.outcomes;
		const manyDrops = outcomes.filter(asksForDrop).length > 1;
		for (const row of outcomes.slice(0, MAX_OUTCOMES)) {
			if (next.size >= MAX_ENTRIES) break;
			const found = verdictOf(checkout, row, manyDrops);
			if (found === undefined) continue;
			next.set(found.key, found.verdict.state);
			const line = found.verdict.line;
			// One line per distinct text in a poll: two rows that read the same (a checkout-level failure listed twice) say it once.
			if (line !== undefined && previous.get(found.key) !== found.verdict.state && !printed.has(line)) {
				printed.add(line);
				lines.push(line);
			}
		}
	}
	return { lines, next };
};
