import { Cancelled, CliFormat, CliInteractive, Doc } from "@effected/cli-kit";
import type { AudienceKind } from "@effected/env";
import { Audience } from "@effected/env";
import { CurrentDistribution } from "@effected/kit";
import type { ProfileGrant } from "@okfit/engine";
import {
	GrantOverride,
	ProfileGrants,
	TrustEnvelope,
	TrustError,
	applyTrust,
	grantsNothing,
	jsonError,
	planTrust,
	profileGrantsPath,
	provideConfig,
	pruneGrants,
	readGrants,
	removeAllGrants,
	removeGrant,
	trustEnvelope,
	trustErrorOf,
} from "@okfit/engine";
import type { Path } from "effect";
import { Effect, FileSystem, Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { bundleFlag, noLocalFlag } from "../internal/bundle-flag.js";
import { resolveSet } from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { escapingInvisibles } from "../internal/json-escape.js";
import { rootFlag } from "../internal/root.js";
import { humanGrantsDoc, humanTrustDoc, humanUntrustDoc, trustPlanLines } from "../render/trust.js";
import { CLI_VERSION } from "../version.js";
import { CheckoutLockLayer } from "./checkout-lock.js";
import { planPrompt } from "./sync-confirm.js";

const configFlag = Flag.File("config").pipe(
	Flag.optional,
	Flag.withDescription("explicit config file; skips discovery"),
);

/** What `okfit trust` and `okfit untrust` resolve a repository under: nothing is granted, so nothing it reads is imported. */
const underNoGrants = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	effect.pipe(
		Effect.provideService(ProfileGrants, { lookup: (root) => Effect.succeed(grantsNothing(root)) }),
		Effect.provideService(GrantOverride, { roots: undefined, source: "OKFIT_TRUSTED_ROOTS" }),
	);

/** The grants a readable file holds, or the refusal that says why it cannot be read. */
const grantsOf = (
	file: string,
): Effect.Effect<ReadonlyArray<ProfileGrant>, TrustError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const read = yield* readGrants(file);
		if (read._tag === "Unusable") {
			return yield* new TrustError({
				reason: "unusable",
				message: `the profile-code grants file ${file} ${read.why}, so no grant counts and none is changed; ${read.fix}`,
			});
		}
		return read._tag === "Absent" ? [] : read.file.grants;
	});

/** Prints the envelope as the whole of stdout (K-22: a failure under json prints its own envelope instead), with invisible characters in its strings written as JSON escapes (a root is a path a hostile repository can name). */
const printEnvelope = (envelope: TrustEnvelope) =>
	escapingInvisibles(CliFormat.printJson(Schema.encodeSync(TrustEnvelope)(envelope), { indent: 0 }));

/**
 * Runs `body` with this process's facts for the grants file's lock (so a lock whose holder died is taken over at once); under
 * `--format json` a failure also prints its envelope (K-22).
 */
const withFailureEnvelope = <A, E, R>(json: boolean, program: Effect.Effect<A, E, R>) => {
	const body = program.pipe(Effect.provide(CheckoutLockLayer));
	return json
		? Effect.gen(function* () {
				const distribution = yield* CurrentDistribution;
				return yield* body.pipe(
					Effect.tapError((error) =>
						escapingInvisibles(
							CliFormat.printJson(jsonError(error, CLI_VERSION, Option.getOrUndefined(distribution)), { indent: 0 }),
						),
					),
				);
			})
		: body;
};

/**
 * The refusal an agent audience gets for an `okfit trust` that would record a grant, or `undefined`: only the user grants
 * profile code. Looking (`--list`, `--dry-run`) is allowed, and so is `okfit untrust`, which has no such check (it only
 * removes privilege). `--yes` and `--track` change nothing here. The audience is the CLI's own (flag, then `OKFIT_AUDIENCE`,
 * then detection), so a person who runs the command from a shell an agent host detected as an agent says who they are with
 * their own flag or variable (`okf/decisions/profile-code-grants.md`). This is a second layer behind the plugin's guard, not a
 * boundary: an agent with a shell can set the audience too, and the words give it no way around.
 *
 * @internal
 */
export const agentRefusal = (
	kind: AudienceKind,
	flags: { readonly list: boolean; readonly dryRun: boolean },
): TrustError | undefined =>
	kind === "agent" && !flags.list && !flags.dryRun
		? new TrustError({
				reason: "agent",
				message:
					"only the user grants profile code, and this run is an agent's: nothing was granted; give the user the command (okfit trust, with --dry-run to preview it) to run in their own terminal",
			})
		: undefined;

/**
 * `okfit trust [--yes] [--dry-run] [--track] [--foreign-owner] [--list] [--root <dir>] [--config <file>] [--format human|json]`:
 * grants the working repository's profile code on this machine. The project's own `[profiles] allow_code = true` must already be
 * set; this never turns it on. Nothing is imported: the plan reads the manifests and the code modules as text.
 *
 * @public
 */
export const trustCommand = Command.make(
	"trust",
	{
		root: rootFlag,
		config: configFlag,
		bundle: bundleFlag,
		noLocal: noLocalFlag,
		yes: Flag.Boolean("yes").pipe(
			Flag.withDefault(false),
			Flag.withDescription("grant without asking (a non-interactive run needs it)"),
		),
		dryRun: Flag.Boolean("dry-run").pipe(
			Flag.withDefault(false),
			Flag.withDescription("print what would be granted; write nothing"),
		),
		track: Flag.Boolean("track").pipe(
			Flag.withDefault(false),
			Flag.withDescription("follow the profile's later edits instead of pinning the text you reviewed"),
		),
		foreignOwner: Flag.Boolean("foreign-owner").pipe(
			Flag.withDefault(false),
			Flag.withDescription("accept this repository's files although another user owns them"),
		),
		list: Flag.Boolean("list").pipe(Flag.withDefault(false), Flag.withDescription("list every grant on this machine")),
	},
	withFormat((input) =>
		withFailureEnvelope(
			input.format === "json",
			Effect.gen(function* () {
				const cwd = process.cwd();
				const discoveryCwd = Option.getOrElse(input.root, () => cwd);
				const distribution = Option.getOrUndefined(yield* CurrentDistribution);
				const json = input.format === "json";
				// A path-only grant of another user's files would run whatever they hold, forever: refused before anything is read.
				if (input.track && input.foreignOwner) {
					return yield* new TrustError({
						reason: "blocked",
						message:
							"--track and --foreign-owner do not combine: a path-only grant of another user's files would run whatever they come to hold; drop --track to pin what you reviewed",
					});
				}
				// Only the user grants profile code: refused before anything is read, whatever --yes and --track say.
				const refused = agentRefusal((yield* Audience).kind, input);
				if (refused !== undefined) return yield* refused;
				const file = yield* profileGrantsPath;
				const base = { okfitVersion: CLI_VERSION, ...(distribution === undefined ? {} : { distribution }) };

				if (input.list) {
					const grants = yield* grantsOf(file);
					if (json) {
						yield* printEnvelope(trustEnvelope({ ...base, command: "trust", root: null, action: "listed", grants }));
					} else yield* Doc.print(humanGrantsDoc(grants));
					return;
				}

				const project = yield* underNoGrants(
					resolveSet({
						root: input.root,
						config: input.config,
						bundle: input.bundle,
						noLocal: input.noLocal,
						cwd,
						requireRoot: false,
					}),
				).pipe(provideConfig({ explicitConfigPath: input.config, discoveryCwd }));
				const mode = input.track ? ("track" as const) : ("pinned" as const);
				// The grants already held, to merge with: a file that cannot be read is no grants here (the write refuses it, exit 3).
				const existing = yield* readGrants(file).pipe(
					Effect.map((read) => (read._tag === "Read" ? read.file.grants : [])),
				);
				const plan = yield* planTrust({
					resolved: project.resolved,
					set: project.set,
					foreignOwner: input.foreignOwner,
					mode,
					existing,
				});
				const override = yield* GrantOverride;
				const note =
					override.roots === undefined
						? undefined
						: `note: ${override.source} is set; it replaces the grants file for this run, and this command records a grant all the same`;
				const finish = (action: "recorded" | "unchanged" | "dry-run" | "nothing") =>
					json
						? printEnvelope(
								trustEnvelope({
									...base,
									command: "trust",
									root: plan.root,
									action,
									mode: action === "nothing" ? null : mode,
									profiles: plan.profiles,
									skipped: plan.skipped,
									kept: plan.kept,
									replaces: plan.replaces,
								}),
							)
						: Doc.print(humanTrustDoc({ action, plan, mode, note }));

				if (plan.profiles.length === 0) return yield* finish("nothing");
				if (input.dryRun) return yield* finish("dry-run");
				if (!input.yes) {
					if (!(yield* CliInteractive)) {
						return yield* new TrustError({
							reason: "not-interactive",
							message:
								"okfit trust asks before it grants and there is no terminal to ask in; run it in a terminal, or pass --yes after reviewing with --dry-run",
						});
					}
					const answer = yield* planPrompt(
						trustPlanLines(plan, mode),
						"Allow this repository's profile code to run on this machine?",
						{ initial: false },
					).pipe(Effect.catchTag("NotInteractive", () => Effect.succeed(undefined)));
					if (answer === undefined) {
						return yield* new TrustError({
							reason: "not-interactive",
							message: "okfit trust asks before it grants and the prompt could not be shown; pass --yes",
						});
					}
					if (!answer.confirmed) return yield* new Cancelled({ reason: "escape" });
				}
				const { outcome } = yield* applyTrust(file, plan, mode);
				return yield* finish(outcome);
			}),
		),
	),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		"Allow the working repository's profile code to run on this machine. Shows the profiles, their files and the digest to pin, " +
			"then asks; --yes grants without asking, --dry-run only prints, --track follows later edits, --foreign-owner accepts files " +
			"another user owns, --list shows every grant. Needs [profiles] allow_code = true in the project's config. " +
			"Undo with okfit untrust.",
	),
);

/**
 * `okfit untrust [--prune] [--all] [--root <dir>] [--format human|json]`: removes the working repository's grant (its profile
 * code is held again), every grant (`--all`), or the grants whose directory is gone (`--prune`).
 *
 * @public
 */
export const untrustCommand = Command.make(
	"untrust",
	{
		root: rootFlag,
		config: configFlag,
		bundle: bundleFlag,
		noLocal: noLocalFlag,
		prune: Flag.Boolean("prune").pipe(
			Flag.withDefault(false),
			Flag.withDescription("remove the grants whose directory no longer exists"),
		),
		all: Flag.Boolean("all").pipe(Flag.withDefault(false), Flag.withDescription("remove every grant on this machine")),
	},
	withFormat((input) =>
		withFailureEnvelope(
			input.format === "json",
			Effect.gen(function* () {
				const cwd = process.cwd();
				const discoveryCwd = Option.getOrElse(input.root, () => cwd);
				const distribution = Option.getOrUndefined(yield* CurrentDistribution);
				const json = input.format === "json";
				const file = yield* profileGrantsPath;
				const fs = yield* FileSystem.FileSystem;
				const base = { okfitVersion: CLI_VERSION, ...(distribution === undefined ? {} : { distribution }) };
				const refused = (reason: "blocked") =>
					new TrustError({ reason, message: "--prune and --all do not combine: choose one" });
				if (input.prune && input.all) return yield* refused("blocked");

				if (input.prune || input.all) {
					// A file that cannot be trusted is never rewritten: say so (exit 3) instead of removing from it.
					const before = yield* grantsOf(file);
					const removed = input.all
						? yield* removeAllGrants(file).pipe(
								Effect.mapError(trustErrorOf),
								Effect.map(() => before.map((grant) => grant.root)),
							)
						: yield* pruneGrants(file, (root) => fs.exists(root).pipe(Effect.orElseSucceed(() => false))).pipe(
								Effect.mapError(trustErrorOf),
							);
					const action = input.all ? ("removed" as const) : ("pruned" as const);
					if (json) {
						yield* printEnvelope(trustEnvelope({ ...base, command: "untrust", root: null, action, removed }));
					} else yield* Doc.print(humanUntrustDoc({ action, roots: removed, root: null }));
					return;
				}

				const project = yield* underNoGrants(
					resolveSet({
						root: input.root,
						config: input.config,
						bundle: input.bundle,
						noLocal: input.noLocal,
						cwd,
						requireRoot: false,
					}),
				).pipe(provideConfig({ explicitConfigPath: input.config, discoveryCwd }));
				const root = project.resolved.grant.root;
				const outcome = yield* removeGrant(file, root).pipe(Effect.mapError(trustErrorOf));
				const removed = outcome === "removed" ? [root] : [];
				if (json) {
					yield* printEnvelope(trustEnvelope({ ...base, command: "untrust", root, action: outcome, removed }));
				} else yield* Doc.print(humanUntrustDoc({ action: outcome, roots: removed, root }));
			}),
		),
	),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		"Take back a profile-code grant: the working repository's (its profile code is held again), every grant (--all), " +
			"or the grants whose directory is gone (--prune).",
	),
);
