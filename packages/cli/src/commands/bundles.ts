import { CliExit, CliPath } from "@effected/cli-kit";
import { Git } from "@effected/git";
import type { Distribution } from "@effected/kit";
import { CurrentDistribution, ErrorText } from "@effected/kit";
import { RepoIdentity } from "@okfit/core";
import type { BundleSet, CheckoutDeclaration, CheckoutReport, SettleMode } from "@okfit/engine";
import {
	BundleSetConfigError,
	BundlesEnvelope,
	DeclareCheckoutError,
	GitHistory,
	InFlightRecord,
	SubmitGitHub,
	bundlesEnvelope,
	declarationHoldsCredential,
	declareCheckout,
	ensureConfigFileIgnored,
	inspectCheckouts,
	isTopic,
	jsonError,
	localConfigPath,
	localTrackedFindings,
	mountCheckouts,
	provideConfig,
	resolveProjectConfig,
	settleCheckouts,
	signInBackground,
	submitCheckouts,
	updateCheckouts,
	validateDeclaration,
} from "@okfit/engine";
import { Console, Effect, FileSystem, Layer, Option, Path, Result, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { configFlag, noLocalFlag } from "../internal/bundle-flag.js";
import { printEnclosingNote, resolveSet } from "../internal/bundle-set.js";
import { Format, withFormat } from "../internal/format.js";
import { MountLayer } from "../internal/mount-layer.js";
import { printJson } from "../internal/printJson.js";
import { rootFlag } from "../internal/root.js";
import type { ValidateUsageError } from "../internal/validate-usage.js";
import { usageError } from "../internal/validate-usage.js";
import type { BundlesMode } from "../render/bundles.js";
import { REASON_WORDS, humanBundles } from "../render/bundles.js";
import type { SettleView } from "../render/settle.js";
import { POSITION, SettleEnvelope, humanSettle, settleEnvelope, settleExitCode } from "../render/settle.js";
import { SubmitEnvelope, humanSubmit, submitEnvelope, submitExitCode } from "../render/submit.js";
import { oneLine } from "../render/text.js";
import { CLI_VERSION } from "../version.js";
import { CheckoutLockLayer } from "./checkout-lock.js";

const fetchFlag = Flag.Boolean("fetch").pipe(
	Flag.withDefault(false),
	Flag.withDescription("fetch each managed checkout first, so the counts are against the remote as it is now"),
);

const namesArg = Argument.String("name").pipe(
	Argument.variadic({ min: 0 }),
	Argument.withDescription(
		"only these checkouts, by the name declared under [checkouts.<name>] (default: every checkout)",
	),
);

/**
 * Merges what a write reported with what the checkout looks like now. The write reports hold the `bundles` of the set
 * as it was before the write; a fresh inspection of a re-resolved set holds what is on disk now, so its `bundles`,
 * `state`, `git` and `leftoverModule` replace the report's (the write's `fetchedNow` is carried over: the re-read fetches
 * nothing). The outcome (`action`, `reason`, `detail`, `error`) stays the write's own, and so does a row that is `unavailable` (the remote refused: what the inspection sees is only what
 * was already there) or that carries an `error` (the inspection would repeat the failure).
 *
 * @internal
 */
export const mergeFresh = (
	written: ReadonlyArray<CheckoutReport>,
	fresh: ReadonlyArray<CheckoutReport>,
): ReadonlyArray<CheckoutReport> =>
	written.map((report) => {
		const now = fresh.find((candidate) => candidate.name === report.name);
		if (now === undefined) return report;
		// A re-read that itself failed (the write's outcome stands) keeps its error beside that outcome, and the row's state.
		const freshError = Option.isNone(report.error) ? now.error : Option.none<string>();
		const keepState = report.state === "unavailable" || Option.isSome(report.error) || Option.isSome(freshError);
		// The re-read runs no network command, so whether THIS command fetched the checkout is the write's to say.
		const fetchedNow = Option.exists(report.git, (git) => git.fetchedNow === true);
		// What the checkout's content says now replaces what the set said before the write.
		const { bundlesProblem: _problem, noBundles: _none, ...rest } = report;
		return {
			...rest,
			bundles: now.bundles,
			...(Option.isSome(freshError) ? { error: freshError } : {}),
			...(now.bundlesProblem === undefined ? {} : { bundlesProblem: now.bundlesProblem }),
			...(now.noBundles === undefined ? {} : { noBundles: now.noBundles }),
			...(keepState
				? {}
				: {
						state: now.state,
						git: fetchedNow ? Option.map(now.git, (git) => ({ ...git, fetchedNow: true })) : now.git,
						leftoverModule: now.leftoverModule,
						resolvedPath: now.resolvedPath,
					}),
		};
	});

/**
 * What `bundles add` wrote, carried into the mount that follows so its output starts from it.
 *
 * @internal
 */
export interface Added {
	readonly name: string;
	/** Absolute path of the config file the table went into. */
	readonly configPath: string;
	readonly local: boolean;
}

/**
 * `okfit bundles add --format json`: what was declared, and the `bundles mount` envelope of the mount that followed
 * (`null` with `--no-mount`). The engine's envelope is strict, so the extra keys live in this CLI-level document
 * instead of being added to it.
 *
 * @internal
 */
export const BundlesAddEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	command: Schema.Literal("bundles add"),
	added: Schema.Struct({ name: Schema.String, config_path: Schema.String, local: Schema.Boolean }),
	mount: Schema.NullOr(BundlesEnvelope),
	/** Set when a typed failure ended the mount step: the declaration was written, the mount did not finish. `mount` is then `null`. */
	error: Schema.optionalKey(Schema.Struct({ tag: Schema.String, message: Schema.String })),
	exit_code: Schema.Literals([0, 1, 3, 64]),
});
/** @internal */
export type BundlesAddEnvelope = typeof BundlesAddEnvelope.Type;

const addedDocument = (added: Added, mount: BundlesEnvelope | null): BundlesAddEnvelope => ({
	schema: 1,
	command: "bundles add",
	added: { name: added.name, config_path: added.configPath, local: added.local },
	mount,
	exit_code: mount === null ? 0 : mount.exit_code,
});

/**
 * The JSON document of a typed failure (K-22): the plain error envelope, or, when it ended the mount step of `bundles
 * add`, the add envelope with what was declared and the error, so the one document says the table was written.
 *
 * @internal
 */
export const failureDocument = (error: unknown, distribution: Option.Option<Distribution>, added?: Added): unknown => {
	const plain = jsonError(error, CLI_VERSION, Option.getOrUndefined(distribution));
	return added === undefined
		? plain
		: Schema.encodeSync(BundlesAddEnvelope)({
				schema: 1,
				command: "bundles add",
				added: { name: added.name, config_path: added.configPath, local: added.local },
				mount: null,
				error: plain.error,
				exit_code: plain.exit_code,
			});
};

/** Under `--format json` a failure also gets a stdout envelope (K-22). */
const withJsonFailure = <A, E, R>(
	body: Effect.Effect<A, E, R>,
	json: boolean,
	distribution: Option.Option<Distribution>,
	added?: Added,
): Effect.Effect<A, E, R> =>
	json ? body.pipe(Effect.tapError((error) => printJson(failureDocument(error, distribution, added)))) : body;

/**
 * What `bundles add` says after the mount step, beyond the outcome lines: nothing when the checkout is there
 * (including a fast-forward), the retry hint when the remote refused (`unavailable`), and for a skip or a git failure
 * that the declaration stands but the checkout was not changed. `undefined` when there is nothing to add.
 *
 * @internal
 */
export const addedNote = (reports: ReadonlyArray<CheckoutReport>, name: string): string | undefined => {
	const report = reports[0];
	if (report === undefined) return undefined;
	if (Option.isSome(report.error)) return "the checkout is declared; the mount failed, see above";
	if (Option.isNone(report.action)) return undefined;
	switch (report.action.value) {
		case "unavailable":
			return `the checkout is declared; run okfit bundles mount ${oneLine(name)} when the repository is reachable`;
		case "skipped":
			return `the checkout is declared; it was not changed (${Option.match(report.reason, {
				onNone: () => "left alone",
				onSome: (reason) => REASON_WORDS[reason],
			})})`;
		default:
			return undefined;
	}
};

/**
 * For two bundles of one name, who holds them and what to do about it. The engine's `BundleSetConfigError` carries the
 * clash in its fields: `reason` names the bundle and `holders` says who holds it (a holder with a `checkout` is that
 * declared checkout; one without is the project's own bundle). Nothing is parsed out of `declarations`.
 *
 * @internal
 */
export const hintFor = (error: unknown): string | undefined => {
	if (!Schema.is(BundleSetConfigError)(error)) return undefined;
	const named = /^bundle name "(.*)" is declared more than once$/s.exec(error.reason);
	const holders = error.holders;
	if (named === null || holders === undefined || holders.length < 2) return undefined;
	const bundle = oneLine(named[1] ?? "");
	const checkouts = holders.flatMap((holder) => (holder.checkout === undefined ? [] : [oneLine(holder.checkout)]));
	if (checkouts.length === 0) return undefined;
	const own = checkouts.length < holders.length;
	const list = (names: ReadonlyArray<string>) =>
		names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
	const held = own
		? `this project's own bundle and ${checkouts.length === 1 ? "checkout" : "checkouts"} ${list(checkouts)}`
		: `checkouts ${list(checkouts)}`;
	const target = own
		? checkouts.length === 1
			? `checkout ${list(checkouts)}`
			: "one of those checkouts"
		: "one of them";
	return `hint: ${held} each hold a bundle named "${bundle}"; set bundles = [...] on ${target} to take only the bundles you want`;
};

interface BundlesInput {
	readonly root: Option.Option<string>;
	readonly config: Option.Option<string>;
	readonly noLocal: boolean;
	readonly names: ReadonlyArray<string>;
	readonly format: typeof Format.Service;
	/** Set by `bundles add`: what it wrote, so the mount's output carries it. */
	readonly added?: Added;
}

const COMMAND = { list: "bundles", mount: "bundles mount", update: "bundles update" } as const;

/** Runs one of the three commands: resolve the set, ask the engine, render, and exit with the envelope's code. */
const handle = (mode: BundlesMode, input: BundlesInput & { readonly fetch: boolean }) =>
	Effect.gen(function* () {
		const cwd = process.cwd();
		const discoveryCwd = Option.getOrElse(input.root, () => cwd);
		const distribution = yield* CurrentDistribution;
		const json = input.format === "json";

		const resolve = (enclosingNote: boolean) =>
			resolveSet({
				root: input.root,
				config: input.config,
				// These commands act on checkouts, not bundles: there is no --bundle here.
				bundle: Option.none(),
				noLocal: input.noLocal,
				cwd,
				requireRoot: false,
				enclosingNote,
			});

		const body = Effect.gen(function* () {
			// `bundles add` printed the note before it wrote the declaration.
			const project = yield* resolve(input.added === undefined);
			const names = input.names;
			let reports: ReadonlyArray<CheckoutReport>;
			let setError: { readonly message: string; readonly hint: string | undefined } | undefined;
			if (mode === "list") {
				reports = yield* inspectCheckouts(project.set, { fetch: input.fetch, names });
			} else {
				const written =
					mode === "mount"
						? yield* mountCheckouts(project.set, { names })
						: yield* updateCheckouts(project.set, { names });
				// The write changed what is on disk: resolve again and read each checkout (no network) so the state, and the
				// bundles it now contributes, are what is there now. When that fails (the new bundles make a set that cannot
				// exist: two mounted repositories each hold a bundle of one name) the write is still reported, from its own
				// reports, and the failure rides beside it: it never hides what was changed.
				const again = yield* Effect.result(
					Effect.flatMap(resolve(false), (next) => inspectCheckouts(next.set, { fetch: false, names })),
				);
				if (Result.isSuccess(again)) {
					reports = mergeFresh(written, again.success);
				} else {
					// What the set now says is unknown, so no bundle is listed.
					reports = written.map((report) => ({ ...report, bundles: [] }));
					setError = { message: ErrorText.describe(again.failure), hint: hintFor(again.failure) };
				}
			}
			const envelope = bundlesEnvelope({
				okfitVersion: CLI_VERSION,
				command: COMMAND[mode],
				projectRoot: project.set.projectRoot,
				checkouts: reports,
				named: names.length > 0,
				...(setError === undefined ? {} : { setError: setError.message }),
				...(Option.isSome(distribution) ? { distribution: distribution.value } : {}),
			});
			if (json) {
				const encoded = Schema.encodeSync(BundlesEnvelope)(envelope);
				yield* printJson(
					input.added === undefined
						? encoded
						: Schema.encodeSync(BundlesAddEnvelope)(addedDocument(input.added, encoded)),
				);
			} else {
				for (const text of humanBundles(reports, { mode })) yield* Console.log(text);
				const note = input.added === undefined ? undefined : addedNote(reports, input.added.name);
				if (note !== undefined) yield* Console.log(note);
			}
			// Every other checkout was processed; the rows above say which one cannot be mounted as declared.
			if (envelope.config_error !== undefined) yield* Console.error(`error: ${oneLine(envelope.config_error)}`);
			if (setError !== undefined) {
				yield* Console.error(`error: ${oneLine(setError.message)}`);
				if (setError.hint !== undefined) yield* Console.error(setError.hint);
				yield* Console.error("the checkouts above were changed on disk; fix the config and run okfit bundles again");
			}
			if (envelope.exit_code !== 0) yield* CliExit.set(envelope.exit_code);
		}).pipe(
			// A set that cannot exist is a refused request (64); say which declarations clash, when the error carries them.
			Effect.catchTag("BundleSetConfigError", (error) =>
				Effect.gen(function* () {
					if (json) {
						yield* printJson(failureDocument(error, distribution, input.added));
					}
					yield* Console.error(`error: ${oneLine(error.message)}`);
					const hint = hintFor(error);
					if (hint !== undefined) yield* Console.error(hint);
					yield* CliExit.set(64);
				}),
			),
			Effect.provide(MountLayer),
			provideConfig({ explicitConfigPath: input.config, discoveryCwd }),
		);

		// Under `bundles add` the caller prints the one failure document (it knows what was declared).
		return yield* withJsonFailure(body, json && input.added === undefined, distribution);
	});

const SHARED =
	'Only checkouts declaring kind = "submodule" or "clone" are managed; a kind = "path" checkout is only reported.';

/**
 * `okfit bundles mount [name...]`: makes each declared, managed checkout present.
 *
 * @internal
 */
export const bundlesMountCommand = Command.make(
	"mount",
	{ root: rootFlag, config: configFlag, noLocal: noLocalFlag, names: namesArg },
	withFormat((input) => handle("mount", { ...input, fetch: false })),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		`Make declared checkouts present: clone a missing clone, add or initialise a missing submodule. A submodule that is already there stays at its pinned commit (mount never moves a pin). A checkout with local work (uncommitted changes, local commits, another branch) is skipped and never discarded. ${SHARED}`,
	),
);

/**
 * `okfit bundles update [name...]`: fast-forwards each managed checkout.
 *
 * @internal
 */
export const bundlesUpdateCommand = Command.make(
	"update",
	{ root: rootFlag, config: configFlag, noLocal: noLocalFlag, names: namesArg },
	withFormat((input) => handle("update", { ...input, fetch: false })),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		`Fast-forward each managed checkout to the remote branch it follows. For a submodule the new commit is staged in the project's repository as the new pin and never committed. A checkout with local work (uncommitted changes, local commits, another branch) is skipped and never discarded. ${SHARED}`,
	),
);

const repoArg = Argument.String("repo").pipe(
	Argument.withDescription(
		"the repository's identity: owner/name (GitHub), host/owner/name, or an https, ssh or scp URL (a local path or file:// URL names no repository: give --url for where to fetch it)",
	),
);

const addFlags = {
	root: rootFlag,
	config: configFlag,
	name: Flag.String("name").pipe(
		Flag.optional,
		Flag.withDescription("the checkout's name (default: the last segment of <repo>, lower-cased)"),
	),
	path: Flag.String("path").pipe(
		Flag.optional,
		Flag.withDescription("where the checkout sits, relative to the config file (default: bundles/<name>)"),
	),
	kind: Flag.Literals("kind", ["submodule", "clone"] as const).pipe(
		Flag.optional,
		Flag.withDescription("submodule (default; committed) or clone (the default with --local)"),
	),
	url: Flag.String("url").pipe(
		Flag.optional,
		Flag.withDescription(
			"where to fetch from, when it is not the https URL derived from <repo> (an ssh address, a mirror, a file:// URL)",
		),
	),
	branch: Flag.String("branch").pipe(
		Flag.optional,
		Flag.withDescription("the remote branch to follow (default: the remote's default branch)"),
	),
	bundles: Flag.String("bundles").pipe(
		Flag.optional,
		Flag.withDescription("comma-separated bundle names to take (default: every bundle the repository discovers)"),
	),
	sparse: Flag.String("sparse").pipe(
		Flag.optional,
		Flag.withDescription(
			"comma-separated files and directories to check out, relative to the repository (default: all of them); its okfit config always comes along",
		),
	),
	access: Flag.Literals("access", ["read", "read-write"] as const).pipe(
		Flag.optional,
		Flag.withDescription("read or read-write (default: the schema's)"),
	),
	purpose: Flag.String("purpose").pipe(
		Flag.optional,
		Flag.withDescription("what the checkout is for, told to an agent at session start"),
	),
	local: Flag.Boolean("local").pipe(
		Flag.withDefault(false),
		// `--no-local` elsewhere means "ignore the local file"; here it would read as the negation of `--local`.
		Flag.withoutNegation,
		Flag.withDescription(
			"declare it in the git-ignored local config (okfit.local.toml) as a clone, not in the project config",
		),
	),
	noMount: Flag.Boolean("no-mount").pipe(
		Flag.withDefault(false),
		Flag.withDescription("only declare the checkout; do not mount it"),
	),
};

/**
 * Splits `--bundles a,b` and `--sparse a,b`: each element trimmed. An empty one stays and the config's own check refuses it.
 */
const splitList = (value: string): ReadonlyArray<string> => value.split(",").map((name) => name.trim());

/** A failure that exits 1 and carries no exit code of its own: its text on stderr, and under `--format json` the error envelope with code 1. */
const failure = (error: { readonly message: string }, json: boolean, distribution: Option.Option<Distribution>) =>
	Effect.gen(function* () {
		yield* Console.error(`error: ${oneLine(error.message)}`);
		if (json) {
			yield* printJson({ ...jsonError(error, CLI_VERSION, Option.getOrUndefined(distribution)), exit_code: 1 });
		}
		yield* CliExit.set(1);
	});

/**
 * `okfit bundles add`: validate first (the config's own checks and the engine's per-checkout rules, on the set the
 * declaration would make, with nothing written), then write the table, then mount that one checkout.
 *
 * @internal
 */
export const handleAdd = (input: {
	readonly repo: string;
	readonly root: Option.Option<string>;
	readonly config: Option.Option<string>;
	readonly name: Option.Option<string>;
	readonly path: Option.Option<string>;
	readonly kind: Option.Option<"submodule" | "clone">;
	readonly url: Option.Option<string>;
	readonly branch: Option.Option<string>;
	readonly bundles: Option.Option<string>;
	readonly sparse: Option.Option<string>;
	readonly access: Option.Option<"read" | "read-write">;
	readonly purpose: Option.Option<string>;
	readonly local: boolean;
	readonly noMount: boolean;
	readonly format: typeof Format.Service;
}) =>
	Effect.gen(function* () {
		const cwd = process.cwd();
		const discoveryCwd = Option.getOrElse(input.root, () => cwd);
		const distribution = yield* CurrentDistribution;
		const json = input.format === "json";
		const path = yield* Path.Path;

		const declareAndWrite = Effect.gen(function* () {
			const identity = RepoIdentity.normalize(input.repo.trim());
			if (Option.isNone(identity)) {
				return yield* new DeclareCheckoutError({
					code: "repo-no-identity",
					checkout: "",
					detail: `"${oneLine(input.repo)}" names no repository (a local path or a file:// URL has no owner/name); give the repository's identity as <repo> (owner/name, host/owner/name, or an https, ssh or scp URL) and where to fetch it from with --url`,
				});
			}
			const name = Option.getOrElse(input.name, () => (identity.value.split("/").at(-1) ?? "").toLowerCase());
			const declaration: CheckoutDeclaration = {
				name,
				repo: input.repo.trim(),
				url: input.url,
				path: Option.getOrElse(input.path, () => `bundles/${name}`),
				kind: Option.getOrElse(input.kind, () => (input.local ? "clone" : "submodule")),
				branch: input.branch,
				bundles: Option.map(input.bundles, splitList),
				sparse: Option.map(input.sparse, splitList),
				access: input.access,
				purpose: input.purpose,
			};

			const resolved = yield* resolveProjectConfig({
				pathArg: input.root,
				explicitConfigPath: input.config,
				cwd,
				noLocal: false,
			});
			// First, as `selectSet` prints it, and once: the resolves below leave it out.
			yield* printEnclosingNote(resolved.projectRoot, { cwd, noLocal: false });
			const project = resolved.sources.find((source) => source.tier === "project");
			if (project === undefined) {
				return yield* new DeclareCheckoutError({
					code: "no-config",
					checkout: name,
					detail:
						"no project config file was found to declare the checkout in; run okfit init (or okfit init --knowledge-repo) first",
				});
			}
			const file = input.local ? localConfigPath(project.path) : project.path;

			// One serialised edit under ONE lock per project (beside the project config, whichever file is written): the
			// validation (the config read again, the duplicate check and the placement rules, nothing written), the read,
			// the splice, the confined write and the read-back. Every refusal happens before any byte is written.
			yield* declareCheckout({
				file,
				lockFile: project.path,
				declaration,
				// The project config is never created here (it was found, so it must still be there); the local one is.
				mayCreate: input.local,
				check: Effect.flatMap(
					resolveProjectConfig({ pathArg: input.root, explicitConfigPath: input.config, cwd, noLocal: false }),
					(fresh) => validateDeclaration({ resolved: fresh, declaration, local: input.local }),
				),
			});

			if (input.local) {
				const ignored = yield* ensureConfigFileIgnored(resolved.projectRoot, file);
				if (ignored.outcome === "skipped") {
					yield* Console.error(`warning: skipped ${oneLine(ignored.path)}: ${oneLine(ignored.reason ?? "")}`);
				}
				if (declarationHoldsCredential(declaration)) {
					yield* Console.error(
						`the local config now holds a credential; keep ${oneLine(path.relative(cwd, file))} out of version control`,
					);
				}
				// Git already tracks the local file: written all the same, but say so (the `config-local-tracked` lint's words).
				const again = yield* resolveSet({
					root: input.root,
					config: input.config,
					bundle: Option.none(),
					noLocal: false,
					cwd,
					requireRoot: false,
					enclosingNote: false,
				});
				const tracked = yield* localTrackedFindings(again.set).pipe(Effect.provide(Git.layer));
				for (const finding of tracked) yield* Console.error(`warning: ${oneLine(finding.message)}`);
			}
			return { name, file } as const;
		});

		let mountFailurePrinted = false;
		const body = Effect.gen(function* () {
			const written = yield* declareAndWrite;
			const added: Added = { name: written.name, configPath: written.file, local: input.local };
			const addedLine = `added checkout ${oneLine(added.name)} to ${oneLine(path.relative(cwd, added.configPath))}`;
			if (input.noMount) {
				if (json) {
					yield* printJson(Schema.encodeSync(BundlesAddEnvelope)(addedDocument(added, null)));
				} else {
					yield* Console.log(addedLine);
				}
				return;
			}
			if (!json) yield* Console.log(addedLine);
			// A typed failure of the mount step is one document that says the table was written; the outer tap then stays quiet.
			yield* withJsonFailure(
				handle("mount", {
					root: input.root,
					config: input.config,
					noLocal: false,
					names: [added.name],
					format: input.format,
					fetch: false,
					added,
				}),
				json,
				distribution,
				added,
			).pipe(Effect.tapError(() => Effect.sync(() => (mountFailurePrinted = true))));
		}).pipe(
			// The file changed under us, is locked by another process, or could not be read or written: exit 1.
			Effect.catchTags({
				CheckoutConfigChangedError: (error) => failure(error, json, distribution),
				CheckoutConfigLockedError: (error) => failure(error, json, distribution),
				CheckoutConfigGoneError: (error) => failure(error, json, distribution),
				CheckoutConfigIoError: (error) => failure(error, json, distribution),
			}),
			Effect.provide(MountLayer),
			provideConfig({ explicitConfigPath: input.config, discoveryCwd }),
		);

		return yield* body.pipe(
			Effect.tapError((error) =>
				json && !mountFailurePrinted ? printJson(failureDocument(error, distribution)) : Effect.void,
			),
		);
	});

/**
 * `okfit bundles add <repo>`: declares a checkout in the project config (or, with `--local`, the git-ignored local
 * config) by a format-preserving edit, then mounts it.
 *
 * @internal
 */
export const bundlesAddCommand = Command.make(
	"add",
	{ repo: repoArg, ...addFlags },
	withFormat((input) => handleAdd(input)),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		"Declare a repository as a checkout and mount it: writes a [checkouts.<name>] table into the project config (or the git-ignored okfit.local.toml with --local, as a clone), keeping every other byte of the file, then runs bundles mount for it. Nothing is written when the name is taken or the declaration is refused. With --no-mount it only declares. The mount can fail or be unavailable without undoing the declaration.",
	),
);

/**
 * What a submit and a settle run on: git, the history reader (the validation of the edited tree), the
 * in-flight record, the live GitHub services, and this process's facts for the checkout lock (so a lock whose holder
 * died is taken over at once). Bound once at module scope.
 */
const CheckoutLayer = Layer.mergeAll(
	Git.layer,
	GitHistory.layer,
	InFlightRecord.layer,
	SubmitGitHub.layer,
	CheckoutLockLayer,
);

const submitFlags = {
	root: rootFlag,
	config: configFlag,
	noLocal: noLocalFlag,
	topic: Flag.String("topic").pipe(
		Flag.optional,
		Flag.withDescription(
			"kebab-case slug naming the change; fills {topic} in the branch pattern (required unless --check)",
		),
	),
	title: Flag.String("title").pipe(
		Flag.optional,
		Flag.withDescription(
			"the commit subject and the pull request title, also when the submit updates a pull request (required unless --check)",
		),
	),
	body: Flag.String("body").pipe(
		Flag.optional,
		Flag.withDescription("the pull request body (not changed when the submit updates a pull request)"),
	),
	check: Flag.Boolean("check").pipe(
		Flag.withDefault(false),
		Flag.withDescription("run only the local checks and say what a submit would do: no network, nothing written"),
	),
	confirmRemoved: Flag.Boolean("confirm-removed").pipe(
		Flag.withDefault(false),
		Flag.withDescription(
			"after a change-incomplete refusal, and only when the user has checked the files it lists: let their change leave the pull request",
		),
	),
	names: namesArg,
};

/**
 * Refuses a submit that lacks what it needs, before any checkout is read (exit 64): `--topic` and `--title` unless
 * `--check`, and a `--topic` that is not a kebab-case slug (checked whenever it is given).
 *
 * @internal
 */
export const submitUsage = (input: {
	readonly topic: Option.Option<string>;
	readonly title: Option.Option<string>;
	readonly check: boolean;
}): Effect.Effect<{ readonly topic: string; readonly title: string }, ValidateUsageError> => {
	const refuse = (reason: string) => Effect.fail(usageError(reason));
	const topic = Option.getOrElse(input.topic, () => "");
	const title = Option.getOrElse(input.title, () => "").trim();
	if (!input.check && topic === "") return refuse("okfit bundles submit needs --topic <slug> (or --check)");
	if (!input.check && title === "") return refuse("okfit bundles submit needs --title <text> (or --check)");
	if (Option.isSome(input.topic) && !isTopic(topic)) {
		return refuse(
			`--topic "${oneLine(topic)}" is not a slug: use lower-case letters and digits joined by single hyphens, at most 60 characters (for example fix-links)`,
		);
	}
	return Effect.succeed({ topic, title });
};

/** Runs `submitCheckouts`, prints one line (or document) per checkout and exits with the worst outcome. */
const handleSubmit = (input: {
	readonly root: Option.Option<string>;
	readonly config: Option.Option<string>;
	readonly noLocal: boolean;
	readonly topic: Option.Option<string>;
	readonly title: Option.Option<string>;
	readonly body: Option.Option<string>;
	readonly check: boolean;
	readonly confirmRemoved: boolean;
	readonly names: ReadonlyArray<string>;
	readonly format: typeof Format.Service;
}) =>
	Effect.gen(function* () {
		const cwd = process.cwd();
		const discoveryCwd = Option.getOrElse(input.root, () => cwd);
		const distribution = yield* CurrentDistribution;
		const json = input.format === "json";

		const body = Effect.gen(function* () {
			const { topic, title } = yield* submitUsage(input);
			const project = yield* resolveSet({
				root: input.root,
				config: input.config,
				bundle: Option.none(),
				noLocal: input.noLocal,
				cwd,
				requireRoot: false,
			});
			const outcomes = yield* Effect.scoped(
				submitCheckouts(project.set, {
					names: input.names,
					topic,
					title,
					body: input.body,
					check: input.check,
					confirmRemoved: input.confirmRemoved,
					// The token comes from the environment (GH_TOKEN, GITHUB_TOKEN) or `gh auth token`, never from a flag.
					token: Option.none(),
				}),
			);
			const view = yield* settleViewOf(project.set);
			if (json) {
				const dirs = new Map(
					project.set.checkouts.map((entry) => [
						entry.name,
						Option.getOrElse(CliPath.relative(project.set.projectRoot, entry.path), () => entry.path),
					]),
				);
				yield* printJson(Schema.encodeSync(SubmitEnvelope)(submitEnvelope(outcomes, (name) => dirs.get(name), view)));
			} else {
				for (const text of humanSubmit(outcomes, view)) yield* Console.log(text);
			}
			const code = submitExitCode(outcomes);
			if (code !== 0) yield* CliExit.set(code);
		}).pipe(
			// A set that cannot exist is a refused request (64): the error envelope under --format json, as `handle` prints it.
			Effect.catchTag("BundleSetConfigError", (error) =>
				Effect.gen(function* () {
					if (json) yield* printJson(failureDocument(error, distribution));
					yield* Console.error(`error: ${oneLine(error.message)}`);
					const hint = hintFor(error);
					if (hint !== undefined) yield* Console.error(hint);
					yield* CliExit.set(64);
				}),
			),
			Effect.provide(CheckoutLayer),
			provideConfig({ explicitConfigPath: input.config, discoveryCwd }),
		);

		return yield* withJsonFailure(body, json, distribution);
	});

/**
 * `okfit bundles submit [name...]`: sends the finished edits of writable checkouts to their knowledge repositories as a
 * pull request (or a push, per the repository's `[contribute]`).
 *
 * @internal
 */
export const bundlesSubmitCommand = Command.make(
	"submit",
	submitFlags,
	withFormat((input) => handleSubmit(input)),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		"Submit the edits made in writable checkouts to their knowledge repositories: one pull request per checkout, or a direct push when its [contribute] says so, built off to the side so the checkout is never reset or left half-moved. Needs --topic and --title unless --check; --check runs only the local checks (no network, nothing written) and says what a submit would do. An update that would take a part of the change out of its pull request is refused (change-incomplete) with the files; --confirm-removed lets it, once the user has checked them. The GitHub token comes from GH_TOKEN, GITHUB_TOKEN or `gh auth token`, never a flag. A refused request exits 64, a conflict, an invalid edited tree or a failure exits 1.",
	),
);

const settleFlags = {
	root: rootFlag,
	config: configFlag,
	noLocal: noLocalFlag,
	check: Flag.Boolean("check").pipe(
		Flag.withDefault(false),
		Flag.withDescription("read only: say what a settle would do, with no push, no merge request and nothing written"),
	),
	remoteOnly: Flag.Boolean("remote-only").pipe(
		Flag.withDefault(false),
		Flag.withDescription(
			"never change the checkout's files, index, HEAD or branches, but for the okfit-submit/<topic> branch and temporary worktree a killed run left, which it removes (what the background monitor runs): it may still fetch, push, ask for a merge and write the record",
		),
	),
	drop: Flag.String("drop").pipe(
		Flag.atLeast(0),
		Flag.withDescription(
			"forget an in-flight entry of the one named checkout, or take out a commit an earlier update left behind with no entry, by topic or by '#<n>' position quoted (for example '#12'; an unquoted # starts a shell comment); its pull request is left open; repeatable",
		),
	),
	restore: Flag.String("restore").pipe(
		Flag.optional,
		Flag.withDescription(
			"put back into the one named checkout's files what the pull request of this marked topic changes and they lack; edits already there stay, and are saved as a patch first",
		),
	),
	names: namesArg,
};

/**
 * Refuses a settle request that contradicts itself, before any checkout is read (exit 64): `--check` with
 * `--remote-only`; `--drop` with either (a drop changes the checkout); `--drop` without exactly one checkout; a
 * `--drop` value that is neither a topic nor a `'#<n>'` position; `--restore` on the same terms, its value a topic.
 * Answers the mode the run takes.
 *
 * @internal
 */
export const settleUsage = (input: {
	readonly check: boolean;
	readonly remoteOnly: boolean;
	readonly drop: ReadonlyArray<string>;
	readonly restore?: Option.Option<string>;
	readonly names: ReadonlyArray<string>;
}): Effect.Effect<SettleMode, ValidateUsageError> => {
	const refuse = (reason: string) => Effect.fail(usageError(reason));
	if (input.check && input.remoteOnly) {
		return refuse(
			"okfit bundles settle: --check and --remote-only cannot be combined (--check changes nothing, --remote-only may push)",
		);
	}
	if (input.drop.length > 0) {
		if (input.check || input.remoteOnly) {
			return refuse("okfit bundles settle: --drop changes the checkout, so leave out --check and --remote-only");
		}
		if (input.names.length !== 1) {
			return refuse("okfit bundles settle: --drop forgets entries of one checkout: name exactly one checkout with it");
		}
		const bad = input.drop.find((name) => !isTopic(name) && !POSITION.test(name));
		if (bad !== undefined) {
			return refuse(
				`okfit bundles settle: --drop "${oneLine(bad).slice(0, 80)}" is neither a topic nor a '#<n>' position: write a position quoted, for example '#12' (an unquoted # starts a shell comment)`,
			);
		}
	}
	const restore = Option.getOrUndefined(input.restore ?? Option.none<string>());
	if (restore !== undefined) {
		if (input.check || input.remoteOnly) {
			return refuse(
				"okfit bundles settle: --restore writes the checkout's files, so leave out --check and --remote-only",
			);
		}
		if (input.names.length !== 1) {
			return refuse(
				"okfit bundles settle: --restore puts back the edits of one checkout: name exactly one checkout with it",
			);
		}
		if (!isTopic(restore)) {
			return refuse(`okfit bundles settle: --restore "${oneLine(restore).slice(0, 80)}" is not a topic`);
		}
	}
	return Effect.succeed(input.check ? "check" : input.remoteOnly ? "remote-only" : "foreground");
};

/** The text a patch path is shown under when the checkout's `.git` is not a directory (a linked work tree). */
const OTHER_GIT_DIR = "<the checkout's git directory>";

/** Where settle's report places each checkout's paths and patches: its directory, and `.git` or a fixed phrase. */
const settleViewOf = (set: BundleSet) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const dirs = new Map(set.checkouts.map((entry) => [entry.name, entry.real ?? entry.path]));
		const gitDirs = new Map<string, string>();
		for (const [name, dir] of dirs) {
			const info = yield* fs.stat(path.join(dir, ".git")).pipe(Effect.option);
			gitDirs.set(name, Option.isSome(info) && info.value.type === "Directory" ? ".git" : OTHER_GIT_DIR);
		}
		return {
			dir: (name: string) => dirs.get(name),
			gitDir: (name: string) => gitDirs.get(name) ?? ".git",
		} satisfies SettleView;
	});

/** Runs `settleCheckouts`, prints the reports (or one document) and exits with the worst outcome. */
const handleSettle = (input: {
	readonly root: Option.Option<string>;
	readonly config: Option.Option<string>;
	readonly noLocal: boolean;
	readonly check: boolean;
	readonly remoteOnly: boolean;
	readonly drop: ReadonlyArray<string>;
	readonly restore: Option.Option<string>;
	readonly names: ReadonlyArray<string>;
	readonly format: typeof Format.Service;
}) =>
	Effect.gen(function* () {
		const cwd = process.cwd();
		const discoveryCwd = Option.getOrElse(input.root, () => cwd);
		const distribution = yield* CurrentDistribution;
		const json = input.format === "json";

		const body = Effect.gen(function* () {
			const mode = yield* settleUsage(input);
			const project = yield* resolveSet({
				root: input.root,
				config: input.config,
				bundle: Option.none(),
				noLocal: input.noLocal,
				cwd,
				requireRoot: false,
			});
			const reports = yield* settleCheckouts(project.set, {
				names: input.names,
				mode,
				signInBackground: signInBackground(project.set),
				drop: input.drop,
				...Option.match(input.restore, { onNone: () => ({}), onSome: (restore) => ({ restore }) }),
				// The token comes from the environment (GH_TOKEN, GITHUB_TOKEN) or `gh auth token`, never from a flag.
				token: Option.none(),
			});
			const view = yield* settleViewOf(project.set);
			const human = humanSettle(reports, view);
			if (json) {
				yield* printJson(Schema.encodeSync(SettleEnvelope)(settleEnvelope(reports, view)));
			} else {
				for (const text of human.stdout) yield* Console.log(text);
			}
			for (const text of human.stderr) yield* Console.error(text);
			const code = settleExitCode(reports);
			if (code !== 0) yield* CliExit.set(code);
		}).pipe(
			// A set that cannot exist is a refused request (64): the error envelope under --format json, as `handle` prints it.
			Effect.catchTag("BundleSetConfigError", (error) =>
				Effect.gen(function* () {
					if (json) yield* printJson(failureDocument(error, distribution));
					yield* Console.error(`error: ${oneLine(error.message)}`);
					const hint = hintFor(error);
					if (hint !== undefined) yield* Console.error(hint);
					yield* CliExit.set(64);
				}),
			),
			Effect.provide(CheckoutLayer),
			provideConfig({ explicitConfigPath: input.config, discoveryCwd }),
		);

		return yield* withJsonFailure(body, json, distribution);
	});

/**
 * `okfit bundles settle [name...]`: brings the in-flight pull requests of writable checkouts up to date: lands the
 * merged ones, withdraws the closed ones, repairs conflicts and failed checks.
 *
 * @internal
 */
export const bundlesSettleCommand = Command.make(
	"settle",
	settleFlags,
	withFormat((input) => handleSettle(input)),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		"Bring the pull requests okfit opened for writable checkouts up to date: land the merged ones into the checkout, withdraw the closed ones (their change is saved as a patch under the checkout's git directory), and repair a conflict or a failed check. A change that needs a person's edit is marked needs-resolution; edit the files it names, then run okfit bundles submit with the same --topic. --check changes nothing; --remote-only never touches the checkout's files, index, HEAD or branches (the background monitor's mode); --drop <topic> forgets one in-flight entry of the one named checkout and leaves its pull request open, or takes out a commit an earlier update left behind with no entry; the change is saved as a patch when it has a commit (write a position as '#<n>', quoted, since an unquoted # starts a shell comment); --restore <topic> puts back into the files what that marked pull request changes and they lack, keeping every edit already there. The GitHub token comes from GH_TOKEN, GITHUB_TOKEN or `gh auth token`, never a flag. A refused request exits 64, a change that needs resolving or a failed step exits 1.",
	),
);

/**
 * `okfit bundles [--fetch] [name...]`: where each declared checkout stands. With `add`, `mount`, `settle`, `submit` and `update` beneath it.
 *
 * @internal
 */
export const bundlesCommand = Command.make(
	"bundles",
	{ root: rootFlag, config: configFlag, noLocal: noLocalFlag, fetch: fetchFlag, names: namesArg },
	withFormat((input) => handle("list", input)),
).pipe(
	Command.withGlobalFlags([Format]),
	Command.withDescription(
		"List the declared checkouts and where each stands (missing, present, behind, dirty): bare `okfit bundles [--fetch] [<name>...]` is the list, and the subcommands add, mount, settle, submit and update follow it. The list changes nothing and runs no network command unless --fetch is given. A checkout named like a subcommand is addressed as `okfit bundles -- <name>`.",
	),
	Command.withSubcommands([
		bundlesAddCommand,
		bundlesMountCommand,
		bundlesSettleCommand,
		bundlesSubmitCommand,
		bundlesUpdateCommand,
	]),
);
