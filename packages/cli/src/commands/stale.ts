import { CliExit, CliInteractive, Doc } from "@effected/cli-kit";
import { Git } from "@effected/git";
import { CurrentDistribution } from "@effected/kit";
import type { BundleEntry, StaleRunResult } from "@okfit/engine";
import {
	Now,
	StaleEnvelope,
	VerifySelectionError,
	belongsToCodeRepository,
	jsonError,
	provideConfig,
	runStale,
	staleEnvelope,
	staleSetReport,
} from "@okfit/engine";
import { Console, DateTime, Effect, Option, Path, Result, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { bundleFlag, configFlag, noLocalFlag, verboseFlag } from "../internal/bundle-flag.js";
import {
	actingBundles,
	bundleHeading,
	exitForNamedInvalid,
	printSources,
	printUnreadable,
	resolveSet,
	setLevel,
	unavailableLines,
} from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { printJson } from "../internal/printJson.js";
import { rootFlag } from "../internal/root.js";
import { displayRoot } from "../render/human.js";
import { humanMalformed, humanStaleDoc, staleSummary } from "../render/stale.js";
import { CLI_VERSION } from "../version.js";
import { reverifyStale } from "./stale-verify.js";

const verifyFlag = Flag.Boolean("verify").pipe(
	Flag.withDefault(false),
	Flag.withDescription("after the report, pick stale concepts to re-verify and roll their stale_after forward"),
);

const dryRunFlag = Flag.Boolean("dry-run").pipe(
	Flag.withDefault(false),
	Flag.withDescription("with --verify, show what would be written without writing it"),
);

/**
 * `okfit stale [--root <dir>] [--config <file>] [--format human|json]`.
 *
 * Same handler skeleton as `commands/validate.ts`/`commands/context.ts` —
 * stat `--config` (K-1) via `provideConfig`, resolve the project and
 * bundle roots through `resolveProjectConfig` — then it diverges:
 * `@okfit/engine`'s `runStale` (`Bundle.load` then
 * `Derive.staleReport(bundle, now)`), render, and always exit `0`: this is
 * a report, not a check, and the `stale` lint rule (part of `okfit
 * validate`/`okfit lint`) is where staleness fails a run.
 *
 * @internal
 */
export const staleCommand = Command.make(
	"stale",
	{
		root: rootFlag,
		config: configFlag,
		bundle: bundleFlag,
		noLocal: noLocalFlag,
		verbose: verboseFlag,
		verify: verifyFlag,
		dryRun: dryRunFlag,
	},
	withFormat((input) =>
		Effect.gen(function* () {
			const cwd = process.cwd();
			const discoveryCwd = Option.getOrElse(input.root, () => cwd);
			const now = yield* Now;
			const path = yield* Path.Path;
			const distribution = yield* CurrentDistribution;

			const body = Effect.gen(function* () {
				// Decide before loading the bundle or printing anything: a run that
				// cannot mount a screen (agent/ci audience, a pipe, --format json) is a
				// plain 64, exactly as for bare `okfit verify`.
				if (input.dryRun && !input.verify) return yield* new VerifySelectionError({ reason: "dry-run-needs-verify" });
				if (input.verify && !(yield* CliInteractive)) {
					return yield* new VerifySelectionError({ reason: "no-selection" });
				}
				const project = yield* resolveSet({
					root: input.root,
					config: input.config,
					bundle: input.bundle,
					noLocal: input.noLocal,
					cwd,
				});
				if (input.verbose) yield* printSources(project.set);
				yield* exitForNamedInvalid(project, { printFindings: input.format === "json" });
				// The set's own findings (a checkout whose bundles could not be resolved) count toward stale's exit.
				const setFindings = setLevel(project, cwd);
				if (setFindings.code > 0) yield* CliExit.set(setFindings.code);
				const { set } = project;
				// `--verify` writes, so it needs a bundle to write: a set where none is readable is a usage error, as it
				// was before the run covered several bundles (and a named bundle that is not mounted is one too).
				const acting = input.verify ? yield* actingBundles(project, cwd) : [];
				// `--verify` over one bundle to act on reports that bundle alone, as it always did; the lines for the set's
				// other bundles belong to a report over several.
				const entries = input.verify && acting.length === 1 ? acting : project.selected;

				const ran: Array<{ readonly entry: BundleEntry; readonly result: StaleRunResult }> = [];
				for (const entry of entries) {
					if (entry.state !== "present") continue;
					const answer = yield* Effect.result(runStale({ root: entry.root, now }));
					if (Result.isSuccess(answer)) ran.push({ entry, result: answer.success });
					else if (project.named || !belongsToCodeRepository(set.projectRoot, entry)) return yield* answer.failure;
					else yield* printUnreadable([entry]);
				}

				if (input.format === "json") {
					const envelope = staleSetReport({
						okfitVersion: CLI_VERSION,
						producer: "okfit",
						set,
						entries,
						ran,
						now,
						named: project.named,
						path,
						// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
						...(Option.isSome(distribution) ? { distribution: distribution.value } : {}),
					});
					yield* printJson(Schema.encodeSync(StaleEnvelope)(envelope));
					return;
				}

				for (const text of setFindings.lines) yield* Console.log(text);
				if (setFindings.noBundles !== undefined) yield* Console.log(setFindings.noBundles);
				const grouped = entries.length > 1;
				for (const entry of entries) {
					const found = ran.find((r) => r.entry === entry);
					if (found === undefined) {
						for (const text of unavailableLines(set, entry)) yield* Console.log(text);
						continue;
					}
					if (grouped) yield* Console.log(bundleHeading(set, entry));
					const envelope = staleEnvelope({
						okfitVersion: CLI_VERSION,
						producer: "okfit",
						okfVersion: null,
						root: entry.root,
						profile: null,
						now,
						concepts: found.result.bundle.concepts.size,
						items: found.result.items,
						malformed: found.result.malformed,
					});
					yield* Doc.print(humanStaleDoc(envelope.items, { root: entry.root }));
					for (const line of humanMalformed(envelope.malformed)) yield* Console.log(line);
					yield* Console.error(
						staleSummary(
							envelope.summary.stale,
							envelope.summary.concepts,
							displayRoot(cwd, entry.root),
							envelope.summary.malformed,
						),
					);
				}
				if (input.verify) {
					yield* reverifyStale({
						set,
						// The bundles the report just covered and could read, each written (or refused) on its own.
						entries: acting,
						now,
						// Whole seconds: the attestation `at` is written without fractional digits, like every other `at`.
						at: DateTime.startOf(now, "second"),
						dryRun: input.dryRun,
					}).pipe(
						Effect.catchTag("NotInteractive", () => Effect.fail(new VerifySelectionError({ reason: "no-selection" }))),
					);
				}
			}).pipe(
				Effect.provide(Git.layer),
				provideConfig({ explicitConfigPath: input.config, discoveryCwd }),
				// #217: machine output never prompts. Narrows only.
				CliInteractive.unless(input.format === "json"),
			);

			// K-22: under --format json, an infrastructure failure ALSO gets a stdout
			// envelope, reusing @okfit/engine's render/json.ts#jsonError unchanged —
			// the same idiom validate.ts/context.ts/verify.ts/sync.ts already share.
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
		"List every concept whose stale_after instant has passed as of now, with how many whole days past it.",
	),
);
