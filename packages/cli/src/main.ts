/**
 * The assembled okfit CLI program.
 *
 * @packageDocumentation
 */

import { delimiter, isAbsolute } from "node:path";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { CliAudience, CliLogger, CliRuntime } from "@effected/cli-kit";
import type { Distribution } from "@effected/kit";
import {
	Now,
	PluginHooks,
	betterleaksLayer,
	configServicesLayer,
	pluginHooksOf,
	profileCodeTrust,
	telemetryRequested,
} from "@okfit/engine";
import { BUILTIN_PROFILES } from "@okfit/profiles/builtin";
import { DateTime, Effect, Option } from "effect";
import { rootCommand } from "./commands/root.js";
import { renderFailure } from "./errors.js";
import { drainedTeardown } from "./internal/drained-teardown.js";
import { Format } from "./internal/format.js";
import { isGraphPath, usageEnvelope, wantsJson } from "./internal/usageEnvelope.js";
import { versionFormatter } from "./internal/versionFormatter.js";
import { CLI_VERSION } from "./version.js";

/**
 * K-47: an ISO-8601 `OKFIT_NOW` when set, else the wall clock. A documented
 * test hook, not user-facing. Resolved exactly once, here, and provided to
 * the whole command tree through the `Now` tag so no command handler ever
 * reads `process.env["OKFIT_NOW"]` itself.
 */
const nowEffect = Option.fromNullishOr(process.env.OKFIT_NOW).pipe(
	Option.flatMap((iso) => DateTime.make(iso)),
	Option.match({ onNone: () => DateTime.now, onSome: Effect.succeed }),
);

/**
 * Options `@okfit/plugin`'s bin shims (and only they, today) pass to
 * {@link main}. `distribution` names the meta-package the `okfit` bin was
 * installed through; omitted (or `undefined`) for a direct install of
 * `@okfit/cli` (okfit #137).
 *
 * @public
 */
export interface MainOptions {
	readonly distribution?: Distribution;
}

/**
 * Run the okfit CLI. Owns the process: installs the runtime teardown and
 * sets the exit code. `NodeRuntime.runMain` does not return a promise.
 *
 * Assembled with `@effected/cli-kit`'s `CliRuntime.main` (`effect-v4-cli`'s
 * `recipes.md#the-main-assembly`), which already provides
 * `platform` INSIDE failure reporting, a fresh `CliExit` cell, and the
 * logger outermost -- the same order this package used to assemble by
 * hand. `CliRuntime.main`/`reportFailures` also already remap a
 * `CliError.ShowHelp` carrying parse errors to `usageExitCode` (64) and
 * leave a bare `--help`/root invocation at 0 (`Command.runWith` has
 * already rendered the help document either way), so the hand-rolled
 * `catchTag("ShowHelp", ...)` remap this package used to carry is gone --
 * it duplicated what the kit's own assembly already does.
 *
 * @public
 */
export const main = (options: MainOptions = {}): void => {
	// `OKFIT_TRUSTED_ROOTS` is for a run no person is at (CI, a container): the roots it lists count as granted, and file ownership is not
	// asked there. A repository cannot set it: no config key names it. The user id is for the check that profile code comes from files
	// the user owns; a platform with none asks for the owner of the working directory instead.
	const trust = profileCodeTrust({
		trustedRoots: process.env.OKFIT_TRUSTED_ROOTS,
		uid: process.getuid?.(),
		delimiter,
		isAbsolute,
	});
	const program = Effect.gen(function* () {
		const now = yield* nowEffect;
		if (trust.note !== undefined) yield* Effect.logWarning(trust.note);
		return yield* CliAudience.run(rootCommand, { version: CLI_VERSION }).pipe(
			Effect.provideService(Now, now),
			Effect.provideService(PluginHooks, pluginHooksOf(process.env.OKFIT_HOOKS)),
			Effect.provide(betterleaksLayer),
		);
	}).pipe(
		// `CliRuntime.main` opens `effected.cli_kit.CliRuntime.main` around the run and sets its `error.type` (the
		// failure's tag or class name, never its message), so this span is its child and sets none of its own.
		Effect.withSpan("Okfit.run"),
	);

	NodeRuntime.runMain(
		CliRuntime.main(program, {
			// Provided INSIDE failure reporting, so a failure while building
			// the services (an `XdgEnvError` from an unset `HOME`, K-13) is
			// itself rendered and mapped to `exitCode: 3`, rather than escaping to
			// `NodeRuntime.runMain`'s own fatal-error path -- a stack trace on
			// stdout and exit `1`.
			platform: configServicesLayer({ builtins: BUILTIN_PROFILES, trust }),
			// The carrier the bin was installed through (null for a direct
			// install): `main` provides it as `CurrentDistribution` around the
			// program, for every command and the engine, and appends its
			// ` via <name> <version>` to the end of `--version`.
			distribution: options.distribution ?? null,
			// Export spans over OTLP only when the standard `OTEL_*` variables ask for it. `CliRuntime.main` runs this
			// effect only where it builds the telemetry layer, and its dynamic import is the one place `./telemetry.js`
			// loads, so a run that asks for nothing never loads the exporter (`boundaries.test.ts` holds that
			// `./telemetry.js` is imported nowhere else). The layer is built before the program and released after the
			// failure report: the release is the final flush.
			telemetry: Effect.gen(function* () {
				if (!telemetryRequested(process.env)) return undefined;
				return (yield* Effect.promise(() => import("./telemetry.js"))).layer;
			}),
			// K-30. `CliRuntime.main` never renders a `ShowHelp` itself
			// (`Command.runWith` already rendered the help document). The
			// `exitCode: 3` fallback is the infrastructure tier for any typed error
			// that carries no code of its own.
			exitCode: 3,
			render: renderFailure,
			// The kit's logger with an entry's cause left out. The engine logs a failed check's cause as it was raised, for a
			// trace; its finding gives the same reason with credentials and the path of the bundle taken out.
			logger: CliLogger.layer({ cause: false }),
			// A usage error's help goes to stderr beside the parse errors, so
			// stdout stays clean for the plugin hooks that parse it as JSON. An
			// explicit `--help` and a bare group invocation stay on stdout.
			helpOnUsageError: "stderr",
			// #485: a parse-time usage error (a `ShowHelp` carrying `errors`) is raised
			// before any handler runs, so no command prints its JSON error envelope.
			// `--format` is a scoped global setting (`internal/format.ts`) declared on
			// exactly the commands that take `human|json`, so `setting(Format)` is
			// `json` only for an invocation whose command really has the flag. The
			// envelope is then the whole of stdout; help and errors go to stderr and
			// the exit stays 64.
			//
			// TODO(spencerbeggs/effected#1435): the `graph` branch below exists only
			// because effect 4.1.6's global-flag registry rejects two settings that
			// share a flag name, and `graph`'s `--format` (mermaid|dot|json, default
			// mermaid) cannot share `Format`'s. Delete it, and make `graph`'s flag a
			// setting, once upstream allows per-scope settings with one name.
			renderUsageError: {
				command: rootCommand,
				render: ({ errors, commandPath, setting }) =>
					Option.contains(setting(Format), "json") || (isGraphPath(commandPath) && wantsJson(process.argv.slice(2)))
						? JSON.stringify(usageEnvelope(errors, CLI_VERSION, options.distribution))
						: undefined,
			},
			// #217: builds `@effected/env`'s runtime and terminal services, the
			// audience (flag > `OKFIT_AUDIENCE` > detection), `CliTheme` and
			// `CliInteractive`, and gates the terminal and `--wizard` when the run
			// is not interactive -- inside failure reporting, like `platform`.
			//
			// Stderr's colour follows core's own `Stdio.stderrIsTerminal` (Effect
			// 4.1), so `okfit ... 2>err.log` never paints a redirected stderr with
			// nothing passed here.
			// `formatter` keeps okfit's `--version` line; it must come through
			// `env` (not a layer inside the program) for `helpOnUsageError` to
			// see the formatter. Help and error rendering stay the kit's default.
			env: {
				audienceEnvVar: "OKFIT_AUDIENCE",
				formatter: versionFormatter,
				// `OKFIT_TRACE_LEVEL=info` drops the `Debug` detail spans from the export.
				trace: { envVar: "OKFIT_TRACE_LEVEL" },
			},
		}),
		// Exits with the same code as the default, once stdout and stderr have drained.
		{ teardown: drainedTeardown(process) },
	);
};
