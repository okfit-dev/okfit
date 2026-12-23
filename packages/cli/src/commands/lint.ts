import { CliExit } from "@effected/cli-kit";
import { Git } from "@effected/git";
import { CurrentDistribution } from "@effected/kit";
import { JsonEnvelope, Now, jsonError, provideConfig, runSet } from "@okfit/engine";
import { GitHistory } from "@okfit/profiles";
import { Effect, Layer, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bundleFlag, configFlag, noLocalFlag, verboseFlag } from "../internal/bundle-flag.js";
import { noBundlesLine, printSources, resolveSet, targetsAgree } from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { printSetText } from "../internal/print-set.js";
import { printJson } from "../internal/printJson.js";
import { reportEnvelope, reportOf } from "../internal/report-set.js";
import { rootFlag } from "../internal/root.js";
import { reportSecrets, requireSecretsFlag } from "../internal/secrets.js";
import { CLI_VERSION } from "../version.js";

/** Scope: report only these files' diagnostics; the bundle still loads whole so link lints stay right. */
const targetsArg = Argument.String("targets").pipe(
	Argument.variadic({ min: 0 }),
	Argument.withDescription(
		"only report diagnostics for these files: concept ids or paths; the whole bundle still loads",
	),
);

/** S-31: skips the `generated-at-drift` lint's git tier for this invocation, without touching `[lint]`. */
const skipProvenanceFlag = Flag.Boolean("skip-provenance").pipe(
	Flag.withDefault(false),
	Flag.withDescription(
		"skip the git-backed lints (generated-at-drift's git tier, resource-ignored, resource-untracked) for this run",
	),
);

/**
 * `okfit lint [targets...] [--root <dir>] [--config <file>] [--format human|json] [--skip-provenance] [--require-secrets]`.
 *
 * Same handler skeleton as `commands/validate.ts` — stat `--config` (K-1)
 * via `provideConfig`, discover, resolve the profile and roots through
 * `resolveProjectConfig`, run the engine's `validate/run.ts#run` (both
 * conformance AND lint tiers still run — the engine's report holds both and does not
 * separate them), render, and set the exit code — except the CONFORMANCE
 * tier is dropped from what this command collects and reports:
 * `collect([], result.report.lint, result.profileDiagnostics)`, never
 * `result.report.conformance`. `conformance_errors` in the JSON envelope's
 * `summary` is therefore always `0`.
 *
 * @public
 */
export const lintCommand = Command.make(
	"lint",
	{
		targets: targetsArg,
		root: rootFlag,
		config: configFlag,
		bundle: bundleFlag,
		noLocal: noLocalFlag,
		verbose: verboseFlag,
		skipProvenance: skipProvenanceFlag,
		requireSecrets: requireSecretsFlag,
	},
	withFormat((input) =>
		Effect.gen(function* () {
			const cwd = process.cwd();
			const discoveryCwd = Option.getOrElse(input.root, () => cwd);
			const now = yield* Now;
			const distribution = yield* CurrentDistribution;

			const body = Effect.gen(function* () {
				const project = yield* resolveSet({
					root: input.root,
					config: input.config,
					bundle: input.bundle,
					noLocal: input.noLocal,
					cwd,
				});
				const { set, selected } = project;
				if (input.verbose) yield* printSources(set);

				const result = yield* runSet({
					set,
					bundles: selected,
					now,
					tier: input.skipProvenance ? ("edit" as const) : ("full" as const),
				}).pipe(Effect.provide(Layer.mergeAll(Git.layer, GitHistory.layer)));
				yield* targetsAgree(project, input.targets, cwd, result.runs);
				const found = yield* reportOf({
					result,
					named: project.named,
					targets: input.targets,
					cwd,
					withoutConformance: true,
				});
				const code = yield* reportSecrets({
					runs: result.runs,
					bundles: found.collected.bundles,
					required: input.requireSecrets,
					code: found.code,
				});
				const report = { ...found, code };

				if (input.format === "json") {
					const envelope = reportEnvelope({ set, result, report, distribution });
					yield* printJson(Schema.encodeSync(JsonEnvelope)(envelope));
				} else {
					yield* printSetText({
						set,
						runs: result.runs,
						diagnostics: report.diagnostics,
						named: project.named,
						cwd,
						noBundles: noBundlesLine(project, cwd),
					});
				}

				yield* CliExit.set(code);
			}).pipe(provideConfig({ explicitConfigPath: input.config, discoveryCwd }));

			// K-22: under --format json, an infrastructure failure ALSO gets a stdout
			// envelope, alongside the usual stderr rendering CliRuntime.reportFailures
			// does in bin.ts. tapError re-fails unchanged so that rendering still runs.
			if (input.format === "json") {
				return yield* body.pipe(
					Effect.tapError((error) => printJson(jsonError(error, CLI_VERSION, Option.getOrUndefined(distribution)))),
				);
			}
			return yield* body;
		}),
	),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		"Load config and bundle, run lint checks (and the profile check), and render the diagnostics; never conformance.",
	),
);
