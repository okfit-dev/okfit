import { spawnSync } from "node:child_process";
import { hostname } from "node:os";
import { assert, describe, it } from "@effect/vitest";
import { CheckoutLockProcess } from "@okfit/engine";
import { Effect } from "effect";
import { CheckoutLockLayer, isProcessRunning } from "../../src/commands/checkout-lock.js";

/** The pid of a process that has run and exited: no process holds it now. */
const deadPid = (): number => {
	const child = spawnSync(process.execPath, ["-e", ""]);
	if (child.pid === undefined) throw new Error("the probe child did not start");
	return child.pid;
};

describe("isProcessRunning", () => {
	it("is true for this process", () => {
		assert.isTrue(isProcessRunning(process.pid));
	});

	it("is false for a process that has exited (ESRCH)", () => {
		assert.isFalse(isProcessRunning(deadPid()));
	});

	it("is true for a process another user owns (EPERM): pid 1 is not ours to signal", () => {
		assert.isTrue(isProcessRunning(1));
	});

	it("is true for a pid that names no process: a lock's own pid is never trusted to widen the probe", () => {
		// 0 and negative pids signal a whole process group; NaN and fractions are no pid. None is taken as "gone",
		// so a forged lock falls back to the age rule and is never taken over at once.
		for (const pid of [0, -1, -999, Number.NaN, 1.5, Number.POSITIVE_INFINITY, 2 ** 40]) {
			assert.isTrue(isProcessRunning(pid), String(pid));
		}
	});
});

describe("CheckoutLockLayer", () => {
	it.effect("gives the engine this process's pid and the real probe", () =>
		Effect.gen(function* () {
			const lock = yield* CheckoutLockProcess;
			assert.strictEqual(lock.pid, process.pid);
			assert.strictEqual(lock.host, hostname());
			assert.isTrue(lock.isRunning(process.pid));
			assert.isFalse(lock.isRunning(deadPid()));
		}).pipe(Effect.provide(CheckoutLockLayer)),
	);
});
