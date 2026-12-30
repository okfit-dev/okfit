import { AtomicFile } from "@effected/files";
import type { Git } from "@effected/git";
import { GitRemote } from "@effected/git";
import { TomlFormat } from "@effected/toml";
import type { Access } from "@okfit/core";
import { OkfitConfig, Reference } from "@okfit/core";
import type { PlatformError } from "effect";
import { Duration, Effect, FileSystem, Option, Path, Result, Runtime, Schedule, Schema, SchemaIssue } from "effect";
import type { Digest } from "effect/crypto";
import type { ResolvedProjectConfig } from "../config/resolve.js";
import { resolveBundleSet } from "../config/set.js";
import type { PluginResolver } from "../plugins/resolver.js";
import type { MountPlumbing } from "./plumbing.js";
import type { ProjectGitError, UnknownCheckoutError } from "./run.js";
import { inspectCheckouts } from "./run.js";

/**
 * Names `add` refuses: `add`, `mount`, `settle`, `submit` and `update` are subcommands of `okfit bundles`, so a checkout so named could
 * not be addressed.
 *
 * @public
 */
export const RESERVED_CHECKOUT_NAMES: ReadonlyArray<string> = ["add", "mount", "settle", "submit", "update"];

/**
 * Why a declaration was refused. Every code is a refused request (exit 64), raised before anything is written.
 *
 * - `name-exists`: the name is declared in the project or the local file already.
 * - `name-invalid`, `name-reserved`: the name fails the config's name rule, or is one of {@link RESERVED_CHECKOUT_NAMES}.
 * - `credential`: a URL for the PROJECT config holds a credential (it would be committed).
 * - `repo-no-identity`: the repository is a path or a `file://` URL, which names no repository.
 * - `value-invalid`: a value fails the config schema's own checks (`detail` carries the schema's words).
 * - `not-declarable`: the engine's per-checkout rules refuse the declaration in this project (inside another checkout,
 *   under `.git`, a submodule in the local file, outside the project, ...).
 * - `layout-unsupported`: the file's own layout cannot take a new `[checkouts.<name>]` table (an inline `checkouts`).
 * - `config-unparseable`: the target file is not valid TOML.
 * - `config-link`: the target file is a symbolic link; nothing is written through it (a directory above it that is a link
 *   is followed, as everywhere in okfit).
 * - `no-config`: the project has no project config file to write to.
 *
 * @public
 */
export const DeclareCheckoutCode = Schema.Literals([
	"name-exists",
	"name-invalid",
	"name-reserved",
	"credential",
	"repo-no-identity",
	"value-invalid",
	"not-declarable",
	"layout-unsupported",
	"config-unparseable",
	"config-link",
	"no-config",
]);
/** @public */
export type DeclareCheckoutCode = typeof DeclareCheckoutCode.Type;

/**
 * A checkout declaration was refused and nothing was written.
 *
 * @public
 */
export class DeclareCheckoutError extends Schema.TaggedError<DeclareCheckoutError>()("DeclareCheckoutError", {
	code: DeclareCheckoutCode,
	/** The checkout's name; empty when none was settled. (Not `name`: that would become the error's own `name`.) */
	checkout: Schema.String,
	detail: Schema.String,
}) {
	/** A refused request (exit 64). */
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return this.detail;
	}
}

/**
 * The config file changed under okfit between the read and the rename (nothing was written; exit 1).
 *
 * @public
 */
export class CheckoutConfigChangedError extends Schema.TaggedError<CheckoutConfigChangedError>()(
	"CheckoutConfigChangedError",
	{ path: Schema.String },
) {
	override readonly [Runtime.errorExitCode] = 1;
	override get message(): string {
		return `${this.path} changed while okfit was working on it; nothing was written. Run the command again`;
	}
}

/**
 * Another process holds the lock file beside the config, or a lock was left there (exit 1). The lock records no holder,
 * so the message cannot say who: it says which file to delete when no other okfit is running.
 *
 * @public
 */
export class CheckoutConfigLockedError extends Schema.TaggedError<CheckoutConfigLockedError>()(
	"CheckoutConfigLockedError",
	{ path: Schema.String, lock: Schema.String },
) {
	override readonly [Runtime.errorExitCode] = 1;
	override get message(): string {
		return `another okfit process is editing ${this.path} (lock ${this.lock}); if none is running, delete the lock file`;
	}
}

/**
 * The config file to edit no longer exists (it was deleted after it was found), so nothing was written and it is not
 * created (exit 1). The local file is the one okfit creates when absent.
 *
 * @public
 */
export class CheckoutConfigGoneError extends Schema.TaggedError<CheckoutConfigGoneError>()("CheckoutConfigGoneError", {
	path: Schema.String,
}) {
	override readonly [Runtime.errorExitCode] = 1;
	override get message(): string {
		return `${this.path} no longer exists; nothing was written`;
	}
}

/**
 * The config file could not be read or written for a reason of the file system, said in words (exit 1).
 *
 * @public
 */
export class CheckoutConfigIoError extends Schema.TaggedError<CheckoutConfigIoError>()("CheckoutConfigIoError", {
	path: Schema.String,
	action: Schema.Literals(["read", "write"]),
	cause: Schema.Literals(["permission-denied", "not-found", "not-a-file", "other"]),
}) {
	override readonly [Runtime.errorExitCode] = 1;
	override get message(): string {
		const why = {
			"permission-denied": "permission denied (the file or its directory is read-only or not accessible)",
			"not-found": "it or its directory does not exist",
			"not-a-file": "it is not a regular file",
			other: "the file system refused",
		}[this.cause];
		return `cannot ${this.action} ${this.path}: ${why}`;
	}
}

/**
 * One `[checkouts.<name>]` table to declare. `Option` fields that are `None` are not written.
 *
 * @public
 */
export interface CheckoutDeclaration {
	readonly name: string;
	/** The repository identity, as the config's `repo` key accepts it. */
	readonly repo: string;
	/** Where to fetch from, when not the URL derived from `repo`. */
	readonly url: Option.Option<string>;
	/** Relative to the config file's directory. */
	readonly path: string;
	readonly kind: "submodule" | "clone";
	readonly branch: Option.Option<string>;
	readonly bundles: Option.Option<ReadonlyArray<string>>;
	/** The files and directories to check out; `None` means all of them. */
	readonly sparse: Option.Option<ReadonlyArray<string>>;
	readonly access: Option.Option<Access>;
	readonly purpose: Option.Option<string>;
}

type Raw = Record<string, unknown>;

/** The declaration's keys in the order they are written: `repo`, `url`, `path`, `kind`, `branch`, `bundles`, `sparse`, `access`, `purpose`. */
const rawOf = (declaration: CheckoutDeclaration): Raw => ({
	repo: declaration.repo,
	...(Option.isSome(declaration.url) ? { url: declaration.url.value } : {}),
	path: declaration.path,
	kind: declaration.kind,
	...(Option.isSome(declaration.branch) ? { branch: declaration.branch.value } : {}),
	...(Option.isSome(declaration.bundles) ? { bundles: [...declaration.bundles.value] } : {}),
	...(Option.isSome(declaration.sparse) ? { sparse: [...declaration.sparse.value] } : {}),
	...(Option.isSome(declaration.access) ? { access: declaration.access.value } : {}),
	...(Option.isSome(declaration.purpose) ? { purpose: declaration.purpose.value } : {}),
});

const refused = (code: DeclareCheckoutCode, checkout: string, detail: string) =>
	new DeclareCheckoutError({ code, checkout, detail });

/** The `[checkouts.<name>]` table's path in a config document. */
const tablePath = (name: string): ReadonlyArray<string> => ["checkouts", name];

/**
 * The text of a config file with one `[checkouts.<name>]` table added: the kit's `TomlFormat.insertTableToStringResult`
 * keeps every other byte (comments, key order, blank lines, a byte order mark, the file's own newline) and reparses
 * what it returns. Pure.
 *
 * @remarks
 * Keys are written in the order `repo`, `url`, `path`, `kind`, `branch`, `bundles`, `sparse`, `access`, `purpose`; absent
 * options are not written. The kit's refusals map to ours: a table that exists (`TableRedefined`, `DuplicateKey`) is
 * `name-exists`, a layout that cannot take a header (an inline `checkouts`, an array of tables or a value in the way,
 * a depth guard) is `layout-unsupported`, a value TOML cannot carry (an unpaired surrogate included) is
 * `value-invalid`, and text that is not TOML is `config-unparseable`.
 *
 * @public
 */
export const declareCheckoutText = (
	text: string,
	declaration: CheckoutDeclaration,
): Result.Result<string, DeclareCheckoutError> => {
	const name = declaration.name;
	const result = TomlFormat.insertTableResult(text, tablePath(name), rawOf(declaration), {
		// A comment that runs straight into the next header stays with the table above it: the new table follows it.
		comments: "anchor",
	});
	if (Result.isSuccess(result)) {
		const edit = result.success[0];
		if (edit === undefined || result.success.length !== 1) {
			return Result.fail(
				refused(
					"layout-unsupported",
					name,
					`this file's layout cannot take a [checkouts.${name}] table; declare it by hand`,
				),
			);
		}
		return Result.succeed(`${text.slice(0, edit.offset)}${edit.content}${text.slice(edit.offset)}`);
	}
	const error = result.failure;
	if (error._tag === "TomlParseError") {
		return Result.fail(refused("config-unparseable", name, error.message));
	}
	switch (error.diagnostic.code) {
		case "TableRedefined":
		case "DuplicateKey":
			return Result.fail(refused("name-exists", name, `checkout "${name}" is already declared in this file`));
		case "ArrayOfTablesConflict":
		case "DottedKeyConflict":
		case "InlineTableExtended":
		case "NestingDepthExceeded":
			return Result.fail(
				refused(
					"layout-unsupported",
					name,
					`this file's layout cannot take a [checkouts.${name}] table (${error.diagnostic.message}); declare it by hand`,
				),
			);
		default:
			return Result.fail(refused("value-invalid", name, error.diagnostic.message));
	}
};

/** A confined read or write refused the file: it is a symbolic link (anything above it that is a link is followed). */
const linkRefusal = (file: string) =>
	refused(
		"config-link",
		"",
		`${file} is a symbolic link; okfit does not write through links: edit the file it points to, or pass --config <that file>`,
	);

/** A file-system failure on the config, as a typed error in words; no raw platform text, no temp-file path. */
const ioError = (
	file: string,
	action: "read" | "write",
	error: PlatformError.PlatformError,
): Effect.Effect<never, CheckoutConfigIoError, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const directory = yield* fs.stat(file).pipe(
			Effect.map((info) => info.type === "Directory"),
			Effect.orElseSucceed(() => false),
		);
		const tag = error.reason._tag;
		return yield* new CheckoutConfigIoError({
			path: file,
			action,
			cause: directory
				? "not-a-file"
				: tag === "PermissionDenied"
					? "permission-denied"
					: tag === "NotFound"
						? "not-found"
						: "other",
		});
	});

/** The caller's `check` failed: carried through `AtomicFile.update` so its own errors are never read as file-system failures. */
class CheckFailed<E> {
	readonly _tag = "CheckFailed" as const;
	constructor(readonly error: E) {}
}

/** The lock file beside a config: `<config file name>.okfit-lock`. Not a config name, so discovery and `validate` never see it. */
const lockPathOf = (file: string): string => `${file}.okfit-lock`;

/**
 * Adds the declaration's table to `file` as one serialised edit through the kit's `AtomicFile.update`: it takes the
 * lock file beside the PROJECT config (`<lockFile>.okfit-lock`, `lockFile` defaulting to `file`; waits about two
 * seconds by default), reads the file, runs `check` (the caller's validation, on what is on disk now), computes the new
 * text with {@link declareCheckoutText} and writes it (confined, atomic, refusing a file that changed since it was
 * read).
 *
 * @remarks
 * One lock per project: a table for the project file and one for the local file share the project config's lock, and
 * the duplicate-name check in `check` runs under it, so the same name cannot land in both files. Two simultaneous adds
 * never lose a table: the second waits for the first, or fails with {@link CheckoutConfigLockedError} having written
 * nothing. A leftover lock (a killed process) is reported with the file to delete; okfit never removes one itself,
 * because it cannot tell a dead holder from a slow one and a wrong guess loses a write. A lock path that is a
 * directory or a link is the same {@link CheckoutConfigLockedError} (the kit's exclusive create fails on any existing
 * entry). The lock is not a config name, so discovery and `okfit validate` ignore it. A file that is absent is created
 * unless `mayCreate` is `false` ({@link CheckoutConfigGoneError}): the project config is never created, the local one
 * is; and when `lockFile` names another file (the project config, while the local one is edited) that file must still
 * exist under the lock, or the same error names it and nothing is created.
 *
 * @public
 */
export const declareCheckout = Effect.fn("Checkouts.declare")(function* <E = never, R = never>(input: {
	readonly file: string;
	readonly declaration: CheckoutDeclaration;
	/** The file whose name the lock takes (the project config); default `file`. */
	readonly lockFile?: string;
	/** Runs under the lock, before the file is edited; its failure ends the edit with nothing written. */
	readonly check?: Effect.Effect<void, E, R>;
	/** Whether an absent `file` is created (default `true`). */
	readonly mayCreate?: boolean;
	readonly lock?: {
		/** How long to wait for a lock another writer holds (default two seconds). */
		readonly timeout?: Duration.Input;
		/** How often to try again (default every 200 milliseconds). */
		readonly interval?: Duration.Input;
	};
}) {
	const path = yield* Path.Path;
	const lockFile = input.lockFile ?? input.file;
	const confineTo = path.dirname(input.file);
	const lock = lockPathOf(lockFile);
	// The lock file is the project config. Editing another file (the local one) still needs it to be there: a project
	// config deleted since it was found is as gone for the local edit as for its own.
	const projectStillThere =
		lockFile === input.file
			? Effect.void
			: AtomicFile.readText(lockFile, { confineTo: path.dirname(lockFile) }).pipe(
					Effect.asVoid,
					Effect.catchTag(
						"AtomicFileReadError",
						(
							error,
						): Effect.Effect<
							never,
							CheckoutConfigGoneError | DeclareCheckoutError | CheckoutConfigIoError,
							FileSystem.FileSystem
						> =>
							error.cause.reason._tag === "NotFound"
								? Effect.fail(new CheckoutConfigGoneError({ path: lockFile }))
								: error.isConfinementRefusal
									? Effect.fail(linkRefusal(lockFile))
									: ioError(lockFile, "read", error.cause),
					),
				);
	const edit = (current: string) =>
		Effect.gen(function* () {
			yield* projectStillThere;
			if (input.check !== undefined) yield* Effect.mapError(input.check, (error) => new CheckFailed(error));
			const next = declareCheckoutText(current, input.declaration);
			if (Result.isFailure(next)) return yield* next.failure;
			return next.success;
		});
	const options = {
		confineTo,
		lock: {
			path: lock,
			timeout: input.lock?.timeout ?? Duration.seconds(2),
			retry: Schedule.spaced(input.lock?.interval ?? Duration.millis(200)),
		},
	};
	const run =
		input.mayCreate === false
			? AtomicFile.update(input.file, edit, options)
			: AtomicFile.update(input.file, (text) => edit(Option.getOrElse(text, () => "")), {
					...options,
					mayCreate: true,
				});
	// One place maps the kit's failures onto the CLI-facing classes: a refusal of the confined read or write (a link at
	// the file) is `config-link`, any other file-system failure is said in words.
	yield* run.pipe(
		Effect.catchTags({
			AtomicFileLockedError: (error) =>
				Effect.fail(new CheckoutConfigLockedError({ path: input.file, lock: error.lock })),
			AtomicFileChangedError: () => Effect.fail(new CheckoutConfigChangedError({ path: input.file })),
			AtomicFileGoneError: (error) => Effect.fail(new CheckoutConfigGoneError({ path: error.path })),
			CheckFailed: (wrapped: CheckFailed<E>) => Effect.fail(wrapped.error),
			// Anything at the lock path that is not a lock file (a link, a directory): same words, same fix as a held lock.
			AtomicFileLockConflictError: (error) =>
				Effect.fail(new CheckoutConfigLockedError({ path: input.file, lock: error.lock })),
			AtomicFileStepError: (error) =>
				error.isConfinementRefusal
					? Effect.fail(
							error.operation === "lock"
								? new CheckoutConfigLockedError({ path: input.file, lock })
								: linkRefusal(input.file),
						)
					: ioError(input.file, error.operation === "read" ? "read" : "write", error.cause),
		}),
	);
});

/**
 * Whether the declaration's `url` or `repo` carries a credential: the kit's `GitRemote.credentials(...).hasCredential`
 * over each address as written (a user that is a token on a non-ssh scheme, any password, a query or a fragment, and
 * userinfo-shaped text git does not read as userinfo). A login user on the ssh family and the scp form
 * (`git@host:a/b`) is not one.
 *
 * @public
 */
export const declarationHoldsCredential = (declaration: CheckoutDeclaration): boolean =>
	[declaration.repo, ...(Option.isSome(declaration.url) ? [declaration.url.value] : [])].some(
		(text) => GitRemote.credentials(text.trim()).hasCredential,
	);

/** Each checkout key and the flag (or argument) that sets it. */
const FLAG_OF: Readonly<Record<string, string>> = {
	repo: "<repo>",
	url: "--url",
	path: "--path",
	kind: "--kind",
	branch: "--branch",
	bundles: "--bundles",
	sparse: "--sparse",
	access: "--access",
	purpose: "--purpose",
};

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

/**
 * A schema refusal's issues as text with the flag that sets each failing key put in front: `--branch: Expected ...`.
 * The issues are the schema's own structured ones (`path` is `["checkouts", <name>, <key>]`); several refusals of one
 * key read as sentences joined by `; `, and each further key adds its own `--flag: ...`. An issue whose key no flag
 * sets leaves the schema's own text for the whole refusal.
 */
const flagMessage = (error: Schema.SchemaError): string => {
	const issues = formatIssues(error.issue).issues;
	const byFlag = new Map<string, Array<string>>();
	for (const issue of issues) {
		const segment = issue.path?.[2];
		const key = typeof segment === "object" ? segment.key : segment;
		const flag = typeof key === "string" && Object.hasOwn(FLAG_OF, key) ? FLAG_OF[key] : undefined;
		if (flag === undefined) return error.message;
		const sentence = issue.message.replace(/\s+/g, " ").trim();
		const sentences = byFlag.get(flag) ?? [];
		if (sentence !== "") sentences.push(sentence);
		byFlag.set(flag, sentences);
	}
	if (byFlag.size === 0) return error.message;
	return [...byFlag].map(([flag, sentences]) => `${flag}: ${sentences.join("; ")}`).join("; ");
};

/**
 * Judges a declaration before anything is written: the name against the config's name rule, the reserved subcommand
 * names and both config files, every value against the config schema's own checks, and then the engine's own
 * per-checkout rules by resolving the bundle set the declaration WOULD make and inspecting that one checkout (a
 * read-only look: no write, no network). Any refusal is a {@link DeclareCheckoutError}; the engine's set errors fail
 * as they do everywhere.
 *
 * @remarks
 * `local` says which file will hold the table. The candidate is the resolved config with the new table merged in, so
 * the project's checkouts, bundles and the other file all take part in the rules (inside or around another checkout,
 * under `.git`, a submodule in the local file, outside the project, ...).
 *
 * @public
 */
export const validateDeclaration = (input: {
	readonly resolved: ResolvedProjectConfig;
	readonly declaration: CheckoutDeclaration;
	readonly local: boolean;
}): Effect.Effect<
	void,
	DeclareCheckoutError | PlatformError.PlatformError | UnknownCheckoutError | ProjectGitError,
	FileSystem.FileSystem | Path.Path | Digest.Digest | Git | MountPlumbing | PluginResolver
> =>
	Effect.gen(function* () {
		const { resolved, declaration, local } = input;
		const name = declaration.name;
		if (!Reference.NAME_PATTERN.test(name) || Reference.RESERVED_SCHEMES.has(name)) {
			return yield* refused(
				"name-invalid",
				name,
				`"${name}" is not a valid checkout name: a lower-case letter, then lower-case letters, digits or hyphens, two to 32 characters in all, and not a URL scheme such as http or file; pick one with --name`,
			);
		}
		if (RESERVED_CHECKOUT_NAMES.includes(name)) {
			return yield* refused(
				"name-reserved",
				name,
				`"${name}" is a subcommand of okfit bundles, so a checkout named that could not be addressed; pick another name with --name`,
			);
		}
		// The project config is committed (a submodule's url is copied into .gitmodules): never a credential there.
		if (!local && declarationHoldsCredential(declaration)) {
			return yield* refused(
				"credential",
				name,
				"the repository or --url holds a credential, and the project config is committed (for a submodule it is copied into .gitmodules); a user name in an https URL counts: use a credential helper, an ssh URL, or --local",
			);
		}
		for (const [file, config] of [
			["project", resolved.fileConfig],
			["local", Option.getOrUndefined(resolved.localConfig)],
		] as const) {
			const declared = config?.checkouts;
			if (declared !== undefined && Object.hasOwn(declared, name)) {
				return yield* refused("name-exists", name, `checkout "${name}" is already declared in the ${file} config`);
			}
		}
		const fragment = yield* Schema.decodeUnknownEffect(OkfitConfig)(
			{ checkouts: { [name]: rawOf(declaration) } },
			{ onExcessProperty: "error", errors: "all" },
		).pipe(Effect.mapError((error) => refused("value-invalid", name, flagMessage(error))));
		const candidate: ResolvedProjectConfig = {
			...resolved,
			config: OkfitConfig.merge(resolved.config, fragment),
			...(local
				? {
						localConfig: Option.some(
							OkfitConfig.merge(
								Option.getOrElse(resolved.localConfig, () => ({ extensions: {} })),
								fragment,
							),
						),
					}
				: { fileConfig: OkfitConfig.merge(resolved.fileConfig, fragment) }),
		};
		// A set that cannot exist with the new table in it (a clone that contains the project root, a path outside the
		// project...) is this declaration's refusal; its own words say which rule.
		const set = yield* resolveBundleSet(candidate).pipe(
			Effect.catchTag("BundleSetConfigError", (error) => Effect.fail(refused("not-declarable", name, error.message))),
		);
		const reports = yield* inspectCheckouts(set, { fetch: false, names: [name] }).pipe(
			Effect.catchTag("BundleSetConfigError", (error) => Effect.fail(refused("not-declarable", name, error.message))),
		);
		const row = reports[0];
		if (row !== undefined && row.state === "invalid") {
			return yield* refused(
				"not-declarable",
				name,
				Option.getOrElse(row.detail, () => "its path goes through a link stored in another checkout that leaves it"),
			);
		}
	});
