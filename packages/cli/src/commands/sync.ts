import { CliExit, CliInteractive } from "@effected/cli-kit";
import { Git } from "@effected/git";
import { CurrentDistribution } from "@effected/kit";
import { Timestamp } from "@okfit/core";
import type { BundleEntry, SyncMode, SyncResult } from "@okfit/engine";
import {
	GitHistory,
	Now,
	SyncEnvelope,
	SyncPublicationConflictError,
	collect,
	forDiagnostics,
	jsonError,
	provideConfig,
	stampPublication,
	syncEnvelope,
} from "@okfit/engine";
import { ProfileKeys } from "@okfit/profiles";
import { Console, DateTime, Effect, Layer, Option, Path, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { bundleFlag, configFlag, noLocalFlag, verboseFlag } from "../internal/bundle-flag.js";
import {
	bundleHeading,
	jsonBundles,
	loadedByName,
	notMountedLine,
	presentOf,
	printSkipped,
	printSources,
	publicationHolder,
	resolveSet,
	setLevel,
	writablePresent,
} from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { printJson } from "../internal/printJson.js";
import { rootFlag } from "../internal/root.js";
import { reportStagedSecrets } from "../internal/staged-secrets.js";
import { dataRoot, line } from "../render/human.js";
import { humanClockWarning, humanPublication, humanSync, publicationNotes } from "../render/sync.js";
import { CLI_VERSION } from "../version.js";
import { syncWithConfirm } from "./sync-confirm.js";

/**
 * S-13: a REPEATED `Flag.Literals`, not a comma-separated `Flag.String`.
 * `Flag.atLeast(0)` allows zero occurrences (all three modes run) up
 * through any number. Each occurrence is independently validated by the
 * underlying `Choice` primitive, so a bad token (`--only badmode`) is a
 * genuine parse-time `CliError.InvalidValue` → `ShowHelp` → `bin.ts`'s
 * existing 64 remap — no new error class, no hand-built `ShowHelp`
 * (contract §11, S-13, judge note 9).
 *
 * Note: `Flag.Literals`'s installed signature (`effect/cli/Flag.ts:178-181`)
 * takes `(name: string, literals: ReadonlyArray<string>)` — not the `[value, label]` tuple-pair form
 * `Flag.ChoiceWithValue` takes. The contract's own `onlyFlag` sketch
 * writes tuple pairs; since every pair's two elements are identical
 * (`["generated", "generated"]`, etc.), the plain string-array form
 * below is the same flag, verified against the installed primitive
 * rather than copied byte-for-byte from the contract's prose.
 */
const onlyFlag = Flag.Literals("only", ["generated", "index", "log"] as const).pipe(
	Flag.atLeast(0),
	Flag.withDescription(
		"restrict the run to these modes (repeatable: --only generated --only index); default: all three",
	),
);

const dryRunFlag = Flag.Boolean("dry-run").pipe(
	Flag.withDefault(false),
	Flag.withDescription("compute every result and write nothing"),
);

const yesFlag = Flag.Boolean("yes").pipe(
	Flag.withDefault(false),
	Flag.withDescription("skip the interactive confirm and write the plan"),
);

/**
 * #18: log mode's inclusive floor; a malformed value fails at parse time (`ShowHelp` -> exit `64`). The shape
 * alone is not enough: log mode compares the floor with each day as a string, so an impossible day (2026-13-45,
 * 2026-02-30) would silently stand for a later one. Core's `Timestamp` decides what a calendar day is (#513).
 */
const ISO_DATE = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter(
			(value: string) =>
				(/^\d{4}-\d{2}-\d{2}$/u.test(value) && Option.isSome(Schema.decodeUnknownOption(Timestamp)(value))) ||
				"Expected a calendar date (YYYY-MM-DD)",
		),
	),
);

const sinceFlag = Flag.String("since").pipe(
	Flag.withSchema(ISO_DATE),
	Flag.optional,
	Flag.withDescription(
		"log mode's inclusive floor, a calendar date (YYYY-MM-DD; an impossible day is a usage error): consider every committed concept dated on or after it; default: the newest date already in log.md",
	),
);

const stagedFlag = Flag.Boolean("staged").pipe(
	Flag.withDefault(false),
	Flag.withDescription(
		"pre-commit mode: stamp only the concepts in the git index, with now as generated.at, and re-add what was written; log mode dates the commit's own log.md entry with the same instant",
	),
);

const publicationFlag = Flag.String("publication").pipe(
	Flag.optional,
	Flag.withDescription(
		`restamp one Publication's ${ProfileKeys.renders} digests after re-rendering its page; runs nothing else`,
	),
);

/**
 * `okfit sync [--root <dir>] [--config <file>] [--only <mode>]... [--dry-run]
 * [--format human|json] [--since <YYYY-MM-DD>] [--staged]
 * [--publication <id>] [--yes]`. On an interactive run `sync` shows its plan and
 * confirms before writing (issue #229); `--yes` skips the confirm. `--publication` runs only `stampPublication` and
 * rejects `--only`, `--staged` and `--since`.
 *
 * Handler order fixed by contract §4.3. Steps 1–3 are `context`'s/
 * `validate`'s handler in substance — stat `--config` (K-1) via
 * `provideConfig`, resolve the project and bundle roots through
 * `resolveProjectConfig` — then it diverges: build the `--only` mode
 * set (default: all three modes, `--staged` included (#295);
 * order irrelevant either way — `runSync`'s own fixed order wins, not
 * `--only`'s occurrence order), run `runSync` with BOTH `Git.layer` and
 * `GitHistory.layer` provided (S-16, mirroring `verify.ts:134`'s
 * `Git.layer`-alone provision one layer up: here two layers are needed
 * because `GitHistory.layer` does not re-expose `Git` even though it is
 * built on it), render, and always exit `0`. There is no content tier:
 * every typed failure is exit `3` through `bin.ts`'s existing
 * `reportFailures`; an unknown `--only` token never reaches this handler at all — it fails
 * at parse time, exit `64`.
 *
 * @internal
 */
export const syncCommand = Command.make(
	"sync",
	{
		root: rootFlag,
		config: configFlag,
		bundle: bundleFlag,
		noLocal: noLocalFlag,
		verbose: verboseFlag,
		only: onlyFlag,
		dryRun: dryRunFlag,

		since: sinceFlag,
		staged: stagedFlag,
		publication: publicationFlag,
		yes: yesFlag,
	},
	withFormat((input) =>
		Effect.gen(function* () {
			const cwd = process.cwd();
			const discoveryCwd = Option.getOrElse(input.root, () => cwd);
			const distribution = yield* CurrentDistribution;

			const body = Effect.gen(function* () {
				const path = yield* Path.Path;
				const project = yield* resolveSet({
					root: input.root,
					config: input.config,
					bundle: input.bundle,
					noLocal: input.noLocal,
					cwd,
				});
				const { set, selected } = project;
				if (input.verbose) yield* printSources(set);

				if (Option.isSome(input.publication)) {
					const conflicts = [
						...(input.only.length > 0 ? ["--only"] : []),
						...(input.staged ? ["--staged"] : []),
						...(Option.isSome(input.since) ? ["--since"] : []),
					];
					if (conflicts.length > 0) return yield* new SyncPublicationConflictError({ flags: conflicts });
					const entry = yield* publicationHolder(project, input.publication.value, cwd);
					const stamped = yield* stampPublication({
						bundleRoot: entry.root,
						id: input.publication.value,
						entry,
						dryRun: input.dryRun,
						set,
					});
					// On stderr in every format, so `--format json` stays one document on stdout.
					for (const note of publicationNotes(stamped)) yield* Console.error(note);
					if (input.format === "json") {
						const envelope = syncEnvelope({
							okfitVersion: CLI_VERSION,
							root: dataRoot(cwd, entry.root),
							dryRun: input.dryRun,
							publication: stamped,
							// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
							...(Option.isSome(distribution) ? { distribution: distribution.value } : {}),
						});
						yield* printJson(Schema.encodeSync(SyncEnvelope)(envelope));
					} else {
						for (const line of humanPublication(stamped, input.dryRun)) {
							yield* Console.log(line);
						}
					}
					return;
				}

				const modes: ReadonlySet<SyncMode> =
					input.only.length > 0 ? new Set(input.only) : new Set<SyncMode>(["generated", "index", "log"]);

				const now = yield* Now;
				const staged = input.staged ? { at: DateTime.startOf(now, "second") } : undefined;

				// A run over every bundle writes the ones it may and notes the read-only ones; a run that names a bundle
				// hands it to the engine's guard, which refuses a read-only one before any file changes.
				const { writable, skipped } = project.named
					? { writable: presentOf(selected), skipped: [] }
					: writablePresent(selected);
				const results: Array<{ readonly entry: BundleEntry; readonly result: SyncResult }> = [];
				// An invalid bundle is never written: say why on stderr, as validate does, and exit with its finding's code.
				// The set's own findings (a checkout whose bundles could not be resolved) are reported the same way and
				// count toward the exit, so a run that silently lost a checkout's bundles does not read as clean.
				const setFindings = setLevel(project, cwd);
				for (const text of setFindings.lines) yield* Console.error(text);
				let invalidCode: 0 | 1 | 2 = setFindings.code;
				// Before any bundle is written: a secret a commit takes in stays in history, so one refuses the whole run.
				const refused = input.staged && (yield* reportStagedSecrets(presentOf(writable)));
				if (refused) invalidCode = Math.max(invalidCode, 1) as 1 | 2;
				// A bundle skipped as read-only is a note, not part of the run: headings only when more than one bundle is.
				const grouped = selected.length - skipped.length > 1;
				// A set that holds no bundle says so on stdout, in human output only: a JSON document is all of stdout.
				if (input.format !== "json" && setFindings.noBundles !== undefined) yield* Console.log(setFindings.noBundles);
				for (const entry of selected) {
					if (entry.state === "not-mounted") {
						// A note, like the skipped one: on stderr in every format, so a JSON document is all of stdout.
						yield* Console.error(notMountedLine(set, entry));
						continue;
					}
					if (entry.state === "invalid") {
						const findings = collect([], entry.issues, [], [], entry.name);
						for (const finding of findings) yield* Console.error(line(finding));
						invalidCode = Math.max(invalidCode, forDiagnostics(findings)) as 0 | 1 | 2;
						continue;
					}
					if (refused || !writable.includes(entry)) continue;
					// #509: set when the confirm screen already showed the clock warning, so it prints once.
					const shown = { clockWarning: false };
					const result = yield* syncWithConfirm(
						{
							bundleRoot: entry.root,
							config: entry.config,
							modes,
							dryRun: input.dryRun,
							now,
							entry,
							// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
							...(Option.isSome(input.since) ? { logSince: input.since.value } : {}),
							...(staged === undefined ? {} : { staged }),
						},
						input.yes,
						undefined,
						shown,
					).pipe(Effect.provide(Layer.mergeAll(Git.layer, GitHistory.layer)));
					results.push({ entry, result });

					if (input.format !== "json") {
						if (grouped) yield* Console.log(bundleHeading(set, entry));
						for (const line of humanSync(result)) {
							yield* Console.log(line);
						}
						// #509: once per run, on stderr, human output only (the envelope's clock_behind carries it for JSON).
						const warning = humanClockWarning(result);
						if (warning !== undefined && !shown.clockWarning) yield* Console.error(warning);
					}
				}
				yield* printSkipped(skipped);
				if (invalidCode > 0) yield* CliExit.set(invalidCode);

				if (input.format === "json") {
					// The top-level modes are the one bundle's when the run holds one, else the project's own `[bundle]`'s;
					// `by_bundle` carries every bundle that ran.
					const [only] = results;
					const primary =
						selected.length === 1
							? only
							: results.find((entry) => Option.isSome(project.own) && entry.entry.name === project.own.value.name);
					const loaded = yield* loadedByName(project);
					const envelope = syncEnvelope({
						okfitVersion: CLI_VERSION,
						root: dataRoot(cwd, selected.length === 1 && only !== undefined ? only.result.bundleRoot : set.projectRoot),
						dryRun: input.dryRun,
						bundles: jsonBundles(path, set, selected, loaded),
						configSources: set.sources,
						perBundle: results.map(({ entry, result }) => ({ bundle: entry.name, result })),
						// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
						...(primary === undefined ? {} : { result: primary.result }),
						...(Option.isSome(distribution) ? { distribution: distribution.value } : {}),
						// The envelope carries the code the process exits with, never a literal 0.
						exitCode: invalidCode,
					});
					yield* printJson(Schema.encodeSync(SyncEnvelope)({ ...envelope, ...setFindings.json }));
				}
			}).pipe(
				provideConfig({ explicitConfigPath: input.config, discoveryCwd }),
				// #217: machine output never prompts; narrows only (see verify.ts).
				CliInteractive.unless(input.format === "json"),
			);

			// K-22: under --format json an infrastructure failure ALSO gets a
			// stdout envelope, reusing @okfit/engine's render/json.ts#jsonError unchanged — the
			// same idiom validate.ts, context.ts, and verify.ts already share.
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
		"Regenerate the derived-content families that no other command produces: generated.at, index.md, and " +
			"log.md, all from git history and the bundle's own concepts. Mechanical and agent-runnable; never an " +
			"attestation and never touches verified.",
	),
);
