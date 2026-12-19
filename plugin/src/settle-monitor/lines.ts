import { isRecord } from "../guard/roots.js";
import { CHECKOUT_NAME, isTopic } from "../stop/record.js";

/**
 * The lines the settle monitor prints. The monitor's stdout reaches the model as a notification, so every line is
 * composed here from fixed phrases and three validated values: a checkout name (one `okfit context` reported, in
 * okfit's name shape), a topic (okfit's slug shape) and a pull request number (a positive safe integer), and chosen by
 * the row's status and its `next` word (one of four fixed words, any other value read as `settle`). Nothing else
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

const settleCommand = (checkout: string): string => `run okfit bundles settle ${checkout}`;

/** The four `next` words settle decides; a row's `next` that is not one of them reads as `settle`. */
type Next = "submit" | "drop" | "settle" | "none";
const NEXT: ReadonlySet<unknown> = new Set<Next>(["submit", "drop", "settle", "none"]);
const nextOf = (value: unknown): Next => (NEXT.has(value) ? (value as Next) : "settle");

/** What a needs-resolution entry is told to do, by its `next` word alone. */
const resolutionStep = (next: Next, topic: string, checkout: string): string =>
	next === "submit"
		? `resolve it, then run okfit bundles submit ${checkout} --topic ${topic} --title "<text>"`
		: next === "drop"
			? `a submit cannot fix it; dropping it is the user's call: okfit bundles settle ${checkout} --drop ${topic}`
			: settleCommand(checkout);

const FOREGROUND = {
	land: (topic: string, checkout: string, pr: number) =>
		`okfit: the pull request for ${topic} in ${checkout} merged (#${pr}); ${settleCommand(checkout)}`,
	withdraw: (topic: string, checkout: string, pr: number) =>
		`okfit: the pull request for ${topic} in ${checkout} was closed (#${pr}); ${settleCommand(checkout)}`,
	resolve: (topic: string, checkout: string, pr: number) =>
		`okfit: the pull request for ${topic} in ${checkout} (#${pr}) conflicts with the followed branch; ${settleCommand(checkout)}`,
	sign: (topic: string, checkout: string, pr: number) =>
		`okfit: the repair for ${topic} in ${checkout} (#${pr}) needs a signature okfit cannot make in the background; ${settleCommand(checkout)}`,
	finish: (topic: string, checkout: string, pr: number) =>
		`okfit: an earlier update's checkout move for ${topic} in ${checkout} (#${pr}) is unfinished; ${settleCommand(checkout)}`,
} as const satisfies Record<string, (topic: string, checkout: string, pr: number) => string>;

type ForegroundAction = keyof typeof FOREGROUND;

const isForegroundAction = (value: unknown): value is ForegroundAction =>
	typeof value === "string" && Object.hasOwn(FOREGROUND, value);

/** The verdict on one outcome row of a settled checkout, or `undefined` for a row that is not the expected shape. */
const verdictOf = (checkout: string, row: unknown): { topic: string; verdict: Verdict } | undefined => {
	if (!isRecord(row) || typeof row.status !== "string" || typeof row.topic !== "string" || !isTopic(row.topic)) {
		return undefined;
	}
	const topic = row.topic;
	const quiet = (state: string) => ({ topic, verdict: { state, line: undefined } });
	if (row.status === "failed") {
		return {
			topic,
			verdict: {
				state: "failed",
				line: `okfit: okfit could not settle ${topic} in ${checkout}; ${settleCommand(checkout)}`,
			},
		};
	}
	if (!isPr(row.pr)) return undefined;
	const pr = row.pr;
	const state = (kind: string) => `${kind}:${pr}`;
	switch (row.status) {
		case "needs-foreground":
			return isForegroundAction(row.action)
				? {
						topic,
						verdict: {
							state: state(`needs-foreground:${row.action}`),
							line: FOREGROUND[row.action](topic, checkout, pr),
						},
					}
				: quiet(state("needs-foreground"));
		case "repaired":
			return {
				topic,
				verdict: {
					state: state("repaired"),
					line: `okfit: okfit rebuilt the pull request for ${topic} in ${checkout} (#${pr}) on the followed branch and pushed it`,
				},
			};
		case "needs-resolution": {
			const next = nextOf(row.next);
			return {
				topic,
				verdict: {
					state: state(`needs-resolution:${next}`),
					line: `okfit: the pull request for ${topic} in ${checkout} (#${pr}) needs your resolution; ${resolutionStep(next, topic, checkout)}`,
				},
			};
		}
		case "waiting":
			return row.on === "approval"
				? {
						topic,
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
	const next = new Map<string, string>();
	for (const report of reports.slice(0, MAX_ROWS)) {
		if (!isRecord(report) || report.status !== "settled" || !Array.isArray(report.outcomes)) continue;
		const checkout = report.checkout;
		if (typeof checkout !== "string" || !CHECKOUT_NAME.test(checkout) || !allowed.has(checkout)) continue;
		for (const row of (report.outcomes as ReadonlyArray<unknown>).slice(0, MAX_OUTCOMES)) {
			if (next.size >= MAX_ENTRIES) break;
			const found = verdictOf(checkout, row);
			if (found === undefined) continue;
			const key = `${checkout}/${found.topic}`;
			next.set(key, found.verdict.state);
			if (found.verdict.line !== undefined && previous.get(key) !== found.verdict.state) lines.push(found.verdict.line);
		}
	}
	return { lines, next };
};
