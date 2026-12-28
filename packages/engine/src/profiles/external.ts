import { PackageJsonFile } from "@effected/package-json";
import { Toml } from "@effected/toml";
import type { ProfileRegister } from "@okfit/core";
import { Profile } from "@okfit/core";
import { Effect, FileSystem, Option, Path, Result, Schema } from "effect";
import type { Digest } from "effect/crypto";
import { countsAsUsers, ownerOf } from "../config/owner.js";
import type { HeldReason, ProfileHeld } from "../grants/held.js";
import { changedHold } from "../grants/held.js";
import type { GrantLookup } from "../grants/reference.js";
import {
	LoadStop,
	MAX_MODULE_BYTES,
	MODULE_IMPORT_LIMIT,
	MODULE_IMPORT_TIMEOUT,
	cleaned,
	confined,
	digestOf,
	importChecked,
	locateModule,
	readText,
	textOf,
} from "../plugins/moduleFile.js";
import { findPackage } from "../plugins/packages.js";
import { untrustedLine } from "../render/plainLine.js";
import type { LoadedProfile, ProfileRejected } from "./load.js";
import { judgeManifest, loadProfile } from "./load.js";

export { MAX_MODULE_BYTES } from "../plugins/moduleFile.js";

/**
 * How long a profile's code module may take to finish importing before the profile is refused, as any module okfit imports.
 *
 * @public
 */
export const PROFILE_IMPORT_TIMEOUT = MODULE_IMPORT_TIMEOUT;

/**
 * How many distinct versions of one code module a process imports, as of any module okfit imports. Past it the last good
 * profile stays in force, or the profile is refused with a reason that asks for a restart.
 *
 * @public
 */
export const PROFILE_IMPORT_LIMIT = MODULE_IMPORT_LIMIT;

/**
 * The most bytes of a profile's manifest the loader reads: a manifest is data a repository or a dependency wrote, so its
 * size is bounded before it is parsed. `okfit-profile.toml` of the largest built-in profile is under a tenth of it.
 *
 * @public
 */
export const MAX_MANIFEST_BYTES = 256 * 1024;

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
	/** What the files are: a module of the project's own markdown rules or of a plugin (`manifest` is then the module), else a profile. */
	readonly role?: "markdown-rules" | "plugin" | undefined;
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

/** An npm package name, scoped or not: lowercase words, so nothing that reads as a URL, a path or a specifier. */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u;

/** Refuses a manifest file that is not named `okfit-profile.toml`, before it is read: a profile never reads some other file. */
const named = (manifest: string, what: string) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		if (path.basename(manifest) !== MANIFEST_FILE) {
			return yield* new LoadStop({ message: `${what} must be ${MANIFEST_FILE}, or a directory that holds it` });
		}
		return manifest;
	});

/** The manifest's file for a `path` spec: the directory's `okfit-profile.toml`, or that file named directly. */
const locatePath = (spec: string, scope: ProfileScope) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		if (spec === "" || path.isAbsolute(spec)) {
			return yield* new LoadStop({ message: "the path must be a path relative to the project root" });
		}
		const real = yield* confined(scope.confineRoot, path.resolve(scope.projectRoot, spec), "the path");
		const info = yield* fs.stat(real).pipe(Effect.option);
		if (Option.isNone(info)) return yield* new LoadStop({ message: "no such path" });
		const manifest =
			info.value.type === "Directory"
				? yield* confined(scope.confineRoot, path.join(real, MANIFEST_FILE), `${MANIFEST_FILE} of the path`)
				: real;
		return { manifest: yield* named(manifest, "the path"), base: scope.confineRoot };
	});

/** The manifest's file for a `package` spec: found among the project's dependencies, then named by its `package.json`. */
const locatePackage = (name: string, scope: ProfileScope) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		if (!PACKAGE_NAME.test(name)) {
			return yield* new LoadStop({ message: "the package name is not an npm package name" });
		}
		const pkg = yield* findPackage(name, scope);
		if (pkg === undefined) {
			return yield* new LoadStop({ message: "the package is not installed among the project's dependencies" });
		}
		const field = yield* PackageJsonFile.readField(
			path.join(pkg, "package.json"),
			["okfit", "profile"],
			Schema.String,
			{ maxBytes: MAX_MODULE_BYTES, confineTo: pkg, links: "resolve" },
		).pipe(
			Effect.catchTags({
				PackageJsonParseError: () => new LoadStop({ message: "its package.json is not valid JSON in UTF-8" }),
				// A field that is not a string names no manifest.
				PackageDecodeError: () => Effect.succeedNone,
				PackageJsonNotFoundError: () => new LoadStop({ message: "its package.json could not be read (missing)" }),
				PackageJsonReadError: (error) =>
					new LoadStop({
						message:
							error.maxBytes !== undefined
								? `its package.json is larger than ${MAX_MODULE_BYTES} bytes`
								: "its package.json could not be read",
					}),
			}),
		);
		const manifestName = Option.getOrUndefined(field);
		if (manifestName === undefined || manifestName === "" || path.isAbsolute(manifestName)) {
			return yield* new LoadStop({ message: 'its package.json names no manifest under "okfit": { "profile": ... }' });
		}
		const manifest = yield* confined(pkg, path.resolve(pkg, manifestName), "the manifest the package names");
		return { manifest: yield* named(manifest, "the manifest the package names"), base: pkg };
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
			Effect.mapError((stop: LoadStop) =>
				stop.soft === true
					? new LoadStop({ message: stop.message, content: { manifest: located.manifest, text } })
					: stop,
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
			return new LoadStop({ message: `the manifest is not valid TOML (${where})`, soft: true });
		}),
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
		Effect.catchTag("LoadStop", (stop) =>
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
