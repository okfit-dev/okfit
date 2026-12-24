import { assert } from "@effect/vitest";
import { Git } from "@effected/git";
import { Cause, Effect, Exit } from "effect";
import type { InFlightFile } from "../../src/submit/inflight.js";
import { InFlightRecord } from "../../src/submit/inflight.js";

export const KILLED = "okfit-test: the run was killed here";

/** Whether the record write that just happened (`before` to `now`) is the one to stop after. */
export type Wrote = (now: InFlightFile, before: InFlightFile) => boolean;

/**
 * Runs `run` and stops it right after its first checkout switch. The stop is a defect: settle turns a typed failure into
 * an outcome, and a killed process reports nothing. Finalizers still run (a SIGKILL would skip them: Task 8's tests).
 */
export const killAfterSwitch = <A, E, R>(run: Effect.Effect<A, E, R>) =>
	run.pipe(
		Effect.updateService(Git, (real) => ({
			...real,
			checkoutExpecting: (cwd, ref, expected, options) =>
				real.checkoutExpecting(cwd, ref, expected, options).pipe(Effect.andThen(Effect.die(KILLED))),
		})),
	);

/**
 * Runs `run` and stops it once a re-apply wrote conflict markers into `checkout`: before the index reset that follows
 * (`marked`, the index left unmerged), or right after it (`reset`, before any record write).
 */
export const killAtMarkers =
	(checkout: string, when: "marked" | "reset") =>
	<A, E, R>(run: Effect.Effect<A, E, R>) =>
		run.pipe(
			Effect.updateService(Git, (real) => ({
				...real,
				reset: (cwd, options) =>
					cwd !== checkout || options?.mode !== "mixed"
						? real.reset(cwd, options)
						: Effect.gen(function* () {
								const unmerged = (yield* real.lsFiles(cwd)).some((entry) => entry.stage !== 0);
								if (unmerged && when === "marked") return yield* Effect.die(KILLED);
								yield* real.reset(cwd, options);
								if (unmerged) return yield* Effect.die(KILLED);
							}),
			})),
		);

/** Runs `run` and stops it right after the first record write `wrote` picks. */
export const killAfterWrite =
	(wrote: Wrote) =>
	<A, E, R>(run: Effect.Effect<A, E, R>) =>
		run.pipe(
			Effect.updateService(InFlightRecord, (real) => ({
				...real,
				write: (gitDir, file) =>
					Effect.gen(function* () {
						const before = yield* real.read(gitDir);
						yield* real.write(gitDir, file);
						if (wrote(file, before)) return yield* Effect.die(KILLED);
					}),
			})),
		);

/** Runs a submit and stops it right after it put its change into `checkout` as a local commit, before it records it. */
export const killAfterSubmitMove =
	(checkout: string) =>
	<A, E, R>(run: Effect.Effect<A, E, R>) =>
		run.pipe(
			Effect.updateService(Git, (real) => ({
				...real,
				// Off okf/local submit switches to the commit it built; on it, it commits in the checkout itself.
				checkout: (cwd, ref, options) =>
					real
						.checkout(cwd, ref, options)
						.pipe(Effect.tap(() => (cwd === checkout ? Effect.die(KILLED) : Effect.void))),
				commit: (cwd, message, options) =>
					real
						.commit(cwd, message, options)
						.pipe(Effect.tap(() => (cwd === checkout ? Effect.die(KILLED) : Effect.void))),
			})),
		);

const marked = (file: InFlightFile) => file.entries.filter((entry) => entry.state === "needs-resolution").length;

/** The record writes of a checkout move, by name: `listed` comes before its switch, the others after. */
export const STOPS = {
	listed: (now, before) => now.conflicted.length > before.conflicted.length,
	local: (now, before) =>
		now.entries.length === before.entries.length &&
		now.entries.some((entry, i) => entry.localCommit !== "" && entry.localCommit !== before.entries[i]?.localCommit),
	built: (now, before) => now.built.length === 0 && before.built.length > 0,
	own: (now, before) => now.entries.length < before.entries.length || marked(now) > marked(before),
	retired: (now, before) => now.retired.length < before.retired.length,
} satisfies Record<string, Wrote>;

/** The run reached the stop: it died there, and did not finish or fail on its own. */
export const assertKilled = <A, E, R>(run: Effect.Effect<A, E, R>) =>
	Effect.exit(run).pipe(
		Effect.tap((exit) =>
			Effect.sync(() => {
				assert.isTrue(Exit.isFailure(exit), "the run finished: the stop was never reached");
				if (Exit.isFailure(exit)) assert.include(Cause.pretty(exit.cause), KILLED);
			}),
		),
	);
