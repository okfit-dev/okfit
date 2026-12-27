import { CliExit } from "@effected/cli-kit";
import { Git } from "@effected/git";
import { CurrentDistribution } from "@effected/kit";
import type { BundleSet, JsonLintFixes, RevalidateTier, SetRunResult } from "@okfit/engine";
import {
	JsonEnvelope,
	Now,
	jsonError,
	lintRepository,
	makeEngine,
	projectFolder,
	provideConfig,
	resolveFolderSet,
	runEntries,
	runSet,
} from "@okfit/engine";
import { GitHistory } from "@okfit/profiles";
import { Console, Effect, Layer, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bundleFlag, configFlag, noLocalFlag, verboseFlag } from "../internal/bundle-flag.js";
import type { ProjectSet } from "../internal/bundle-set.js";
import { noBundlesLine, printSources, resolveSet, selectSet, targetsAgree } from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { checkCodes, fixLint, fixOutside } from "../internal/lint-fixes.js";
import { printSetText } from "../internal/print-set.js";
import { printJson } from "../internal/printJson.js";
import { reportEnvelope, reportOf } from "../internal/report-set.js";
import { askRepository, namingScope } from "../internal/repository.js";
import { rootFlag } from "../internal/root.js";
import { reportSecrets, requireSecretsFlag } from "../internal/secrets.js";
import { usageError } from "../internal/validate-usage.js";
import { CLI_VERSION } from "../version.js";

/** Scope: report only these files' diagnostics; the bundle still loads whole so link lints stay right. */
const targetsArg = Argument.String("targets").pipe(
	Argument.variadic({ min: 0 }),
	Argument.withDescription(
		"only report diagnostics for these files: concept ids or paths, or paths and globs of [markdown] files; the whole bundle still loads",
	),
);

/** S-31: skips the `generated-at-drift` lint's git tier for this invocation, without touching `[lint]`. */
const skipProvenanceFlag = Flag.Boolean("skip-provenance").pipe(
	Flag.withDefault(false),
	Flag.withDescription(
		"skip the git-backed lints (generated-at-drift's git tier, resource-ignored, resource-untracked) for this run",
	),
);

const fixFlag = Flag.Boolean("fix").pipe(
	Flag.withDefault(false),
	Flag.withDescription("apply the safe fixes of what is reported, then report what remains"),
);

const codeFlag = Flag.String("code").pipe(
	Flag.atLeast(0),
	Flag.withDescription(
		"with --fix: apply only the fixes of this code, or of every code of a namespace such as markdown (repeatable)",
	),
);

const dryRunFlag = Flag.Boolean("dry-run").pipe(
	Flag.withDefault(false),
	Flag.withDescription("with --fix: say what would change and write nothing"),
);

/** The run of a call whose every target lies outside the bundles: none is asked about, nor is the set itself. */
const noBundleRun = (set: BundleSet): SetRunResult => ({ projectRoot: set.projectRoot, runs: [], issues: [] });

/**
 * `okfit lint [targets...] [--root <dir>] [--config <file>] [--format human|json] [--skip-provenance] [--require-secrets]
 * [--fix [--code <code>]... [--dry-run]]`.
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
 * With `--fix` the bundles run on an engine of the command's own, which the fixes are planned on (`fixLint`), and what is
 * reported is what remains after them.
 *
 * @internal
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
		fix: fixFlag,
		code: codeFlag,
		dryRun: dryRunFlag,
	},
	withFormat((input) =>
		Effect.gen(function* () {
			const cwd = process.cwd();
			const discoveryCwd = Option.getOrElse(input.root, () => cwd);
			const now = yield* Now;
			const distribution = yield* CurrentDistribution;

			const asked = (project: ProjectSet) =>
				Effect.gen(function* () {
					const ask = yield* askRepository(project, input.targets, cwd);
					// Before anything is written: with no bundle in the run nothing would be checked, and it would read as clean.
					if (input.requireSecrets && ask.listed !== undefined && (ask.only || project.selected.length === 0))
						return yield* usageError(
							"--require-secrets needs a bundle in the run: the files outside the bundles are not checked for secrets",
						);
					return ask;
				});

			const linting = Effect.fnUntraced(function* (tier: RevalidateTier) {
				const project = yield* resolveSet({
					root: input.root,
					config: input.config,
					bundle: input.bundle,
					noLocal: input.noLocal,
					cwd,
				});
				const { set, selected } = project;
				if (input.verbose) yield* printSources(set);
				const ask = yield* asked(project);
				const result = ask.only ? noBundleRun(set) : yield* runSet({ set, bundles: selected, now, tier });
				yield* targetsAgree(project, ask.targets, cwd, result.runs);
				const outside = ask.listed === undefined ? undefined : yield* lintRepository(set, ask.listed);
				return { project, ask, result, outside, lintFixes: undefined as JsonLintFixes | undefined };
			});

			const fixing = Effect.fnUntraced(function* (tier: RevalidateTier) {
				const engine = yield* makeEngine({});
				const folder = projectFolder(cwd, { root: input.root, config: input.config, noLocal: input.noLocal });
				const { resolved, set } = yield* resolveFolderSet(engine, folder, { now, tier });
				const project = yield* selectSet(resolved, set, { bundle: input.bundle, cwd, noLocal: input.noLocal });
				yield* checkCodes(input.code, project.selected, project.set.ruleModules);
				if (input.verbose) yield* printSources(set);
				const ask = yield* asked(project);
				const run = ask.only
					? Effect.succeed(noBundleRun(set))
					: runEntries(engine, cwd, project.selected, { now, tier });
				const result = yield* run;
				yield* targetsAgree(project, ask.targets, cwd, result.runs);
				const how = { set, codes: input.code, dryRun: input.dryRun, text: input.format !== "json" };
				const { fixes, stale } = ask.only
					? { fixes: { dry_run: input.dryRun, bundles: [] }, stale: false }
					: yield* fixLint({ ...how, engine, result, targets: ask.targets, cwd, now, tier }).pipe(namingScope(ask));
				const { listed } = ask;
				const outsideFixes = listed === undefined ? undefined : yield* fixOutside({ ...how, listed });
				return {
					project,
					ask,
					result: stale ? yield* run : result,
					outside: listed === undefined ? undefined : yield* lintRepository(set, listed),
					lintFixes: outsideFixes === undefined ? fixes : { ...fixes, outside: outsideFixes },
				};
			}, Effect.scoped);

			const body = Effect.gen(function* () {
				// Inside the wrapped body so a refusal under --format json also prints the K-22 error envelope.
				if (input.code.length > 0 && !input.fix) return yield* usageError("--code requires --fix");
				if (input.dryRun && !input.fix) return yield* usageError("--dry-run requires --fix");
				const tier = input.skipProvenance ? ("edit" as const) : ("full" as const);
				const { project, ask, result, outside, lintFixes } = yield* input.fix ? fixing(tier) : linting(tier);
				const { set } = project;
				const found = yield* reportOf({
					result,
					named: project.named,
					targets: ask.targets,
					cwd,
					withoutConformance: true,
					outside,
				}).pipe(namingScope(ask));
				const code = yield* reportSecrets({
					runs: result.runs,
					bundles: found.collected.bundles,
					required: input.requireSecrets,
					code: found.code,
				});
				if (input.requireSecrets && outside !== undefined)
					yield* Console.error("secrets: not checked in the files outside the bundles (okfit scans bundles only)");
				const report = { ...found, code };

				if (input.format === "json") {
					const envelope = reportEnvelope({
						set,
						result,
						report,
						distribution,
						...(lintFixes === undefined ? {} : { lintFixes }),
					});
					yield* printJson(Schema.encodeSync(JsonEnvelope)(envelope));
				} else {
					yield* printSetText({
						set,
						runs: result.runs,
						bundles: found.collected.bundles,
						command: "lint",
						diagnostics: report.inBundles,
						outside: report.outside,
						named: project.named,
						cwd,
						noBundles: ask.only ? undefined : noBundlesLine(project, cwd),
					});
				}

				yield* CliExit.set(code);
			}).pipe(
				Effect.provide(Layer.mergeAll(Git.layer, GitHistory.layer)),
				provideConfig({ explicitConfigPath: input.config, discoveryCwd }),
			);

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
		"Load config and bundle, run lint checks (and the profile check), and render the diagnostics; never conformance. --fix applies the safe fixes first.",
	),
);
