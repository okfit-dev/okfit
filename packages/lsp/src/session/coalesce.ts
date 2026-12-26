import { Clock, Duration, Effect, Fiber, Scope } from "effect";

/**
 * Gathers the paths of a burst of file-change events and hands them over once, after the burst has been quiet or has lasted too long.
 *
 * @internal
 */
export interface Coalescer {
	/** Adds `paths` to what is pending and restarts the quiet period. */
	readonly offer: (paths: ReadonlyArray<string>) => Effect.Effect<void>;
	/** Forgets what is pending and ends the quiet period that was running, delivering nothing; a no-op when nothing is. Shutdown uses it. */
	readonly discard: Effect.Effect<void>;
}

/**
 * A {@link Coalescer} that calls `deliver` with every distinct path offered since the last delivery once `quiet` has passed
 * with no new offer, or `maxWait` since the burst began. A profile's module is rewritten by the tools that build it as a run of change events, and each one that
 * reached the engine would load the module again: a process holds every module version it imports.
 *
 * @remarks
 * `deliver` runs in a fiber the scope owns, never interrupted by a later offer: an offer that arrives while it runs is the
 * start of the next burst. A burst still gathering when the scope ends is not delivered; `discard` drops it earlier. An offer that arrives while the quiet period is running restarts it, but never past
 * `maxWait` after the first offer of the burst: a burst that never quiets is delivered then, and the offers after it start another.
 *
 * @internal
 */
export const makeCoalescer = (
	wait: { readonly quiet: Duration.Input; readonly maxWait: Duration.Input },
	deliver: (paths: ReadonlyArray<string>) => Effect.Effect<void>,
): Effect.Effect<Coalescer, never, Scope.Scope> =>
	Effect.gen(function* () {
		const scope = yield* Scope.Scope;
		let pending = new Set<string>();
		let timer: Fiber.Fiber<void> | undefined;
		/** When the burst that is gathering must be delivered at the latest; `undefined` while none is. */
		let latest: number | undefined;
		const quiet = Duration.toMillis(wait.quiet);
		const maxWait = Duration.toMillis(wait.maxWait);
		// Taking the paths and forgetting the timer are one synchronous step: from here the burst is over, and a later offer
		// starts another rather than interrupting this delivery.
		const take = Effect.sync(() => {
			timer = undefined;
			latest = undefined;
			const paths = [...pending];
			pending = new Set();
			return paths;
		});
		const deliverPending = Effect.flatMap(take, (paths) => (paths.length === 0 ? Effect.void : deliver(paths)));
		// What the caller asks for ends the quiet period that was running, so a stale one never delivers a later burst early.
		const stop = Effect.suspend(() => {
			const waiting = timer;
			timer = undefined;
			return waiting === undefined ? Effect.void : Fiber.interrupt(waiting);
		});
		return {
			discard: Effect.andThen(
				stop,
				Effect.sync(() => {
					latest = undefined;
					pending = new Set();
				}),
			),
			offer: (paths) =>
				Effect.gen(function* () {
					for (const path of paths) pending.add(path);
					yield* stop;
					const now = yield* Clock.currentTimeMillis;
					latest ??= now + maxWait;
					const rest = Math.max(0, Math.min(quiet, latest - now));
					timer = yield* Effect.forkIn(Effect.andThen(Effect.sleep(rest), deliverPending), scope);
				}),
		};
	});
