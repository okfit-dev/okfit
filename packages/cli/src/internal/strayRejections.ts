import type { ProcessGuardHost } from "@effected/kit/guard";
import { ProcessGuard } from "@effected/kit/guard";
import { pluginErrorText } from "@okfit/engine";

/** The one line of a rejection that came after a plugin's code ran. The guard puts its label before it. */
const line = (reason: unknown): string =>
	`${pluginErrorText(reason)} (the code of a plugin has run, so this is most likely its own; okfit went on with its report)`;

/**
 * `host` with the guard's `uncaughtException` listener left out: an exception nobody caught keeps Node's own report, its
 * stack and its exit code, wherever it came from.
 */
const rejectionsOnly = (host: ProcessGuardHost): ProcessGuardHost => ({
	on: (event: string, listener: (...args: ReadonlyArray<never>) => void) => {
		if (event === "unhandledRejection") host.on(event, listener as (reason: unknown) => void);
	},
	emit: () => undefined,
	stderr: host.stderr,
	exit: (code) => host.exit(code),
});

/**
 * Runs `launch` under the kit's `ProcessGuard`, so that a promise a plugin leaves rejected (`Promise.reject(…)` at the top
 * of its module, a call it did not wait for) does not end the process and take the report with it.
 *
 * A plugin's code is the only code here that okfit did not write, so `launch` is given what says that it may run now. Until
 * then a stray rejection is okfit's own bug: it is reported with its stack and ends the process with 1, as Node ends it.
 * From then on it is one cleaned line on stderr, and the run goes on to its own report and exit code.
 *
 * @internal
 */
export const guardStrayRejections = (
	host: ProcessGuardHost,
	launch: (onPluginCode: () => void) => void,
): Promise<void> =>
	ProcessGuard.run({
		label: "okfit",
		host: rejectionsOnly(host),
		// `onUncaught` has no say: that listener is not installed.
		policy: { onUncaught: "exit", onRejection: "exitBeforeConnect" },
		load: async (guard) =>
			launch(() => {
				guard.useFormat(line);
				guard.markConnected();
			}),
	});
