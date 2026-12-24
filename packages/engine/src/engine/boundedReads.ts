import type { Duration } from "effect";
import { Effect, Fiber, Option } from "effect";

/**
 * Reads that are waited for a bounded time.
 *
 * @internal
 */
export interface BoundedReads {
	/**
	 * Runs `read` and answers its value, or `None` when it took longer than the limit. `key` names what is read: while a
	 * read of it that ran over is still under way, the next one answers `None` at once and starts nothing. Without a
	 * limit it is `read` itself.
	 */
	readonly run: <A, R>(key: string, read: Effect.Effect<A, never, R>) => Effect.Effect<Option.Option<A>, never, R>;
	/** Whether a read of `key` ran over and is still under way. */
	readonly isLate: (key: string) => boolean;
	/** Interrupts every read still under way and waits for none. */
	readonly abandon: () => void;
}

/** A read that began and has not ended, and whether whoever asked for it stopped waiting because it ran over. */
interface UnderWay {
	readonly fiber: Fiber.Fiber<unknown>;
	late: boolean;
}

/**
 * Builds {@link BoundedReads}. For serial use: one `run` at a time.
 *
 * @remarks
 * A read runs on a fiber of its own, and only the wait for it is bounded. An operating system read cannot be cancelled,
 * and one inside an acquisition does not even let its fiber be interrupted, so a timeout on the read itself could wait as
 * long as the read. A read that runs over is left to end by itself and its answer is dropped: it must therefore change
 * nothing but what it answers. Leaving it is also how the next `run` knows that it has not ended. A stalled mount holds
 * one thread of the process's small I/O pool for each read, and a new one on every event would soon stop every other
 * read of the process.
 *
 * The wait is interruptible even where the caller is not, so a caller that must not be interrupted while it applies a
 * read can still be stopped while it waits for one.
 *
 * @internal
 */
export const makeBoundedReads = (limit: Duration.Input | undefined): BoundedReads => {
	const underWay = new Map<string, UnderWay>();
	const run: BoundedReads["run"] = (key, read) => {
		if (limit === undefined) return Effect.asSome(read);
		return Effect.uninterruptible(
			Effect.gen(function* () {
				const before = underWay.get(key);
				if (before?.late === true) return Option.none();
				// One that a caller was interrupted waiting for: it ends first, so there is never more than one.
				const next = before === undefined ? read : Effect.andThen(Fiber.await(before.fiber), read);
				const fiber = yield* Effect.forkDetach(next, { startImmediately: true });
				const own: UnderWay = { fiber, late: false };
				underWay.set(key, own);
				fiber.addObserver(() => {
					if (underWay.get(key) === own) underWay.delete(key);
				});
				const answer = yield* Effect.interruptible(Effect.timeoutOption(Fiber.join(fiber), limit)).pipe(
					Effect.onInterrupt(() => Effect.sync(() => fiber.interruptUnsafe())),
				);
				own.late = Option.isNone(answer);
				return answer;
			}),
		);
	};
	return {
		run,
		isLate: (key) => underWay.get(key)?.late === true,
		abandon: () => {
			for (const { fiber } of underWay.values()) fiber.interruptUnsafe();
		},
	};
};
