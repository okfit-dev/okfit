/**
 * @module-tag e2e
 */

// The `timeout` of `runOkfit` itself. The case runs under `it.effect` on purpose: its test clock stands still, and a limit
// on that clock never ends a real child (#812).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";

const HANG = new URL("./utils/hang.mjs", import.meta.url).href;

describe.skipIf(process.platform === "win32")("the time limit of a run", () => {
	it.effect(
		"ends a child that hangs, fails the run and leaves no process",
		() =>
			Effect.gen(function* () {
				const { cwd, env } = yield* Effect.promise(() => makeSandbox());
				const pidFile = join(cwd, "pid");
				const started = performance.now();
				const error = yield* Effect.flip(
					runOkfit(["--version"], {
						cwd,
						env: { ...env, OKFIT_TEST_HANG_PID: pidFile },
						nodeArgs: ["--import", HANG],
						timeout: "3 seconds",
					}),
				);
				assert.strictEqual(error._tag === "CommandFailedError" ? error.kind : error._tag, "timeout");
				// The limit and the second between SIGTERM and SIGKILL, with room for a busy machine.
				assert.isBelow(performance.now() - started, 10_000);
				const pid = Number(readFileSync(pidFile, "utf8"));
				assert.isAbove(pid, 0);
				assert.throws(() => process.kill(pid, 0), /ESRCH/);
			}).pipe(Effect.provide(TestPlatform)),
		20_000,
	);
});
