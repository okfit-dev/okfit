import { describeFailure, failureExitCode } from "@okfit/engine";
import { Cause, Console, Effect } from "effect";
import { renderFailure } from "../errors.js";
import { oneLine } from "../render/text.js";

/**
 * Renders a bundle writer's typed failure on stderr through {@link renderFailure}, as the program's own failure report
 * does for a one-bundle run, and answers the exit code it deserves.
 *
 * @remarks
 * For a run over several bundles, where one bundle's failure must not stop the others: the failure is reported as it
 * would be for a single bundle and the caller sets the code. `heading`, when the run is grouped, is printed on stderr
 * above the failure.
 *
 * @internal
 */
export const reportFailure = (error: unknown, heading?: string): Effect.Effect<number> =>
	Effect.gen(function* () {
		if (heading !== undefined) yield* Console.error(heading);
		const exitCode = failureExitCode(error);
		const lines = renderFailure(error, {
			cause: Cause.fail(error),
			isDefect: false,
			isCancelled: false,
			isNotInteractive: false,
			defaultLines: [],
			lines: () => [],
			exitCode,
		});
		for (const line of lines) yield* Console.error(line);
		return exitCode;
	});

/**
 * The one line a failure is reported as where it is data rather than a rendered failure (a JSON envelope's message): the
 * kit's own description of the error, cleaned. The verify batch envelope and `validate --fix`'s `by_bundle.failed` both
 * build their message here.
 *
 * @internal
 */
export const failureMessage = (error: unknown): string => oneLine(describeFailure(error));
