import { Flag } from "effect/cli";

/**
 * `--config <file>`: use this config file and skip discovery. The flag does not require the file to exist: `provideConfig`
 * stats the path before any layer is built, so a missing file is the engine's refusal and not the parser's.
 *
 * @internal
 */
export const configFlag = Flag.File("config").pipe(
	Flag.optional,
	Flag.withDescription("explicit config file; skips discovery"),
);

/**
 * `--bundle <name>`: run the command on one bundle of the project's bundle set instead of every present one. An
 * unknown name is a refused request (exit 64) that lists the declared bundles.
 *
 * @internal
 */
export const bundleFlag = Flag.String("bundle").pipe(
	Flag.optional,
	Flag.withDescription("run on this bundle of the project's bundle set only (default: every present bundle)"),
);

/**
 * `--bundle <name>` of a command that answers for one bundle, as {@link bundleFlag} refuses a name.
 *
 * @internal
 */
export const oneBundleFlag = Flag.String("bundle").pipe(
	Flag.optional,
	Flag.withDescription("answer for this bundle (default: the project's own bundle)"),
);

/**
 * `--no-local`: ignore `okfit.local.toml`, the git-ignored file that adds this machine's own bundles and checkouts,
 * so the result is what CI sees.
 *
 * @internal
 */
export const noLocalFlag = Flag.Boolean("no-local").pipe(
	Flag.withDefault(false),
	Flag.withDescription("ignore okfit.local.toml (the git-ignored local config) for this run"),
);

/**
 * `--verbose`: also print every config file that was loaded, with its tier, on stderr.
 *
 * @internal
 */
export const verboseFlag = Flag.Boolean("verbose").pipe(
	Flag.withDefault(false),
	Flag.withDescription("print each config file that was loaded, with its tier, on stderr"),
);
