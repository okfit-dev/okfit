import { hostname } from "node:os";
import { CheckoutLockProcess } from "@okfit/engine";
import { Layer } from "effect";

/**
 * Whether the process with this id is running: `process.kill(pid, 0)` sends no signal, only asks. `EPERM` means the
 * process exists and belongs to someone else (running); `ESRCH` means no such process (gone). A pid that names no one
 * process (zero and negative values signal a whole group, a fraction or a NaN is no id), and any other error, count as
 * running: a lock that cannot be judged falls back to the engine's age rule and is never taken over on a guess.
 *
 * @internal
 */
export const isProcessRunning = (pid: number): boolean => {
	if (!Number.isSafeInteger(pid) || pid <= 0) return true;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
};

/**
 * The process facts the engine's checkout lock needs and the engine may not read itself: this process's id and host,
 * and the probe for another process. With it a lock whose holder died is taken over at once rather than after 15 minutes.
 *
 * @internal
 */
export const CheckoutLockLayer = Layer.succeed(CheckoutLockProcess, {
	pid: process.pid,
	host: hostname(),
	isRunning: isProcessRunning,
});
