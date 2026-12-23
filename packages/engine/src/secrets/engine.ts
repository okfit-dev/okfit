import type { Scope } from "effect";
import { Context, Effect, Schema } from "effect";
import type { ScannerLocation } from "./position.js";

/**
 * Why a scanner could not be made or could not finish, as a closed set. The text a scanner gives with a failure can hold
 * what it read, so it is dropped where it is caught and never put here.
 *
 * - `missing`: the package is not installed.
 * - `platform`: it is installed and has no build for this platform.
 * - `load`: its build is there and did not load.
 * - `config`: it refused the config.
 * - `limit`: the text is more than it takes, or holds more secrets than it reports.
 * - `scan`: anything else.
 *
 * @public
 */
export class SecretEngineError extends Schema.TaggedError<SecretEngineError>()("SecretEngineError", {
	reason: Schema.Literals(["missing", "platform", "load", "config", "limit", "scan"]),
}) {
	override get message(): string {
		return `the secret scanner failed: ${this.reason}`;
	}
}

/**
 * What is read of one finding: which rule, and where. Never what it matched.
 *
 * @public
 */
export interface EngineFinding {
	readonly rule: string;
	readonly location: ScannerLocation;
}

/**
 * How a scanner is made: with a config's text (`path` names it to the scanner), or with the built-in rules when there is
 * none. `markers` says whether an allow marker in the text is obeyed.
 *
 * @public
 */
export interface SecretEngineOptions {
	readonly toml?: string | undefined;
	readonly path?: string | undefined;
	readonly markers: boolean;
}

/**
 * What one scan came to. `skipped` says the scanner passed the text over for its path and looked at none of it, which its
 * findings alone cannot tell from a clean text.
 *
 * @public
 */
export interface EngineScan {
	readonly findings: ReadonlyArray<EngineFinding>;
	readonly skipped: boolean;
}

/** @public */
export interface SecretEngineScanner {
	/** Scans one text. `path` is what the config's path filters match; with none, no path filter applies. */
	readonly scan: (text: string, path?: string) => Effect.Effect<EngineScan, SecretEngineError>;
}

/** @public */
export interface SecretEngineShape {
	/** Makes a scanner and compiles its rules, once; it is closed with the scope. */
	readonly make: (options: SecretEngineOptions) => Effect.Effect<SecretEngineScanner, SecretEngineError, Scope.Scope>;
}

/**
 * The secret scanner itself, which a front end provides (`betterleaksLayer`). With none provided every scanner is
 * `missing`, so a consumer that does not know of it is told secrets were not checked.
 *
 * @public
 */
export const SecretEngine = Context.Reference<SecretEngineShape>("okfit/SecretEngine", {
	defaultValue: () => ({ make: () => Effect.fail(new SecretEngineError({ reason: "missing" })) }),
});
