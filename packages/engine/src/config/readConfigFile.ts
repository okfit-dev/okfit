import { ConfigFileReadError } from "@effected/config-file";
import { OkfitConfig } from "@okfit/core";
import type { FileSystem } from "effect";
import { Effect, Option, PlatformError } from "effect";
import { ConfigMalformedError } from "../errors.js";

/** The file at a bundle's or a checkout's root that governs it. */
export const GOVERNING_FILE = "okfit.toml";

/**
 * What reading one config file of the set answered: the decoded config, or the message naming the file that did not
 * decode or validate, with the error it caught.
 *
 * @internal
 */
export type ConfigRead =
	| { readonly ok: true; readonly config: OkfitConfig }
	| { readonly ok: false; readonly message: string; readonly cause: unknown };

/**
 * Reads and decodes one config file of the set: a checkout's root `okfit.toml`, or a bundle's governing one.
 *
 * @internal
 */
export type ConfigReader = (
	file: string,
) => Effect.Effect<ConfigRead, PlatformError.PlatformError, FileSystem.FileSystem>;

/**
 * Reads a config file. A file that does not decode or validate is `ok: false` with the message naming it; a
 * filesystem failure (not NotFound, which callers have excluded) propagates as a `PlatformError`.
 *
 * @internal
 */
export const readConfigFile: ConfigReader = (file) =>
	OkfitConfig.read(file).pipe(
		Effect.map((config): ConfigRead => ({ ok: true, config })),
		Effect.catch((error) =>
			error instanceof ConfigFileReadError && PlatformError.isPlatformError(error.cause)
				? Effect.fail(error.cause)
				: Effect.succeed<ConfigRead>({
						ok: false,
						message: new ConfigMalformedError({
							path: file,
							cause: error,
						}).message,
						cause: error,
					}),
		),
	);

/**
 * Whether a filesystem failure is "the file is not there".
 *
 * @internal
 */
export const isNotFound = (error: PlatformError.PlatformError): boolean => error.reason._tag === "NotFound";

/**
 * Reads the config at `file`, `None` when nothing is there. Anything but a file fails before it is opened: a FIFO nobody
 * writes to would never answer.
 *
 * @internal
 */
export const readRegular = (
	fs: FileSystem.FileSystem,
	read: ConfigReader,
	file: string,
): Effect.Effect<Option.Option<ConfigRead>, PlatformError.PlatformError, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const info = yield* fs.stat(file).pipe(
			Effect.asSome,
			Effect.catchIf(isNotFound, () => Effect.succeed(Option.none<FileSystem.File.Info>())),
		);
		if (Option.isNone(info)) return Option.none<ConfigRead>();
		if (info.value.type !== "File") {
			return yield* Effect.fail(
				PlatformError.badArgument({
					module: "FileSystem",
					method: "readFile",
					description: `not a regular file (${info.value.type})`,
				}),
			);
		}
		return Option.some(yield* read(file));
	});
