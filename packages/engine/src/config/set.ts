import { Git } from "@effected/git";
import { GlobPattern } from "@effected/glob";
import { ErrorText, UntrustedText } from "@effected/kit";
import { descend } from "@effected/walker";
import type { Access, ContributeConfig } from "@okfit/core";
import { Diagnostic, OkfitConfig, Reference, RepoIdentity, unknownConfigKeys } from "@okfit/core";
import { Effect, FileSystem, Option, Path, PlatformError, Runtime, Schema, Struct } from "effect";
import type { Digest } from "effect/crypto";
import type { ProfileGrantView, ProfileHeld } from "../grants/held.js";
import { heldFor, heldOf, scopeCodeOf, standingOf, withForeignOwnerHint } from "../grants/held.js";
import type { ComposeProblem, Composition } from "../plugins/compose.js";
import { knownPluginsOf } from "../plugins/compose.js";
import type { PluginRun, ProjectPlugins } from "../plugins/gate.js";
import { pluginRun, pluginScopeFor, refusingKey } from "../plugins/gate.js";
import type { PluginResolver } from "../plugins/resolver.js";
import type { ProfileRefusal, ProfileScope, ProfileSourceNote } from "../profiles/external.js";
import { foreignOwned } from "../profiles/external.js";
import type { LoadedProfile } from "../profiles/load.js";
import { lintProfileOf } from "../profiles/load.js";
import { ProfileResolver } from "../profiles/resolver.js";
import type { RuleModule } from "../profiles/ruleModule.js";
import { mayRunCustomRules, rulesInForce } from "../profiles/ruleModule.js";
import { untrustedLine } from "../render/plainLine.js";
import type { SecretsPolicy } from "../secrets/policy.js";
import { diskSpelling, realOrAbsent, withinRoot } from "../validate/repository.js";
import type { Boundary, BoundaryAnchor, KnownCheckout } from "./boundary.js";
import { escapeText, resolveBoundary } from "./boundary.js";
import type { BundleCeiling, CeilingHeld, CeilingScope, CeilingWalk } from "./ceiling.js";
import { ceilingIn, ceilingWalk } from "./ceiling.js";
import { diskIdentity } from "./identity.js";
import type { ConfigSourceInfo } from "./local.js";
import type { RepositoryBundle, RepositoryConfig, RepositoryConfigAnswer } from "./projectBundle.js";
import { PROJECT_CONFIG_LIST, repositoryBundle, repositoryConfig } from "./projectBundle.js";
import type { ProfileProse } from "./prose.js";
import type { ConfigRead, ConfigReader } from "./readConfigFile.js";
import { GOVERNING_FILE, isNotFound, readConfigFile, readRegular } from "./readConfigFile.js";
import type { ResolvedProjectConfig } from "./resolve.js";
import { mergeWithProfile, pluginScopeAt } from "./resolve.js";
import { nestedRepositoryOf } from "./workingRepository.js";

export type { BundleCeiling, CeilingHeld, CeilingScope } from "./ceiling.js";
/** @internal */
export type { ConfigRead, ConfigReader } from "./readConfigFile.js";
/** @internal */
export { isNotFound, readConfigFile } from "./readConfigFile.js";

/**
 * Whether a bundle's root is there and readable: `invalid` is a governing config that fails to parse, or a bundle whose
 * path or `okfit.toml` goes through a link stored in a declared checkout that leaves that checkout (nothing of it is
 * read).
 *
 * @public
 */
export type BundleState = "present" | "not-mounted" | "invalid";

/**
 * Why a bundle is `not-mounted`: no directory is there (`absent`), the directory holds nothing (`empty`), it holds files
 * and no config okfit can use (`no-config`), or the knowledge repository it is asked of does not discover it
 * (`not-discovered`).
 *
 * @public
 */
export type BundleAbsence = "absent" | "empty" | "no-config" | "not-discovered";

/**
 * A name a bundle declares for a repository (and optionally a directory in it) that its concepts refer into.
 *
 * @public
 */
export interface ReferenceRoot {
	readonly name: string;
	/** The repository, normalised. */
	readonly repo: string;
	/** `""`, or a directory in the repository. */
	readonly path: string;
	/** The absolute directory when the repository is present here (a present checkout, or the consumer's own repository). */
	readonly local: Option.Option<string>;
	/**
	 * The repository is present here (a present checkout, or the consumer's own repository) but `path` names no
	 * directory in it (a typo, or a file): a reference through this root is `reference-missing`, not "not present here".
	 * `false` when the repository is absent, and when `path` leaves the repository through a link (not mounted).
	 */
	readonly missing: boolean;
	/**
	 * The repository is present here but `path` leaves it: through a link stored in a declared checkout that leads out of
	 * the checkout, or through a link out of the repository. Such a root is not mounted; absent when it does not leave.
	 */
	readonly escapes?: true;
	/**
	 * The repository is present here but a path inside a declared checkout on the way to the root cannot be read, so
	 * containment cannot be proved and the root is treated as not mounted; absent otherwise.
	 */
	readonly unreadable?: true;
	/**
	 * The root is in the consumer's own repository (the project root's) and the placed directory lies in no declared
	 * checkout (a registered submodule or a path-kind one): a file under it is the consumer's, so the lints that judge the
	 * consumer's files (`untracked`) judge it; absent for a checkout's root and for a root that lands inside a checkout.
	 */
	readonly own?: true;
}

/**
 * One bundle of a {@link BundleSet}: its own governing config, profile, project root, access and state.
 *
 * @public
 */
export interface BundleEntry {
	readonly name: string;
	/** Absolute bundle root. */
	readonly root: string;
	/** The root's real path as the boundary rule placed it; absent when the root does not exist or was refused. */
	readonly realRoot?: string;
	/**
	 * The root with each name below the project root spelled as its directory lists it; present only when that is another
	 * spelling than `root`'s, on a disk that finds a name in any case or Unicode form. What git and an editor name its files by.
	 */
	readonly spelledRoot?: string;
	/** The consumer's root for the `[bundle]` bundle; the repository's directory for a {@link BundleEntry.repositoryBundle}; the bundle's config directory otherwise. */
	readonly projectRoot: string;
	/** `DEFAULTS < profile < the bundle's governing file`. */
	readonly config: OkfitConfig;
	readonly profile: Option.Option<LoadedProfile>;
	readonly profileName: string;
	/**
	 * The strings of `config` the profile wrote and the bundle's own files did not override: another author's text, so a
	 * front end shows it as it shows another repository's, even for the project's own bundle.
	 */
	readonly profileProse: ProfileProse;
	/** The files the bundle's profile (by `path` or `package`) was read from, and the module of each of its plugins, and why its current text is not in force when it is not: what the engine records as `profile` and `plugin` config sources. */
	readonly profileSources: ReadonlyArray<ProfileSourceNote>;
	/**
	 * What the profile and the plugins the bundle's config declares give together, with every declared plugin and what became of
	 * it. Absent on an entry no resolution made: then the profile is all there is.
	 */
	readonly composition?: Composition;
	/**
	 * Why the bundle's profile code did not run, with the command or edit that lifts the hold (`undefined` when it ran, or the
	 * profile is built in or has no code module).
	 */
	readonly held: ProfileHeld | undefined;
	/** The state of the grant that covers the bundle's profile code; `null` for a built-in profile and one with no code module. */
	readonly grant: ProfileGrantView | null;
	readonly configPath: string | undefined;
	readonly access: Access;
	/**
	 * The declared checkouts whose `access = "read"` made the bundle read-only, outermost first; absent when none did
	 * (the bundle is read-write, or something else narrowed it).
	 */
	readonly readOnlyBy?: ReadonlyArray<string>;
	/** The project's `[bundles.<name>]` table says `access = "read"`; absent otherwise. */
	readonly readOnlyTable?: true;
	/**
	 * The bundle's own config made it read-only, which nothing in the project that mounts it can raise; absent otherwise, and
	 * for a bundle that is the project's own to write ({@link resolveBundleSet}).
	 */
	readonly ceiling?: BundleCeiling;
	/**
	 * The real path of the directory whose `okfit.toml` gives {@link BundleEntry.ceiling}, when that is not the bundle's root:
	 * the bundle around the directory the project declares. Absent otherwise.
	 */
	readonly ceilingRoot?: string;
	/**
	 * What the project mounts: what a writer asks before each write whether a file lies in a bundle whose own config makes it
	 * read-only, one that lies inside this bundle included.
	 */
	readonly ceilingScope?: CeilingScope;
	/**
	 * Which files the bundle may record a digest of ({@link CitedScope}). Absent on an entry no resolution made: then only the
	 * bundle's own files are known to be a bundle's.
	 *
	 * @internal
	 */
	readonly citedScope?: CitedScope;
	/**
	 * The project's config, or its local overlay, marks the bundle or a checkout that contains it `private = true`; absent
	 * otherwise. `nameable` is whether a report may say the bundle's name: only when the project's committed config writes it.
	 */
	readonly private?: { readonly nameable: boolean };
	readonly state: BundleState;
	/** Why the bundle is `not-mounted`; absent in every other state. */
	readonly absence?: BundleAbsence;
	/**
	 * The bundle is the one a mounted code repository has at home, found through that repository's project config: it is
	 * read-only whatever the project's `access` says and whichever table names it. Its findings are that repository's to
	 * fix, so a run over the whole set does not count them, unless it is the project's own `[bundle]`, which the project's
	 * config judges. Absent for every other bundle, one whose repository has its config at the bundle's own root included.
	 */
	readonly repositoryBundle?: true;
	readonly declaredIn: "project" | "local";
	/** The checkout the bundle sits in. */
	readonly checkout: Option.Option<string>;
	/**
	 * Every declared checkout that holds the bundle is one okfit does not manage (`kind = "path"`, or no kind): the user
	 * keeps that repository, so its git is read as the project's own is. Absent otherwise.
	 */
	readonly unmanagedCheckout?: true;
	/** What the project that mounts the bundle says of the secrets in it; absent for the project's own `[bundle]` bundle. */
	readonly secretsPolicy?: SecretsPolicy;
	/** The modules of the project's own markdown rules, on its own `[bundle]` bundle alone: a mounted bundle is not judged by them. Absent for none. */
	readonly ruleModules?: ReadonlyArray<RuleModule>;
	readonly purpose: Option.Option<string>;
	readonly references: ReadonlyMap<string, ReferenceRoot>;
	/** `config-misplaced-key` at the severity of the bundle's own config, `bundle-config-invalid` at that of the consumer's. */
	readonly issues: ReadonlyArray<Diagnostic>;
}

/**
 * What decides whether a digest of a file outside the bundle may be taken: the directories of the set, as declared and as
 * they really are.
 *
 * @internal
 */
export interface CitedScope {
	/** Every bundle's directory. A file in one is a concept or a bundle's own page, with a verification of its own. */
	readonly bundles: ReadonlyArray<string>;
	/** The checkouts marked private that this bundle must not tell of; none for a bundle that is private itself. */
	readonly withheld: ReadonlyArray<string>;
	/** The checkouts okfit manages (any but `kind = "path"`): git reads a file in one under the strict allow-list. */
	readonly managed: ReadonlyArray<string>;
}

/**
 * A repository checkout the config states is present here.
 *
 * @public
 */
export interface CheckoutEntry {
	readonly name: string;
	/** The repository, normalised. */
	readonly repo: string;
	/** Absolute directory, lexical: `projectRoot` joined with the declared `path`. */
	readonly path: string;
	/**
	 * Where the boundary rule placed `path`: its real path when it exists, else the real path of the part that does with
	 * the rest appended. What a writer that must not re-follow a link uses. Absent for an `invalid` checkout (nothing past
	 * the link that refused it was touched).
	 */
	readonly real?: string;
	/** `path` as the disk spells it when that is another spelling: see {@link BundleEntry.spelledRoot}. */
	readonly spelledPath?: string;
	readonly kind: "submodule" | "clone" | "path";
	/**
	 * The keys the git-ignored local config file itself wrote on this checkout (`kind`, `path`, `repo`, `branch`, ...);
	 * absent when it wrote none. A checkout whose effective `kind` is `submodule` changes committed files, so a key
	 * here that moves or retargets it is refused before any git runs.
	 */
	readonly localKeys?: ReadonlyArray<string>;
	readonly access: Access;
	/** The project's config, or its local overlay, marks the checkout (or one that contains it) `private = true`; absent otherwise. */
	readonly private?: true;
	/**
	 * `invalid`: its path goes through a link stored in another declared checkout that leaves that checkout. It is there,
	 * and hostile: it contributes no bundles, and the set carries one `bundle-config-invalid` finding naming it.
	 */
	readonly state: "present" | "not-mounted" | "invalid";
	readonly declaredIn: "project" | "local";
	readonly purpose: Option.Option<string>;
	/** The checkout's root `okfit.toml` `[contribute]` table; `None` when it has no readable root config or no such table. */
	readonly contribute: Option.Option<ContributeConfig>;
	/** The `repo` value exactly as the consumer wrote it (`owner/name` or a full URL); `repo` is its normalised identity. */
	readonly repoRaw: string;
	/**
	 * Where to fetch the repository from when that is not the https URL derived from `repo` (`url`), exactly as written:
	 * it may carry credentials, so a report says only that one is set. On a submodule it is written verbatim into the
	 * committed `.gitmodules`, so it must not carry credentials.
	 */
	readonly url: Option.Option<string>;
	/** The remote branch to follow (`branch`); `None` means the remote's default branch. */
	readonly branch: Option.Option<string>;
	/**
	 * Whether okfit manages this checkout's git state: `kind` is `submodule` or `clone`, never `path`. This is the
	 * declaration, not the state, so a caller checks `state` before running anything.
	 */
	readonly managed: boolean;
	/** The consumer's `bundles = [...]` as written; `None` when the key is omitted. */
	readonly bundles: Option.Option<ReadonlyArray<string>>;
	/** How the checkout is organised (`layout`), told to an agent at session start. */
	readonly layout: Option.Option<string>;
	/** The first path an agent should read in this checkout (`start_here`). */
	readonly startHere: Option.Option<string>;
	/**
	 * Why the bundles of this checkout were not resolved when its content could not be read or understood (a root
	 * `okfit.toml` that does not parse, a discovery pattern that does not compile, a link that leaves the checkout): the
	 * same text as the set's `bundle-config-invalid` finding. Absent when nothing went wrong.
	 */
	readonly bundlesProblem?: string;
	/**
	 * Why a present checkout gives the set no bundle although nothing went wrong and none was turned down with
	 * `bundles = []`, as a clause about the repository. Absent when it gives one.
	 */
	readonly noBundles?: string;
	/** Every bundle the checkout holds is the one its repository has at home ({@link BundleEntry.repositoryBundle}), so nothing here writes or submits it. */
	readonly codeRepository?: true;
}

/**
 * What the checkouts okfit submits from have left over, by their in-flight records on this machine.
 *
 * @public
 */
export interface UnsettledCheckouts {
	/** The `checkout-unsettled` findings: a checkout move that did not finish, a pull request that needs a person, a record that cannot be read. */
	readonly findings: ReadonlyArray<Diagnostic>;
	/** The absolute paths of the records that were looked for, there or not: a change to one can change the findings. */
	readonly records: ReadonlyArray<string>;
}

/**
 * The bundles and checkouts one resolved config describes.
 *
 * @public
 */
export interface BundleSet {
	readonly projectRoot: string;
	/**
	 * The top-level `repo`, else the project root's `origin` remote, normalised. The remote is asked only when a bundle
	 * declares a reference to a repository no present checkout holds, so it is `None` for a set with no such reference.
	 */
	readonly repo: Option.Option<string>;
	readonly bundles: ReadonlyArray<BundleEntry>;
	/** The project's own `[bundle]` bundle, when the config describes one: the one definition every front end uses. */
	readonly own: Option.Option<BundleEntry>;
	readonly checkouts: ReadonlyArray<CheckoutEntry>;
	/** The consumer's effective config (`DEFAULTS < profile < file`): its `[lint]` governs every finding of the set itself. */
	readonly config: OkfitConfig;
	/** The modules of the project's own markdown rules, in the order of their ids: they judge its own bundle and the files outside every bundle. Absent for none. */
	readonly ruleModules?: ReadonlyArray<RuleModule>;
	readonly sources: ReadonlyArray<ConfigSourceInfo>;
	/**
	 * Findings that belong to no bundle: a checkout root config that does not parse, a discovered directory whose name is not
	 * a bundle name, an unknown key of a config that describes no bundle of its own.
	 */
	readonly issues: ReadonlyArray<Diagnostic>;
	/**
	 * What its checkouts have left over, as it was when an engine resolved the folder. Kept apart from `issues`, which
	 * commands that validate nothing also print and count. Absent for a set no engine resolved: a run reads it itself.
	 */
	readonly unsettled?: UnsettledCheckouts;
}

/**
 * The config describes a bundle set that cannot exist: two bundles with one name or one real path, one bundle inside
 * another, or an unusable discovery glob. `declarations` lists where each offender was declared.
 *
 * @public
 */
export class BundleSetConfigError extends Schema.TaggedError<BundleSetConfigError>()("BundleSetConfigError", {
	reason: Schema.String,
	declarations: Schema.Array(Schema.String),
	/**
	 * For a bundle name two holders share: who holds it, in declaration order. A `checkout` is the declared checkout's
	 * name; a holder with none is the project's own bundle (`[bundle]`, `[bundles.<n>]` or a discovered one). Absent for
	 * every other refusal.
	 */
	holders: Schema.optionalKey(
		Schema.Array(Schema.Struct({ checkout: Schema.optionalKey(Schema.String), path: Schema.String })),
	),
}) {
	/** A refused request: the config asks for something that cannot be, so the caller fixes the request (exit 64). */
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `${this.reason}: ${this.declarations.join("; ")}`;
	}
}

/**
 * `--bundle <name>` named a bundle the set does not hold.
 *
 * @public
 */
export class UnknownBundleError extends Schema.TaggedError<UnknownBundleError>()("UnknownBundleError", {
	name: Schema.String,
	declared: Schema.Array(Schema.String),
}) {
	/** A refused request: the caller named a bundle the set does not hold (exit 64). */
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `unknown bundle "${this.name}"; declared: ${this.declared.length === 0 ? "none" : this.declared.join(", ")}`;
	}
}

/** A bundle a checkout may hold, before the boundary rule places it. */
interface Candidate {
	readonly name: string;
	readonly root: string;
	/** Not found by the checkout's own discovery: not mounted, never touched. */
	readonly unfound?: true;
	readonly codeRepository?: RepositoryDraft;
}

/** What a draft of a repository's own bundle carries: how it is governed, and what to do when it does not fit the set. */
interface RepositoryDraft {
	/** The repository's directory, and the config that governs the bundle; absent when an `okfit.toml` at its own root does. */
	readonly governedBy?: { readonly projectRoot: string; readonly found: RepositoryConfig };
	/** The project's config did not ask for this bundle by name, so it gives way where it does not fit. */
	readonly automatic: boolean;
	/** The directory its config names, when that lies outside the repository. */
	readonly outside?: { readonly path: string; readonly file: string };
}

/** A bundle before its governing config is read. */
interface Draft {
	readonly name: string;
	readonly root: string;
	readonly access: Access;
	readonly declaredIn: "project" | "local";
	readonly checkout: Option.Option<string>;
	readonly purpose: Option.Option<string>;
	/** Where the config declared it, for a duplicate report. */
	readonly declaration: string;
	/** A bundle that must not be read: nothing beyond the link that refused it is touched, and it joins no path check. */
	readonly blocked: Option.Option<{
		readonly state: BundleState;
		readonly absence?: BundleAbsence;
		readonly issues: ReadonlyArray<Diagnostic>;
	}>;
	/** Its root's real path, once the boundary rule placed it (`None` while blocked). */
	readonly real: Option.Option<string>;
	/** The declared checkouts whose real directory contains its root, outermost first: they govern its config read. */
	readonly within: ReadonlyArray<string>;
	/** Those of them whose `access = "read"` narrowed it: what a read-only refusal names. */
	readonly readOnlyBy: ReadonlyArray<string>;
	/** {@link BundleEntry.unmanagedCheckout}. */
	readonly unmanagedCheckout?: true;
	/** Its `[bundles.<name>]` table says `access = "read"`. */
	readonly readOnlyTable: boolean;
	/** A table that names it mounts it (`[bundles.<name>]` or a checkout's): not the own `[bundle]`, nor one the project discovers. */
	readonly mounted: boolean;
	/** The bundle is a code repository's own ({@link BundleEntry.repositoryBundle}). */
	readonly codeRepository: Option.Option<RepositoryDraft>;
}

/** What a guarded walk or read holds every link to: where it may start, and the checkouts whose links are held. */
interface Guard {
	readonly anchors: ReadonlyArray<BoundaryAnchor>;
	readonly checkouts: ReadonlyArray<KnownCheckout>;
}

/**
 * Keys a mounted bundle's own config must not carry, with the file each belongs in. `plugins` and `load_plugins` are not
 * among them: a plugin acts on the bundle whose config declares it, and either config may keep plugins off.
 */
const MISPLACED_KEYS = [
	["bundles", "consumer's config (the project's okfit.toml)"],
	["checkouts", "consumer's config (the project's okfit.toml)"],
	["repo", "consumer's config (the project's okfit.toml)"],
	["bundle_set", "knowledge repository's root okfit.toml"],
	["contribute", "knowledge repository's root okfit.toml"],
	["submit", "consumer's config (the project's okfit.toml)"],
	["settle", "consumer's config (the project's okfit.toml)"],
	["profiles", "consumer's config (the project's okfit.toml or its okfit.local.toml)"],
] as const;

/** The keys of `[markdown]` that say which files outside every bundle the project lints: only a project's own config has them. */
const REPOSITORY_KEYS = ["files", "exclude", "custom_rules"] as const;

/** What each of {@link REPOSITORY_KEYS} is the project's own config's to say, in the words of a finding. */
const REPOSITORY_KEY_SAYS: Readonly<Record<(typeof REPOSITORY_KEYS)[number], string>> = {
	files: "says which files outside its bundles are linted",
	exclude: "says which files outside its bundles are linted",
	custom_rules: "supplies markdown rules of its own",
};

/** `config` without {@link REPOSITORY_KEYS}, and those it held. */
const withoutRepositoryKeys = (
	config: OkfitConfig,
): { readonly config: OkfitConfig; readonly dropped: ReadonlyArray<(typeof REPOSITORY_KEYS)[number]> } => {
	const { markdown } = config;
	const dropped = REPOSITORY_KEYS.filter((key) => markdown?.[key] !== undefined);
	return dropped.length === 0 || markdown === undefined
		? { config, dropped: [] }
		: { config: { ...config, markdown: Struct.omit(markdown, REPOSITORY_KEYS) }, dropped };
};

const narrower = (a: Access, b: Access): Access => (a === "read" || b === "read" ? "read" : "read-write");

/** A repository's normalised identity (the raw text when it does not normalise). */
const normalised = (repo: string): string => Option.getOrElse(RepoIdentity.normalize(repo), () => repo);

/** Whether `target` is a directory: an absent path is `false`; any other failure (permissions, I/O) propagates. */
const isDirectory = (fs: FileSystem.FileSystem, target: string) =>
	fs.stat(target).pipe(
		Effect.map((info) => info.type === "Directory"),
		Effect.catchIf(isNotFound, () => Effect.succeed(false)),
	);

/** A directory with at least one entry. An absent path and an empty directory are both "nothing mounted here". */
const hasEntries = (fs: FileSystem.FileSystem, target: string) =>
	Effect.flatMap(isDirectory(fs, target), (dir) =>
		dir ? Effect.map(fs.readDirectory(target), (entries) => entries.length > 0) : Effect.succeed(false),
	);

/** `fs.exists` already answers `false` for NotFound only and fails every other reason. */
const fileExists = (fs: FileSystem.FileSystem, target: string) => fs.exists(target);

const NAME_RULE =
	"a bundle name is a lower-case letter then lower-case letters, digits or hyphens, 2 to 32 characters, and not a URL scheme such as http or file";

interface Discovered {
	readonly bundles: ReadonlyArray<{ readonly name: string; readonly root: string }>;
	/** Directories that hold an okfit.toml but whose name is not a valid bundle name: skipped. */
	readonly rejected: ReadonlyArray<{ readonly name: string; readonly file: string }>;
}

/**
 * A `FileSystem` for a discovery walk under the boundary rule: nothing is stat'ed, listed, read or resolved through a
 * link stored in a declared checkout that leads out of it. Every method first resolves the target's parent directory
 * with {@link resolveBoundary} and answers `NotFound` (`exists`: `false`) when it leaves, so a root such as
 * `groups/team` behind a checkout's `groups` link out is never reached. The one thing consulted about such a link is the
 * link itself (its `lstat`, and the real-path resolution that decides it leaves). A link that does leave answers `stat`
 * with its own `lstat` (the walker `stat`s every link it passes over); one named like a governing config answers as a
 * file, so the bundle it sits in is still discovered and the config is then refused and reported by
 * {@link readGoverning}. A link stored anywhere else is the consumer's and is answered as the disk answers.
 *
 * The walker calls only `exists`, `lstat`, `readDirectory`, `readLink`, `realPath` and `stat`; each is guarded here.
 * `readFile` and `readFileString` are guarded too, though it never calls them. `open` and the write methods are not
 * reachable from a walk.
 */
const guardedWalk = (fs: FileSystem.FileSystem, path: Path.Path, guard: Guard): FileSystem.FileSystem => {
	// One answer per path for the walk's lifetime: every entry of a directory shares its parent, so without this each
	// call would re-walk the same prefixes from the anchor.
	const answers = new Map<string, boolean>();
	const leaves = (target: string): Effect.Effect<boolean> =>
		Effect.suspend(() => {
			const known = answers.get(target);
			if (known !== undefined) return Effect.succeed(known);
			return resolveBoundary({ target, ...guard }).pipe(
				Effect.map((boundary) => boundary._tag === "leaves"),
				Effect.provideService(FileSystem.FileSystem, fs),
				Effect.provideService(Path.Path, path),
				// A walk that cannot resolve a prefix cannot prove it stays: refuse it.
				Effect.orElseSucceed(() => true),
				Effect.tap((answer) => Effect.sync(() => answers.set(target, answer))),
			);
		});
	const notFound = (method: string, target: string) =>
		PlatformError.systemError({ _tag: "NotFound", module: "FileSystem", method, pathOrDescriptor: target });
	const guarded =
		<A>(method: string, call: (target: string) => Effect.Effect<A, PlatformError.PlatformError>) =>
		(target: string) =>
			Effect.flatMap(leaves(path.dirname(target)), (out) =>
				out ? Effect.fail(notFound(method, target)) : call(target),
			);
	const stat = guarded("stat", (target) =>
		fs
			.lstat(target)
			.pipe(
				Effect.flatMap((info) =>
					info.type !== "SymbolicLink"
						? fs.stat(target)
						: Effect.flatMap(leaves(target), (out) =>
								out
									? Effect.succeed(path.basename(target) === GOVERNING_FILE ? { ...info, type: "File" as const } : info)
									: fs.stat(target),
							),
				),
			),
	);
	return {
		...fs,
		stat,
		lstat: guarded("lstat", (target) => fs.lstat(target)),
		readLink: guarded("readLink", (target) => fs.readLink(target)),
		realPath: guarded("realPath", (target) => fs.realPath(target)),
		readFile: guarded("readFile", (target) => fs.readFile(target)),
		readFileString: (target, encoding) =>
			guarded("readFileString", (confined) => fs.readFileString(confined, encoding))(target),
		readDirectory: (target, options) =>
			guarded("readDirectory", (confined) => fs.readDirectory(confined, options))(target),
		exists: (target) =>
			Effect.flatMap(leaves(path.dirname(target)), (out) => (out ? Effect.succeed(false) : fs.exists(target))),
	};
};

/**
 * Every `okfit.toml` the globs match under `cwd` (links never followed), as one bundle per directory, the root itself
 * excluded. With a `guard` (any declared checkout is known), the walk never stats through a link stored in a checkout
 * that leaves it; with none, no link can be a checkout's, so the walk reads the disk as it is.
 */
const discover = (
	cwd: string,
	globs: ReadonlyArray<string>,
	guard: Guard | undefined,
): Effect.Effect<Discovered, BundleSetConfigError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const fs = yield* FileSystem.FileSystem;
		const walkFs = guard === undefined ? fs : guardedWalk(fs, path, guard);
		const found = new Map<string, { readonly name: string; readonly root: string }>();
		const rejected = new Map<string, { readonly name: string; readonly file: string }>();
		for (const glob of globs) {
			const failure = (reason: string) =>
				new BundleSetConfigError({ reason, declarations: [`bundle_set.discover "${glob}" under ${cwd}`] });
			const pattern = yield* GlobPattern.compile(glob).pipe(
				Effect.mapError((cause) => failure(`discovery glob does not compile (${cause.message})`)),
			);
			const matches = yield* descend(pattern, { cwd, match: "file" }).pipe(
				Effect.provideService(FileSystem.FileSystem, walkFs),
				Effect.mapError((cause) => failure(`discovery walk failed (${cause.message})`)),
			);
			for (const match of matches) {
				const dir = path.dirname(match);
				if (dir === "." || dir === "") continue;
				const root = path.resolve(cwd, dir);
				const name = path.basename(root);
				if (!Reference.isValidName(name)) rejected.set(root, { name, file: path.resolve(cwd, match) });
				else if (!found.has(root)) found.set(root, { name, root });
			}
		}
		return { bundles: [...found.values()], rejected: [...rejected.values()] };
	});

/** The project file with the local overlay folded over it: what the consumer's config declares. */
const effectiveFileOf = (resolved: Pick<ResolvedProjectConfig, "fileConfig" | "localConfig">): OkfitConfig =>
	Option.match(resolved.localConfig, {
		onNone: () => resolved.fileConfig,
		onSome: (local) => OkfitConfig.merge(resolved.fileConfig, local),
	});

/**
 * Whether the consumer's config describes a bundle of its own: it has a `[bundle]` table, or declares no set at all
 * (no `bundles`, `checkouts` or `bundle_set`), so the default `okf` path applies. Pure: reads the file and its local
 * overlay, never the disk. A front end that serves one bundle uses it to tell "nothing to serve here" from "serve the
 * `[bundle]` bundle".
 *
 * @public
 */
export const describesOwnBundle = (resolved: Pick<ResolvedProjectConfig, "fileConfig" | "localConfig">): boolean => {
	const declared = effectiveFileOf(resolved);
	const declaresSet =
		declared.bundles !== undefined || declared.checkouts !== undefined || declared.bundle_set !== undefined;
	return declared.bundle !== undefined || !declaresSet;
};

/**
 * The consumer's own repository: the `repo` key, else the project root's `origin`; any failure to ask git is `None`.
 * Git is asked only when `needed`: nothing resolves against the consumer's repository unless a bundle declares a
 * reference to one no present checkout holds.
 */
const ownRepository = (
	resolved: ResolvedProjectConfig,
	needed: boolean,
): Effect.Effect<Option.Option<string>, never, Git> =>
	Effect.gen(function* () {
		const declared = resolved.config.repo;
		if (declared !== undefined) return RepoIdentity.normalize(declared);
		if (!needed) return Option.none<string>();
		const git = yield* Git;
		const url = yield* git.remoteUrl(resolved.projectRoot, { remote: "origin" }).pipe(
			Effect.catch(() => Effect.succeed(Option.none<string>())),
			Effect.catchDefect(() => Effect.succeed(Option.none<string>())),
		);
		return Option.flatMap(url, RepoIdentity.normalize);
	});

interface Governing {
	readonly state: BundleState;
	readonly absence?: BundleAbsence;
	readonly config: OkfitConfig;
	readonly profile: Option.Option<LoadedProfile>;
	readonly profileName: string;
	readonly profileFindings: ReadonlyArray<ProfileRefusal>;
	readonly profileSources: ReadonlyArray<ProfileSourceNote>;
	readonly profileProse: ProfileProse;
	readonly composition: Composition;
	readonly held: ProfileHeld | undefined;
	readonly grant: ProfileGrantView | null;
	readonly configPath: string | undefined;
	/** What its own config says of its access, whoever it binds. */
	readonly ceiling?: BundleCeiling | undefined;
	readonly issues: ReadonlyArray<Diagnostic>;
}

/**
 * Whether a bundle's own ceiling binds this project: the project mounts it (a `[bundles.<name>]` table, or a checkout takes
 * it), or it lies in another repository than the project's although the project calls it its own (`[bundle]`,
 * `[bundle_set]`). A bundle of the project's own repository is its maintainers' to write.
 */
const ceilingBinds = (
	walk: CeilingWalk,
	draft: Draft,
): Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path> =>
	draft.mounted || Option.isSome(draft.checkout) || draft.within.length > 0
		? Effect.succeed(true)
		: Option.isNone(draft.real)
			? Effect.succeed(false)
			: walk.elsewhereAt(draft.real.value);

/** The real path of a declared `target`, by the boundary rule: `undefined` when it is not there, cannot be read or leaves a checkout. */
const realOfDeclared = (placement: Placement, target: string) =>
	resolveBoundary({ target, anchors: placement.anchors, checkouts: placement.known }).pipe(
		Effect.map((placed) => (placed._tag === "resolved" ? placed.real : undefined)),
		Effect.orElseSucceed(() => undefined),
	);

/** What the project at `placement` mounts, for {@link ceilingWalk}. Nothing outside a checkout is looked at through its link. */
const ceilingScopeOf = (placement: Placement, declared: OkfitConfig, projectRoot: string, path: Path.Path) =>
	Effect.map(
		Effect.forEach(Object.values(declared.bundles ?? {}), (bundle) =>
			realOfDeclared(placement, path.resolve(projectRoot, bundle.path)),
		),
		(mounts): CeilingScope => ({
			project: placement.project.real,
			checkouts: placement.known,
			mounts: mounts.filter((real) => real !== undefined),
		}),
	);

/** Where a checkout's bundle came from, for the message of a link that leaves the checkout. */
interface CheckoutOrigin {
	readonly checkout: string;
	readonly bundle: string;
}

/**
 * The finding for a bundle (or its config file) reached through `link`, a link stored in the declared checkout
 * `origin.checkout` that leads out of it (or out of the bundle's own directory, for a config file), or a path inside
 * the checkout that cannot be read (`reason` `unreadable`). The text is {@link escapeText}'s.
 */
const escapeIssue = (
	config: OkfitConfig,
	origin: CheckoutOrigin,
	file: string,
	what: "directory" | "okfit.toml",
	link: string,
	reason: "link" | "unreadable" = "link",
): ReadonlyArray<Diagnostic> =>
	severityIssue(
		config,
		"bundle-config-invalid",
		file,
		escapeText({ subject: origin.bundle, what, checkout: origin.checkout, link, reason }),
	);

/**
 * Reads `<root>/okfit.toml` as the bundle's governing config and merges it `DEFAULTS < profile < file`. `real` is the
 * bundle root's real path, already placed by the boundary rule. A bundle inside a declared checkout (`untrusted`) has
 * its config resolved by the same rule from the bundle root, and read only when its real path stays inside the bundle
 * root's real path; a `okfit.toml` that leaves is `invalid` (with the finding at the severity `issueConfig` gives) and
 * never read. A bundle no checkout contains keeps the trusted read: its links are the consumer's. A config that is there
 * and cannot be read (no permission, a directory or a FIFO in its place, a link to nothing) makes that bundle `invalid`,
 * whoever holds it, and never fails the set.
 */
const readGoverning = (
	read: ConfigReader,
	root: string,
	real: string,
	options: {
		readonly issueConfig: OkfitConfig;
		readonly untrusted?: CheckoutOrigin & { readonly checkouts: ReadonlyArray<KnownCheckout> };
		/** The project config of the repository the bundle is part of, placed and read already: it governs, from that repository's directory. */
		readonly governedBy?: { readonly projectRoot: string; readonly found: RepositoryConfig } | undefined;
		/** The repository a profile this bundle's config names may not leave, and whether its code may run there. */
		readonly profileScope: Pick<ProfileScope, "confineRoot" | "code" | "owner" | "grant">;
		/** Why the code of a profile this bundle's config names did not run, for the finding that says so (`profileScope.code` is not `run`). */
		readonly withheld: ProfileHeld | undefined;
		/** Whether the plugins the config that was read declares may run. Asked only when it declares one. */
		readonly pluginRun: Effect.Effect<PluginRun, never, FileSystem.FileSystem | Path.Path>;
		/** The plugins of the project itself: one the bundle declares in the same words may be shared from there. */
		readonly projectPlugins: ProjectPlugins;
		/** The real path of the repository that holds the bundle, which none of its plugins may leave. */
		readonly gitRoot: string | undefined;
		/** The unknown profile names this set resolution has warned about. */
		readonly warned: Set<string>;
	},
): Effect.Effect<
	Governing,
	PlatformError.PlatformError,
	FileSystem.FileSystem | Path.Path | Digest.Digest | ProfileResolver | PluginResolver
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const { governedBy: repository } = options;
		const file = repository?.found.file ?? path.join(root, GOVERNING_FILE);
		const defaults = yield* mergeWithProfile({ extensions: {} }, undefined, options.warned);
		const absent: Governing = {
			state: "not-mounted",
			absence: "no-config",
			...defaults,
			held: undefined,
			grant: null,
			configPath: undefined,
			issues: [],
		};
		const { absence: _, ...nothing } = absent;
		const refused: Governing = { ...nothing, state: "invalid" };
		const { untrusted } = options;
		// A read that fails is that bundle's finding, named for what failed: the other bundles keep working.
		const unreadable = (what: "directory" | "okfit.toml", target: string, why: string): Governing => ({
			...refused,
			issues:
				untrusted === undefined
					? severityIssue(
							options.issueConfig,
							"bundle-config-invalid",
							target,
							`the ${what === "directory" ? "directory of the bundle" : "config of the bundle"} ${target} could not be read (${why}), so the bundle was not loaded`,
						)
					: escapeIssue(options.issueConfig, untrusted, target, what, target, "unreadable"),
		});
		const listed = yield* Effect.result(hasEntries(fs, real));
		if (listed._tag === "Failure") return unreadable("directory", root, ErrorText.describe(listed.failure));
		if (!listed.success) return { ...absent, absence: (yield* isDirectory(fs, real)) ? "empty" : "absent" };
		if (untrusted !== undefined && repository === undefined) {
			const placed = yield* resolveBoundary({
				target: file,
				anchors: [{ path: root, real }],
				checkouts: untrusted.checkouts,
			});
			if (placed._tag === "absent") return absent;
			if (placed._tag === "leaves" || !withinRoot(real, placed.real, path)) {
				return {
					...refused,
					issues: escapeIssue(
						options.issueConfig,
						untrusted,
						file,
						"okfit.toml",
						placed._tag === "leaves" ? placed.link : file,
						placed._tag === "leaves" ? placed.reason : "link",
					),
				};
			}
		}
		const fetched = yield* Effect.result(
			repository === undefined
				? readRegular(fs, read, file)
				: Effect.succeed(Option.some<ConfigRead>({ ok: true, config: repository.found.config })),
		);
		if (fetched._tag === "Failure") return unreadable("okfit.toml", file, ErrorText.describe(fetched.failure));
		if (Option.isNone(fetched.success)) {
			// A link to nothing is a config that cannot be read, not one that is not there.
			const entry = yield* Effect.option(fs.lstat(file));
			return Option.isSome(entry) ? unreadable("okfit.toml", file, "it is a link to nothing") : absent;
		}
		const answer = fetched.success.value;
		if (!answer.ok) {
			return {
				...refused,
				configPath: file,
				issues: severityIssue(options.issueConfig, "bundle-config-invalid", file, answer.message),
			};
		}
		const parsed = answer.config;
		const { config: scoped, dropped } = withoutRepositoryKeys(parsed);
		const own = Struct.omit(
			scoped,
			MISPLACED_KEYS.map(([key]) => key),
		);
		// The bundle's own config names the profile: another user's file is not trusted to name code.
		const foreignConfig =
			options.profileScope.code === "run"
				? yield* foreignOwned(
						options.profileScope.owner,
						[[repository === undefined ? "the bundle's okfit.toml" : "the repository's okfit config", file]],
						options.profileScope.grant,
					)
				: undefined;
		const foreignHold =
			foreignConfig === undefined
				? undefined
				: heldFor("owner", withForeignOwnerHint(foreignConfig.because, foreignConfig.foreign), {
						foreignOwner: foreignConfig.foreign,
					});
		const scope: ProfileScope = {
			projectRoot: repository?.projectRoot ?? root,
			...options.profileScope,
			...(foreignHold === undefined ? {} : { code: "untrusted" as const }),
		};
		// The bundle's own config may hold its plugins back too, whoever mounts it.
		const refusing = refusingKey(parsed);
		const plugins =
			own.plugins === undefined
				? undefined
				: yield* pluginScopeAt(
						scope.projectRoot,
						options.gitRoot,
						refusing === undefined
							? yield* options.pluginRun
							: { run: false, because: `${refusing} is false in the bundle's own config` },
					);
		const merged = yield* mergeWithProfile(
			own,
			scope,
			options.warned,
			plugins === undefined
				? undefined
				: (name, declaration) => pluginScopeFor(name, declaration, plugins, options.projectPlugins),
		);
		const hold = foreignHold ?? options.withheld ?? merged.profileHeld;
		// In a repository's project config these keys are where they belong: they say something to that repository alone.
		const misplaced = repository === undefined ? MISPLACED_KEYS.filter(([key]) => parsed[key] !== undefined) : [];
		const issues = [
			...misplaced.flatMap(([key, where]) =>
				severityIssue(
					merged.config,
					"config-misplaced-key",
					file,
					`"${key}" in ${file} is ignored; it belongs in the ${where}`,
				),
			),
			...(repository === undefined ? dropped : []).flatMap((key) =>
				severityIssue(
					merged.config,
					"config-misplaced-key",
					file,
					`"markdown.${key}" in ${file} is ignored; it belongs in the consumer's config (the project's okfit.toml), which alone ${REPOSITORY_KEY_SAYS[key]}`,
				),
			),
			// The consumer decides how loudly a mounted bundle's profile problems are told: a checkout's own `[lint]` must not
			// be able to silence the note that its code did not run, or that its profile did not load.
			...profileIssues(options.issueConfig, file, merged.profileFindings),
			...skippedIssues(options.issueConfig, file, merged.profile, hold),
			...pluginIssues({
				problems: merged.pluginProblems,
				consumer: options.issueConfig,
				own: merged.config,
				fileOf: () => file,
			}),
		];
		const standing = standingOf({
			profile: merged.profile,
			hold,
			digestMatches: merged.profileDigestMatches,
			grant: options.profileScope.grant,
		});
		return {
			state: "present",
			...merged,
			...standing,
			configPath: file,
			// Only an okfit.toml at a bundle's own root says a ceiling.
			ceiling: repository === undefined ? ceilingIn(answer.config) : undefined,
			issues,
		} satisfies Governing;
	});

/** One diagnostic at the severity the config gives `code`, or none when it is `off`. */
const severityIssue = (
	config: OkfitConfig,
	code:
		| "config-misplaced-key"
		| "config-unknown-key"
		| "bundle-config-invalid"
		| "profile-code-skipped"
		| "markdown-rules-skipped"
		| "markdown-rules-unloadable"
		| ProfileRefusal["code"]
		| ComposeProblem["code"],
	file: string,
	message: string,
): ReadonlyArray<Diagnostic> => {
	const severity = OkfitConfig.severityFor(config, code);
	return severity === "off" ? [] : [Diagnostic.make({ file, code, severity, message })];
};

/**
 * The `config-unknown-key` findings of a config that describes no bundle of its own, which no bundle's check reads: the
 * keys the winning file holds, on that file, then those only its local overlay holds, on the overlay. A key in both is
 * told once.
 */
const unknownKeyIssues = (resolved: ResolvedProjectConfig): ReadonlyArray<Diagnostic> => {
	const profile = lintProfileOf(resolved.profile);
	const plugins = knownPluginsOf(resolved.composition);
	// A style is one of the layer's as much as the file's.
	const { config: layer } = resolved.composition;
	const unknownIn = (config: OkfitConfig) =>
		unknownConfigKeys({ ...config, styles: { ...layer?.styles, ...config.styles } }, profile, plugins);
	const inFile = unknownIn(resolved.fileConfig);
	const inLocal = Option.match(resolved.localConfig, {
		onNone: () => [],
		onSome: (config) => unknownIn(config).filter((message) => !inFile.includes(message)),
	});
	const localPath = resolved.sources.find((source) => source.tier === "local")?.path;
	const on = (file: string | undefined, messages: ReadonlyArray<string>) =>
		messages.flatMap((message) => severityIssue(resolved.config, "config-unknown-key", file ?? "", message));
	return [...on(resolved.configPath, inFile), ...on(localPath, inLocal)];
};

/**
 * The file of the project's own config that names the profile: its local overlay when that wrote `[bundle.profile]` (the
 * overlay wins the merge), else the config file that won discovery.
 */
const profileFileOf = (
	resolved: Pick<ResolvedProjectConfig, "configPath" | "sources" | "localConfig">,
): string | undefined => {
	const local = resolved.sources.find((source) => source.tier === "local");
	return local !== undefined && Option.exists(resolved.localConfig, (config) => config.bundle?.profile !== undefined)
		? local.path
		: resolved.configPath;
};

/**
 * The `profile-code-skipped` finding for a profile whose manifest loaded and whose code did not run, on the config file
 * that names it: why, and how many declared checks did not run. A profile whose code module changed while it was loading is
 * `profile-unloadable` instead, because code from it did run. None for a profile whose code ran, has none, or is built in.
 */
const skippedIssues = (
	config: OkfitConfig,
	file: string | undefined,
	profile: Option.Option<LoadedProfile>,
	hold: ProfileHeld | undefined,
): ReadonlyArray<Diagnostic> =>
	Option.match(profile, {
		onNone: () => [],
		onSome: ({ code, manifest }) => {
			if (code !== "disallowed" && code !== "untrusted") return [];
			const declared = Object.keys(manifest.checks ?? {}).length;
			const unrun = `${declared} declared ${declared === 1 ? "check does" : "checks do"} not run (okfit context lists ${declared === 1 ? "it" : "them"})`;
			if (hold?.reason === "changed-while-loading") {
				return severityIssue(config, "profile-unloadable", file ?? "", `${hold.because}; ${unrun}`);
			}
			return severityIssue(
				config,
				"profile-code-skipped",
				file ?? "",
				`the code of profile "${untrustedLine(manifest.profile.name)}" did not run: ${hold?.because ?? ""}; ${unrun}`,
			);
		},
	});

/**
 * What the consumer's own config lets the code of a profile run, for a bundle inside the declared checkouts `within`
 * (outermost first; none for a bundle outside every checkout), and the words that say why it does not. Only the
 * consumer's config decides: its `[profiles] allow_code` (false wins) and the `trusted` of each checkout, read from the
 * project's file or its local overlay and never from anything the checkout or the profile supplies. Code in a nested
 * checkout runs only when every checkout that holds it is trusted: the owner of an outer repository controls what lies
 * inside it.
 */
const codeFor = (
	resolved: Pick<ResolvedProjectConfig, "codeHold" | "trustedCheckouts">,
	within: ReadonlyArray<string>,
): { readonly code: ProfileScope["code"]; readonly held: ProfileHeld | undefined } => {
	const holding = (held: ProfileHeld | undefined) => ({ code: scopeCodeOf(held), held });
	// A hold on the project's own profile alone says nothing about another one: that profile's files are judged when it is read.
	const hold = resolved.codeHold?.covers === "project" ? heldOf(resolved.codeHold) : undefined;
	// Every hold on the project comes before the checkout rules, but for a repository that was merely never granted.
	if (hold !== undefined && hold.reason !== "ungranted") return holding(hold);
	const untrusted = within.find((name) => !resolved.trustedCheckouts.includes(name));
	if (untrusted !== undefined) {
		return holding(
			heldFor(
				"checkout",
				`checkout "${untrustedLine(untrusted)}" is not trusted (set trusted = true on [checkouts.${untrustedLine(untrusted)}] in the project's config to run it)`,
			),
		);
	}
	return holding(hold);
};

/**
 * The hold on a module of the project's own markdown rules at `real`, for everything but the file itself: what the project's
 * config and the grants say, the `trusted` of each declared checkout that holds it, and a repository of its own that no
 * checkout declares. The same rules as a bundle's profile code, in the same order.
 */
const ruleModuleHold = (
	resolved: Pick<ResolvedProjectConfig, "codeHold" | "trustedCheckouts" | "workingRepository">,
	known: ReadonlyArray<KnownCheckout>,
	real: string,
): Effect.Effect<ProfileHeld | undefined, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const within = known.filter((checkout) => withinRoot(checkout.real, real, path)).map(({ name }) => name);
		const { code, held } = codeFor(resolved, within);
		if (within.length > 0 || (code !== "run" && held?.reason !== "ungranted")) return held;
		const nested = yield* nestedRepositoryOf(path.dirname(real), resolved.workingRepository);
		return nested === undefined
			? held
			: heldFor(
					"nested-repository",
					`the module lies in a nested git repository (${untrustedLine(path.basename(nested))}) that is not the working repository, and no declared checkout with trusted = true holds it (declare the repository under [checkouts] and trust it to run its code)`,
				);
	});

/** The modules of `[markdown.custom_rules]`, in the order of their ids; none is read when no level can switch on a rule of one. */
const ruleModulesOf = (
	resolved: ResolvedProjectConfig,
	known: ReadonlyArray<KnownCheckout>,
): Effect.Effect<
	ReadonlyArray<RuleModule>,
	never,
	FileSystem.FileSystem | Path.Path | Digest.Digest | ProfileResolver
> =>
	Effect.gen(function* () {
		const tables = Object.entries(resolved.config.markdown?.custom_rules ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
		if (tables.length === 0) return [];
		if (!mayRunCustomRules(resolved.config)) {
			return tables.map(([id, { module }]) => ({ id, module: untrustedLine(module), state: "off" as const }));
		}
		const resolver = yield* ProfileResolver;
		const modules: Array<RuleModule> = [];
		for (const [id, { module, files }] of tables) {
			modules.push(
				yield* resolver.resolveRules({
					id,
					module,
					files,
					root: resolved.configRoot,
					owner: resolved.codeOwner,
					grant: resolved.grant,
					gate: (real) => ruleModuleHold(resolved, known, real),
					taken: rulesInForce(modules),
				}),
			);
		}
		return modules;
	});

/**
 * What the project's config is told of its rule modules, on the file that names each: `markdown-rules-skipped` for one
 * whose code was held, and `markdown-rules-unloadable` for one that did not load, whose last good rules stay in force, or
 * that changed while it was loading, because code from it did run.
 */
const ruleModuleIssues = (
	resolved: ResolvedProjectConfig,
	modules: ReadonlyArray<RuleModule>,
): ReadonlyArray<Diagnostic> => {
	const local = resolved.sources.find((source) => source.tier === "local")?.path;
	const inLocal = Option.getOrUndefined(resolved.localConfig)?.markdown?.custom_rules ?? {};
	return modules.flatMap(({ id, module, held, refusal, rules }) => {
		const file = (Object.hasOwn(inLocal, id) ? local : undefined) ?? resolved.configPath ?? "";
		if (held !== undefined) {
			return severityIssue(
				resolved.config,
				held.reason === "changed-while-loading" ? "markdown-rules-unloadable" : "markdown-rules-skipped",
				file,
				`the markdown rules "${untrustedLine(id)}" (${module}) did not run: ${held.because}`,
			);
		}
		if (refusal === undefined) return [];
		const left = rules === undefined ? "none of its rules run" : "the rules that loaded last stay in force";
		return severityIssue(resolved.config, "markdown-rules-unloadable", file, `${refusal}; ${left}`);
	});
};

/** The file of the project's own config that declares the plugin `name`: its local overlay when that has the table. */
const pluginFileOf = (
	resolved: Pick<ResolvedProjectConfig, "configPath" | "sources" | "localConfig">,
	name: string,
): string | undefined => {
	const local = resolved.sources.find((source) => source.tier === "local");
	return local !== undefined &&
		Option.exists(resolved.localConfig, (config) => Object.hasOwn(config.plugins ?? {}, name))
		? local.path
		: resolved.configPath;
};

/**
 * The findings about what a config says of its plugins, each on the file that says it. A plugin that did not load is told as
 * loudly as `consumer`, the project's config, says, so that a mounted bundle cannot silence that code of its did not run;
 * the rest as the bundle's `own` config says. `fileOf` is given the plugin, or nothing for `[bundle] profile`.
 */
const pluginIssues = (input: {
	readonly problems: ReadonlyArray<ComposeProblem>;
	readonly consumer: OkfitConfig;
	readonly own: OkfitConfig;
	readonly fileOf: (plugin: string | undefined) => string | undefined;
}): ReadonlyArray<Diagnostic> =>
	input.problems.flatMap(({ code, plugin, message }) =>
		severityIssue(
			code === "config-unknown-key" || code === "plugin-definition-clash" ? input.own : input.consumer,
			code,
			input.fileOf(plugin) ?? "",
			message,
		),
	);

/** The findings for a profile a config file names and that did not load, on that file, at the severity `config` gives each code. */
const profileIssues = (
	config: OkfitConfig,
	file: string | undefined,
	findings: ReadonlyArray<ProfileRefusal>,
): ReadonlyArray<Diagnostic> =>
	findings.flatMap((finding) => severityIssue(config, finding.code, file ?? "", finding.message));

const rejectedIssues = (
	config: OkfitConfig,
	rejected: ReadonlyArray<{ readonly name: string; readonly file: string }>,
): ReadonlyArray<Diagnostic> =>
	rejected.flatMap((r) =>
		severityIssue(
			config,
			"bundle-config-invalid",
			r.file,
			`directory "${r.name}" is not a bundle name and was skipped: ${NAME_RULE}`,
		),
	);

/** Where a reference root's directory is, inside the repository's directory. */
type RootState =
	| { readonly _tag: "found"; readonly dir: string; readonly held: boolean }
	| { readonly _tag: "missing"; readonly held: boolean }
	| { readonly _tag: "escapes" }
	| { readonly _tag: "unreadable" };

/**
 * Classifies the directory a reference root names under `dir` (a present checkout, or the consumer's own repository),
 * whose real path `real` is already established: the root is resolved by the boundary rule from `dir`, so a link stored
 * in a declared checkout that leaves it is `escapes`, as is a path that climbs out lexically or whose real path leaves
 * `real`. `found` when it is a directory inside, `missing` when it stays inside (as far as it exists) but is absent or
 * not a directory. Only `found` is ever stat'ed, read, listed or passed to git; an empty `sub` is `dir` itself.
 */
const classifyRoot = (
	fs: FileSystem.FileSystem,
	path: Path.Path,
	holder: BoundaryAnchor,
	sub: string,
	checkouts: ReadonlyArray<KnownCheckout>,
): Effect.Effect<RootState, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const absolute = path.resolve(holder.path, sub);
		if (sub !== "" && !withinRoot(holder.path, absolute, path)) return { _tag: "escapes" } as const;
		const placed = yield* resolveBoundary({ target: absolute, anchors: [holder], checkouts });
		if (placed._tag === "leaves") {
			return placed.reason === "unreadable" ? ({ _tag: "unreadable" } as const) : ({ _tag: "escapes" } as const);
		}
		// A declared checkout holds the root when the placed path is inside its directory, whoever's repository named it.
		const held = placed.within.length > 0;
		if (placed._tag === "absent") return { _tag: "missing", held } as const;
		if (!withinRoot(holder.real, placed.real, path)) return { _tag: "escapes" } as const;
		return (yield* isDirectory(fs, placed.real))
			? ({ _tag: "found", dir: absolute, held } as const)
			: ({ _tag: "missing", held } as const);
	});

/**
 * The absolute directory a reference root names under `dir`, or `None` when it cannot be trusted: {@link classifyRoot}
 * with no declared checkout, `dir` itself resolved by real path (absent: not mounted; any other failure propagates).
 *
 * @internal
 */
export const rootWithin = (
	fs: FileSystem.FileSystem,
	path: Path.Path,
	dir: string,
	sub: string,
): Effect.Effect<Option.Option<string>, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		// Lexical first: a path that climbs out never reaches the disk, not even the repository's own real path.
		if (sub !== "" && !withinRoot(dir, path.resolve(dir, sub), path)) return Option.none<string>();
		const real = yield* realOrAbsent(dir);
		if (Option.isNone(real)) return Option.none<string>();
		const state = yield* classifyRoot(fs, path, { path: dir, real: real.value }, sub, []);
		return state._tag === "found" ? Option.some(state.dir) : Option.none<string>();
	});

/** A repository present here: a present checkout of it, or the consumer's own. */
interface PresentRepository {
	readonly repo: string;
	readonly dir: string;
	readonly real: string;
}

/** The directory holding `repo`: a present checkout of it, else the project root when `repo` is the consumer's own. */
const repositoryDir = (
	repo: string,
	project: BoundaryAnchor,
	own: Option.Option<string>,
	presentCheckouts: ReadonlyArray<PresentRepository>,
): BoundaryAnchor | undefined => {
	const checkout = presentCheckouts.find((c) => RepoIdentity.equals(c.repo, repo));
	if (checkout !== undefined) return { path: checkout.dir, real: checkout.real };
	return Option.isSome(own) && RepoIdentity.equals(own.value, repo) ? project : undefined;
};

/** One reference table as {@link ReferenceRoot}s, local where a present checkout or the consumer's own repository holds the repository and the root stays inside it. */
const referencesOf = (
	config: OkfitConfig,
	project: BoundaryAnchor,
	own: Option.Option<string>,
	presentCheckouts: ReadonlyArray<PresentRepository>,
	checkouts: ReadonlyArray<KnownCheckout>,
): Effect.Effect<ReadonlyMap<string, ReferenceRoot>, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const roots = new Map<string, ReferenceRoot>();
		for (const [name, reference] of Object.entries(config.references ?? {})) {
			const repo = normalised(reference.repo);
			const sub = reference.path ?? "";
			const repository = repositoryDir(repo, project, own, presentCheckouts);
			// Under a checkout, a read the checkout makes fail cannot prove the root stays inside: not mounted. Under the
			// consumer's own repository the failure propagates.
			const state =
				repository === undefined
					? undefined
					: repository === project
						? yield* classifyRoot(fs, path, repository, sub, checkouts)
						: yield* classifyRoot(fs, path, repository, sub, checkouts).pipe(
								Effect.orElseSucceed((): RootState => ({ _tag: "unreadable" })),
							);
			roots.set(name, {
				name,
				repo,
				path: sub,
				local: state?._tag === "found" ? Option.some(state.dir) : Option.none<string>(),
				missing: state?._tag === "missing",
				...(state?._tag === "escapes" ? { escapes: true as const } : {}),
				...(state?._tag === "unreadable" ? { unreadable: true as const } : {}),
				// Own: the consumer's repository names it and no declared checkout holds where it landed.
				...(repository === project && !(state !== undefined && "held" in state && state.held)
					? { own: true as const }
					: {}),
			});
		}
		return roots;
	});

/** A draft with the defaults every source starts from. */
const draftOf = (
	fields: Pick<Draft, "name" | "root" | "access" | "declaredIn" | "declaration"> &
		Partial<Pick<Draft, "checkout" | "purpose" | "blocked" | "readOnlyTable" | "mounted" | "codeRepository">>,
): Draft => ({
	checkout: Option.none(),
	purpose: Option.none(),
	blocked: Option.none(),
	real: Option.none(),
	within: [],
	readOnlyBy: [],
	readOnlyTable: false,
	mounted: false,
	codeRepository: Option.none(),
	...fields,
});

/** The project's declared checkouts, placed by the boundary rule, and what every later placement walks with. */
interface Placement {
	readonly project: BoundaryAnchor;
	readonly declaredCheckouts: ReadonlyArray<{
		readonly name: string;
		readonly checkout: NonNullable<OkfitConfig["checkouts"]>[string];
		readonly dir: string;
	}>;
	/** Each checkout's outcome: `resolved` (usable), `absent` (not mounted) or `leaves` (hostile). */
	readonly placedCheckouts: ReadonlyMap<string, Boundary>;
	/** The resolved checkouts: the ones whose links are held to them. */
	readonly known: ReadonlyArray<KnownCheckout>;
	/** The project root and every resolved checkout, as walk anchors. */
	readonly anchors: ReadonlyArray<BoundaryAnchor>;
	readonly accessOf: (name: string) => Access;
	/** What {@link BundleEntry.unmanagedCheckout} is for a path the checkouts `within` hold. */
	readonly unmanaged: (within: ReadonlyArray<string>) => { readonly unmanagedCheckout?: true };
	readonly purposeOf: (name: string) => Option.Option<string>;
}

/**
 * Places the consumer's declared checkouts by the boundary rule. A failure to resolve the project root propagates.
 *
 * @remarks
 * Checkouts are placed outermost first (by lexical depth), each with the ones above it already known, so an inner
 * checkout's path is walked with the outer one's links held to it. A second pass with every placed checkout known
 * catches a shallower path that reaches into a deeper checkout through a consumer link; a checkout the second pass finds
 * leaving is hostile, and one it confirms keeps its first answer (a placement only ever gains constraints, so the real
 * path cannot change). A checkout whose path leaves another checkout is never stat'ed and holds no links of its own.
 * Two checkouts with one real directory both stay known, so a link in that directory is held to both.
 */
const placeCheckouts = (
	projectRoot: string,
	declared: OkfitConfig,
): Effect.Effect<Placement, BundleSetConfigError | PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const project: BoundaryAnchor = { path: projectRoot, real: yield* fs.realPath(projectRoot) };
		const declaredCheckouts = Object.entries(declared.checkouts ?? {}).map(([name, checkout]) => ({
			name,
			checkout,
			dir: path.resolve(projectRoot, checkout.path),
		}));
		const depth = (dir: string) => dir.split(path.sep).length;
		const byDepth = [...declaredCheckouts].sort((a, b) => depth(a.dir) - depth(b.dir));
		const firstPass = new Map<string, Boundary>();
		const seen: Array<KnownCheckout> = [];
		for (const { name, checkout, dir } of byDepth) {
			const placed = yield* resolveBoundary({ target: dir, anchors: [project], checkouts: seen });
			// A checkout at or above the project root would make the consumer's own config and files checkout content.
			if (placed._tag === "resolved" && withinRoot(placed.real, project.real, path)) {
				return yield* new BundleSetConfigError({
					reason: `checkout "${name}" may not be the project root or contain it (path ${JSON.stringify(checkout.path)}); declare the repository it holds, or move the project`,
					declarations: [`[checkouts.${name}] path = ${JSON.stringify(checkout.path)}`],
				});
			}
			firstPass.set(name, placed);
			if (placed._tag === "resolved") seen.push({ name, real: placed.real });
		}
		const placedCheckouts = new Map<string, Boundary>();
		for (const { name, dir } of byDepth) {
			const first = firstPass.get(name) as Boundary;
			const again =
				first._tag === "resolved"
					? yield* resolveBoundary({ target: dir, anchors: [project], checkouts: seen })
					: first;
			placedCheckouts.set(name, again._tag === "leaves" ? again : first);
		}
		const known: Array<KnownCheckout> = [];
		const anchors: Array<BoundaryAnchor> = [project];
		for (const { name, dir } of declaredCheckouts) {
			const placed = placedCheckouts.get(name) as Boundary;
			if (placed._tag !== "resolved") continue;
			known.push({ name, real: placed.real });
			anchors.push({ path: dir, real: placed.real });
		}
		return {
			project,
			declaredCheckouts,
			placedCheckouts,
			known,
			anchors,
			accessOf: (name) => tableEntry(declared.checkouts, name)?.access ?? "read",
			unmanaged: (within) =>
				within.length > 0 && within.every((name) => (tableEntry(declared.checkouts, name)?.kind ?? "path") === "path")
					? { unmanagedCheckout: true }
					: {},
			purposeOf: (name) => Option.fromNullishOr(tableEntry(declared.checkouts, name)?.purpose),
		};
	});

/**
 * Places one bundle root by the rule: a root that goes through a checkout's link out is `invalid` with the one finding
 * and is never touched again; an absent one is not mounted; a resolved one is governed by every declared checkout whose
 * real directory contains its real path, its access narrowed by each of them (and never widened) and its checkout the
 * innermost. A root no checkout contains stays the consumer's own, trusted. A draft already blocked is left untouched.
 */
const placeDraft = (
	placement: Placement,
	issueConfig: OkfitConfig,
	draft: Draft,
): Effect.Effect<Draft, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		if (Option.isSome(draft.blocked)) return draft;
		const { accessOf, purposeOf } = placement;
		const placed = yield* resolveBoundary({
			target: draft.root,
			anchors: placement.anchors,
			checkouts: placement.known,
		});
		if (placed._tag === "leaves") {
			return {
				...draft,
				access: narrower(accessOf(placed.checkout), draft.access),
				checkout: Option.some(placed.checkout),
				purpose: purposeOf(placed.checkout),
				blocked: Option.some({
					state: "invalid" as const,
					issues: escapeIssue(
						issueConfig,
						{ checkout: placed.checkout, bundle: draft.name },
						draft.root,
						"directory",
						placed.link,
						placed.reason,
					),
				}),
				readOnlyBy: accessOf(placed.checkout) === "read" ? [placed.checkout] : [],
			} satisfies Draft;
		}
		const innermost = placed.within.at(-1);
		return {
			...draft,
			access: placed.within.reduce<Access>((access, name) => narrower(accessOf(name), access), draft.access),
			checkout: innermost === undefined ? draft.checkout : Option.some(innermost),
			purpose: innermost === undefined ? draft.purpose : purposeOf(innermost),
			within: placed.within,
			readOnlyBy: placed.within.filter((name) => accessOf(name) === "read"),
			...placement.unmanaged(placed.within),
			real: placed._tag === "resolved" ? Option.some(placed.real) : Option.none(),
			blocked:
				placed._tag === "absent"
					? Option.some({ state: "not-mounted" as const, absence: "absent" as const, issues: [] })
					: Option.none(),
		} satisfies Draft;
	});

/**
 * The entry a name-keyed config table holds under `name`, as an own property only: a name such as `constructor` or
 * `toString` reads as no entry unless the table declares it, never as a member of `Object.prototype`.
 */
const tableEntry = <T>(table: Readonly<Record<string, T>> | undefined, name: string): T | undefined =>
	table !== undefined && Object.hasOwn(table, name) ? table[name] : undefined;

/** A placed draft's state when no governing config decides it (the own `[bundle]`): blocked, else a directory or not. */
const placedState = (
	fs: FileSystem.FileSystem,
	draft: Draft,
): Effect.Effect<BundleState, PlatformError.PlatformError> =>
	Option.isSome(draft.blocked)
		? Effect.succeed(draft.blocked.value.state)
		: Option.isNone(draft.real)
			? Effect.succeed("not-mounted")
			: Effect.map(isDirectory(fs, draft.real.value), (dir) => (dir ? "present" : "not-mounted"));

/** The name an own bundle takes when its directory's name has nothing left once cleaned: the default bundle directory. */
const DEFAULT_OWN_NAME = "okf";

/**
 * The own bundle's name when `[bundle] name` is not set: its directory's base name, cleaned by `UntrustedText.verbatim`
 * (line breaks, controls, bidi controls and TAG characters removed, everything else as it was). The config schema holds
 * every other name to `Reference.NAME_PATTERN`, so this is the one name that can hold such a character; a
 * directory is not held to the pattern (`Docs` and `my_okf` stay as they are). A name with nothing left is
 * `okf`; one that equals another entry's name fails as a duplicate, as any two equal names do.
 * Exported for `okfit init`, which names the bundle it refuses by the same rule so that `--bundle` reaches it.
 *
 * @public
 */
export const ownNameFromDirectory = (bundleRoot: string, path: Path.Path): string =>
	UntrustedText.verbatim(path.basename(bundleRoot)) || DEFAULT_OWN_NAME;

/**
 * How a duplicate-name error names the own bundle when `[bundle] name` is not set: the name is the directory's, not
 * one the config wrote, so the error says so and says how to set it.
 */
const OWN_DECLARATION_FROM_DIRECTORY = "[bundle] (named from its directory; set [bundle] name to choose another)";

/** The own `[bundle]` bundle's draft, before it is placed. */
const ownDraft = (resolved: ResolvedProjectConfig, path: Path.Path): Draft => {
	const named = effectiveFileOf(resolved).bundle?.name;
	return draftOf({
		name: named ?? ownNameFromDirectory(resolved.bundleRoot, path),
		root: resolved.bundleRoot,
		access: "read-write",
		declaredIn: "project",
		declaration: named === undefined ? OWN_DECLARATION_FROM_DIRECTORY : "[bundle]",
	});
};

/**
 * Where the boundary rule places one path a writer is about to create or stat (`okfit init`'s targets).
 *
 * @public
 */
export interface PathPlacement {
	readonly path: string;
	/** The checkout whose stored link (or unreadable path) the path goes through, when it leaves one. */
	readonly leaves: Option.Option<{
		readonly checkout: string;
		readonly link: string;
		readonly reason: "link" | "unreadable";
	}>;
	/** The declared checkouts whose real directory contains the path, outermost first. */
	readonly within: ReadonlyArray<string>;
	/** Those of them whose `access = "read"` forbid a write there. */
	readonly readOnlyBy: ReadonlyArray<string>;
	/** {@link BundleEntry.unmanagedCheckout}, for the path. */
	readonly unmanagedCheckout?: true;
}

/**
 * Places `paths` by the one boundary rule against the checkouts `declared` (the consumer's config, local overlay
 * included) states, from `projectRoot`, so a writer that never builds a bundle set (`okfit init`) asks the same
 * question every reader does before it stats or writes anything there. Nothing beyond each path's prefixes is touched.
 *
 * @public
 */
export const placePaths = (input: {
	readonly projectRoot: string;
	readonly declared: OkfitConfig;
	readonly paths: ReadonlyArray<string>;
}): Effect.Effect<
	ReadonlyArray<PathPlacement>,
	BundleSetConfigError | PlatformError.PlatformError,
	FileSystem.FileSystem | Path.Path
> =>
	Effect.gen(function* () {
		const placement = yield* placeCheckouts(input.projectRoot, input.declared);
		const out: Array<PathPlacement> = [];
		for (const target of input.paths) {
			const placed = yield* resolveBoundary({ target, anchors: placement.anchors, checkouts: placement.known });
			const within = placed._tag === "leaves" ? [placed.checkout] : placed.within;
			out.push({
				path: target,
				leaves:
					placed._tag === "leaves"
						? Option.some({ checkout: placed.checkout, link: placed.link, reason: placed.reason })
						: Option.none(),
				within,
				readOnlyBy: within.filter((name) => placement.accessOf(name) === "read"),
				...(placed._tag === "leaves" ? {} : placement.unmanaged(within)),
			});
		}
		return out;
	});

/**
 * Whether the bundle `okfit init` is about to write into, or a bundle around it, is one its own `okfit.toml` makes
 * read-only for the project at `projectRoot`: the question {@link resolveBundleSet} asks of each bundle, for a writer that
 * builds no set. Asked from the real path of the nearest directory that exists, so a link into such a bundle is seen.
 * `root` is the real path of the directory that holds the config. A project whose own root is the bundle is its
 * maintainers', and is never held.
 *
 * @public
 */
export const ceilingOver = (input: {
	readonly projectRoot: string;
	readonly declared: OkfitConfig;
	readonly bundleRoot: string;
}): Effect.Effect<
	Option.Option<CeilingHeld>,
	BundleSetConfigError | PlatformError.PlatformError,
	FileSystem.FileSystem | Path.Path
> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const projectRoot = path.resolve(input.projectRoot);
		// Nothing below a project directory that does not exist yet can be another repository's bundle.
		if (Option.isNone(yield* realOrAbsent(projectRoot))) return Option.none();
		const placement = yield* placeCheckouts(projectRoot, input.declared);
		const walk = yield* ceilingWalk(yield* ceilingScopeOf(placement, input.declared, projectRoot, path));
		return Option.fromUndefinedOr(yield* walk.over(path.resolve(input.bundleRoot)));
	});

/**
 * Turns one resolved config into the bundles and checkouts it describes.
 *
 * @remarks
 * Reads the disk and asks git about the project root's `origin`, never the network. A bundle with its own
 * `okfit.toml` is governed by it (profile, lint, types, actors, references); the consumer's config only says where
 * it is and what may be done with it. An absent root is `not-mounted`, never an error.
 *
 * Every checkout directory, bundle root, bundle or checkout `okfit.toml` and reference root is placed by one rule
 * (`config/boundary.ts`): a symbolic link that physically lives inside a declared checkout may not lead outside that
 * checkout; a symbolic link that lives anywhere else belongs to the consumer and is followed. A path through a link that
 * leaves is `invalid` and nothing under its target is read; a bundle's access is the narrowest of its entry's,
 * every declared checkout containing it, and its own ceiling: `[bundle] access = "read"` in the `okfit.toml` at its root,
 * which binds a project that mounts it and never the repository that holds it. A config that is there and cannot be read
 * counts as that ceiling.
 *
 * It reads every config file of the set from disk.
 *
 * @public
 */
export const resolveBundleSet = (
	resolved: ResolvedProjectConfig,
): Effect.Effect<
	BundleSet,
	BundleSetConfigError | PlatformError.PlatformError,
	FileSystem.FileSystem | Path.Path | Digest.Digest | ProfileResolver | PluginResolver | Git
> => resolveBundleSetWith(resolved, readConfigFile);

/**
 * {@link resolveBundleSet} with the reading of every config file of the set (a checkout's root `okfit.toml`, a bundle's
 * governing one) handed to `read`, so a caller that already holds a decoded file can answer for it.
 *
 * @internal
 */
export const resolveBundleSetWith = (
	given: ResolvedProjectConfig,
	read: ConfigReader,
): Effect.Effect<
	BundleSet,
	BundleSetConfigError | PlatformError.PlatformError,
	FileSystem.FileSystem | Path.Path | Digest.Digest | ProfileResolver | PluginResolver | Git
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		// A user-level or system config governs every project it is read for, so it does not say which of their files to lint.
		const projectTier = given.codeHold?.reason !== "not-project";
		const held = projectTier ? undefined : withoutRepositoryKeys(given.config);
		const resolved = held === undefined ? given : { ...given, config: held.config };
		const { projectRoot } = resolved;
		const declared = effectiveFileOf(resolved);
		const origin = (key: "bundles" | "checkouts" | "bundle_set", name?: string): "project" | "local" =>
			(
				name === undefined
					? resolved.fileConfig[key] !== undefined
					: tableEntry(resolved.fileConfig[key] as Record<string, unknown> | undefined, name) !== undefined
			)
				? "project"
				: "local";

		// Every finding of the set itself takes its severity from the consumer's effective config, never a default table.
		const consumerConfig = resolved.config;
		const issues: Array<Diagnostic> = [];
		for (const key of held?.dropped ?? []) {
			issues.push(
				...severityIssue(
					consumerConfig,
					"config-misplaced-key",
					resolved.configPath ?? "",
					`"markdown.${key}" in ${resolved.configPath} is ignored; it belongs in the project's config (okfit.toml or okfit.local.toml), which alone ${key === "custom_rules" ? REPOSITORY_KEY_SAYS[key] : "says which of its files are linted"}`,
				),
			);
		}
		// `[profiles]` in a user-level or system config can only withhold: `allow_code = false` there holds profile code on this
		// machine, and anything else is ignored and named, in the config that governs and, for `allow_code = true`, in those
		// below it.
		const governs =
			!projectTier && resolved.fileConfig.profiles !== undefined && resolved.fileConfig.profiles.allow_code !== false
				? resolved.configPath
				: undefined;
		for (const file of [...(governs === undefined ? [] : [governs]), ...resolved.allowCodeIgnoredIn]) {
			issues.push(
				...severityIssue(
					consumerConfig,
					"config-misplaced-key",
					file,
					`"profiles" in ${file} is ignored; only allow_code = false is honoured from a user-level or system config (it holds profile code on this machine), and allow_code = true belongs in the project's config (okfit.toml or okfit.local.toml)`,
				),
			);
		}
		// A plugin acts on the project whose config declares it, and these configs belong to none.
		for (const file of resolved.pluginsIgnoredIn) {
			issues.push(
				...severityIssue(
					consumerConfig,
					"config-misplaced-key",
					file,
					`"plugins" in ${file} is ignored; a plugin is declared in a project's config (okfit.toml or okfit.local.toml)`,
				),
			);
		}
		// So is a checkout's `trusted` there: only the project's config can grant it.
		if (!projectTier && resolved.configPath !== undefined) {
			for (const [name, checkout] of Object.entries(resolved.fileConfig.checkouts ?? {})) {
				if (checkout.trusted === undefined) continue;
				issues.push(
					...severityIssue(
						consumerConfig,
						"config-misplaced-key",
						resolved.configPath,
						`"trusted" of checkout "${untrustedLine(name)}" in ${resolved.configPath} is ignored; it belongs in the project's config (okfit.toml or okfit.local.toml), which is the only place that can trust a checkout`,
					),
				);
			}
		}

		// Only the okfit.toml at a bundle's root says its ceiling: anywhere else the key protects nothing, so it is named.
		const ceilingFiles = [
			...(ceilingIn(resolved.fileConfig) === undefined ? [] : [resolved.configPath]),
			...(Option.exists(resolved.localConfig, (local) => ceilingIn(local) !== undefined)
				? [resolved.sources.find((source) => source.tier === "local")?.path]
				: []),
		].filter((file) => file !== undefined);
		if (ceilingFiles.length > 0) {
			const governing = path.join(resolved.bundleRoot, GOVERNING_FILE);
			const holds = yield* diskIdentity(governing);
			for (const file of ceilingFiles) {
				if ((yield* diskIdentity(file)) === holds) continue;
				issues.push(
					...severityIssue(
						consumerConfig,
						"config-misplaced-key",
						file,
						`"bundle.access" in ${file} is ignored; it belongs in the okfit.toml at the bundle's root (${governing}), the only file a project that mounts the bundle reads it from`,
					),
				);
			}
		}

		// The one rule (boundary.ts): a symbolic link that physically lives inside a declared checkout may not lead
		// outside that checkout; a link stored anywhere else belongs to the consumer and is followed. Every path this
		// treats as a checkout directory, a bundle root, a bundle's or a checkout's okfit.toml, or a reference root is
		// placed by `resolveBoundary`, whichever table named it and however it is spelled.
		const placement = yield* placeCheckouts(projectRoot, declared);
		const { project, placedCheckouts, known, anchors, declaredCheckouts, accessOf, purposeOf } = placement;
		const ruleModules = yield* ruleModulesOf(resolved, known);
		issues.push(...ruleModuleIssues(resolved, ruleModules));
		const place = (draft: Draft) => placeDraft(placement, consumerConfig, draft);
		const ceilingScope = yield* ceilingScopeOf(placement, declared, projectRoot, path);
		const walk = yield* ceilingWalk(ceilingScope, read);

		// Read from the two files, not from their merge: a `true` in either wins, so the overlay's `false` withdraws nothing.
		const configs = [resolved.fileConfig, ...Option.toArray(resolved.localConfig)];
		const marked = (key: "bundles" | "checkouts", name: string): boolean =>
			configs.some((config) => tableEntry<{ readonly private?: boolean }>(config[key], name)?.private === true);
		const inPrivateCheckout = (names: ReadonlyArray<string>): boolean =>
			names.some((name) => marked("checkouts", name));
		/** Whether the project's committed config writes the bundle's name: one it only discovers in a checkout is not written there. */
		const writesName = (name: string): boolean =>
			projectTier &&
			(resolved.fileConfig.bundle?.name === name ||
				tableEntry(resolved.fileConfig.bundles, name) !== undefined ||
				Object.values(resolved.fileConfig.checkouts ?? {}).some(
					(checkout) => checkout.bundles?.includes(name) === true,
				));
		const privacyOf = (draft: Draft): Pick<BundleEntry, "private"> =>
			marked("bundles", draft.name) || inPrivateCheckout([...draft.within, ...Option.toArray(draft.checkout)])
				? { private: { nameable: writesName(draft.name) } }
				: {};

		// Checkouts first: a [bundles.<n>] that points at a checkout's bundle narrows its access instead of declaring a second bundle.
		const checkouts: Array<CheckoutEntry> = [];
		const checkoutDrafts: Array<Draft> = [];
		const consumed = new Set<string>();
		/** Whether a table's path is a checkout's bundle by another spelling. */
		const sameDirectory = (named: string, root: string) =>
			Effect.gen(function* () {
				if (named === root) return true;
				const [one, other] = [yield* realOfDeclared(placement, named), yield* realOfDeclared(placement, root)];
				if (one === undefined || other === undefined) return false;
				return (yield* diskIdentity(one)) === (yield* diskIdentity(other));
			});
		// A failure to read what a checkout controls (its directory, its root config, its discovery walk) means its
		// content cannot be judged: a finding, never a failed command (a checkout must not make every run exit 3).
		// The same words reach the checkout's own entry (`bundlesProblem`), so a front end that lists checkouts can say why one
		// contributes no bundles without reading the set's findings.
		const problems = new Map<string, string>();
		const problemIssue = (name: string, file: string, message: string) => {
			problems.set(name, message);
			return severityIssue(consumerConfig, "bundle-config-invalid", file, message);
		};
		const unreadableIssue = (name: string, file: string, error: unknown) =>
			problemIssue(
				name,
				file,
				`checkout "${name}": ${file} could not be read (${ErrorText.describe(error)}), so the bundles of checkout "${name}" were not resolved`,
			);
		/**
		 * The bundle each code repository has at home, by checkout: nothing here writes it, whichever table of the project names
		 * it. `unknown` when the repository's config could not be read, so any bundle in it may be the one.
		 */
		const codeBundles = new Map<
			string,
			{ readonly root: string; readonly governedBy?: NonNullable<RepositoryDraft["governedBy"]> } | "unknown"
		>();
		/** Whether a bundle path the project's own config writes lands in the directory `real`. */
		const leadsInto = (real: string) =>
			Effect.gen(function* () {
				const written = [
					...(describesOwnBundle(resolved) ? [resolved.bundleRoot] : []),
					...Object.values(declared.bundles ?? {}).map((table) => path.resolve(projectRoot, table.path)),
				];
				for (const target of written) {
					const at = yield* realOfDeclared(placement, target);
					if (at !== undefined && withinRoot(real, at, path)) return true;
				}
				return false;
			});
		/** `draft` as a code repository's own bundle when it is that bundle, or lies inside or around it, under another table. */
		const asCodeRepository = (draft: Draft) =>
			Effect.gen(function* () {
				if (Option.isSome(draft.codeRepository) || Option.isSome(draft.blocked) || Option.isNone(draft.real))
					return draft;
				const mine = yield* idsAbove(draft.real.value);
				for (const name of draft.within) {
					const held = codeBundles.get(name);
					if (held === undefined) continue;
					if (held === "unknown") return { ...draft, codeRepository: Option.some({ automatic: false }) };
					const real = yield* realOfDeclared(placement, held.root);
					if (real === undefined) continue;
					const theirs = yield* idsAbove(real);
					if (!mine.includes(theirs[0] ?? "") && !theirs.includes(mine[0] ?? "")) continue;
					const governedBy = mine[0] === theirs[0] ? held.governedBy : undefined;
					return {
						...draft,
						codeRepository: Option.some({ automatic: false, ...(governedBy === undefined ? {} : { governedBy }) }),
					};
				}
				return draft;
			});
		/** Why a present checkout gives no bundle, for {@link CheckoutEntry.noBundles}. */
		const noBundles = new Map<string, string>();
		/**
		 * What a checkout that is no knowledge repository gives. With no list: the bundle its project config names, and
		 * nothing where a `[bundles]` table points at the same directory, since that table is its declaration. With a list:
		 * each name is a directory with a config of its own, else that bundle when the name is its name or its directory, else
		 * a directory. A config that could not be read names nothing: only the listed directories with a config of their own stay.
		 */
		const repositoryCandidates = (
			checkoutName: string,
			dir: string,
			listed: ReadonlyArray<string> | undefined,
			answer: RepositoryConfigAnswer,
			bundle: RepositoryBundle | undefined,
		) =>
			Effect.gen(function* () {
				const direct = (listed ?? []).map((n): Candidate => ({ name: n, root: path.join(dir, n) }));
				const governsItself = ({ root }: Candidate) =>
					Effect.map(
						resolveBoundary({ target: path.join(root, GOVERNING_FILE), anchors, checkouts: known }),
						(placed) => placed._tag !== "absent",
					);
				if (answer._tag === "Problem") return yield* Effect.filter(direct, governsItself);
				if (answer._tag !== "Found" || bundle === undefined) return direct;
				const { found } = answer;
				const own = (name: string, automatic: boolean): Candidate => ({
					name,
					root: bundle.root,
					codeRepository: {
						automatic,
						...(bundle.ownConfig ? {} : { governedBy: { projectRoot: dir, found } }),
						...(bundle.outside === undefined ? {} : { outside: { path: bundle.outside, file: found.file } }),
					},
				});
				const called = bundle.name ?? checkoutName;
				if (listed !== undefined) {
					return yield* Effect.forEach(direct, (candidate) =>
						Effect.gen(function* () {
							if (candidate.root === bundle.root) return bundle.standalone ? candidate : own(candidate.name, false);
							if (candidate.name !== called || (yield* governsItself(candidate))) return candidate;
							return bundle.standalone ? { ...candidate, root: bundle.root } : own(candidate.name, false);
						}),
					);
				}
				// A directory outside the repository is not this repository's to name: whatever the project has there stays its own.
				if (bundle.outside === undefined) {
					for (const table of Object.values(declared.bundles ?? {})) {
						if (yield* sameDirectory(path.resolve(projectRoot, table.path), bundle.root)) return [];
					}
				}
				return [own(called, true)];
			});
		for (const { name, checkout, dir } of declaredCheckouts) {
			const placedFirst = placedCheckouts.get(name) as Boundary;
			const listed =
				placedFirst._tag === "resolved" ? yield* Effect.result(hasEntries(fs, placedFirst.real)) : undefined;
			const placed: Boundary =
				listed?._tag === "Failure" ? { _tag: "leaves", checkout: name, link: dir, reason: "unreadable" } : placedFirst;
			const real = placed._tag === "resolved" ? placed.real : undefined;
			const present = listed?._tag === "Success" && listed.success;
			const access = accessOf(name);
			const declaredIn = origin("checkouts", name);
			const purpose = purposeOf(name);
			const localKeys = Object.keys(tableEntry(Option.getOrUndefined(resolved.localConfig)?.checkouts, name) ?? {});
			const entry: Omit<CheckoutEntry, "contribute"> = {
				name,
				repo: normalised(checkout.repo),
				path: dir,
				...(placed._tag === "leaves" ? {} : { real: placed.real }),
				kind: checkout.kind ?? "path",
				...(localKeys.length > 0 ? { localKeys } : {}),
				access,
				...(inPrivateCheckout([name, ...(placed._tag === "leaves" ? [] : placed.within)])
					? { private: true as const }
					: {}),
				state: placed._tag === "leaves" ? "invalid" : present ? "present" : "not-mounted",
				declaredIn,
				purpose,
				repoRaw: checkout.repo,
				url: Option.fromNullishOr(checkout.url),
				branch: Option.fromNullishOr(checkout.branch),
				managed: (checkout.kind ?? "path") !== "path",
				bundles: Option.fromNullishOr(checkout.bundles),
				layout: Option.fromNullishOr(checkout.layout),
				startHere: Option.fromNullishOr(checkout.start_here),
			};
			if (placed._tag === "leaves") {
				checkouts.push({ ...entry, contribute: Option.none() });
				issues.push(
					...severityIssue(
						consumerConfig,
						"bundle-config-invalid",
						dir,
						placed.reason === "link"
							? `checkout "${name}": its path goes through a link stored in checkout "${placed.checkout}" that leaves the checkout (${placed.link}), or one that cannot be resolved, so checkout "${name}" was not used and none of its bundles were resolved`
							: `checkout "${name}": its path goes through a path inside checkout "${placed.checkout}" that cannot be read (${placed.link}), so containment cannot be proved; checkout "${name}" was not used and none of its bundles were resolved`,
					),
				);
				continue;
			}

			// A checkout is another repository's content: its root config is placed by the rule before it is read.
			let contribute: ContributeConfig | undefined;
			let candidates: ReadonlyArray<Candidate> = (checkout.bundles ?? []).map((n) => ({
				name: n,
				root: path.join(dir, n),
			}));
			let isSet = false;
			let rootAnswer: ConfigRead | undefined;
			const rootConfigFile = path.join(dir, GOVERNING_FILE);
			const rootPlaced =
				present && real !== undefined
					? yield* resolveBoundary({ target: rootConfigFile, anchors, checkouts: known })
					: undefined;
			if (
				real !== undefined &&
				rootPlaced !== undefined &&
				(rootPlaced._tag === "leaves" || (rootPlaced._tag === "resolved" && !withinRoot(real, rootPlaced.real, path)))
			) {
				candidates = [];
				codeBundles.set(name, "unknown");
				issues.push(
					...problemIssue(
						name,
						rootConfigFile,
						`checkout "${name}": its okfit.toml is a link that leaves the checkout (${rootPlaced._tag === "leaves" ? rootPlaced.link : rootConfigFile}), so it was not read; the bundles of checkout "${name}" were not resolved`,
					),
				);
			} else if (rootPlaced?._tag === "resolved") {
				const rootRead = yield* Effect.result(
					Effect.flatMap(fileExists(fs, rootConfigFile), (exists) =>
						exists ? Effect.map(read(rootConfigFile), Option.some) : Effect.succeed(Option.none<ConfigRead>()),
					),
				);
				const rootConfig: ConfigRead | undefined =
					rootRead._tag === "Success" ? Option.getOrUndefined(rootRead.success) : undefined;
				if (rootRead._tag === "Failure") {
					candidates = [];
					codeBundles.set(name, "unknown");
					issues.push(...unreadableIssue(name, rootConfigFile, rootRead.failure));
				} else if (rootConfig === undefined) {
					// no root config: `bundles = [...]` names directories directly
				} else if (!rootConfig.ok) {
					// The checkout's own config is the only way to know which bundles it holds: resolve none of them.
					candidates = [];
					codeBundles.set(name, "unknown");
					issues.push(
						...problemIssue(
							name,
							rootConfigFile,
							`${rootConfig.message}; the bundles of checkout "${name}" were not resolved`,
						),
					);
				} else if (rootConfig.config.bundle_set !== undefined) {
					isSet = true;
					// The checkout's own globs and tree drive its walk: a glob that does not compile or a walk that fails is
					// that checkout's finding, not a set that cannot exist.
					const globs = rootConfig.config.bundle_set.discover;
					const broken = yield* Effect.findFirst(globs, (glob) =>
						Effect.map(Effect.result(GlobPattern.compile(glob)), (compiled) => compiled._tag === "Failure"),
					);
					const walked = Option.isSome(broken)
						? undefined
						: yield* Effect.result(discover(dir, globs, { anchors, checkouts: known }));
					const discovered = walked?._tag === "Success" ? walked.success : { bundles: [], rejected: [] };
					if (Option.isSome(broken)) {
						issues.push(
							...problemIssue(
								name,
								rootConfigFile,
								`checkout "${name}": the discovery pattern ${JSON.stringify(broken.value)} in its root config ${rootConfigFile} does not compile, so the bundles of checkout "${name}" were not resolved`,
							),
						);
					} else if (walked?._tag === "Failure") {
						issues.push(...unreadableIssue(name, dir, walked.failure));
					}
					issues.push(...rejectedIssues(consumerConfig, discovered.rejected));
					const wanted = checkout.bundles;
					// A listed name discovery did not find is not mounted: the direct-naming fallback is for a checkout
					// that declares no bundle_set.
					candidates =
						wanted === undefined
							? discovered.bundles
							: wanted.map(
									(n): Candidate =>
										discovered.bundles.find((d) => d.name === n) ?? {
											name: n,
											root: path.join(dir, n),
											unfound: true,
										},
								);
				}
				rootAnswer = rootConfig;
				if (rootConfig?.ok === true) contribute = rootConfig.config.contribute;
				if (rootConfig !== undefined && real !== undefined) yield* walk.remember(real, rootConfig);
			}
			if (present && isSet && !problems.has(name) && checkout.bundles === undefined && candidates.length === 0) {
				noBundles.set(name, `the [bundle_set] of its ${GOVERNING_FILE} finds no bundle`);
			}
			// Not a knowledge repository: the bundle it has at home, through the project config it uses there. `bundles = []`
			// turns it down, but a path of the project's own config that leads into the checkout still has to be judged by it. So
			// has a bundle the project's own discovery finds there; a config that cannot be read is then no finding of its own.
			const turnedDown = checkout.bundles?.length === 0;
			if (present && real !== undefined && !isSet && !problems.has(name)) {
				const judged = !turnedDown || (yield* leadsInto(real));
				const looked = yield* Effect.result(
					Effect.gen(function* () {
						const answer = yield* repositoryConfig({
							checkout: name,
							dir,
							real,
							root: rootAnswer,
							anchors,
							checkouts: known,
							read,
						});
						if (answer._tag !== "Found") return { answer, bundle: undefined };
						const { found } = answer;
						return { answer, bundle: yield* repositoryBundle({ found, dir, anchors, checkouts: known }) };
					}),
				);
				if (looked._tag === "Failure") {
					candidates = [];
					codeBundles.set(name, "unknown");
					if (judged) issues.push(...unreadableIssue(name, dir, looked.failure));
				} else {
					const { answer, bundle } = looked.success;
					if (answer._tag === "Problem") {
						codeBundles.set(name, "unknown");
						if (judged) issues.push(...problemIssue(name, answer.file, answer.message));
					} else if (
						answer._tag === "Found" &&
						bundle !== undefined &&
						bundle.outside === undefined &&
						!bundle.standalone
					) {
						codeBundles.set(name, {
							root: bundle.root,
							...(bundle.ownConfig ? {} : { governedBy: { projectRoot: dir, found: answer.found } }),
						});
					}
					candidates = turnedDown ? [] : yield* repositoryCandidates(name, dir, checkout.bundles, answer, bundle);
					if (candidates.length === 0 && bundle === undefined && !turnedDown && answer._tag !== "Problem") {
						noBundles.set(
							name,
							answer._tag === "Found"
								? `its ${answer.found.name} has no [bundle] table`
								: `it holds no okfit config (looked for ${PROJECT_CONFIG_LIST})`,
						);
					}
				}
			}
			checkouts.push({ ...entry, contribute: Option.fromNullishOr(contribute) });
			for (const candidate of candidates) {
				let bundleAccess = access;
				let readOnlyTable = false;
				for (const [key, direct] of Object.entries(declared.bundles ?? {})) {
					if (
						key === candidate.name &&
						candidate.codeRepository?.outside === undefined &&
						(yield* sameDirectory(path.resolve(projectRoot, direct.path), candidate.root))
					) {
						consumed.add(key);
						if (direct.access !== undefined) bundleAccess = narrower(access, direct.access);
						readOnlyTable = direct.access === "read";
					}
				}
				checkoutDrafts.push(
					yield* place(
						draftOf({
							name: candidate.name,
							root: candidate.root,
							access: bundleAccess,
							declaredIn,
							checkout: Option.some(name),
							purpose,
							declaration: `[checkouts.${name}] bundle "${candidate.name}" at ${candidate.root}`,
							mounted: true,
							readOnlyTable,
							...(candidate.unfound === true
								? {
										blocked: Option.some({
											state: "not-mounted" as const,
											absence: "not-discovered" as const,
											issues: [],
										}),
									}
								: {}),
							...(candidate.codeRepository === undefined
								? {}
								: { codeRepository: Option.some(candidate.codeRepository) }),
							...(candidate.codeRepository?.outside === undefined
								? {}
								: {
										blocked: Option.some({
											state: "invalid" as const,
											issues: severityIssue(
												consumerConfig,
												"bundle-config-invalid",
												candidate.codeRepository.outside.file,
												`bundle "${candidate.name}" of checkout "${name}": its config puts it outside the repository (path = ${JSON.stringify(candidate.codeRepository.outside.path)}), so it was not loaded`,
											),
										}),
									}),
						}),
					),
				);
			}
		}

		/**
		 * The checkouts' bundles that fit beside `declaredDrafts`. A repository's bundle nobody asked for by name must not
		 * make a set that cannot exist out of a config that worked: it takes its checkout's name when its own is taken, and is
		 * left out, with the reason on its checkout, when that is taken too or it shares or nests a directory with another.
		 */
		const fitting = (declaredDrafts: ReadonlyArray<Draft>, found: ReadonlyArray<Draft>) =>
			Effect.gen(function* () {
				const givesWay = (draft: Draft) => Option.exists(draft.codeRepository, ({ automatic }) => automatic);
				const kept = [...declaredDrafts, ...found.filter((draft) => !givesWay(draft))];
				const out = new Map<Draft, Draft>();
				for (const draft of found.filter(givesWay)) {
					const checkoutName = Option.getOrElse(draft.checkout, () => draft.name);
					// A checkout's name is the project's word for that checkout: another repository's config does not take it.
					const free = (candidate: string) =>
						!kept.some((other) => other.name === candidate) &&
						(candidate === checkoutName || !declaredCheckouts.some((other) => other.name === candidate));
					const name = [draft.name, checkoutName].find(free);
					const overlap = yield* overlapOf(draft, kept);
					const why =
						overlap ?? (name === undefined ? `another bundle is called ${JSON.stringify(checkoutName)}` : undefined);
					if (why !== undefined || name === undefined) {
						noBundles.set(checkoutName, `its bundle at ${draft.root} was left out: ${why}`);
						continue;
					}
					const fits = { ...draft, name };
					kept.push(fits);
					out.set(draft, fits);
				}
				return found.flatMap((draft) =>
					givesWay(draft) ? Option.toArray(Option.fromUndefinedOr(out.get(draft))) : [draft],
				);
			});
		/** How `draft` shares a directory with one of `others`, or lies inside or around it, as a clause; `undefined` when it does neither. */
		const overlapOf = (draft: Draft, others: ReadonlyArray<Draft>) =>
			Effect.gen(function* () {
				if (Option.isNone(draft.real) || !(yield* isDirectory(fs, draft.real.value))) return undefined;
				const mine = yield* idsAbove(draft.real.value);
				for (const other of others) {
					if (Option.isSome(other.blocked) || Option.isNone(other.real)) continue;
					if (!(yield* isDirectory(fs, other.real.value))) continue;
					const theirs = yield* idsAbove(other.real.value);
					const named = `bundle ${JSON.stringify(other.name)}`;
					if (mine[0] === theirs[0]) return `it is ${named} already`;
					if (mine.includes(theirs[0] ?? "")) return `it lies inside ${named}`;
					if (theirs.includes(mine[0] ?? "")) return `${named} lies inside it`;
				}
				return undefined;
			});
		/** What the disk calls the directory `from`, then each one above it. */
		const idsAbove = (from: string) =>
			Effect.gen(function* () {
				const ids: Array<string> = [];
				for (let at = from; ; at = path.dirname(at)) {
					ids.push(yield* diskIdentity(at));
					if (path.dirname(at) === at) return ids;
				}
			});

		// Every other bundle root is placed by the same rule, the consumer's own [bundle] included: a root a checkout's
		// link leads out of is invalid whoever named it, and one inside a checkout takes that checkout's access, which an
		// entry may narrow and never widen. A root no checkout contains stays the consumer's own, trusted.
		const drafts: Array<Draft> = [];
		const ownPluginIssues = pluginIssues({
			problems: resolved.pluginProblems,
			consumer: resolved.config,
			own: resolved.config,
			fileOf: (plugin) => (plugin === undefined ? profileFileOf(resolved) : pluginFileOf(resolved, plugin)),
		});
		const own: Draft | undefined = describesOwnBundle(resolved)
			? yield* asCodeRepository(yield* place(ownDraft(resolved, path)))
			: undefined;
		if (own !== undefined) drafts.push(own);
		else issues.push(...unknownKeyIssues(resolved), ...ownPluginIssues);
		for (const [name, direct] of Object.entries(declared.bundles ?? {})) {
			if (consumed.has(name)) continue;
			drafts.push(
				yield* place(
					draftOf({
						name,
						root: path.resolve(projectRoot, direct.path),
						access: direct.access ?? "read-write",
						declaredIn: origin("bundles", name),
						declaration: `[bundles.${name}]`,
						mounted: true,
						readOnlyTable: direct.access === "read",
					}),
				),
			);
		}
		if (declared.bundle_set !== undefined) {
			const discovered = yield* discover(
				projectRoot,
				declared.bundle_set.discover,
				known.length === 0 ? undefined : { anchors, checkouts: known },
			);
			issues.push(...rejectedIssues(consumerConfig, discovered.rejected));
			for (const found of discovered.bundles) {
				drafts.push(
					yield* place(
						draftOf({
							name: found.name,
							root: found.root,
							access: "read-write",
							declaredIn: origin("bundle_set"),
							declaration: `[bundle_set] discovered "${found.name}" at ${found.root}`,
						}),
					),
				);
			}
		}
		const fitted = yield* fitting(drafts, checkoutDrafts);
		for (const draft of [...drafts.splice(0), ...fitted]) drafts.push(yield* asCodeRepository(draft));

		// Duplicates: one name, or one real path (only for roots that exist), and one bundle inside another.
		const byName = new Map<string, Array<Draft>>();
		for (const draft of drafts) byName.set(draft.name, [...(byName.get(draft.name) ?? []), draft]);
		for (const [name, group] of byName) {
			if (group.length > 1) {
				return yield* new BundleSetConfigError({
					reason: `bundle name "${name}" is declared more than once`,
					declarations: group.map((d) => d.declaration),
					holders: group.map((d) => ({
						...(Option.isSome(d.checkout) ? { checkout: d.checkout.value } : {}),
						path: d.root,
					})),
				});
			}
		}
		// A blocked draft is never stat'ed: its root may lead out of its checkout. The rest compare by the real path the
		// rule placed them at.
		const byDirectory = new Map<string, { readonly real: string; readonly group: Array<Draft> }>();
		for (const draft of drafts) {
			if (Option.isSome(draft.blocked) || Option.isNone(draft.real)) continue;
			const real = draft.real.value;
			if (!(yield* isDirectory(fs, real))) continue;
			// By what the disk calls it: two spellings of one directory are one bundle declared twice.
			const id = yield* diskIdentity(real);
			const held = byDirectory.get(id);
			if (held === undefined) byDirectory.set(id, { real, group: [draft] });
			else held.group.push(draft);
		}
		for (const { real, group } of byDirectory.values()) {
			if (group.length > 1) {
				return yield* new BundleSetConfigError({
					reason: `bundles share one directory (${real})`,
					declarations: group.map((d) => d.declaration),
				});
			}
		}
		// Bundles may not be nested, whatever their access: the outer one loads the inner one's files as its own
		// concepts, so a read-only inner bundle would be written through the outer one. Siblings are not nested.
		for (const {
			real: inner,
			group: [innerDraft],
		} of byDirectory.values()) {
			for (let at = path.dirname(inner); byDirectory.size > 1; at = path.dirname(at)) {
				const outer = byDirectory.get(yield* diskIdentity(at));
				const [outerDraft] = outer?.group ?? [];
				if (outer !== undefined && innerDraft !== undefined && outerDraft !== undefined) {
					return yield* new BundleSetConfigError({
						reason: `bundles may not be nested: bundle "${innerDraft.name}" lies inside bundle "${outerDraft.name}" (${inner} is inside ${outer.real}); move one of them`,
						declarations: [outerDraft.declaration, innerDraft.declaration],
					});
				}
				if (path.dirname(at) === at) break;
			}
		}

		// A code repository's bundle is written there, with that repository's own checks and review: never from here.
		const codeRepositories = new Set(
			drafts.flatMap((draft) => (Option.isSome(draft.codeRepository) ? Option.toArray(draft.checkout) : [])),
		);
		/** The checkouts that hold a bundle which is no code repository's own, so there may be something to submit in them. */
		const otherwise = new Set(
			drafts.flatMap((draft) => (Option.isNone(draft.codeRepository) ? Option.toArray(draft.checkout) : [])),
		);
		for (const name of codeRepositories) {
			if (accessOf(name) !== "read-write") continue;
			const localFile = resolved.sources.find((source) => source.tier === "local")?.path;
			const inLocal =
				tableEntry<{ readonly access?: Access }>(Option.getOrUndefined(resolved.localConfig)?.checkouts, name)
					?.access !== undefined;
			const file = (inLocal ? localFile : undefined) ?? resolved.configPath ?? "";
			issues.push(
				...severityIssue(
					consumerConfig,
					"config-misplaced-key",
					file,
					`access = "read-write" of checkout "${name}" in ${file} does not reach its bundle: the checkout is a code repository, whose bundle is read-only wherever it is mounted; change the bundle in that repository`,
				),
			);
		}

		const presentCheckouts = checkouts.flatMap((c): ReadonlyArray<PresentRepository> => {
			const placed = placedCheckouts.get(c.name);
			return c.state === "present" && placed?._tag === "resolved"
				? [{ repo: c.repo, dir: c.path, real: placed.real }]
				: [];
		});
		// Read every bundle's governing config first: whether git is asked about the consumer's repository depends on them.
		const governings = new Map<Draft, Governing>();
		// One warning per unknown profile name in one resolution: the project's own name was told when its config was resolved.
		const warned = new Set<string>();
		const ownProfile = declared.bundle?.profile;
		if (typeof ownProfile === "string" && ownProfile !== "none" && Option.isNone(resolved.profile))
			warned.add(ownProfile);
		const defaultGoverning = yield* mergeWithProfile({ extensions: {} }, undefined, warned);
		const ownCode = codeFor(resolved, []);
		const projectPlugins: ProjectPlugins = {
			declared: declared.plugins ?? {},
			scope: yield* pluginScopeAt(resolved.configRoot, resolved.workingRepository, { run: true }),
		};
		for (const draft of drafts) {
			if (draft === own) continue;
			const innermost = draft.within.at(-1);
			// A bundle outside every declared checkout is the consumer's own unless a repository of its own holds it (a gitignored
			// clone, an undeclared submodule): naming a directory as a bundle is not trusting that repository's code.
			const nested =
				innermost === undefined &&
				(ownCode.code === "run" || ownCode.held?.reason === "ungranted") &&
				Option.isSome(draft.real)
					? yield* nestedRepositoryOf(draft.real.value, resolved.workingRepository)
					: undefined;
			const code =
				innermost !== undefined
					? codeFor(resolved, draft.within)
					: nested === undefined
						? ownCode
						: {
								code: "untrusted" as const,
								held: heldFor(
									"nested-repository",
									`the bundle lies in a nested git repository (${untrustedLine(path.basename(nested))}) that is not the working repository, and no declared checkout with trusted = true holds it (declare the repository under [checkouts] and trust it to run its profile's code)`,
								),
							};
			const { real } = draft;
			const mayRun = Effect.gen(function* () {
				const holding =
					innermost === undefined && Option.isSome(real)
						? yield* nestedRepositoryOf(real.value, resolved.workingRepository)
						: undefined;
				return pluginRun({
					off: resolved.pluginsOff,
					within: draft.within,
					trusted: resolved.trustedCheckouts,
					nested: holding === undefined ? undefined : path.basename(holding),
				});
			});
			governings.set(
				draft,
				Option.isSome(draft.blocked) || Option.isNone(draft.real)
					? {
							state: Option.isSome(draft.blocked) ? draft.blocked.value.state : "not-mounted",
							...(Option.isNone(draft.blocked)
								? { absence: "absent" as const }
								: draft.blocked.value.absence === undefined
									? {}
									: { absence: draft.blocked.value.absence }),
							...defaultGoverning,
							held: undefined,
							grant: null,
							configPath: undefined,
							issues: Option.isSome(draft.blocked) ? draft.blocked.value.issues : [],
						}
					: innermost === undefined
						? yield* readGoverning(read, draft.root, draft.real.value, {
								issueConfig: consumerConfig,
								// The consumer's own repository holds it: its profile code is the consumer's to run, unless its config says no.
								profileScope: {
									confineRoot: projectRoot,
									code: code.code,
									owner: resolved.codeOwner,
									grant: resolved.grant,
								},
								withheld: code.held,
								pluginRun: mayRun,
								projectPlugins,
								gitRoot: resolved.workingRepository,
								warned,
							})
						: // A read the checkout makes fail (an unreadable directory or config) cannot be judged: the bundle is
							// invalid with the finding and the rest of the set goes on.
							yield* readGoverning(read, draft.root, draft.real.value, {
								issueConfig: consumerConfig,
								untrusted: { checkout: innermost, bundle: draft.name, checkouts: known },
								governedBy: Option.getOrUndefined(draft.codeRepository)?.governedBy,
								// A checkout's profile is another repository's: it stays inside that repository, and its code runs only
								// when the consumer's own config trusts the checkout and allows profile code.
								profileScope: {
									confineRoot: known.find((c) => c.name === innermost)?.real ?? draft.real.value,
									code: code.code,
									owner: resolved.codeOwner,
									grant: resolved.grant,
								},
								withheld: code.held,
								pluginRun: mayRun,
								projectPlugins,
								gitRoot: known.find((c) => c.name === innermost)?.real,
								warned,
							}).pipe(
								Effect.catch(() =>
									Effect.succeed<Governing>({
										state: "invalid",
										...defaultGoverning,
										held: undefined,
										grant: null,
										configPath: undefined,
										issues: escapeIssue(
											consumerConfig,
											{ checkout: innermost, bundle: draft.name },
											draft.root,
											"directory",
											draft.root,
											"unreadable",
										),
									}),
								),
							),
			);
		}
		// A bundle's own config can only narrow it, and binds a project that mounts it. One that was refused, or could not be
		// read, may hold a ceiling nobody can see, so it holds one.
		const ceilingOf = (
			draft: Draft,
		): Effect.Effect<
			{ readonly ceiling: BundleCeiling; readonly root?: string } | undefined,
			never,
			FileSystem.FileSystem | Path.Path
		> =>
			Effect.gen(function* () {
				const governing = governings.get(draft);
				const blocked = Option.getOrUndefined(draft.blocked)?.state;
				const stated =
					governing?.state === "invalid" || blocked === "invalid" ? ("unread" as const) : governing?.ceiling;
				const governedByRepository = Option.exists(draft.codeRepository, ({ governedBy }) => governedBy !== undefined);
				if (!governedByRepository && stated !== undefined && (yield* ceilingBinds(walk, draft)))
					return { ceiling: stated };
				if (blocked !== undefined || Option.isNone(draft.real)) return undefined;
				// Its own config is read already, but for the project's `[bundle]`, whose okfit.toml nothing else reads.
				const { value: real } = draft.real;
				const held = yield* walk.above(real, { skipFirst: draft !== own });
				if (held === undefined) return undefined;
				return held.root === real ? { ceiling: held.ceiling } : held;
			});
		const governed = [
			...(own === undefined ? [] : [resolved.config]),
			...[...governings.values()].map((g) => g.config),
		];
		const needsOwnRepository = governed.some((config) =>
			Object.values(config.references ?? {}).some(
				(reference) => !presentCheckouts.some((c) => RepoIdentity.equals(c.repo, normalised(reference.repo))),
			),
		);
		const repo = yield* ownRepository(resolved, needsOwnRepository);

		const spelled = yield* diskSpelling(projectRoot);
		const rootsOf = (draft: Draft) =>
			Effect.map(
				Option.isSome(draft.blocked) || Option.isNone(draft.real) ? Effect.succeed(undefined) : spelled(draft.root),
				(spelledRoot) => ({
					root: draft.root,
					...(Option.isSome(draft.real) ? { realRoot: draft.real.value } : {}),
					...(spelledRoot === undefined ? {} : { spelledRoot }),
				}),
			);
		const bundleDirectories = drafts.flatMap((draft) => [draft.root, ...Option.toArray(draft.real)]);
		const directoriesOf = (wanted: (checkout: CheckoutEntry) => boolean): ReadonlyArray<string> =>
			checkouts
				.filter(wanted)
				.flatMap(({ path: declaredPath, real }) => [declaredPath, ...(real === undefined ? [] : [real])]);
		const privateDirectories = directoriesOf((checkout) => checkout.private === true);
		const managedDirectories = directoriesOf((checkout) => checkout.kind !== "path");
		const bundles: Array<BundleEntry> = [];
		let ownEntry: BundleEntry | undefined;
		// A bundle in no declared checkout is the project's own unless a repository of its own holds it, as for its code.
		const standingIn = (draft: (typeof drafts)[number]) =>
			Effect.gen(function* () {
				const elsewhere =
					draft.within.length > 0 ||
					(Option.isSome(draft.real) &&
						(yield* nestedRepositoryOf(draft.real.value, resolved.workingRepository)) !== undefined);
				if (!elsewhere) return "own" as const;
				const trusted =
					draft.within.length > 0 && draft.within.every((name) => resolved.trustedCheckouts.includes(name));
				return trusted ? ("trusted" as const) : ("untrusted" as const);
			});
		for (const draft of drafts) {
			const holder = yield* ceilingOf(draft);
			const ceiling = holder?.ceiling;
			const privacy = privacyOf(draft);
			const accessFields = {
				access: ceiling === undefined && Option.isNone(draft.codeRepository) ? draft.access : "read",
				...(draft.readOnlyBy.length > 0 ? { readOnlyBy: draft.readOnlyBy } : {}),
				...(draft.readOnlyTable ? { readOnlyTable: true as const } : {}),
				...(draft.unmanagedCheckout === undefined ? {} : { unmanagedCheckout: draft.unmanagedCheckout }),
				...(ceiling === undefined ? {} : { ceiling }),
				...(holder?.root === undefined ? {} : { ceilingRoot: holder.root }),
				ceilingScope,
				...privacy,
				citedScope: {
					bundles: bundleDirectories,
					withheld: privacy.private === undefined ? privateDirectories : [],
					managed: managedDirectories,
				},
			} satisfies Partial<BundleEntry>;
			if (draft === own) {
				const ownState = yield* placedState(fs, draft);
				const standing = yield* standingIn(draft);
				ownEntry = {
					name: draft.name,
					...(yield* rootsOf(draft)),
					projectRoot,
					config: resolved.config,
					...(ruleModules.length === 0 ? {} : { ruleModules }),
					profile: resolved.profile,
					profileName: resolved.profileName,
					profileProse: resolved.profileProse,
					profileSources: resolved.profileSources,
					composition: resolved.composition,
					...standingOf({
						profile: resolved.profile,
						hold: resolved.codeHold === undefined ? undefined : heldOf(resolved.codeHold),
						digestMatches: resolved.profileDigestMatches,
						grant: resolved.grant,
					}),
					configPath: resolved.configPath,
					...accessFields,
					state: ownState,
					...(ownState === "not-mounted" ? { absence: "absent" as const } : {}),
					...(Option.isSome(draft.codeRepository) ? { repositoryBundle: true as const } : {}),
					declaredIn: "project",
					checkout: draft.checkout,
					...(standing === "own" ? {} : { secretsPolicy: { projectRoot, config: resolved.config, standing } }),
					purpose: draft.purpose,
					references: yield* referencesOf(resolved.config, project, repo, presentCheckouts, known),
					issues: [
						...(Option.isSome(draft.blocked) ? draft.blocked.value.issues : []),
						...profileIssues(resolved.config, profileFileOf(resolved), resolved.profileFindings),
						...skippedIssues(resolved.config, profileFileOf(resolved), resolved.profile, resolved.codeHold),
						...ownPluginIssues,
					],
				};
				bundles.push(ownEntry);
				continue;
			}
			const governing = governings.get(draft);
			if (governing === undefined) continue;
			bundles.push({
				name: draft.name,
				...(yield* rootsOf(draft)),
				projectRoot: Option.getOrUndefined(draft.codeRepository)?.governedBy?.projectRoot ?? draft.root,
				config: governing.config,
				profile: governing.profile,
				profileName: governing.profileName,
				profileProse: governing.profileProse,
				profileSources: governing.profileSources,
				composition: governing.composition,
				held: governing.held,
				grant: governing.grant,
				configPath: governing.configPath,
				...accessFields,
				state: governing.state,
				...(governing.absence === undefined ? {} : { absence: governing.absence }),
				...(Option.isSome(draft.codeRepository) ? { repositoryBundle: true as const } : {}),
				declaredIn: draft.declaredIn,
				checkout: draft.checkout,
				secretsPolicy: { projectRoot, config: consumerConfig, standing: yield* standingIn(draft) },
				purpose: draft.purpose,
				references: yield* referencesOf(governing.config, project, repo, presentCheckouts, known),
				issues: governing.issues,
			});
		}

		return {
			projectRoot,
			repo,
			bundles,
			own: Option.fromNullishOr(ownEntry),
			checkouts: yield* Effect.forEach(checkouts, (entry) =>
				Effect.gen(function* () {
					const problem = problems.get(entry.name);
					const none = noBundles.get(entry.name);
					const spelledPath = entry.state === "present" ? yield* spelled(entry.path) : undefined;
					return {
						...entry,
						...(spelledPath === undefined ? {} : { spelledPath }),
						...(problem === undefined ? {} : { bundlesProblem: problem }),
						...(none === undefined ? {} : { noBundles: none }),
						...(codeRepositories.has(entry.name) && !otherwise.has(entry.name)
							? { codeRepository: true as const }
							: {}),
					};
				}),
			),
			config: consumerConfig,
			...(ruleModules.length === 0 ? {} : { ruleModules }),
			sources: resolved.sources,
			issues,
		};
	}).pipe(Effect.withSpan("BundleSet.resolve"));

/**
 * Whether `entry` is a mounted code repository's own bundle ({@link BundleEntry.repositoryBundle}) and not the bundle of the
 * project at `projectRoot` itself: its state is that repository's concern, so it neither fails a run over the set nor
 * competes with the project's bundles for an id.
 *
 * @public
 */
export const belongsToCodeRepository = (projectRoot: string, entry: BundleEntry): boolean =>
	entry.repositoryBundle === true && entry.projectRoot !== projectRoot;

/**
 * Picks the bundles a command acts on: every one when `name` is `None`, else the one named.
 *
 * @public
 */
export const selectBundles = (
	set: BundleSet,
	name: Option.Option<string>,
): Effect.Effect<ReadonlyArray<BundleEntry>, UnknownBundleError> =>
	Option.match(name, {
		onNone: () => Effect.succeed(set.bundles),
		onSome: (wanted) => {
			const found = set.bundles.filter((b) => b.name === wanted);
			return found.length > 0
				? Effect.succeed(found)
				: Effect.fail(new UnknownBundleError({ name: wanted, declared: set.bundles.map((b) => b.name) }));
		},
	});
