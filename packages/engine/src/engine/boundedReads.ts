import { Clock, Duration, Effect, Exit, Fiber, Option } from "effect";

/**
 * The reads of one event, which share one limit.
 *
 * @internal
 */
export interface EventReads {
	/**
	 * Runs `read` and answers its value, or `None` when it could not be read: the event's limit has passed, a read of
	 * `key` that ran over is still under way, or as many reads are under way as there may be. In the last two cases, and
	 * once the limit has passed, nothing is started. `part` is the share of the limit this read may wait until, the whole
	 * of it by default. Without a limit it is `read` itself.
	 */
	readonly run: <A, R>(
		key: string,
		read: Effect.Effect<A, never, R>,
		part?: number,
	) => Effect.Effect<Option.Option<A>, never, R>;
	/**
	 * Whether `read` ends within the event's limit, for a file that several others may wait for too: the ones that come
	 * later find it late under the same `key` and start nothing. Without a limit it is `true` and nothing is read.
	 */
	readonly answers: <A, R>(key: string, read: Effect.Effect<A, never, R>) => Effect.Effect<boolean, never, R>;
	/**
	 * Runs `body` for each of `items`, a few at once so that one which does not answer leaves room for the others, or one
	 * after another without a limit. An interrupt ends it even in a fiber that is not interruptible.
	 */
	readonly each: <I, R>(
		items: Iterable<I>,
		body: (item: I) => Effect.Effect<void, never, R>,
	) => Effect.Effect<void, never, R>;
}

/**
 * Reads that are waited for a bounded time.
 *
 * @internal
 */
export interface BoundedReads {
	/** Begins an event: the limit of its reads counts from here. */
	readonly begin: Effect.Effect<EventReads>;
	/** Whether a read of `key` ran over and is still under way. */
	readonly isLate: (key: string) => boolean;
	/** Interrupts every read still under way and waits for none. */
	readonly abandon: () => void;
}

/** A read that began and has not ended, and whether whoever asked for it stopped waiting. */
interface UnderWay {
	readonly fiber: Fiber.Fiber<unknown>;
	left: boolean;
	late: boolean;
}

/**
 * How many reads may be under way at once, those that ran over included. Node reads files with four threads unless told
 * otherwise, and a read on a mount that does not answer holds one until the mount does, so one is always left for the
 * documents.
 */
const MOST_UNDER_WAY = 3;

/** How many folders of one event are read at once: one fewer, so an event whose folders all stall leaves the next one a read. */
const AT_ONCE = MOST_UNDER_WAY - 1;

/**
 * Builds {@link BoundedReads}. `onLateEnd` is called when a read that nobody waits for any more has ended, once for each
 * and never after `abandon`.
 *
 * @remarks
 * A read runs on a fiber of its own, and only the wait for it is bounded. An operating system read cannot be cancelled,
 * and one inside an acquisition does not even let its fiber be interrupted, so a timeout on the read itself could wait as
 * long as the read. A read that runs over is left to end by itself and its answer is dropped: it must therefore change
 * nothing but what it answers. Leaving it is also how the next `run` knows that it has not ended.
 *
 * The wait is interruptible even where the caller is not, so a caller that must not be interrupted while it applies a
 * read can still be stopped while it waits for one.
 *
 * @internal
 */
export const makeBoundedReads = (limit: Duration.Input | undefined, onLateEnd: () => void = () => {}): BoundedReads => {
	const underWay = new Map<string, UnderWay>();
	let abandoned = false;
	// An infinite limit is none.
	const allowed = limit === undefined ? undefined : Option.getOrUndefined(Duration.toNanos(limit));

	const unlimited: EventReads = {
		run: (_key, read) => Effect.asSome(read),
		answers: () => Effect.succeed(true),
		each: (items, body) => Effect.forEach(items, body, { discard: true }),
	};

	/** `began` is a reading of the monotonic clock. */
	const eventReads = (allowed: bigint, began: bigint): EventReads => {
		const run: EventReads["run"] = (key, read, part = 1) =>
			Effect.uninterruptible(
				Effect.gen(function* () {
					const spent = (yield* Clock.monotonicTimeNanos) - began;
					const remaining = BigInt(Math.round(Number(allowed) * part)) - spent;
					const before = underWay.get(key);
					if (remaining <= 0n || before?.late === true) return Option.none();
					if (before === undefined && underWay.size >= MOST_UNDER_WAY) return Option.none();
					// One that a caller was interrupted waiting for: it ends first, so there is never more than one.
					const next = before === undefined ? read : Effect.andThen(Fiber.await(before.fiber), read);
					const fiber = yield* Effect.forkDetach(next, { startImmediately: true });
					const own: UnderWay = { fiber, left: false, late: false };
					underWay.set(key, own);
					fiber.addObserver(() => {
						if (underWay.get(key) === own) underWay.delete(key);
						if (own.left && !abandoned) onLateEnd();
					});
					const answer = yield* Effect.interruptible(
						Effect.timeoutOption(Fiber.join(fiber), Duration.nanos(remaining)),
					).pipe(
						Effect.onInterrupt(() =>
							Effect.sync(() => {
								own.left = true;
								fiber.interruptUnsafe();
							}),
						),
					);
					if (Option.isSome(answer)) return answer;
					// It can end between the limit and here, and then nothing would say so later.
					const over = fiber.pollUnsafe();
					if (over !== undefined && Exit.isSuccess(over)) return Option.some(over.value);
					own.left = true;
					own.late = true;
					return Option.none();
				}),
			);
		return {
			run,
			answers: (key, read) => Effect.map(run(key, read), Option.isSome),
			each: (items, body) => Effect.interruptible(Effect.forEach(items, body, { concurrency: AT_ONCE, discard: true })),
		};
	};

	return {
		begin:
			allowed === undefined
				? Effect.succeed(unlimited)
				: Effect.map(Clock.monotonicTimeNanos, (began) => eventReads(allowed, began)),
		isLate: (key) => underWay.get(key)?.late === true,
		abandon: () => {
			abandoned = true;
			for (const { fiber } of underWay.values()) fiber.interruptUnsafe();
		},
	};
};
