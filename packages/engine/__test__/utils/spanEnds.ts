import type { Exit } from "effect";
import { Effect, Tracer } from "effect";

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

/** How a span ended, as the kit's `SpanCapture` names it. */
export type EndedAs = "success" | "failure" | "defect" | "interrupt" | "unended";

/** One span a program started: its name, how many times `end` was called, how it ended and what it recorded. */
export interface EndedSpan {
	readonly name: string;
	readonly ends: number;
	readonly outcome: EndedAs;
	readonly attributes: ReadonlyMap<string, unknown>;
}

const outcomeOf = (span: Tracer.NativeSpan): EndedAs => {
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
 * A tracer whose spans count their `end` calls, which the kit's `SpanCapture` cannot answer: use it for "ended exactly
 * once" and keep `SpanCapture` for names, parents and attributes. `onEnd` runs inside each span's `end`, before it
 * records the end, with the span's name: a test uses it to land an interruption at a chosen point.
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
				ends: span.ends,
				outcome: outcomeOf(span),
				attributes: new Map(span.attributes),
			})),
	};
};

/** Runs `program` under a counting tracer and answers its exit with the spans it started. */
export const runCountingEnds = <A, E, R>(program: Effect.Effect<A, E, R>) =>
	Effect.suspend(() => {
		const counter = makeEndCounter();
		return Effect.exit(program).pipe(
			Effect.withTracer(counter.tracer),
			Effect.map((exit) => ({ exit, spans: counter.spans() })),
		);
	});
