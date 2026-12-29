import { posix, win32 } from "node:path";
import { CliExit } from "@effected/cli-kit";
import { CurrentDistribution } from "@effected/kit";
import { installPlugins, jsonError, provideConfig, withoutPluginCode } from "@okfit/engine";
import { Console, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { configFlag, noLocalFlag } from "../internal/bundle-flag.js";
import { resolveSet } from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { printJson } from "../internal/printJson.js";
import { rootFlag } from "../internal/root.js";
import { PluginsInstallEnvelope, humanPluginsInstall, pluginsInstallEnvelope } from "../render/plugins.js";
import { CLI_VERSION } from "../version.js";
import { CheckoutLockLayer } from "./checkout-lock.js";

/**
 * npm's own global prefix, whose `etc/npmrc` holds the machine's settings, as `@npmcli/config` derives it: `PREFIX`, else
 * from where Node is. On Windows Node lies in the prefix itself, elsewhere in its `bin`, below `DESTDIR` when that is set.
 *
 * @internal
 */
export const npmGlobalPrefix = ({
	execPath,
	platform,
	env,
}: Pick<NodeJS.Process, "execPath" | "platform" | "env">): string => {
	if (env.PREFIX) return env.PREFIX;
	if (platform === "win32") return win32.dirname(execPath);
	const prefix = posix.dirname(posix.dirname(execPath));
	return env.DESTDIR ? posix.join(env.DESTDIR, prefix) : prefix;
};

const namesArg = Argument.String("name").pipe(
	Argument.variadic({ min: 0 }),
	Argument.withDescription("only these plugins, by the name declared under [plugins.<name>] (default: every plugin)"),
);

const forceFlag = Flag.Boolean("force").pipe(
	Flag.withDefault(false),
	Flag.withDescription("download a package again that okfit's cache already holds"),
);

/**
 * `okfit plugins install [name...]`: downloads the packages the configs declare as plugins into okfit's own cache.
 *
 * @internal
 */
export const pluginsInstallCommand = Command.make(
	"install",
	{ root: rootFlag, config: configFlag, noLocal: noLocalFlag, force: forceFlag, names: namesArg },
	withFormat((input) =>
		Effect.gen(function* () {
			const cwd = process.cwd();
			const distribution = Option.getOrUndefined(yield* CurrentDistribution);
			const json = input.format === "json";
			const body = Effect.gen(function* () {
				// No plugin runs, so that one whose code ends the process or never returns can still be replaced.
				const { resolved, set } = yield* withoutPluginCode(
					resolveSet({
						root: input.root,
						config: input.config,
						// It acts on plugins, whichever bundle's config declares them: there is no --bundle here.
						bundle: Option.none(),
						noLocal: input.noLocal,
						cwd,
						requireRoot: false,
					}),
				);
				const rows = yield* installPlugins({
					set,
					resolved,
					names: input.names,
					force: input.force,
					env: process.env,
					globalPrefix: npmGlobalPrefix(process),
				});
				const envelope = pluginsInstallEnvelope({
					okfitVersion: CLI_VERSION,
					distribution,
					projectRoot: set.projectRoot,
					rows,
					names: input.names,
				});
				if (json) yield* printJson(Schema.encodeSync(PluginsInstallEnvelope)(envelope));
				else for (const text of humanPluginsInstall(envelope)) yield* Console.log(text);
				if (envelope.exit_code !== 0) yield* CliExit.set(envelope.exit_code);
			}).pipe(
				// The lock of an install whose process is gone is taken at once.
				Effect.provide(CheckoutLockLayer),
				provideConfig({
					explicitConfigPath: input.config,
					discoveryCwd: Option.getOrElse(input.root, () => cwd),
				}),
			);
			// Under --format json a failure also gets a stdout envelope.
			return yield* json
				? body.pipe(Effect.tapError((error) => printJson(jsonError(error, CLI_VERSION, distribution))))
				: body;
		}),
	),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		"Download the npm packages the configs declare under [plugins.<name>], each at its exact `version`, into okfit's own cache, for a project that does not have them in node_modules. It is the only command that downloads a plugin. Each archive is checked against the registry's hash, and neither an install script nor the downloaded plugin runs. A package that needs other packages is refused: add it with the project's package manager. The registry and its credentials come from your own npm settings; the project's .npmrc is not read. A plugin okfit may not run here is skipped. Exits 1 when any plugin failed.",
	),
);

/**
 * `okfit plugins`: a group with no handler of its own, so bare it prints its help.
 *
 * @internal
 */
export const pluginsCommand = Command.make("plugins", {}).pipe(
	Command.withDescription("Get the plugins a project's configs declare."),
	Command.withSubcommands([pluginsInstallCommand]),
);
