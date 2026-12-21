import { pathToFileURL } from "node:url";
import { Toml } from "@effected/toml";
import { Walker, confineReal } from "@effected/walker";
import type { ProfileRegister } from "@okfit/core";
import { Profile, readConfinedPrefix } from "@okfit/core";
import { Duration, Effect, FileSystem, Option, Path, Result, Schema } from "effect";
import { Digest } from "effect/crypto";
import { ownerOf } from "../config/owner.js";
import { scrubText } from "../failureText.js";
import type { HeldReason } from "../grants/held.js";
import type { GrantLookup } from "../grants/reference.js";
import { untrustedLine } from "../render/plainLine.js";
import type { LoadedProfile, ProfileRejected } from "./load.js";
import { judgeManifest, loadProfile } from "./load.js";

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
 * How many distinct versions of one profile's code module (by the digest of its text) a process imports, per manifest. Node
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
 * How many distinct manifests (by real path) a process counts imports for. The count behind {@link PROFILE_IMPORT_LIMIT} is
 * kept per manifest for the life of the process, so the number of manifests it holds is bounded too: a profile never
 * imported before is refused past this number, as the version bound refuses, and a manifest already counted still loads.
 *
 * @internal
 */
export const PROFILE_IMPORT_MANIFEST_LIMIT = 256;

/**
 * The file a profile directory holds.
 *
 * @public
 */
export const MANIFEST_FILE = "okfit-profile.toml";

/**
 * What the config names: one of `path` and `package`, as the config table decoded.
 *
 * @public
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
 * @public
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
 * @public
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
			 * current user or the user's grant does not cover it as it is now: the words that say so. The profile's code state is
			 * then `untrusted`.
			 */
			readonly heldBecause?: string | undefined;
			/** Which it was: `owner`, or what the grant decided (`grant-stale`, and `ungranted` or `grants-unreadable` for a scope built without a covering grant); set with `heldBecause`. */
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
	| { readonly _tag: "Loaded"; readonly profile: LoadedProfile }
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

/** `package.json` as far as the loader reads it: the manifest it names under `okfit.profile`. */
const PackageField = Schema.fromJsonString(
	Schema.Struct({
		okfit: Schema.optionalKey(Schema.Struct({ profile: Schema.optionalKey(Schema.String) })),
	}),
);

/** A path, a message or a thrown value from a profile's own code, as one cleaned line with no absolute path in it. */
const cleaned = (scope: ProfileScope, known: ReadonlyArray<string>, text: string): string => {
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

const textOf = (found: unknown): string => {
	try {
		return found instanceof Error ? found.message : String(found);
	} catch {
		return "a value with no text form";
	}
};

/** The real path of `candidate` when it stays inside `base`'s real path, else the reason it is refused, worded for a person. */
const confined = (base: string, candidate: string, what: string) =>
	confineReal(base, candidate, { allowBase: true }).pipe(
		Effect.mapError(
			(error) =>
				new Stop({
					message:
						error.reason === "outside"
							? `${what} resolves outside the repository`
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
			error instanceof Stop ? error : new Stop({ message: `${what} could not be read (${errorReason(error)})` }),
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
		for (const dir of dirs) {
			const candidate = path.join(dir, "node_modules", name);
			if (!(yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false)))) continue;
			const pkg = yield* confined(scope.confineRoot, candidate, "the package");
			const text = yield* readText(pkg, path.join(pkg, "package.json"), MAX_MODULE_BYTES, "its package.json");
			const decoded = Schema.decodeUnknownResult(PackageField)(text);
			const manifestName = Result.isSuccess(decoded) ? decoded.success.okfit?.profile : undefined;
			if (manifestName === undefined || manifestName === "" || path.isAbsolute(manifestName)) {
				return yield* new Stop({ message: 'its package.json names no manifest under "okfit": { "profile": ... }' });
			}
			const manifest = yield* confined(pkg, path.resolve(pkg, manifestName), "the manifest the package names");
			return { manifest: yield* named(manifest, "the manifest the package names"), base: pkg };
		}
		return yield* new Stop({ message: "the package is not installed among the project's dependencies" });
	});

/** The entry module the manifest names, resolved inside the manifest's own directory. */
const locateEntry = (named: string, manifest: string) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const dir = path.dirname(manifest);
		if (named === "" || path.isAbsolute(named)) {
			return yield* new Stop({ message: "[profile] checks must be a path relative to the manifest", soft: true });
		}
		const real = yield* confined(dir, path.resolve(dir, named), "the code module");
		if (!ENTRY_EXTENSIONS.includes(path.extname(real))) {
			return yield* new Stop({ message: "the code module must be an ES module: .js, .mjs, .ts or .mts", soft: true });
		}
		if (path.extname(real).endsWith("ts") && real.split(path.sep).includes("node_modules")) {
			return yield* new Stop({
				message: "a TypeScript code module cannot be loaded from node_modules; ship JavaScript",
				soft: true,
			});
		}
		const text = yield* readText(dir, real, MAX_MODULE_BYTES, "the code module");
		return { real, text };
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
				.map((d) => `${d.code} at line ${d.line + 1}, column ${d.character + 1}`)
				.join("; ");
			return new Stop({ message: `the manifest is not valid TOML (${where})`, soft: true });
		}),
	);

/**
 * The digests of the module versions this process imported, per manifest real path: what {@link PROFILE_IMPORT_LIMIT} counts,
 * at most {@link PROFILE_IMPORT_MANIFEST_LIMIT} manifests of it.
 */
const importedVersions = new Map<string, Set<string>>();

/**
 * Takes one import of the module version `moduleDigest` of the profile at `manifest`: `undefined` when it is already
 * imported or there is room for it, else why not (and nothing taken): the manifest has {@link PROFILE_IMPORT_LIMIT} other
 * versions, or the process counts {@link PROFILE_IMPORT_MANIFEST_LIMIT} other manifests.
 */
const takeImport = (manifest: string, moduleDigest: string): "versions" | "manifests" | undefined => {
	const counted = importedVersions.get(manifest);
	if (counted?.has(moduleDigest) === true) return undefined;
	if (counted === undefined && importedVersions.size >= PROFILE_IMPORT_MANIFEST_LIMIT) return "manifests";
	if (counted !== undefined && counted.size >= PROFILE_IMPORT_LIMIT) return "versions";
	importedVersions.set(manifest, (counted ?? new Set<string>()).add(moduleDigest));
	return undefined;
};

/**
 * A profile code module's `register`, imported by a URL that carries the digest of the module's own text, so an edited
 * module is a new import and an edit of the manifest alone is not.
 */
const importRegister = (real: string, moduleDigest: string) =>
	Effect.tryPromise({
		// The default export is read inside the guard: a module namespace's binding can throw (a binding read before it is set).
		try: async () =>
			((await import(`${pathToFileURL(real).href}?okfit=${moduleDigest}`)) as { readonly default?: unknown }).default,
		catch: textOf,
	}).pipe(
		Effect.timeoutOption(PROFILE_IMPORT_TIMEOUT),
		Effect.result,
		Effect.map((result): { readonly register: ProfileRegister } | { readonly problem: string } => {
			if (Result.isFailure(result)) return { problem: `importing the code module threw: ${result.failure}` };
			if (Option.isNone(result.success)) {
				return {
					problem: `the code module did not finish importing within ${Duration.toSeconds(PROFILE_IMPORT_TIMEOUT)} seconds`,
				};
			}
			const exported = result.success.value;
			return typeof exported === "function"
				? { register: exported as ProfileRegister }
				: { problem: "the code module has no default export that is a function" };
		}),
	);

/**
 * Loads the profile `texts` hold: judges the manifest first (a manifest that is refused never has its module imported),
 * imports the code module when the scope lets it run, and gives the loader both. Total: every refusal is the outcome, and a
 * defect anywhere in the load (a module's own objects can throw when read) is one too, never a failure.
 *
 * @internal
 */
export const loadTexts = (
	scope: ProfileScope,
	texts: ProfileTexts,
	moduleDigest: string,
): Effect.Effect<TextsOutcome> => {
	const refuse = (code: ProfileRefusal["code"], detail: string): TextsOutcome => ({
		_tag: "Refused",
		refusal: {
			code,
			message: `[bundle.profile] ${texts.origin} "${texts.display}": ${cleaned(scope, texts.known, detail)}`,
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
			const full = takeImport(texts.manifestReal, moduleDigest);
			if (full !== undefined) {
				return refuse(
					"profile-unloadable",
					full === "versions"
						? `this process has imported ${PROFILE_IMPORT_LIMIT} versions of the code module already, so this one is not imported: restart the process to load further edits`
						: `this process has imported the code of ${PROFILE_IMPORT_MANIFEST_LIMIT} profiles already, so this one is not imported: restart the process to load it`,
				);
			}
			const imported = yield* importRegister(texts.entry.real, moduleDigest);
			if ("problem" in imported) return refuse("profile-unloadable", imported.problem);
			register = imported.register;
		}
		const withheld = texts.entry !== undefined && scope.code !== "run" ? scope.code : undefined;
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
		return Result.isSuccess(loaded) ? ({ _tag: "Loaded", profile: loaded.success } as const) : rejected(loaded.failure);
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
			if (uid === owner || (uid !== undefined && grant.owner !== null && uid === grant.owner)) continue;
			return { because: `${what} is owned by another user`, foreign: uid !== undefined };
		}
		return undefined;
	});

/** The profile's own name as its manifest gives it, cleaned; the label the config wrote when the manifest has none. */
export const profileNameOf = (texts: ProfileTexts): string => {
	const header = Schema.decodeUnknownResult(Profile.Header)(texts.manifest);
	return untrustedLine(Result.isSuccess(header) ? header.success.profile.name : texts.display);
};

/** The sha256 of `text`, in hex. */
const digestOf = (text: string) =>
	Digest.Digest.use((digest) => digest.digestHex(Digest.sha256, new TextEncoder().encode(text)));

/** The revision of a profile read from `manifestText` and `moduleText`: their digest, the one a load is cached under. */
const revisionOf = (manifestText: string, moduleText: string) => digestOf(`${manifestText}\0${moduleText}`);

/** The files `texts` were read from, and the revision they make. */
export const sourcesOf = (texts: ProfileTexts, digest: string): ProfileSources => ({
	manifest: texts.manifestReal,
	...(texts.entry === undefined ? {} : { module: texts.entry.real }),
	digest,
});
