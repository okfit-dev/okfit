import type { ModuleImportBudgetError, ModuleImportError } from "@effected/commands";
import { ModuleImport } from "@effected/commands";
import { PackageJsonFile } from "@effected/package-json";
import { Toml } from "@effected/toml";
import { Walker, confineReal } from "@effected/walker";
import type { ProfileRegister } from "@okfit/core";
import { Profile, readConfinedPrefix } from "@okfit/core";
import { Duration, Effect, FileSystem, Option, Path, Redacted, Result, Schema } from "effect";
import { Digest } from "effect/crypto";
import { countsAsUsers, ownerOf } from "../config/owner.js";
import { scrubText } from "../failureText.js";
import type { HeldReason, ProfileHeld } from "../grants/held.js";
import { changedHold } from "../grants/held.js";
import type { GrantLookup } from "../grants/reference.js";
import { untrustedLine } from "../render/plainLine.js";
import type { LoadedProfile, ProfileRejected } from "./load.js";
import { judgeManifest, loadProfile, textOf } from "./load.js";
import { GLOBAL_VIRTUAL_STORE_HINT, inGlobalVirtualStore } from "./pnpmStore.js";

/**
 * The most bytes of a profile's manifest the loader reads: a manifest is data a repository or a dependency wrote, so its
 * size is bounded before it is parsed. `okfit-profile.toml` of the largest built-in profile is under a tenth of it.
 *
 * @public
 */
export const MAX_MANIFEST_BYTES = 256 * 1024;

/**
 * The most bytes of a profile's code module (and of a package's `package.json`) the loader reads.
 *
 * @public
 */
export const MAX_MODULE_BYTES = 1024 * 1024;

/**
 * How long a profile's code module may take to finish importing before the profile is refused. A module that never
 * resolves (a top-level `await` on something that never settles) is abandoned at this bound; a module that blocks the
 * thread with a synchronous loop cannot be interrupted by any timer and is not covered.
 *
 * @public
 */
export const PROFILE_IMPORT_TIMEOUT = Duration.seconds(5);

/**
 * How many distinct versions of one code module (by its real path and the digest of its text) a process imports. Node
 * never frees a module it has imported, so a process that imports every edit grows without bound; past this number the
 * module is not imported again (an earlier version still loads: it is already imported), the last good profile stays in
 * force when there is one, and the profile is refused with a reason that asks for a restart when there is not.
 *
 * @remarks
 * The count is of imports attempted, not of imports that worked: a version whose module throws when it loads is imported
 * all the same (Node keeps what it started), so a failed import counts against the bound and a module that is edited into
 * and out of a broken state uses it up as one that works does. The first version is the first import, so the refusal comes
 * with the 65th distinct version, the 64th edit.
 *
 * @public
 */
export const PROFILE_IMPORT_LIMIT = 64;

/**
 * How many distinct code modules (by real path) a process counts imports for. The count behind {@link PROFILE_IMPORT_LIMIT}
 * is kept per module for the life of the process, so the number of modules it holds is bounded too: a module never
 * imported before is refused past this number, as the version bound refuses, and one already counted still loads.
 *
 * @internal
 */
export const PROFILE_IMPORT_MODULE_LIMIT = 256;

/**
 * The file a profile directory holds.
 *
 * @public
 */
export const MANIFEST_FILE = "okfit-profile.toml";

/**
 * What the config names: one of `path` and `package`, as the config table decoded.
 *
 * @internal
 */
export interface ProfileSpec {
	readonly path?: string | undefined;
	readonly package?: string | undefined;
}

/**
 * Where a profile is resolved from and what its code may do.
 *
 * - `projectRoot`: the directory a `path` is relative to and a `package` is searched upward from.
 * - `confineRoot`: the repository that holds the config naming the profile (the consumer's project root, or a checkout's
 *   root for a bundle in one). Nothing a profile names resolves, through a link or not, outside it.
 * - `code`: whether the profile's code module may be imported. `run`: it may. `disallowed`: the project's config switched
 *   profile code off (`[profiles] allow_code` is not `true`, a config says `false`, or the host holds it). `untrusted`: the profile lives in a checkout, or a nested
 *   repository, the consumer does not trust, or a file it comes from is not the current user's. In the last two only the manifest is read, the module is never imported, and the profile's code state is that word.
 * - `owner`: the user id the profile's manifest and code module must be owned by for `run`. A file another user owns
 *   (or any file, when this is `undefined`) holds the code as `untrusted`: the manifest still loads, the module is never imported.
 * - `grant`: what the user's grants say about the repository the profile belongs to. A scope that says `run` still holds the
 *   code unless the grant covers the profile as it was read (a pinned grant needs the digest to match), and a file owned by the
 *   user a `--foreign-owner` grant recorded counts as the user's; the front end's override replaces the ownership check.
 *
 * @internal
 */
export interface ProfileScope {
	readonly projectRoot: string;
	readonly confineRoot: string;
	readonly code: "run" | "disallowed" | "untrusted";
	readonly owner: number | undefined;
	readonly grant: GrantLookup;
}

/**
 * A profile that did not load: the finding it becomes and the one line that says why (cleaned, no absolute path).
 *
 * @public
 */
export interface ProfileRefusal {
	readonly code: "profile-unloadable" | "profile-contract-unsupported";
	readonly message: string;
}

/**
 * What `ProfileResolver.resolveExternal` answers: the profile, or the refusal to report (and to validate against the defaults).
 *
 * @internal
 */
export type ExternalOutcome =
	| {
			readonly _tag: "Loaded";
			readonly profile: LoadedProfile;
			readonly sources: ProfileSources;
			/**
			 * Set when the profile in force is the last good one and the files now say something else: the refusal of the
			 * current text, which the caller reports as a finding while the last good profile stays in force.
			 */
			readonly retained?: ProfileRefusal | undefined;
			/**
			 * Set when the scope said `run` and the profile's code was held anyway, because a file it is made of is not owned by the
			 * current user, the user's grant does not cover it as it is now, or its code module changed while it was loading: the
			 * words that say so. The profile's code state is then `untrusted`.
			 */
			readonly heldBecause?: string | undefined;
			/** Which it was: `owner`, or what the grant decided (`grant-stale`, and `ungranted` or `grants-unreadable` for a scope built without a covering grant), or `changed-while-loading`; set with `heldBecause`. */
			readonly heldReason?: HeldReason | undefined;
			/** Whether the profile's digest is the one the grant recorded for it; `null` when the grant records none to compare. */
			readonly digestMatches?: boolean | null | undefined;
	  }
	| {
			readonly _tag: "Refused";
			readonly refusal: ProfileRefusal;
			/** The files the refusal came from, when it came from their content: watching them is how a fix is seen. */
			readonly sources?: ProfileSources | undefined;
	  };

/**
 * What loading the texts of one profile came to, before the files it was read from are attached.
 *
 * @internal
 */
export type TextsOutcome =
	| {
			readonly _tag: "Loaded";
			readonly profile: LoadedProfile;
			/** Set when the code module changed while it was loading: the profile was then loaded without its code. */
			readonly changed?: ProfileHeld | undefined;
	  }
	| { readonly _tag: "Refused"; readonly refusal: ProfileRefusal };

/**
 * The files one external profile was read from, by real path, and the revision they make: what a profile is as a config
 * source (role `profile`). Every path was confined to the repository that holds the config naming the profile before it
 * was read, so a front end that watches them watches nothing outside it.
 *
 * @public
 */
export interface ProfileSources {
	/** The manifest's real path. */
	readonly manifest: string;
	/** The code module's real path, when the manifest names one and the contract is supported. */
	readonly module?: string | undefined;
	/** The revision: the sha256 of the manifest text and the module text that were read. */
	readonly digest: string;
}

/**
 * What a bundle's resolution read of one profile, as the engine records it: the files, and why the current text is not in
 * force when it is not (one cleaned line, no absolute path).
 *
 * @public
 */
export interface ProfileSourceNote extends ProfileSources {
	readonly refusal?: string | undefined;
	/** What the files are: a module of the project's own markdown rules (`manifest` is then the module), else a profile. */
	readonly role?: "markdown-rules" | undefined;
}

/**
 * The texts a profile is made of, read once: what its revision is the digest of, and what the loader parses and imports.
 *
 * @internal
 */
export interface ProfileTexts {
	readonly origin: "path" | "package";
	readonly display: string;
	readonly manifestText: string;
	/** The manifest text, parsed as TOML. */
	readonly manifest: unknown;
	/** The manifest's real path. */
	readonly manifestReal: string;
	/** The entry module's real path and text, when the manifest names one and the contract is supported. */
	readonly entry?: { readonly real: string; readonly text: string } | undefined;
	/** Real paths to take out of any text a profile's code produces. */
	readonly known: ReadonlyArray<string>;
}

/**
 * An early exit with the line to report; every branch of the loader ends in one of these or in a profile.
 *
 * `soft` marks a failure in what the files say (a manifest that is too large, not TOML, or names a module it may not), as
 * against one in where they are (a path that leaves the repository, a package that is not installed, a file that cannot be
 * resolved). `readTexts` turns a soft stop into `content` once the manifest is located and confined: the files read so
 * far. Only a stop with `content` may leave a last good profile in force.
 */
class Stop extends Schema.TaggedError<Stop>()("ProfileStop", {
	message: Schema.String,
	soft: Schema.optionalKey(Schema.Boolean),
	content: Schema.optionalKey(
		Schema.Struct({ manifest: Schema.String, module: Schema.optionalKey(Schema.String), text: Schema.String }),
	),
}) {}

const ENTRY_EXTENSIONS: ReadonlyArray<string> = [".js", ".mjs", ".ts", ".mts"];

/** An npm package name, scoped or not: lowercase words, so nothing that reads as a URL, a path or a specifier. */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u;

/** A path, a message or a thrown value from a profile's own code (or a rule module's), as one cleaned line with no absolute path in it. */
export const cleaned = (
	scope: Pick<ProfileScope, "projectRoot" | "confineRoot">,
	known: ReadonlyArray<string>,
	text: string,
): string => {
	const labelled = scrubText(text, {
		paths: [
			...[...known].sort((a, b) => b.length - a.length).map((path) => [path, "<profile>"] as const),
			[scope.projectRoot, "<project>"],
			[scope.confineRoot, "<repository>"],
		],
	});
	return untrustedLine(
		labelled
			.replace(/file:\/\/\S*/gu, "<path>")
			.replace(/(?<![\p{L}\p{N}_.@~-])(?:[A-Za-z]:\\|\\\\)[^\s'"`)]*/gu, "<path>")
			.replace(/(?<![\p{L}\p{N}_.@~-])\/(?:[\p{L}\p{N}_.@~+ -]+\/)+[\p{L}\p{N}_.@~+-]*/gu, "<path>"),
	);
};

/** The refusal of a path that leaves the repository. */
const outsideWords = (what: string): string => `${what} resolves outside the repository`;

/** The real path of `candidate` when it stays inside `base`'s real path, else the reason it is refused, worded for a person. */
const confined = (base: string, candidate: string, what: string) =>
	confineReal(base, candidate, { allowBase: true }).pipe(
		Effect.mapError(
			(error) =>
				new Stop({
					message:
						error.reason === "outside"
							? outsideWords(what)
							: error.reason === "empty" || error.reason === "absolute" || error.reason === "nulByte"
								? `${what} is not a usable relative path`
								: `${what} could not be resolved, so it cannot be shown to stay inside the repository`,
				}),
		),
	);

/** `real`'s bytes as text, at most `max` of them, through the confined read; a file larger than `max` is refused whole. */
const readText = (base: string, real: string, max: number, what: string) =>
	readConfinedPrefix(base, real, max).pipe(
		Effect.flatMap((read) =>
			read.size > max
				? Effect.fail(new Stop({ message: `${what} is larger than ${max} bytes`, soft: true }))
				: Effect.succeed(new TextDecoder("utf-8").decode(read.bytes)),
		),
		Effect.mapError((error) =>
			error instanceof Stop
				? error
				: new Stop({
						message:
							error._tag === "PlatformError" && error.reason._tag === "NotFound"
								? `${what} does not exist`
								: `${what} could not be read (${errorReason(error)})`,
					}),
		),
	);

/** The refusal's own reason word (`unresolvable`, `outside`, ...), or its tag, never its text (which may name a path). */
const errorReason = (error: unknown): string => {
	if (typeof error !== "object" || error === null) return "unreadable";
	if ("reason" in error && typeof error.reason === "string") return error.reason;
	return "_tag" in error ? String(error._tag) : "unreadable";
};

/** Refuses a manifest file that is not named `okfit-profile.toml`, before it is read: a profile never reads some other file. */
const named = (manifest: string, what: string) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		if (path.basename(manifest) !== MANIFEST_FILE) {
			return yield* new Stop({ message: `${what} must be ${MANIFEST_FILE}, or a directory that holds it` });
		}
		return manifest;
	});

/** The manifest's file for a `path` spec: the directory's `okfit-profile.toml`, or that file named directly. */
const locatePath = (spec: string, scope: ProfileScope) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		if (spec === "" || path.isAbsolute(spec)) {
			return yield* new Stop({ message: "the path must be a path relative to the project root" });
		}
		const real = yield* confined(scope.confineRoot, path.resolve(scope.projectRoot, spec), "the path");
		const info = yield* fs.stat(real).pipe(Effect.option);
		if (Option.isNone(info)) return yield* new Stop({ message: "no such path" });
		const manifest =
			info.value.type === "Directory"
				? yield* confined(scope.confineRoot, path.join(real, MANIFEST_FILE), `${MANIFEST_FILE} of the path`)
				: real;
		return { manifest: yield* named(manifest, "the path"), base: scope.confineRoot };
	});

/** The manifest's file for a `package` spec: found among the project's dependencies, then named by its `package.json`. */
const locatePackage = (name: string, scope: ProfileScope) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		if (!PACKAGE_NAME.test(name)) {
			return yield* new Stop({ message: "the package name is not an npm package name" });
		}
		const dirs = yield* Walker.ascend(scope.projectRoot, { stopAt: scope.confineRoot });
		for (const [index, dir] of dirs.entries()) {
			const candidate = path.join(dir, "node_modules", name);
			if (!(yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false)))) continue;
			const pkg = yield* confined(scope.confineRoot, candidate, "the package").pipe(
				Effect.catch((stop) =>
					Effect.flatMap(inGlobalVirtualStore(candidate, dirs.slice(index), scope.confineRoot), (global) =>
						Effect.fail(
							global ? new Stop({ message: `${outsideWords("the package")}${GLOBAL_VIRTUAL_STORE_HINT}` }) : stop,
						),
					),
				),
			);
			const field = yield* PackageJsonFile.readField(
				path.join(pkg, "package.json"),
				["okfit", "profile"],
				Schema.String,
				{ maxBytes: MAX_MODULE_BYTES, confineTo: pkg, links: "resolve" },
			).pipe(
				Effect.catchTags({
					PackageJsonParseError: () => new Stop({ message: "its package.json is not valid JSON in UTF-8" }),
					// A field that is not a string names no manifest.
					PackageDecodeError: () => Effect.succeedNone,
					PackageJsonNotFoundError: () => new Stop({ message: "its package.json could not be read (missing)" }),
					PackageJsonReadError: (error) =>
						new Stop({
							message:
								error.maxBytes !== undefined
									? `its package.json is larger than ${MAX_MODULE_BYTES} bytes`
									: "its package.json could not be read",
						}),
				}),
			);
			const manifestName = Option.getOrUndefined(field);
			if (manifestName === undefined || manifestName === "" || path.isAbsolute(manifestName)) {
				return yield* new Stop({ message: 'its package.json names no manifest under "okfit": { "profile": ... }' });
			}
			const manifest = yield* confined(pkg, path.resolve(pkg, manifestName), "the manifest the package names");
			return { manifest: yield* named(manifest, "the manifest the package names"), base: pkg };
		}
		return yield* new Stop({ message: "the package is not installed among the project's dependencies" });
	});

/**
 * The code module `named` relative to `from`, and its text: inside `base` through any link, an ES module by its name, and
 * bounded. `words.what` names it in a refusal and `words.relative` is the refusal of a path that is not relative. Nothing is
 * imported.
 *
 * @internal
 */
export const locateModule = (
	named: string,
	from: string,
	base: string,
	words: { readonly what: string; readonly relative: string },
) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		if (named === "" || path.isAbsolute(named)) return yield* new Stop({ message: words.relative, soft: true });
		const real = yield* confined(base, path.resolve(from, named), words.what);
		if (!ENTRY_EXTENSIONS.includes(path.extname(real))) {
			return yield* new Stop({ message: `${words.what} must be an ES module: .js, .mjs, .ts or .mts`, soft: true });
		}
		if (path.extname(real).endsWith("ts") && real.split(path.sep).includes("node_modules")) {
			return yield* new Stop({
				message: `a TypeScript ${words.what.replace(/^the /u, "")} cannot be loaded from node_modules; ship JavaScript`,
				soft: true,
			});
		}
		const text = yield* readText(base, real, MAX_MODULE_BYTES, words.what);
		return { real, text };
	});

/** The entry module the manifest names, resolved inside the manifest's own directory. */
const locateEntry = (named: string, manifest: string) =>
	Effect.gen(function* () {
		const dir = (yield* Path.Path).dirname(manifest);
		return yield* locateModule(named, dir, dir, {
			what: "the code module",
			relative: "[profile] checks must be a path relative to the manifest",
		});
	});

/** What a spec is called in a message: the text the config wrote, cleaned, and with any absolute path it holds taken out. */
const displayOf = (spec: ProfileSpec, scope: ProfileScope): string =>
	cleaned(scope, [], spec.path ?? spec.package ?? "");

/** Reads the texts of the profile `spec` names, confined, bounded and unparsed. */
const readTexts = (spec: ProfileSpec, scope: ProfileScope) =>
	Effect.gen(function* () {
		const origin = spec.path === undefined ? "package" : "path";
		const display = displayOf(spec, scope);
		const located =
			spec.path === undefined ? yield* locatePackage(spec.package ?? "", scope) : yield* locatePath(spec.path, scope);
		// From here the manifest is located and confined: a failure in what the files say carries the files read so far.
		const soft = (text: string) =>
			Effect.mapError((stop: Stop) =>
				stop.soft === true ? new Stop({ message: stop.message, content: { manifest: located.manifest, text } }) : stop,
			);
		const manifestText = yield* readText(located.base, located.manifest, MAX_MANIFEST_BYTES, "the manifest").pipe(
			soft(""),
		);
		const manifest = yield* parseManifest(manifestText).pipe(soft(`${manifestText}\0`));
		const header = Schema.decodeUnknownResult(Profile.Header)(manifest);
		const known = [located.manifest, located.base];
		const named = Result.isSuccess(header) ? header.success.profile.checks : undefined;
		// A manifest of a contract this okfit does not support is judged by the loader before anything it names is touched.
		const entry =
			named !== undefined && Result.isSuccess(header) && Profile.supports(header.success.profile.contract)
				? yield* locateEntry(named, located.manifest).pipe(soft(`${manifestText}\0`))
				: undefined;
		return {
			origin,
			display,
			manifestText,
			manifest,
			manifestReal: located.manifest,
			...(entry === undefined ? {} : { entry }),
			known: entry === undefined ? known : [...known, entry.real],
		} satisfies ProfileTexts;
	});

/** The manifest as TOML. A failure says where (line and column) and which kind of failure, never a fragment of the text. */
const parseManifest = (text: string) =>
	Toml.parse(text).pipe(
		Effect.mapError((error) => {
			const where = error.diagnostics
				.slice(0, 3)
				.map((diagnostic) => diagnostic.describe({ content: false }))
				.join("; ");
			return new Stop({ message: `the manifest is not valid TOML (${where})`, soft: true });
		}),
	);

/** What a refusal says when the process holds as many imported modules as it may ({@link ModuleImport.versioned}'s budget). */
const importBudgetText = (limit: ModuleImportBudgetError["limit"]): string =>
	limit === "versions"
		? `this process has imported ${PROFILE_IMPORT_LIMIT} versions of the code module already, so this one is not imported: restart the process to load further edits`
		: `this process has imported the code of ${PROFILE_IMPORT_MODULE_LIMIT} profiles already, so this one is not imported: restart the process to load it`;

/** Why an import did not answer, in words; what the module threw is the author's own text, which the caller cleans. */
const importFailureText = (error: ModuleImportError): string => {
	if (error.reason === "timedOut") {
		return `the code module did not finish importing within ${Duration.toSeconds(PROFILE_IMPORT_TIMEOUT)} seconds`;
	}
	return error.underlying === undefined
		? "the code module could not be imported"
		: `importing the code module threw: ${textOf(Redacted.value(error.underlying))}`;
};

/**
 * What a code module exports. The version is the digest of the module's own text, so an edited module is a new
 * import and an edit of the manifest alone is not; the kit counts the versions, and one past the budget is not imported.
 */
const importModule = (
	real: string,
	moduleDigest: string,
): Effect.Effect<
	| { readonly module: object }
	/** `ran` says how much of the module may have run: all of it, some of it, or none because no import was started. */
	| { readonly problem: string; readonly ran: "all" | "some" | "none" },
	never,
	FileSystem.FileSystem | Path.Path
> =>
	ModuleImport.versioned(real, {
		digest: moduleDigest,
		maxVersions: PROFILE_IMPORT_LIMIT,
		maxModules: PROFILE_IMPORT_MODULE_LIMIT,
		timeout: PROFILE_IMPORT_TIMEOUT,
	}).pipe(
		Effect.map((module) => ({ module: module as object })),
		Effect.catch((error) =>
			Effect.succeed(
				error._tag === "ModuleImportBudgetError"
					? { problem: importBudgetText(error.limit), ran: "none" as const }
					: {
							problem: importFailureText(error),
							ran: error.reason === "loadFailed" || error.reason === "timedOut" ? ("some" as const) : ("none" as const),
						},
			),
		),
	);

/** The `register` a profile's code module exports, or what is wrong with it. */
const registerOf = (module: object): { readonly register: ProfileRegister } | { readonly problem: string } => {
	try {
		// A module namespace's binding can throw when read (a binding read before it is set).
		const exported = (module as { readonly default?: unknown }).default;
		return typeof exported === "function"
			? { register: exported as ProfileRegister }
			: { problem: "the code module has no default export that is a function" };
	} catch (cause) {
		return { problem: `importing the code module threw: ${textOf(cause)}` };
	}
};

/**
 * What this process knows of each version of a code module it imported, by real path and digest: `same` when the file still
 * held the text that was read once the import finished, `changed` when it did not. Kept for the life of the process, as the
 * imports themselves are (Node answers a version it imported before from memory, whatever the file says now), so putting the
 * read text back does not make the module that was imported under its digest usable. The import budget bounds it.
 */
const imported = new Map<string, "same" | "changed">();

/** Whether the code module still holds the text that was read. A file that cannot be read again, by the same confined read, does not. */
const stillHolds = (dir: string, entry: { readonly real: string; readonly text: string }) =>
	readText(dir, entry.real, MAX_MODULE_BYTES, "the code module").pipe(
		Effect.map((text) => text === entry.text),
		Effect.orElseSucceed(() => false),
	);

/**
 * Imports the code module and then reads the file again: the import reads it by itself, so a file that was swapped after the
 * read that was judged runs text nobody judged. That cannot be undone, only told, and nothing more of the module is used. What
 * the file held in between is not known: a swap that is taken back before the second read is not seen.
 *
 * @internal
 */
export const importChecked = (
	dir: string,
	entry: { readonly real: string; readonly text: string },
	moduleDigest: string,
) =>
	Effect.gen(function* () {
		const version = `${entry.real}\0${moduleDigest}`;
		if (imported.get(version) === "changed") return { changed: "all" } as const;
		const answer = yield* importModule(entry.real, moduleDigest);
		// No import was started, or this version was imported before and is answered from memory.
		if (("ran" in answer && answer.ran === "none") || imported.get(version) === "same") return answer;
		if (!(yield* stillHolds(dir, entry))) {
			imported.set(version, "changed");
			return { changed: "ran" in answer ? answer.ran : "all" } as const;
		}
		// Another caller of the same import may have seen the change. A failed import can be started again, so it is not settled.
		if (imported.get(version) === "changed") return { changed: "all" } as const;
		if (!("ran" in answer && answer.ran === "some")) imported.set(version, "same");
		return answer;
	});

/**
 * Loads the profile `texts` hold: judges the manifest first (a manifest that is refused never has its module imported),
 * imports the code module when the scope lets it run, and gives the loader both. A module that changed while it was loading is
 * given to nobody: the profile is loaded without its code. Total: every refusal is the outcome, and a
 * defect anywhere in the load (a module's own objects can throw when read) is one too, never a failure.
 *
 * @internal
 */
export const loadTexts = (
	scope: ProfileScope,
	texts: ProfileTexts,
	moduleDigest: string,
): Effect.Effect<TextsOutcome, never, FileSystem.FileSystem | Path.Path> => {
	let changed: ProfileHeld | undefined;
	const refuse = (code: ProfileRefusal["code"], detail: string): TextsOutcome => ({
		_tag: "Refused",
		refusal: {
			code,
			message: `[bundle.profile] ${texts.origin} "${texts.display}": ${changed === undefined ? "" : `${changed.because}; `}${cleaned(scope, texts.known, detail)}`,
		},
	});
	const rejected = (failure: ProfileRejected): TextsOutcome =>
		refuse(
			failure.reason === "contract-unsupported" ? "profile-contract-unsupported" : "profile-unloadable",
			failure.reason === "contract-unsupported"
				? failure.problems.join("; ")
				: `${failure.reason}: ${failure.problems.join("; ")}`,
		);
	return Effect.gen(function* () {
		const { manifest } = texts;
		// The manifest is judged before anything it names is run: a refused manifest means its module never ran.
		const judged = yield* Effect.result(judgeManifest(manifest));
		if (Result.isFailure(judged)) return rejected(judged.failure);
		let register: ProfileRegister | undefined;
		if (texts.entry !== undefined && scope.code === "run") {
			const path = yield* Path.Path;
			const answer = yield* importChecked(path.dirname(texts.manifestReal), texts.entry, moduleDigest);
			if ("changed" in answer) changed = changedHold(`profile "${profileNameOf(texts)}"`, answer.changed === "all");
			else {
				const found = "problem" in answer ? answer : registerOf(answer.module);
				if ("problem" in found) return refuse("profile-unloadable", found.problem);
				register = found.register;
			}
		}
		const withheld =
			changed !== undefined ? "untrusted" : texts.entry !== undefined && scope.code !== "run" ? scope.code : undefined;
		const loaded = yield* Effect.result(
			loadProfile({
				origin: texts.origin,
				manifest,
				register,
				path: texts.display,
				codeWithheld: withheld,
				freeze: true,
			}),
		);
		return Result.isSuccess(loaded)
			? ({ _tag: "Loaded", profile: loaded.success, ...(changed === undefined ? {} : { changed }) } as const)
			: rejected(loaded.failure);
	}).pipe(
		Effect.catchDefect((defect) =>
			Effect.succeed(refuse("profile-unloadable", `the profile could not be loaded: ${textOf(defect)}`)),
		),
	);
};

/**
 * Reads the texts of the profile `spec` names and its revision: the digest of the manifest text and the entry module's
 * text. A `Refused` outcome is final; `texts` is what `loadTexts` loads under the revision.
 *
 * @internal
 */
export const readProfile = (
	spec: ProfileSpec,
	scope: ProfileScope,
): Effect.Effect<
	| {
			readonly _tag: "Read";
			readonly texts: ProfileTexts;
			/** The digest of the manifest text and the module text: what a load is cached under. */
			readonly revision: string;
			/** The digest of the module text alone: what the module is imported under. */
			readonly moduleDigest: string;
	  }
	| { readonly _tag: "Refused"; readonly refusal: ProfileRefusal; readonly sources?: ProfileSources | undefined },
	never,
	FileSystem.FileSystem | Path.Path | Digest.Digest
> =>
	Effect.gen(function* () {
		const texts = yield* readTexts(spec, scope);
		const revision = yield* revisionOf(texts.manifestText, texts.entry?.text ?? "");
		const moduleDigest = yield* digestOf(texts.entry?.text ?? "");
		return { _tag: "Read", texts, revision, moduleDigest } as const;
	}).pipe(
		Effect.catchTag("ProfileStop", (stop) =>
			Effect.gen(function* () {
				const refusal = {
					code: "profile-unloadable",
					message: `[bundle.profile] ${spec.path === undefined ? "package" : "path"} "${displayOf(spec, scope)}": ${cleaned(scope, [], stop.message)}`,
				} as const;
				const { content } = stop;
				if (content === undefined) return { _tag: "Refused", refusal } as const;
				const digest = yield* revisionOf(content.text, "");
				return { _tag: "Refused", refusal, sources: { manifest: content.manifest, digest } } as const;
			}),
		),
	);

/**
 * Which of the files of a profile is not owned by `owner`, as the words a finding gives; `undefined` when every one is.
 * `files` are real paths. Without an owner nothing can be shown to be the user's, so the answer is a refusal too. A file owned
 * by the user a `--foreign-owner` grant recorded is the user's, and the front end's override accepts any owner. `foreign` says the
 * refusal is a file another user owns, which a `--foreign-owner` grant could lift.
 *
 * @internal
 */
export const foreignOwned = (
	owner: number | undefined,
	files: ReadonlyArray<readonly [what: string, file: string | undefined]>, // `what` is a noun phrase: "the profile's manifest"
	grant: Pick<GrantLookup, "state" | "owner">,
): Effect.Effect<{ readonly because: string; readonly foreign: boolean } | undefined, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		// The front end's override replaces the ownership check for the roots it names.
		if (grant.state === "environment") return undefined;
		if (owner === undefined) {
			return {
				because: "okfit could not establish which user owns the files profile code comes from",
				foreign: false,
			};
		}
		for (const [what, file] of files) {
			if (file === undefined) continue;
			const uid = yield* ownerOf(file);
			if (countsAsUsers(uid, owner, grant)) continue;
			return { because: `${what} is owned by another user`, foreign: uid !== undefined };
		}
		return undefined;
	});

/**
 * The profile's own name as its manifest gives it, cleaned; the label the config wrote when the manifest has none.
 *
 * @internal
 */
export const profileNameOf = (texts: ProfileTexts): string => {
	const header = Schema.decodeUnknownResult(Profile.Header)(texts.manifest);
	return untrustedLine(Result.isSuccess(header) ? header.success.profile.name : texts.display);
};

/** The sha256 of `text`, in hex. */
export const digestOf = (text: string) =>
	Digest.Digest.use((digest) => digest.digestHex(Digest.sha256, new TextEncoder().encode(text)));

/** The revision of a profile read from `manifestText` and `moduleText`: their digest, the one a load is cached under. */
const revisionOf = (manifestText: string, moduleText: string) => digestOf(`${manifestText}\0${moduleText}`);

/**
 * The files `texts` were read from, and the revision they make.
 *
 * @internal
 */
export const sourcesOf = (texts: ProfileTexts, digest: string): ProfileSources => ({
	manifest: texts.manifestReal,
	...(texts.entry === undefined ? {} : { module: texts.entry.real }),
	digest,
});
