// A copy of packages/lsp/__test__/utils/engineEvents.ts (test helpers never cross packages): keep the two in step.
import type { EngineEvent } from "@okfit/engine";
import { Effect } from "effect";

/**
 * One event the front end dispatched to its engine: the tier it asked for, whether it validated anything, and whether it
 * carried a refresh request. No built-in check is opaque, so a refresh request has no effect on a run a test could see; the
 * event is what the front end is responsible for, so the test reads the event.
 */
export interface DispatchedEvent {
	readonly tier: EngineEvent["tier"];
	readonly validates: boolean;
	readonly refresh: boolean;
}

/** Every event dispatched since the file started, in order. A test takes `seen.length` before an action and reads the rest. */
export const seen: Array<DispatchedEvent> = [];

/** The refresh flag of each event that validated on the `full` tier, from `from` on. */
export const fullRefreshFlags = (from = 0): ReadonlyArray<boolean> =>
	seen
		.slice(from)
		.filter((event) => event.tier === "full" && event.validates)
		.map((event) => event.refresh);

/**
 * `@okfit/engine` with `makeEngine` recording every event its engine is dispatched, for `vi.mock("@okfit/engine", ...)`.
 * Everything else the module exports is the real one, and the engine behaves as it does without the wrapper.
 */
export const recordingEngine = (original: typeof import("@okfit/engine")): typeof import("@okfit/engine") => ({
	...original,
	makeEngine: (options) =>
		Effect.map(original.makeEngine(options), (engine) => ({
			...engine,
			dispatch: (event: EngineEvent) =>
				Effect.suspend(() => {
					seen.push({ tier: event.tier, validates: event.validate !== "none", refresh: event.refresh === true });
					return engine.dispatch(event);
				}),
		})),
});
