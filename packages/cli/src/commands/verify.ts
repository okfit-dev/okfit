import { CliInteractive, Doc } from "@effected/cli-kit";
import { Git } from "@effected/git";
import { CurrentDistribution } from "@effected/kit";
import { Bundle, GENERATED_AT_TOLERANCE_TEXT, Timestamp } from "@okfit/core";
import {
	Now,
	RevokeEnvelope,
	Targets,
	VerifyEnvelope,
	VerifySelectionError,
	futureAtRefusal,
	jsonError,
	provideConfig,
	repositoryTrustFor,
	revokeEnvelope,
	runRevoke,
	runRevokeIds,
	runVerify,
	runVerifyIds,
	verifyEnvelope,
} from "@okfit/engine";
import { Console, DateTime, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bundleFlag, configFlag, noLocalFlag, verboseFlag } from "../internal/bundle-flag.js";
import { actingBundles, holdingBundle, printSources, printUnavailable, resolveSet } from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { printJson } from "../internal/printJson.js";
import { rootFlag } from "../internal/root.js";
import { dataRoot } from "../render/human.js";
import { humanRevokeDoc, humanRevokeSkipped, humanVerifyDoc } from "../render/verify.js";
import { CLI_VERSION } from "../version.js";
import type { Reverify } from "./verify-confirm.js";
import { confirmReverify } from "./verify-confirm.js";
import { planFor, printBatchResult, verifyBatched, verifyPicked } from "./verify-set.js";

/** Concept targets: ids, cwd-relative paths or absolute paths, mixed (spec section 13). */
const targetsArg = Argument.String("targets").pipe(
	Argument.variadic({ min: 0 }),
	Argument.withDescription(
		"concepts to verify: ids (leading / and trailing .md tolerated), or paths to concept files; omit with --all or --type",
	),
);

/** Issue #138: attest every unverified concept whose type sets `require_verified`. */
const allFlag = Flag.Boolean("all").pipe(
	Flag.withDefault(false),
	Flag.withDescription(
		"verify every concept whose type sets require_verified and whose verification by you is not current; drafts are skipped",
	),
);

/** Issue #138: narrow (or, without --all, define) the batch to these types. */
const typeFlag = Flag.String("type").pipe(
	Flag.atLeast(0),
	Flag.withDescription(
		"verify every concept of this type whose verification by you is not current (repeatable); implies --all's selection rule for the named types",
	),
);

/** Issue #185: settle the concept in the same write as the attestation. */
const stableFlag = Flag.Boolean("stable").pipe(
	Flag.withDefault(false),
	Flag.withDescription("also set status: stable in the same write; needs targets that name one concept"),
);

/** Issue #185: record a review without settling. */
const draftFlag = Flag.Boolean("draft").pipe(
	Flag.withDefault(false),
	Flag.withDescription("also set (or keep) status: draft in the same write; needs targets that name one concept"),
);

/** Take back your own verification of one concept. */
const revokeFlag = Flag.Boolean("revoke").pipe(
	Flag.withDefault(false),
	Flag.withDescription(
		"remove your own verified entries from the concept (and its integrity binding); needs concept targets, excludes --all, --type, --stable, --draft and --at",
	),
);

/** V-6: `Flag.String`, decoded through core's `Timestamp` — never `Flag.Date`, which yields a bare Date. */
const atFlag = Flag.String("at").pipe(
	Flag.optional,
	Flag.withDescription(
		`ISO 8601 timestamp with an explicit offset, or a date (YYYY-MM-DD, read as midnight UTC), to record instead of now; a value that is not a timestamp, or one more than ${GENERATED_AT_TOLERANCE_TEXT} later than now, is a usage error, and one earlier than the concept's generated.at (OKF 0.3 5.3) is refused`,
	),
);

/** V-6/V-8: the preview is a flag, never a prompt. */
const dryRunFlag = Flag.Boolean("dry-run").pipe(
	Flag.withDefault(false),
	Flag.withDescription("print the exact fragment a real run would splice in; write nothing"),
);

/** Skip the interactive "what changed" patch and re-verify prompt for a concept that drifted or cites code that changed. */
const noDiffFlag = Flag.Boolean("no-diff").pipe(
	Flag.withDefault(false),
	Flag.withDescription(
		"do not show what changed or ask before re-verifying a concept that drifted or cites code that changed; the interactive prompt is the only thing this turns off",
	),
);

/**
 * `okfit verify [<target>...] [--root <dir>] [--all] [--type <Type>]... [--stable|--draft]
 * [--revoke] [--config <file>] [--at <iso>] [--dry-run] [--no-diff] [--format human|json]`.
 *
 * Handler order: `provideConfig` stats an explicit `--config` (K-1) before
 * the handler runs. The handler then makes the usage checks, which read
 * nothing on disk: the selection flags, then `at` (the `Now` service, or
 * `--at` through `Schema.decodeUnknownEffect(Timestamp)`, never the throwing
 * sync decoder; a value that is not a timestamp, or one more than the
 * tolerance (`GENERATED_AT_TOLERANCE`) later than now, is a `VerifySelectionError`). Then `context`'s handler in
 * substance — discover and read the config, resolve the profile and roots
 * through `resolveProjectConfig` — then resolve the targets, provide `Git`
 * for `Derivation.generatedBy`, run the splice and the atomic write, and
 * render. There is no content tier: a success is exit `0`, and a typed
 * failure takes its own exit code through `reportFailures`: `64` for a usage
 * error such as `VerifySelectionError` or `TargetResolutionError`, `130` for
 * the kit's `Cancelled` (the picker quit on Esc, `q`, Ctrl-C or a "no"
 * answer, or the re-verify prompt quit on Esc or Ctrl-C), `3` for the rest.
 *
 * @internal
 */
export const verifyCommand = Command.make(
	"verify",
	{
		targets: targetsArg,
		root: rootFlag,
		config: configFlag,
		bundle: bundleFlag,
		noLocal: noLocalFlag,
		verbose: verboseFlag,
		all: allFlag,
		type: typeFlag,
		stable: stableFlag,
		draft: draftFlag,
		revoke: revokeFlag,
		at: atFlag,
		dryRun: dryRunFlag,
		noDiff: noDiffFlag,
	},
	withFormat((input) =>
		Effect.gen(function* () {
			const cwd = process.cwd();

			const batch = input.all || input.type.length > 0;
			const discoveryCwd = Option.getOrElse(input.root, () => cwd);
			const distribution = yield* CurrentDistribution;

			const body = Effect.gen(function* () {
				// --revoke is its own mode: validate its usage first, before the clock, --at, config discovery or git
				// (an explicit --config is statted before this handler runs, by provideConfig).
				if (input.revoke) {
					const conflicts = [
						...(input.all ? ["--all"] : []),
						...(input.type.length > 0 ? ["--type"] : []),
						...(input.stable ? ["--stable"] : []),
						...(input.draft ? ["--draft"] : []),
						...(Option.isSome(input.at) ? ["--at"] : []),
					];
					if (conflicts.length > 0) {
						return yield* new VerifySelectionError({ reason: "revoke-conflict", detail: conflicts.join(", ") });
					}
					if (input.targets.length === 0) return yield* new VerifySelectionError({ reason: "revoke-needs-id" });
				}
				// Issue #138: targets or --all/--type, never both; checked before config is touched.
				if (input.targets.length > 0 && batch) {
					return yield* new VerifySelectionError({ reason: "targets-and-batch" });
				}
				if (input.stable && input.draft) return yield* new VerifySelectionError({ reason: "status-conflict" });
				// A batch, or no target at all, can never name one concept: refuse before config. Targets that
				// name one concept in several spellings are counted after they resolve (below).
				if ((input.stable || input.draft) && (batch || input.targets.length === 0)) {
					return yield* new VerifySelectionError({ reason: "status-and-batch" });
				}

				// Contract §12 note 7: decodeUnknownSync THROWS, and a throw inside
				// Effect.gen is a defect, not a typed failure. The Effect-returning
				// decoder is mandatory here. The clock's own value carries
				// milliseconds; truncate it to whole seconds so a recorded
				// attestation matches every documented example (README,
				// cli-commands.md). `--at` is never truncated — it is recorded
				// exactly as the caller gave it. Both `--at` refusals are usage
				// errors (exit 64) decided here, before config, the bundle or any
				// picker is touched: a value that is not a timestamp (#513), and one
				// more than the tolerance (`GENERATED_AT_TOLERANCE`) later than now (#503). The default (now) is
				// never ahead of itself.
				const now = yield* Now;
				const rawAt = input.at;
				const at = Option.isNone(rawAt)
					? DateTime.startOf(now, "second")
					: yield* Schema.decodeUnknownEffect(Timestamp)(rawAt.value).pipe(
							Effect.mapError(() => new VerifySelectionError({ reason: "at-malformed", detail: rawAt.value })),
						);
				if (Option.isSome(rawAt)) {
					const future = futureAtRefusal(at, now);
					if (future !== undefined) return yield* future;
				}

				const project = yield* resolveSet({
					root: input.root,
					config: input.config,
					bundle: input.bundle,
					noLocal: input.noLocal,
					cwd,
				});
				if (input.verbose) yield* printSources(project.set);
				if (input.targets.length === 0) {
					// Bare `verify` (the picker) and `--all` / `--type` (the batch) act on every bundle they may write.
					const entries = yield* actingBundles(project, cwd);
					// A project with one bundle to act on prints what it always printed: the not-mounted and invalid lines for
					// the set's other bundles belong to a run over several, and to text output only.
					const printUnavailableLines =
						entries.length > 1 && input.format !== "json"
							? printUnavailable(project.set, project.selected)
							: Effect.void;
					if (batch) {
						yield* printUnavailableLines;
						return yield* verifyBatched({
							set: project.set,
							entries,
							types: input.type,
							at,
							now,
							dryRun: input.dryRun,
							json: input.format === "json",
							cwd,
							distribution: Option.getOrUndefined(distribution),
						});
					}
					// Without `otherwise`, a run that cannot mount a screen (agent/ci audience, pipe, --format json) fails
					// `NotInteractive`, which is the 64 below, not a prompt. Decide before any bundle is read and before
					// anything is printed, so a non-interactive run is a plain 64 and nothing else, whatever state a bundle
					// or git identity is in.
					if (!(yield* CliInteractive)) return yield* new VerifySelectionError({ reason: "no-selection" });
					yield* printUnavailableLines;
					const plan = yield* planFor({
						set: project.set,
						entries,
						candidates: "unverified",
						dryRun: input.dryRun,
						at,
						now,
					});
					return yield* verifyPicked({
						set: project.set,
						plan,
						source: {
							empty: (by) => `nothing to verify: every require_verified concept is already attested by ${by}`,
							message: "Attest which concepts?",
						},
						at,
						now,
						dryRun: input.dryRun,
						refreshStaleAfter: false,
					}).pipe(
						Effect.catchTag("NotInteractive", () => Effect.fail(new VerifySelectionError({ reason: "no-selection" }))),
					);
				}
				// The bundle that holds the targets. Every write below hands its entry to the engine, which refuses a
				// read-only bundle before any file changes.
				const entry = yield* holdingBundle(project, input.targets, cwd);
				const resolved = { bundleRoot: entry.root, projectRoot: entry.projectRoot, config: entry.config };

				// Every target resolves before anything runs; any bad one fails them all (exit 64).
				let ids: ReadonlyArray<string> = [];
				if (input.targets.length > 0) {
					const bundle = yield* Bundle.load({ root: resolved.bundleRoot });
					const targets = yield* Targets.resolve(input.targets, bundle, cwd);
					ids = targets.map((target) => target.id as string);
					// Targets.resolve collapses one concept named twice to a single id; two distinct concepts
					// would go to the id-list run, which takes no status, so this is the only guard (#514).
					if ((input.stable || input.draft) && ids.length !== 1) {
						return yield* new VerifySelectionError({ reason: "status-needs-one-concept", detail: String(ids.length) });
					}
				}

				if (input.revoke) {
					const revokeOptions = {
						entry,
						bundleRoot: resolved.bundleRoot,
						projectRoot: resolved.projectRoot,
						config: resolved.config,
						dryRun: input.dryRun,
					};
					const { revoked: results, skipped } =
						ids.length === 1
							? { revoked: [yield* runRevoke({ id: ids[0] as string, ...revokeOptions })], skipped: [] }
							: yield* runRevokeIds({ ids, ...revokeOptions });
					// A file a link kept the run from writing is named on stderr, so stdout stays the result in both formats.
					for (const entry of skipped) yield* Console.error(humanRevokeSkipped(entry));
					const envelopes = results.map((result) =>
						Schema.encodeSync(RevokeEnvelope)(
							revokeEnvelope({
								okfitVersion: CLI_VERSION,
								id: result.id,
								path: `${dataRoot(cwd, result.bundleRoot)}/${result.conceptPath}`,
								by: result.by,
								removed: result.removed,
								bindingCleared: result.bindingCleared,
								dryRun: result.dryRun,
								// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
								...(Option.isSome(distribution) ? { distribution: distribution.value } : {}),
							}),
						),
					);
					if (input.format === "json") {
						// R2: one target keeps the bare object; several are an array of the same envelopes.
						yield* printJson(ids.length === 1 ? envelopes[0] : envelopes);
					} else {
						for (const result of results) {
							yield* Doc.print(
								humanRevokeDoc({
									id: result.id,
									by: result.by,
									removed: result.removed,
									bindingCleared: result.bindingCleared,
									dryRun: result.dryRun,
								}),
							);
						}
					}
					return;
				}

				const status = input.stable ? "stable" : input.draft ? "draft" : undefined;

				if (ids.length > 1) {
					const result = yield* runVerifyIds({
						entry,
						bundleRoot: resolved.bundleRoot,
						projectRoot: resolved.projectRoot,
						config: resolved.config,
						at,
						now,
						dryRun: input.dryRun,
						ids,
					});
					yield* printBatchResult(result, {
						json: input.format === "json",
						cwd,
						distribution: Option.getOrUndefined(distribution),
					});
					return;
				}

				// Exactly one target is left here (R1): today's single-concept path.
				const [singleId] = ids;
				if (singleId === undefined) return yield* new VerifySelectionError({ reason: "no-selection" });

				// A concept that drifted, or whose cited code changed, on a terminal: show what changed and ask first.
				// Declining is exit 0 with nothing written.
				const decision: Reverify = yield* confirmReverify({
					entry,
					id: singleId,
					bundleRoot: resolved.bundleRoot,
					projectRoot: resolved.projectRoot,
					config: resolved.config,
					now: at,
					clock: now,
					noDiff: input.noDiff,
					dryRun: input.dryRun,
					...(status === undefined ? {} : { status }),
				}).pipe(repositoryTrustFor(entry));
				if (!decision.proceed) {
					yield* Console.log(`not re-verified: ${singleId}; nothing written`);
					return;
				}

				const result = yield* runVerify({
					entry,
					id: singleId,
					bundleRoot: resolved.bundleRoot,
					projectRoot: resolved.projectRoot,
					config: resolved.config,
					at,
					now,
					dryRun: input.dryRun,
					...(status === undefined ? {} : { status }),
					...(decision.shown === undefined ? {} : { shown: decision.shown }),
					...(decision.shownCited === undefined ? {} : { shownCited: decision.shownCited }),
				});

				const displayPath = `${dataRoot(cwd, result.bundleRoot)}/${result.conceptPath}`;

				if (input.format === "json") {
					const envelope = verifyEnvelope({
						okfitVersion: CLI_VERSION,
						id: result.id,
						path: displayPath,
						by: result.by,
						at: result.at,
						dryRun: result.dryRun,
						status: result.status,
						priorIntegrity: result.priorDrift,
						notRecorded: result.notRecorded,
						// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
						...(Option.isSome(distribution) ? { distribution: distribution.value } : {}),
					});
					yield* printJson(Schema.encodeSync(VerifyEnvelope)(envelope));
				} else {
					yield* Doc.print(
						humanVerifyDoc({
							id: result.id,
							by: result.by,
							at: result.at,
							priorAt: result.priorAt,
							dryRun: result.dryRun,
							fragment: result.fragment,
							status: result.status,
							statusFragment: result.statusFragment,
							priorDrift: result.priorDrift,
							notRecorded: result.notRecorded,
						}),
					);
				}
			}).pipe(
				// Contract §12 note 8: `Derivation.generatedBy` requires `Git`, and
				// no other okfit CLI file provides it. `Git.layer` needs
				// `ChildProcessSpawner`, which `bin.ts`'s `NodeServices.layer`
				// already supplies, so this is the whole fix.
				Effect.provide(Git.layer),
				provideConfig({ explicitConfigPath: input.config, discoveryCwd }),
				// #217: machine output never prompts. Narrows only, so `--format
				// human` keeps whatever the audience and terminal decided.
				CliInteractive.unless(input.format === "json"),
			);

			// K-22: under --format json an infrastructure failure ALSO gets a
			// stdout envelope, reusing @okfit/engine's render/json.ts#jsonError unchanged — the
			// third copy of an idiom already in validate.ts and context.ts.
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
		"Record a human's attestation that a concept has been reviewed: append one verified entry, " +
			"{ by: human:<id>, at: <now> }, to its frontmatter. The actor is always your own git identity; " +
			"there is no --by. Give one or more concept targets (ids or paths), or --all/--type <Type> (repeatable) to attest a batch of " +
			"concepts you have not verified, or whose verification by you is no longer current, at once; exactly one of the two selections is required. " +
			"With exactly one target, --stable or --draft also sets its status in the same write. " +
			"A verification older than the concept's generated.at (OKF 0.3 5.3) would not count, so it is refused. " +
			"--revoke <target>... takes back your own attestation: it removes your verified entries and the integrity binding. " +
			"This is a human-run command: no agent, hook, or MCP tool ever invokes it.",
	),
);
