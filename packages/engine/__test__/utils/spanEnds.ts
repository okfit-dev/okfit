import type { CapturedSpan } from "@effected/plugin/testing";
import type { Exit } from "effect";
import { Tracer } from "effect";

/** A span that counts the calls made to `end`, and tells `onEnd` its name first: the core span ignores a second call. */
class CountingSpan extends Tracer.NativeSpan {
	ends = 0;
	onEnd: ((name: string) => void) | undefined;

	override end(endTime: bigint, exit: Exit.Exit<unknown, unknown>): void {
		this.ends += 1;
		this.onEnd?.(this.name);
		super.end(endTime, exit);
	}
}

/** One span a program started, as much of the kit's `CapturedSpan` as a counting test reads: a `SpanCapture` span fits it. */
export type EndedSpan = Pick<CapturedSpan, "name" | "timesEnded" | "outcome" | "attributes">;

const outcomeOf = (span: Tracer.NativeSpan): EndedSpan["outcome"] => {
	if (span.status._tag !== "Ended") return "unended";
	const { exit } = span.status;
	if (exit._tag === "Success") return "success";
	if (exit.cause.reasons.some((reason) => reason._tag === "Fail")) return "failure";
	if (exit.cause.reasons.some((reason) => reason._tag === "Die")) return "defect";
	return "interrupt";
};

/** A counting tracer and a read of the spans it was asked for. */
export interface EndCounter {
	readonly tracer: Tracer.Tracer;
	readonly spans: () => ReadonlyArray<EndedSpan>;
}

/**
 * A tracer whose spans count their `end` calls and tell `onEnd` their name first, which the kit's `SpanCapture` has no
 * hook for: `onEnd` runs inside each span's `end`, before it records the end, so a test uses it to land an interruption
 * at a chosen point. Without that need, run the program under `SpanCapture.run`, whose spans carry `timesEnded`.
 */
export const makeEndCounter = (onEnd?: (name: string) => void): EndCounter => {
	const started: Array<CountingSpan> = [];
	return {
		tracer: Tracer.make({
			span: (options) => {
				const span = new CountingSpan(options);
				span.onEnd = onEnd;
				started.push(span);
				return span;
			},
		}),
		spans: () =>
			started.map((span) => ({
				name: span.name,
				timesEnded: span.ends,
				outcome: outcomeOf(span),
				attributes: new Map(span.attributes),
			})),
	};
};
