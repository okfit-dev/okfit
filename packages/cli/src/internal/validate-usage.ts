import { Runtime, Schema } from "effect";
import { oneLine } from "../render/text.js";

/**
 * `okfit validate` was given a flag combination or value it refuses: a `--target` other than the OKF version this
 * okfit implements, or `--fix`, `--only` or `--dry-run` without what they need. A usage error (exit 64).
 *
 * @internal
 */
export class ValidateUsageError extends Schema.TaggedError<ValidateUsageError>()("ValidateUsageError", {
	reason: Schema.String,
}) {
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return this.reason;
	}
}

/**
 * A {@link ValidateUsageError} whose `reason` is one line: every command builds its usage refusals with this, so a value
 * a caller typed (a bundle name, a path, an argument) that holds a line break cannot start a second line of the
 * refusal (#521). The class still prints a `reason` that holds line breaks as lines, for a refusal that means to list.
 *
 * @internal
 */
export const usageError = (reason: string): ValidateUsageError => new ValidateUsageError({ reason: oneLine(reason) });
