import type { Writable } from "node:stream";
import { Runtime } from "effect";

/** Calls `done` once `stream` has handed on everything written to it, or can no longer do so. */
const drained = (stream: Writable, done: () => void): void => {
	if (stream.writableLength === 0 || stream.destroyed) {
		done();
		return;
	}
	let isDone = false;
	const once = () => {
		if (isDone) return;
		isDone = true;
		done();
	};
	// The reader went away (`| head -1`): what is left has nobody to go to, and that is no failure of the command. The
	// listeners stay, since each write that was waiting may fail in turn and an unheard `error` ends the process.
	stream.on("error", once);
	stream.once("close", once);
	// The callback runs when this write, and so each before it, is through.
	stream.write("", once);
};

/** What {@link drainedTeardown} needs of the process. */
export interface TeardownHost {
	readonly stdout: Writable;
	readonly stderr: Writable;
	exitCode?: string | number | null | undefined;
}

/**
 * `Runtime.defaultTeardown`, except that the exit code is handed on only when stdout and stderr have drained.
 *
 * `NodeRuntime.runMain` ends a run whose code is not 0 with `process.exit`, and a write to a pipe is asynchronous on macOS
 * and Windows, so the part of a report the pipe had not taken yet (all over 64 KB) was lost. Neither Effect nor
 * the kit waits for it. A second signal while it waits ends the process, as `runMain` has let go of its handlers by then.
 *
 * @internal
 */
export const drainedTeardown =
	(host: TeardownHost): Runtime.Teardown =>
	(exit, onExit) =>
		Runtime.defaultTeardown(exit, (code) => {
			// Should nothing keep the process alive until the streams have drained, it still ends with the code.
			host.exitCode = code;
			drained(host.stdout, () => drained(host.stderr, () => onExit(code)));
		});
