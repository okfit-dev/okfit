import { Effect } from "effect";

/**
 * The part of an `EngineEvent` the recorder reads. It names no `@okfit/engine` type: this file is imported by the language
 * server's and the MCP server's tests across the package boundary, and a package whose source this file imported would be
 * pulled into theirs.
 */
export interface RecordedEvent {
	readonly tier: string;
	readonly validate?: unknown;
	readonly refresh?: boolean | undefined;
}

/**
 * One event the front end dispatched to its engine: the tier it asked for, whether it validated anything, and whether it
 * carried a refresh request. No built-in check is opaque, so a refresh request has no effect on a run a test could see; the
 * event is what the front end is responsible for, so the test reads the event.
 */
export interface DispatchedEvent {
	readonly tier: string;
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
export const recordingEngine = <
	Module extends {
		readonly makeEngine: (
			options: never,
		) => Effect.Effect<
			{ readonly dispatch: (event: never) => Effect.Effect<unknown, unknown, unknown> },
			never,
			unknown
		>;
	},
>(
	original: Module,
): Module => {
	const makeEngine = (options: Parameters<Module["makeEngine"]>[0]) =>
		Effect.map(original.makeEngine(options), (engine) => ({
			...engine,
			dispatch: (event: RecordedEvent): Effect.Effect<unknown, unknown, unknown> =>
				Effect.suspend(() => {
					seen.push({ tier: event.tier, validates: event.validate !== "none", refresh: event.refresh === true });
					return engine.dispatch(event as never);
				}),
		}));
	// The wrapper has the engine's own shape (it spreads the engine and replaces one member, taking the event it records),
	// which a bound on a module that names no engine type cannot say.
	return { ...original, makeEngine } as unknown as Module;
};
