import { AtomicFile, AtomicFileLockBusyError, AtomicFileLockConflictError, AtomicFileLockError } from "@effected/files";
import type { FileSystem } from "effect";
import { Context, Effect, Path, Schema } from "effect";
import { InFlightRecordError } from "./inflight.js";

/**
 * Another run holds the checkout's lock: the lock file's path.
 *
 * @public
 */
export class CheckoutBusy extends Schema.TaggedError<CheckoutBusy>()("CheckoutBusy", { path: Schema.String }) {}

/**
 * The process facts the engine's locks need and the engine may not read itself (it reads no `process`): this
 * process's id and host, and whether another process is running. The default records pid `0` and treats every pid as running, so a
 * lock is then taken over only when it is old; a front end that owns the process provides the real pair.
 *
 * @public
 */
export const CheckoutLockProcess = Context.Reference<{
	readonly pid: number;
	/** This host's name. A lock that another host recorded is never judged by `isRunning`, only by its age. */
	readonly host?: string | undefined;
	readonly isRunning: (pid: number) => boolean;
}>("okfit/CheckoutLockProcess", { defaultValue: () => ({ pid: 0, isRunning: () => true }) });

/** The process that takes a lock, as the kit records it: the checkout's lock, and the one of a plugin's copy. @internal */
export const lockOwner = ({ pid, host, isRunning }: typeof CheckoutLockProcess.Service) => ({
	pid,
	isAlive: isRunning,
	...(host === undefined ? {} : { host }),
});

const LOCK = "okfit-settle.lock";

/**
 * Run `effect` while holding the checkout's lock, `okfit-settle.lock` inside `gitDir`: the kit's `AtomicFile.withLock`,
 * confined to the git directory (a lock path that is a symbolic link, or under one, is refused). A lock held by a
 * process that is not running, not refreshed for 15 minutes (a live holder refreshes it every 5), or
 * dated more than 60 seconds ahead of now is taken over; any other fails `CheckoutBusy`. The lock is removed on
 * success, failure and interruption, and only while it is still this run's.
 *
 * @public
 */
export const withCheckoutLock = <A, E, R>(
	gitDir: string,
	effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | CheckoutBusy | InFlightRecordError, R | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const proc = yield* CheckoutLockProcess;
		const file = path.join(gitDir, LOCK);
		return yield* AtomicFile.withLock(file, effect, {
			confineTo: gitDir,
			owner: lockOwner(proc),
			// A third of the 15 minutes after which the kit lets another caller take a lock over.
			refreshEvery: "5 minutes",
		}).pipe(
			Effect.mapError((error) => {
				if (error instanceof AtomicFileLockBusyError) return new CheckoutBusy({ path: file });
				if (error instanceof AtomicFileLockConflictError) {
					return new InFlightRecordError({ path: file, message: "the checkout lock is refused (it conflicts)" });
				}
				if (error instanceof AtomicFileLockError) {
					return new InFlightRecordError({
						path: file,
						message: `cannot ${error.operation} the checkout lock: ${error.message}`,
					});
				}
				return error;
			}),
		);
	});
