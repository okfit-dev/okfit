import { CliExit } from "@effected/cli-kit";
import { Git } from "@effected/git";
import { CurrentDistribution } from "@effected/kit";
import { OKF_SPEC_VERSION } from "@okfit/core";
import type { BundleEntry, JsonFixes, MigrationFixKind } from "@okfit/engine";
import {
	JsonEnvelope,
	MigrationWriteError,
	Now,
	Targets,
	applyMigrationFixes,
	belongsToCodeRepository,
	failureExitCode,
	jsonError,
	makeEngine,
	openDocuments,
	planMigrationFixes,
	projectFolder,
	provideDocuments,
	resolveFolderSet,
	runEntries,
} from "@okfit/engine";
import { GitHistory } from "@okfit/profiles";
import { Console, Effect, Layer, Option, Result, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bundleFlag, configFlag, noLocalFlag, verboseFlag } from "../internal/bundle-flag.js";
import {
	bundleHeading,
	documentBundle,
	noBundlesLine,
	presentOf,
	printSkipped,
	printSources,
	selectSet,
	targetScopes,
	targetsAgree,
	writablePresent,
} from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { summaryRefusals } from "../internal/migrationSummary.js";
import { perBundle } from "../internal/per-bundle.js";
import { printSetText } from "../internal/print-set.js";
import { printJson } from "../internal/printJson.js";
import { failureMessage, reportFailure } from "../internal/report-failure.js";
import { reportEnvelope, reportOf } from "../internal/report-set.js";
import { rootFlag } from "../internal/root.js";
import { reportSecrets, requireSecretsFlag } from "../internal/secrets.js";
import { readDocumentText } from "../internal/stdin.js";
import type { ValidateUsageError } from "../internal/validate-usage.js";
import { usageError } from "../internal/validate-usage.js";
import { oneLine } from "../render/text.js";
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

/** Spec 4.5: validate one unsaved document, its text read from stdin, in place of the file on disk. */
const documentFlag = Flag.String("document").pipe(
	Flag.optional,
	Flag.withDescription(
		"bundle-relative path of a document whose unsaved text is read from stdin and validated in place of the file on disk",
	),
);

/** R38: the OKF version to read the bundle against; only the one this okfit implements is accepted (R43). */
const targetFlag = Flag.String("target").pipe(
	Flag.optional,
	Flag.withDescription(`report what reads differently under this OKF version (only "${OKF_SPEC_VERSION}")`),
);

const fixFlag = Flag.Boolean("fix").pipe(
	Flag.withDefault(false),
	Flag.withDescription("with --target: declare okf_version and root references that resolve only from the bundle root"),
);

const FIX_KINDS = ["okf-version", "root-relative-path"] as const satisfies ReadonlyArray<MigrationFixKind>;

const onlyFlag = Flag.Literals("only", FIX_KINDS).pipe(
	Flag.atLeast(0),
	Flag.withDescription("with --fix: apply only these fixes (repeatable): okf-version, root-relative-path"),
);

const dryRunFlag = Flag.Boolean("dry-run").pipe(
	Flag.withDefault(false),
	Flag.withDescription("with --fix: say what would change and write nothing"),
);

/** R38/R43: the refusals that are the CLI's to make, in the order they are checked. */
const checkUsage = (input: {
	readonly target: Option.Option<string>;
	readonly fix: boolean;
	readonly only: ReadonlyArray<string>;
	readonly dryRun: boolean;
	readonly document: Option.Option<string>;
}): Effect.Effect<void, ValidateUsageError> => {
	const refuse = (reason: string) => Effect.fail(usageError(reason));
	if (Option.isSome(input.target) && input.target.value !== OKF_SPEC_VERSION) {
		return refuse(`--target accepts only "${OKF_SPEC_VERSION}", the OKF version this okfit implements`);
	}
	if (input.fix && Option.isNone(input.target)) return refuse("--fix requires --target");
	if (input.fix && Option.isSome(input.document)) return refuse("--fix cannot be combined with --document");
	if (input.only.length > 0 && !input.fix) return refuse("--only requires --fix");
	if (input.dryRun && !input.fix) return refuse("--dry-run requires --fix");
	return Effect.void;
};

/** The git services the engine is built over and the run reads provenance through, bound once. */
const gitLayers = Layer.mergeAll(Git.layer, GitHistory.layer);

/** What `--fix` did in one bundle: the keys of the envelope's `fixes` without `by_bundle`. */
type BundleFixes = Omit<JsonFixes, "by_bundle">;

/** One entry of the envelope's `fixes.by_bundle`. */
type BundleEntryFixes = NonNullable<JsonFixes["by_bundle"]>[number];

/**
 * The text `--fix` prints for one bundle, before the report. Every name in it may come from the bundle, so each is
 * cleaned. Over several bundles `heading` is the bundle's own heading, which the first line carries (the report prints
 * the bare heading again, so the summary must not).
 */
const printFixes = (fixes: BundleFixes, heading?: string) =>
	Effect.gen(function* () {
		const count = fixes.applied.reduce((sum, edit) => sum + edit.fixes.length, 0);
		const summary = `${fixes.dry_run ? "Would fix" : "Fixed"} ${count} finding(s) in ${fixes.applied.length} file(s)`;
		yield* Console.log(heading === undefined ? summary : `${heading}: ${summary}`);
		for (const edit of fixes.applied) {
			// One line per file: each fix kind in first-appearance order, with a count when it repeats (#482).
			const counts = new Map<string, number>();
			for (const kind of edit.fixes) counts.set(kind, (counts.get(kind) ?? 0) + 1);
			const parts = [...counts].map(([kind, n]) => (n > 1 ? `${kind} (${n})` : kind));
			yield* Console.log(`  ${oneLine(edit.path)}: ${parts.join(", ")}`);
		}
		for (const refusal of fixes.refused) {
			yield* Console.log(`refused: ${oneLine(refusal.file)}: ${oneLine(refusal.reason)}`);
		}
		if (fixes.drifts.length > 0) {
			yield* Console.log(`Integrity drifted (re-verify with okfit verify): ${fixes.drifts.map(oneLine).join(", ")}`);
		}
	});

/** A bundle's `by_bundle` entry when nothing was changed in it. */
const idleFixes = (bundle: string, dryRun: boolean): BundleEntryFixes => ({
	bundle,
	applied: [],
	refused: [],
	drifts: [],
	dry_run: dryRun,
});

/**
 * `okfit validate [targets...] [--root <dir>] [--config <file>] [--format human|json] [--skip-provenance] [--document <bundle-path>]
 * [--target 0.3 [--fix [--only okf-version|root-relative-path]... [--dry-run]]]`.
 *
 * Handler order fixed by the contract (§2 `src/commands/validate.ts`):
 * resolve the project's folder on the engine (`resolveFolderSet`: it stats `--config` (K-1), discovers,
 * resolves the profile with the K-4 warning, merges `DEFAULTS < profile < file` (D-28) and resolves the
 * bundle set, K-12), select the bundles `--bundle` names, run them (`runEntries`), collect and sort the
 * diagnostics, render per `--format` (K-18, K-20 to K-22), and set the exit
 * code without failing the Effect (K-7, K-8).
 *
 * @internal
 */
export const validateCommand = Command.make(
	"validate",
	{
		targets: targetsArg,
		root: rootFlag,
		config: configFlag,
		bundle: bundleFlag,
		noLocal: noLocalFlag,
		verbose: verboseFlag,
		skipProvenance: skipProvenanceFlag,
		requireSecrets: requireSecretsFlag,
		document: documentFlag,
		target: targetFlag,
		fix: fixFlag,
		only: onlyFlag,
		dryRun: dryRunFlag,
	},
	withFormat((input) =>
		Effect.gen(function* () {
			const cwd = process.cwd();
			const now = yield* Now;
			const distribution = yield* CurrentDistribution;

			const body = Effect.gen(function* () {
				// Inside the wrapped body so a refusal under --format json also prints the K-22 error envelope.
				yield* checkUsage(input);
				// The engine resolves the project's folder and runs its bundles (the recipe the MCP server shares). The
				// git-backed lints are the `full` tier's; `--skip-provenance` is the `edit` tier.
				const tier = input.skipProvenance ? ("edit" as const) : ("full" as const);
				const folder = projectFolder(cwd, { root: input.root, config: input.config, noLocal: input.noLocal });
				// One engine, one resolution of the folder: the set is read from the config on disk, before any document.
				const engine = yield* makeEngine({});
				const folderSet = yield* resolveFolderSet(engine, folder, { now, tier });
				const project = yield* selectSet(folderSet.resolved, folderSet.set, {
					bundle: input.bundle,
					// A run over a whole repository that has no bundle has nothing to report; one that asks about a bundle or a
					// file of it still fails.
					allowNone: input.targets.length === 0 && Option.isNone(input.document) && !input.fix,
					cwd,
					noLocal: input.noLocal,
				});
				const { set, selected } = project;
				// `--document` overlays one bundle: `--bundle`'s, or the one that holds the path. With none present nothing
				// is overlaid on a bundle (the project root stands in, as it always did); a named bundle that is not mounted is a
				// usage error, never the project root.
				const documentRoot = Option.isSome(input.document)
					? presentOf(selected).length === 0 && !project.named
						? set.projectRoot
						: (yield* documentBundle(project, input.document.value, cwd)).root
					: set.projectRoot;
				yield* targetsAgree(project, input.targets, cwd);
				if (input.verbose) yield* printSources(set);

				const documents = Option.isSome(input.document)
					? [{ path: input.document.value, text: yield* readDocumentText(input.document.value) }]
					: [];
				const target = Option.getOrUndefined(input.target);
				// The documents are the engine's open buffers, shadowing the files on disk. A bad path fails before anything
				// runs.
				yield* openDocuments(engine, documentRoot, documents, { now });
				const runOptions = {
					now,
					tier,
					// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
					...(target === undefined ? {} : { target }),
				};
				// The run after `--fix` writes is the same call: a validating event reads each bundle from disk again, and a fix
				// writes concept files, never config, so the folder is not resolved a second time.
				const runOnce = runEntries(engine, cwd, selected, runOptions);
				let result = yield* runOnce;

				// R38: plan and apply, then reload and report what remains. Positional targets narrow the fixes too.
				let fixes: JsonFixes | undefined;
				const fixRuns = result.runs.flatMap((run) =>
					Option.isSome(run.result) ? [{ entry: run.entry, bundle: run.result.value.bundle }] : [],
				);
				const json = input.format === "json";
				if (input.fix && target !== undefined && fixRuns.length > 0) {
					const fixOne = (
						entry: BundleEntry,
						bundle: (typeof fixRuns)[number]["bundle"],
						files?: ReadonlyArray<string>,
					) =>
						Effect.map(
							applyMigrationFixes({
								bundle,
								config: entry.config,
								target,
								now,
								dryRun: input.dryRun,
								entry,
								...(files === undefined ? {} : { files }),
								...(input.only.length === 0 ? {} : { only: input.only }),
							}),
							(plan): BundleFixes => ({
								applied: plan.edits.map((edit) => ({ path: edit.path, fixes: edit.fixes })),
								refused: plan.refused.map(({ file, code, reason }) => ({ file, code, reason })),
								drifts: plan.drifts,
								dry_run: input.dryRun,
							}),
						);
					const [only, ...others] = fixRuns;
					// The form follows the bundles the run acts on (the present ones), not how many of them loaded: a bundle
					// that did not load is still a bundle of the run and shows in `by_bundle`.
					const several = result.runs.filter((run) => run.entry.state === "present").length > 1;
					if (only !== undefined && others.length === 0 && !several) {
						// One bundle to fix is the one-bundle run it always was: its failure is the program's failure.
						const files =
							input.targets.length === 0
								? undefined
								: (yield* Targets.resolve(input.targets, only.bundle, cwd, { files: true })).map((t) => t.path);
						const one = yield* fixOne(only.entry, only.bundle, files);
						fixes = one;
						if (!json) yield* printFixes(one);
						if (!input.dryRun && one.applied.length > 0) result = yield* runOnce;
					} else {
						// Several: each bundle in scope is fixed on its own and one's failure does not stop the others. A positional
						// target narrows the fixes to the bundles that hold one (a bundle that holds none is not fixed and gets no note;
						// a target no bundle holds is today's error). Scope first, so nothing is noted or written for a bundle the run
						// does not cover.
						const scopes =
							input.targets.length === 0
								? undefined
								: yield* targetScopes(
										input.targets,
										fixRuns.map((run) => ({
											name: run.entry.name,
											bundle: run.bundle,
											elsewhere: belongsToCodeRepository(set.projectRoot, run.entry),
										})),
										cwd,
									);
						const inScope = fixRuns.filter((run) => scopes === undefined || scopes.has(run.entry.name));
						// A dry run writes nothing, so it plans a read-only bundle too (the engine's guard allows it).
						const { writable, skipped } = input.dryRun
							? { writable: inScope.map((run) => run.entry), skipped: [] }
							: writablePresent(inScope.map((run) => run.entry));
						if (scopes !== undefined && inScope.length > 0 && writable.length === 0) {
							return yield* usageError(
								`--fix cannot write ${skipped.map((entry) => entry.name).join(", ")}: the bundle(s) that hold the target(s) are read-only (--dry-run shows the plan)`,
							);
						}
						yield* printSkipped(skipped);
						// Each job carries its own loaded bundle and files, so a write can never run with another bundle's.
						const jobs = inScope.flatMap((run) =>
							writable.includes(run.entry)
								? [{ ...run.entry, loaded: run.bundle, files: scopes?.get(run.entry.name) }]
								: [],
						);
						const outcomes = yield* perBundle({
							set,
							entries: jobs,
							// The heading rides on the summary line (and is no part of JSON), so perBundle prints none.
							grouped: false,
							run: (job) => fixOne(job, job.loaded, job.files === undefined ? undefined : [...job.files]),
							print: (entry, one) => (json ? Effect.void : printFixes(one, bundleHeading(set, entry))),
							onFailure: (entry, error) => reportFailure(error, bundleHeading(set, entry)),
						});
						const done = new Map(
							outcomes.map(({ entry, result }): [string, BundleEntryFixes] => [
								entry.name,
								Result.isSuccess(result)
									? { bundle: entry.name, ...result.success }
									: {
											...idleFixes(entry.name, input.dryRun),
											failed: {
												message: failureMessage(result.failure),
												exit_code: failureExitCode(result.failure),
												written: result.failure instanceof MigrationWriteError ? [...result.failure.written] : [],
											},
										},
							]),
						);
						// One entry per bundle the run covered, in set order: fixed, failed, or skipped as read-only. A present
						// bundle that did not load (a checkout whose git config okfit will not run git under) failed with the
						// finding the report carries for it, code 2 as that finding makes the report; with positional targets it
						// holds none of them and is not covered.
						const byBundle = result.runs.flatMap((run): ReadonlyArray<BundleEntryFixes> => {
							if (run.entry.state !== "present") return [];
							if (Option.isNone(run.result)) {
								const finding = run.entry.issues.at(-1);
								return scopes === undefined
									? [
											{
												...idleFixes(run.entry.name, input.dryRun),
												failed: {
													message: oneLine(finding?.message ?? "the bundle could not be loaded"),
													exit_code: 2,
													written: [],
												},
											},
										]
									: [];
							}
							if (!inScope.some((scoped) => scoped.entry.name === run.entry.name)) return [];
							return [done.get(run.entry.name) ?? { ...idleFixes(run.entry.name, input.dryRun), skipped: "read-only" }];
						});
						const fixed = byBundle.filter((entry) => entry.failed === undefined && entry.skipped === undefined);
						fixes = {
							applied: fixed.flatMap((entry) => entry.applied.map((edit) => ({ bundle: entry.bundle, ...edit }))),
							refused: fixed.flatMap((entry) => entry.refused.map((item) => ({ bundle: entry.bundle, ...item }))),
							// A drifted id is bare, so it names no bundle: each entry of `by_bundle` carries its own.
							drifts: [],
							dry_run: input.dryRun,
							by_bundle: byBundle,
						};
						// Re-validate after any attempted write: a bundle whose write failed may have written files before it did.
						if (
							!input.dryRun &&
							byBundle.some(
								(entry) => entry.applied.length > 0 || (entry.failed !== undefined && done.has(entry.bundle)),
							)
						) {
							result = yield* runOnce;
						}
					}
				}

				const found = yield* reportOf({
					result,
					named: project.named,
					targets: input.targets,
					cwd,
				});
				const { diagnostics } = found;
				const code = yield* reportSecrets({
					runs: result.runs,
					bundles: found.collected.bundles,
					required: input.requireSecrets,
					code: found.code,
				});
				const report = { ...found, code };

				if (json) {
					const envelope = reportEnvelope({
						set,
						result,
						report,
						distribution,
						...(target === undefined ? {} : { target }),
						...(fixes === undefined ? {} : { fixes }),
					});
					yield* printJson(Schema.encodeSync(JsonEnvelope)(envelope));
				} else {
					// The summary counts what an un-narrowed --fix would refuse, planned over the final bundle and the same
					// overlay the findings came from (#498). A report never fails because this plan did: it falls back to no refusals.
					const refused =
						target === undefined
							? undefined
							: new Map(
									yield* Effect.forEach(result.runs, (run) =>
										Option.isNone(run.result)
											? Effect.succeed([run.entry.name, []] as const)
											: Effect.map(
													summaryRefusals(
														planMigrationFixes({
															bundle: run.result.value.bundle,
															config: run.entry.config,
															target,
															now,
														}).pipe(provideDocuments(run.entry.root, run.entry.root === documentRoot ? documents : [])),
													),
													(refusals) => [run.entry.name, refusals] as const,
												),
									),
								);
					yield* printSetText({
						set,
						runs: result.runs,
						bundles: found.collected.bundles,
						command: "validate",
						diagnostics,
						named: project.named,
						cwd,
						noBundles: noBundlesLine(project, cwd),
						fix: input.fix,
						...(target === undefined ? {} : { target }),
						...(refused === undefined ? {} : { refused }),
					});
				}

				yield* CliExit.set(code);
			}).pipe(Effect.scoped, Effect.provide(gitLayers));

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
	Command.withDescription("Load config and bundle, run conformance and lint checks, and render the diagnostics."),
);
