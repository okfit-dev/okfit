import { ErrorText } from "@effected/kit";

/**
 * An error's text for a person, with what git or a signing program printed on it when the error holds that output.
 *
 * @remarks
 * The kit's git errors (`GitCommandError`, `SigningFailedError`) keep git's `stderr` and `detail` off `message`, so
 * every log line and span exporter that renders a message stays free of it, and offer `messageWithOutput()` for the
 * caller that chose to put the output in its own text. okfit's outcome and error messages are diagnostic text that
 * may hold that output (they are scrubbed of credentials, checkout paths and the git directory before a caller
 * reads them), so a message okfit builds from a kit git error reads this and not `message`. Any other error reads as `ErrorText.describe` reads it (its `message`), so a union
 * holding both kinds needs no `instanceof` to be read. The kit's `ErrorText.withOutput`.
 *
 * @internal
 */
export const failureText = (error: { readonly message: string }): string => ErrorText.withOutput(error);

/**
 * `failureText` for a failure of unknown type (an edge that renders whatever reached it): the kit's git errors
 * with their output, anything else as `otherwise` reads it (`ErrorText.describe` by default, which is
 * `ErrorText.withOutput`).
 *
 * @internal
 */
export const describeFailure = (error: unknown, otherwise?: (error: unknown) => string): string =>
	otherwise === undefined || hasOutput(error) ? ErrorText.withOutput(error) : otherwise(error);

/** Whether `error` offers `messageWithOutput()`: only a caller's own `otherwise` needs this asked first. */
const hasOutput = (error: unknown): boolean =>
	typeof error === "object" &&
	error !== null &&
	"messageWithOutput" in error &&
	typeof error.messageWithOutput === "function";
