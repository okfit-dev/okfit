import type { NotARepositoryError, SparseCheckoutSetResult, SubmoduleState, UnknownRefError } from "@effected/git";
import { Git, GitCommandError, GitRef, GitRemote, Gitmodules, SparseCheckoutState } from "@effected/git";
import { Context, Effect, FileSystem, Layer, Option, Path, Result, Schema } from "effect";
import { scrubText, scrubbedFailureText } from "../failureText.js";
import { REPOSITORY_VARIABLES, refusedRepositoryKeys } from "../provenance/RepositoryGit.js";
import { joinHistory } from "./history.js";

/**
 * One checkout, described as plain git plumbing: where it comes from, where it lives, how it is placed and which part
 * of it is checked out. It knows nothing of bundles or config, so it can be lifted into a shared package.
 *
 * @public
 */
export interface MountSpec {
	/** The submodule's name in `.gitmodules` (a clone ignores it). */
	readonly name: string;
	/** The remote. */
	readonly url: string;
	/**
	 * Absolute, already placed by the boundary resolver: the caller must have confined it (no link out of the project, not
	 * the superproject itself); this module checks its shape, not where it points.
	 */
	readonly path: string;
	readonly kind: "submodule" | "clone";
	/** The superproject root (absolute): where `.gitmodules` and `.git/info/exclude` live. */
	readonly superproject: string;
	/** The files and directories to check out, relative to the checkout's root, and nothing else; `None` is a full checkout. */
	readonly sparse: Option.Option<ReadonlyArray<string>>;
	/** `None` follows the remote's default branch. */
	readonly branch: Option.Option<string>;
}

/**
 * What is at a checkout's path.
 *
 * @remarks
 * `Missing` covers nothing at the path, an empty directory, and (for a submodule) one registered but not initialised.
 * `Directory` is anything else that is not the top of a work tree of its own (a file, a directory holding other
 * things); `file` is set when it is a file. `following` is the remote branch the counts compare against (`""` when none can be named offline); `ahead`
 * and `behind` are against `origin/<following>` as last fetched.
 *
 * @public
 */
export type MountState =
	| {
			readonly _tag: "Missing";
			/**
			 * Submodule only: the module's git directory, relative to the superproject, when one is already there although the
			 * submodule is registered and its path is empty (left by `git submodule deinit`). `mount` never initialises over it.
			 */
			readonly leftoverModule?: string;
	  }
	| {
			readonly _tag: "Directory";
			/** The path holds a regular file (or another non-directory), not a directory: a file is in the way. */
			readonly file?: true;
			/**
			 * The path is a git repository's work tree by its own `.git`, but that repository's config points `core.worktree` at
			 * another directory, so this is not the top of a work tree of its own: nothing is run in it.
			 */
			readonly worktreeElsewhere?: true;
			/** The path has a `.git` of its own that git cannot use (a corrupt one), and no `core.worktree`: nothing is run in it. */
			readonly unusableGit?: true;
	  }
	| {
			readonly _tag: "Repository";
			readonly head: string;
			/** `None`: detached. */
			readonly branch: Option.Option<string>;
			readonly following: string;
			readonly ahead: number;
			readonly behind: number;
			/**
			 * `false` when a branch was named but `origin/<following>` was never fetched: `ahead` and `behind` are 0 because
			 * nothing was compared, not because the checkout is up to date.
			 */
			readonly fetched: boolean;
			/**
			 * Set when this very read followed a fetch of the followed branch that succeeded (`inspect({ fetch: true })`, or a
			 * `mount` / `update` that fetched or cloned it), so `ahead` and `behind` are against the remote as it is now. Absent
			 * otherwise: the counts are then as last fetched.
			 */
			readonly fetchedNow?: boolean;
			/**
			 * Set by `inspect({ fetch: true })` when the remote refused the fetch (an unreachable or missing repository, or
			 * refused credentials): git's refusal as one scrubbed, redacted line. The counts are then as last fetched.
			 */
			readonly fetchProblem?: string;
			/**
			 * Set with `fetched: false` when the followed branch no longer exists on the remote (`origin/HEAD` names a branch
			 * that was deleted, or `spec.branch` names one that never existed): one line naming it.
			 */
			readonly followProblem?: string;
			/**
			 * The checkout's OWN nested submodules whose recorded commit differs from what is checked out in them (a
			 * fast-forward moved the gitlink; okfit never runs git inside a nested repository, so it stays behind). They never
			 * make the checkout `dirty`. Always present from `inspect`, `mount` and `update`.
			 */
			readonly nestedSubmodules?: ReadonlyArray<string>;
			/**
			 * What makes the checkout `dirty`, relative to it and never absolute, in git's own order; an untracked directory that
			 * is itself a git repository reads `inner/ (untracked nested repository)`. Empty when it is not dirty.
			 */
			readonly dirtyPaths?: ReadonlyArray<string>;
			/** Anything staged, unstaged, conflicted or untracked. */
			readonly dirty: boolean;
			/**
			 * Submodule only: the superproject's recorded commit, and whether HEAD differs from it. `staged` is set when the
			 * recorded commit is staged in the superproject's index and differs from what its `HEAD` records (or `HEAD` records
			 * none): a new pin that is not committed yet.
			 */
			readonly pin: Option.Option<{ readonly commit: string; readonly moved: boolean; readonly staged?: boolean }>;
			/**
			 * The URL the checkout is wired to when it names another repository than `spec.url`: its own `origin` (clone and
			 * submodule) or, for a submodule, the `.gitmodules` entry. Credentials are redacted. `Some("")` means the
			 * checkout has no `origin` remote at all.
			 */
			readonly urlMismatch: Option.Option<string>;
			/**
			 * Keys the checkout's OWN git config (local and worktree scope) sets that are not on the list of what git writes
			 * for a checkout (`ALLOWED_KEYS`): a rewrite, proxy, credential helper, filter, program, `include` or any other
			 * setting okfit cannot vouch for. Names only, credentials in a key redacted, never values. Empty for a checkout
			 * okfit made; a checkout with any is left alone.
			 */
			readonly localConfig: ReadonlyArray<string>;
			/** The operation in progress (`merge`, `rebase`, `cherry-pick`, `revert`, `bisect`), from the kit's `workTreeState`. A `git am` reads as `rebase`. */
			readonly operation: Option.Option<string>;
			/**
			 * Submodule only: the superproject registers this submodule but git reports it not initialised, and a repository
			 * is nevertheless at its path (somebody cloned one by hand). `mount` and `update` leave it alone
			 * (`not-initialized`): initialising would run `checkout <pin>` in that repository with its own config.
			 */
			readonly notInitialized?: true;
			/**
			 * With `notInitialized`: the project does not register the path as a submodule at all. okfit never adopts a
			 * repository there (`submodule add` would stage a gitlink at whatever it has checked out): it is left for the
			 * person to add by hand.
			 */
			readonly unregistered?: true;
	  };

/**
 * What a `mount` or `update` did.
 *
 * @public
 */
export type MountAction =
	"added" | "initialized" | "cloned" | "fast-forwarded" | "pinned" | "unchanged" | "skipped" | "unavailable";

/**
 * Why a checkout was left alone.
 *
 * @public
 */
export type MountSkipReason =
	| "dirty"
	| "ahead"
	| "diverged"
	| "other-branch"
	| "detached"
	| "url-mismatch"
	| "not-a-repository"
	/** `update` found nothing at the path (or an empty directory, or a submodule registered and not initialised): there is nothing to update; `mount` makes it. */
	| "not-mounted"
	/** A merge, rebase, cherry-pick, revert or bisect is in progress; `detail` names it. */
	| "in-progress"
	/** The checkout's own git config holds a key git does not write for a checkout; `detail` names up to five and counts them. */
	| "local-config"
	/** HEAD has no commit yet, so there is nothing to compare or fast-forward. */
	| "unborn"
	/** Neither `spec.branch` nor the remote's default branch could be named, or the branch named no longer exists on the remote. */
	| "no-followed-branch"
	/** A registered submodule's path is empty but its git directory is still there (after `deinit`); `detail` names it. */
	| "leftover-module"
	/** A repository is at the path of a registered submodule that git reports not initialised; `detail` says how to initialise it by hand. */
	| "not-initialized";

/**
 * The result of a `mount` or `update`: the action, why it was skipped, a one-line detail, and the state afterwards.
 *
 * @public
 */
export interface MountOutcome {
	readonly action: MountAction;
	readonly reason: Option.Option<MountSkipReason>;
	/** git's own words for `unavailable`, or the paths a sparse change left behind. One line. */
	readonly detail: Option.Option<string>;
	/** After the action. */
	readonly state: MountState;
}

/**
 * A git failure that is not an access refusal, or a spec the plumbing refused before running git.
 *
 * @public
 */
export class MountGitError extends Schema.TaggedError<MountGitError>()("MountGitError", {
	checkout: Schema.String,
	operation: Schema.String,
	message: Schema.String,
}) {}

/**
 * Everything the module runs INSIDE an existing checkout, read or write, runs in the kit's untrusted-repository mode:
 * the checkout is another repository's content, so its config cannot start a program (fsmonitor, hooks, `uploadpack`,
 * `core.gitProxy`, filters that only it defines). `reuse: "scope"` reads the mode's discovery once per wrapped segment;
 * any mutating member run inside clears it, so a write never trusts a stale read. A segment is wrapped once and never
 * nested: a nested `reuse` scope starts its own empty cache.
 *
 * The mode also pins the object store (replace refs, grafts file and commit-graph), so none of them can answer for a
 * commit the plumbing reads.
 *
 * The mode also gives every `fetch` and `pull` no recursion into the mounted repository's OWN submodules (whose config okfit
 * never inspected); the fetch below states it explicitly too.
 */
const inCheckout = Git.withRunOptions({
	untrusted: { reuse: "scope" },
	unset: REPOSITORY_VARIABLES,
});

/** The gitlink stage runs in the consumer's repository but touches the nested one: no hook and no fsmonitor of either. */
const stagingOnly = Git.withRunOptions({ config: { "core.hooksPath": "/dev/null", "core.fsmonitor": "false" } });

const GLOB = /[*?[\]{}\\!]/;
/**
 * A control character, a line or a paragraph separator: refused in a spec, replaced in a printed name.
 *
 * @internal
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point
export const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** Credentials in a URL never reach a message or a detail. */
const redactUrl = (text: string): string => GitRemote.redactText(text);

/**
 * The checkout's own absolute paths and the label each prints as: the checkout first, since it lies inside the
 * superproject.
 *
 * @internal
 */
export const mountPaths = (spec: MountSpec): ReadonlyArray<readonly [string, string]> => [
	[spec.path, "<checkout>"],
	[spec.superproject, "<superproject>"],
];

/**
 * Strips credentials and the checkout's own absolute paths from text a caller will read.
 *
 * @internal
 */
export const mountScrubber =
	(spec: MountSpec) =>
	(text: string): string =>
		scrubText(text, { paths: mountPaths(spec) });

/**
 * git's own line for a refusal, from the kit (`GitCommandError.refusal`, credentials already masked, the real line of a
 * `submodule add` rather than its `fatal: clone of ...` trailer), then scrubbed of this checkout's paths.
 */
const refusalDetail = (error: GitCommandError, scrub: (text: string) => string): string =>
	scrub(error.refusal ?? error.access ?? "the remote refused access");

const sameList = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean =>
	a.length === b.length && a.every((entry, index) => entry === b[index]);

/**
 * The ONLY keys a present checkout's own git config (local and worktree scope) may hold, matched on git's lower-cased
 * names: what `git clone`, `clone --sparse`, `sparse-checkout`, `submodule add` and `submodule update --init` write
 * on any platform, plus the few settings a person puts on a checkout by hand. Any other key (a program, a path git
 * executes or reads as config or credentials, a URL besides `remote.origin.url` and `submodule.<n>.url`, a network or
 * TLS setting) means the checkout is not one okfit made and is left alone: an allow-list fails closed on the keys
 * nobody has thought of.
 */
const ALLOWED_KEYS: ReadonlyArray<RegExp> = [
	/^core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks)$/i,
	/^core\.(worktree|sparsecheckout|sparsecheckoutcone|autocrlf|eol|safecrlf)$/i,
	/^extensions\.(worktreeconfig|objectformat|refstorage)$/i,
	/^index\.(sparse|version)$/i,
	/^remote\.origin\.(url|fetch)$/i,
	/^branch\..+\.(remote|merge|rebase)$/is,
	/^submodule\..+\.(url|active|update|branch)$/is,
	/^user\.(name|email)$/i,
	/^pull\.(rebase|ff)$/i,
	/^init\.defaultbranch$/i,
];

/**
 * Five allowed keys can still carry a value that names a program or a refused transport: a submodule's `update = !cmd`
 * (run by `git submodule update`), an `ext::` or `fd::` address in `submodule.<n>.url` or `remote.origin.url`, and
 * `pull.rebase` or `branch.<name>.rebase` set to `interactive` (or `i`), which starts a rebase that runs an editor. The
 * KEY then counts as not allowed (name only; the value is never printed). Defence in depth: nothing okfit runs reads them.
 */
const VALUE_RULES: ReadonlyArray<readonly [RegExp, RegExp]> = [
	[/^submodule\..+\.update$/is, /^\s*!/],
	[/^(submodule\..+\.url|remote\.origin\.url)$/is, /^\s*(ext|fd)::/i],
	// An interactive rebase opens the repository's editor (`core.editor`, `sequence.editor`): a program it names.
	[/^(pull\.rebase|branch\..+\.rebase)$/is, /^\s*(i|interactive)\s*$/i],
];

/** A local repository address (a path or a `file://` URL), as the kit parses it. */
const isLocalAddress = (url: string): boolean =>
	Option.isSome(Option.flatMap(GitRemote.parse(url), GitRemote.localPath));

/** The `local-config` skip's detail: up to five key names and a count, never a value. */
const localConfigDetail = (keys: ReadonlyArray<string>): Option.Option<string> =>
	Option.some(
		`the checkout's own git config sets ${String(keys.length)} key(s) git does not write for a checkout: ${namedWithRest(keys, 5)}`,
	);

/** The first `limit` items joined, with a count of the rest: `a, b, c, and 2 more`. */
const namedWithRest = (items: ReadonlyArray<string>, limit: number): string =>
	`${items.slice(0, limit).join(", ")}${items.length > limit ? `, and ${String(items.length - limit)} more` : ""}`;

/**
 * A literal path as a git glob or exclude pattern: `*`, `?`, `[`, `]` and `\\` match only themselves.
 *
 * @internal
 */
export const escapePattern = (text: string): string => text.replace(/[\\*?[\]]/g, "\\$&");

/**
 * What a checkout's own config (local, and worktree when it is enabled) sets beyond what git writes for a checkout:
 * the key names outside `ALLOWED_KEYS`, or an allowed key whose value `VALUE_RULES` refuses, credentials
 * masked, sorted. Never a value. `include.*` and `includeIf.*` are outside the list, so a conditional include that
 * would only switch on in a worktree or on another branch is refused here, where it is still inert. Run it under the
 * untrusted mode, before any other git call in the checkout. When the kit's own allow-list refuses the checkout first
 * (`GitCommandError`, `reason: "repository-config"`), its `keys` are the answer; the listing never runs then, so a key
 * only `ALLOWED_KEYS` refuses is named once the kit's are gone.
 *
 * @internal
 */
export const refusedConfigKeys = (
	dir: string,
): Effect.Effect<ReadonlyArray<string>, GitCommandError | NotARepositoryError | UnknownRefError, Git> =>
	Effect.gen(function* () {
		const git = yield* Git;
		const entries = [...(yield* git.configList(dir, { scope: "local" }))];
		if (entries.some((entry) => entry.key.toLowerCase() === "extensions.worktreeconfig")) {
			entries.push(...(yield* git.configList(dir, { scope: "worktree" })));
		}
		const refused = (entry: { readonly key: string; readonly value: string }) =>
			!ALLOWED_KEYS.some((pattern) => pattern.test(entry.key)) ||
			VALUE_RULES.some(([key, value]) => key.test(entry.key) && value.test(entry.value));
		return [...new Set(entries.filter(refused).map((entry) => redactUrl(entry.key)))].sort();
	}).pipe(
		// The kit's own allow-list refuses first, before the listing spawns: its key names are the answer then.
		Effect.catchIf(
			(error) => refusedRepositoryKeys(error) !== undefined,
			(error) => Effect.succeed(refusedRepositoryKeys(error) ?? []),
		),
	);

/**
 * Whether two remotes name one repository. Local ones compare by real path through the kit (`/x.git` and `/x` are two
 * repositories: no `.git` probing); a local one never equals a network one; network ones compare as the kit parses them.
 *
 * @internal
 */
export const sameRemoteOf = (a: string, b: string): Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const left = GitRemote.parse(a);
		const right = GitRemote.parse(b);
		const localLeft = Option.flatMap(left, GitRemote.localPath);
		const localRight = Option.flatMap(right, GitRemote.localPath);
		if (Option.isNone(localLeft) && Option.isNone(localRight))
			return a.trim() === b.trim() || GitRemote.sameRepository(a, b);
		if (Option.isNone(left) || Option.isNone(right) || Option.isNone(localLeft) || Option.isNone(localRight))
			return false;
		return yield* GitRemote.sameLocal(left.value, right.value).pipe(Effect.orElseSucceed(() => false));
	});

type Repository = Extract<MountState, { _tag: "Repository" }>;

interface SparseStep {
	/** Set when the change was not made, and why. */
	readonly skip: Option.Option<{ readonly reason: MountSkipReason; readonly detail: Option.Option<string> }>;
	readonly detail: Option.Option<string>;
}

const make = Effect.gen(function* () {
	const git = yield* Git;
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;

	const fail = (spec: MountSpec, operation: string) => (cause: { readonly message: string }) =>
		new MountGitError({ checkout: spec.path, operation, message: scrubbedFailureText(cause, mountPaths(spec)) });
	const refuse = (spec: MountSpec, message: string) =>
		Effect.fail(new MountGitError({ checkout: spec.path, operation: "validate", message }));

	/** Runs `self`; an access refusal becomes a failed `Result` carrying git's line, anything else stays a failure. */
	const refusable = <A, E, R>(
		spec: MountSpec,
		self: Effect.Effect<A, E, R>,
	): Effect.Effect<Result.Result<A, string>, E, R> =>
		self.pipe(
			Effect.map((a): Result.Result<A, string> => Result.succeed(a)),
			Effect.catch((e) =>
				e instanceof GitCommandError && e.access !== undefined
					? Effect.succeed<Result.Result<A, string>>(Result.fail(refusalDetail(e, mountScrubber(spec))))
					: Effect.fail(e),
			),
		);

	const relativeInside = (spec: MountSpec): Option.Option<string> => {
		const relative = path.relative(spec.superproject, spec.path);
		return relative === "" || relative.split(path.sep)[0] === ".." || path.isAbsolute(relative)
			? Option.none()
			: Option.some(relative);
	};

	/** Every argument is data from config: refuse what could be read as an option, a command or a pattern before git runs. */
	const validate = (spec: MountSpec): Effect.Effect<void, MountGitError> =>
		Effect.gen(function* () {
			if (spec.url.trim() === "" || spec.url.startsWith("-") || CONTROL.test(spec.url)) {
				return yield* refuse(spec, `refusing the URL ${JSON.stringify(redactUrl(spec.url))}`);
			}
			if (/^(ext|fd)::/i.test(spec.url.trim())) {
				return yield* refuse(spec, "refusing a URL whose transport runs a command (ext:: or fd::)");
			}
			if (!path.isAbsolute(spec.path) || !path.isAbsolute(spec.superproject)) {
				return yield* refuse(spec, "the checkout path and the superproject must be absolute");
			}
			if (CONTROL.test(spec.path) || CONTROL.test(spec.superproject)) {
				return yield* refuse(spec, "the checkout path and the superproject must not hold control characters");
			}
			if (Option.isSome(spec.branch) && !GitRef.isBranchName(spec.branch.value)) {
				return yield* refuse(spec, `${JSON.stringify(spec.branch.value)} is not a branch name`);
			}
			if (spec.kind === "submodule") {
				const relative = relativeInside(spec);
				if (Option.isNone(relative)) return yield* refuse(spec, "a submodule must be inside the superproject");
				if (relative.value.startsWith("-")) return yield* refuse(spec, "a submodule path must not begin with '-'");
				if (spec.name.startsWith("-") || CONTROL.test(spec.name))
					return yield* refuse(spec, "refusing the submodule name");
			}
			if (Option.isSome(spec.sparse)) {
				for (const entry of spec.sparse.value) {
					const bad =
						entry.trim() === "" ||
						entry.startsWith("/") ||
						entry.startsWith("-") ||
						entry.startsWith("!") ||
						entry.split("/").some((segment) => segment === ".." || segment === ".") ||
						GLOB.test(entry) ||
						CONTROL.test(entry);
					if (bad) return yield* refuse(spec, `sparse entry ${JSON.stringify(entry)} is not a plain relative path`);
				}
			}
		});

	// ---- reads: all inside the checkout, so all under the kit's untrusted mode ----

	/** Only "nothing there" is absence; any other failure to look is an error, never a reason to clone. */
	const statOption = (spec: MountSpec, target: string) =>
		fs.stat(target).pipe(
			Effect.map(Option.some),
			Effect.catch((error) => (error.reason._tag === "NotFound" ? Effect.succeed(Option.none()) : Effect.fail(error))),
			Effect.mapError(fail(spec, "stat")),
		);

	const exists = (spec: MountSpec, target: string) => fs.exists(target).pipe(Effect.mapError(fail(spec, "exists")));

	const sameRemote = (a: string, b: string): Effect.Effect<boolean> =>
		sameRemoteOf(a, b).pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.provideService(Path.Path, path));

	/**
	 * A `.gitmodules` url as it names a repository: a relative one (`../sub.git`) is resolved as `git submodule` does, against
	 * the base the kit's `submoduleUrlBase` picks (the URL as written of the current branch's remote, else the only remote,
	 * else `origin`; the work tree when there is none). One that cannot be resolved is returned as written, so it compares as a different remote.
	 */
	const registeredUrl = (spec: MountSpec, url: string): Effect.Effect<string, MountGitError> =>
		!(url.startsWith("./") || url.startsWith("../"))
			? Effect.succeed(url)
			: git.submoduleUrlBase(spec.superproject).pipe(
					Effect.mapError(fail(spec, "submodule-url-base")),
					Effect.map((base) => Option.getOrElse(Gitmodules.resolveUrl(base, url), () => url)),
				);

	const localConfigKeys = (spec: MountSpec): Effect.Effect<ReadonlyArray<string>, MountGitError> =>
		refusedConfigKeys(spec.path).pipe(Effect.provideService(Git, git), Effect.mapError(fail(spec, "config-list")));

	/** The superproject's side: it is the consumer's own repository, so these reads are not under the untrusted mode. */
	const submoduleOf = (spec: MountSpec): Effect.Effect<Option.Option<SubmoduleState>, MountGitError> =>
		Option.match(relativeInside(spec), {
			onNone: () => Effect.succeed(Option.none<SubmoduleState>()),
			onSome: (relative) =>
				git.submoduleState(spec.superproject, relative).pipe(Effect.mapError(fail(spec, "submodule-state"))),
		});

	/**
	 * What the checkout follows and how far it is, offline. `branch` (the spec's, or the one just fetched) wins; with
	 * none the kit tries `origin/HEAD`, the checked-out branch, and gives up (`following: ""`) rather than ask the network.
	 */
	const followFacts = (spec: MountSpec, branch: Option.Option<string>) =>
		git.followState(spec.path, { ...(Option.isSome(branch) ? { branch: branch.value } : {}), offline: true }).pipe(
			Effect.map(
				Option.match({
					onNone: () => ({ following: "", ahead: 0, behind: 0, fetched: true }),
					// A branch named whose `origin/<it>` was never fetched: nothing was compared.
					onSome: (found) =>
						found.fetched
							? { following: found.following, ahead: found.ahead, behind: found.behind, fetched: true }
							: { following: found.following, ahead: 0, behind: 0, fetched: false },
				}),
			),
			Effect.mapError(fail(spec, "follow-state")),
		);

	/**
	 * Whether the checkout has local changes, and which of its OWN nested submodules a fast-forward left behind. A path
	 * that is a gitlink in the checkout's index and reads ` M` (the commit recorded there differs from the nested
	 * checkout's HEAD) is not a local change: okfit never runs git inside a nested repository, so a fast-forward that moves
	 * the gitlink would otherwise leave the checkout reading dirty for ever. Anything else about a gitlink path (staged,
	 * deleted, replaced by a file or a directory that is not a repository) and everything outside gitlinks stays dirty.
	 */
	const localChanges = (
		spec: MountSpec,
		work: {
			readonly staged: boolean;
			readonly unstaged: boolean;
			readonly conflicted: boolean;
			readonly untracked: boolean;
		},
	) =>
		Effect.gen(function* () {
			const none = { dirty: false, nested: [] as ReadonlyArray<string>, paths: [] as ReadonlyArray<string> };
			if (!(work.staged || work.unstaged || work.untracked || work.conflicted)) return none;
			const changes = yield* git
				.status(spec.path, { untrackedFiles: "normal" })
				.pipe(Effect.mapError(fail(spec, "status")));
			const modified = (entry: { readonly x: string; readonly y: string }) => entry.x === " " && entry.y === "M";
			// Only a ` M` can be a moved gitlink: look at the index for them only then.
			const gitlinks = changes.some(modified)
				? new Set(
						(yield* git.lsFiles(spec.path).pipe(Effect.mapError(fail(spec, "ls-files"))))
							.filter((entry) => entry.mode === "160000" && entry.stage === 0)
							.map((entry) => entry.path),
					)
				: new Set<string>();
			const moved = (entry: { readonly x: string; readonly y: string; readonly path: string }) =>
				modified(entry) && gitlinks.has(entry.path);
			const remaining = changes.filter((entry) => !moved(entry));
			const paths: Array<string> = [];
			for (const entry of remaining) {
				const nestedRepository =
					entry.x === "?" && entry.path.endsWith("/")
						? yield* fs.exists(path.join(spec.path, entry.path, ".git")).pipe(Effect.orElseSucceed(() => false))
						: false;
				paths.push(nestedRepository ? `${entry.path} (untracked nested repository)` : entry.path);
			}
			return {
				dirty: work.conflicted || remaining.length > 0,
				nested: changes
					.filter(moved)
					.map((entry) => entry.path)
					.sort(),
				paths,
			};
		});

	/**
	 * Everything read from inside the checkout, in one untrusted scope; `Directory` when the path is not the top of a work
	 * tree of its own (`worktreeElsewhere` when it has a `.git` of its own that points the work tree at another directory).
	 */
	const readCheckout = (spec: MountSpec, following: string | undefined) =>
		Effect.gen(function* () {
			// None for a directory outside any repository, and for a bare repository: neither is a work tree.
			// The kit refuses every untrusted command when the repository's `core.worktree` puts the work tree somewhere that
			// is not this checkout's own (another directory, or an ancestor), and marks that refusal with a reason.
			let outside = false;
			// The kit's own allow-list (a second one, beside `ALLOWED_KEYS`) refuses a repository whose local or worktree
			// config holds a key outside it, before any spawn. Nothing more is read in it: the refused key names are all the
			// state such a checkout reports, and it is skipped as `local-config` like one `ALLOWED_KEYS` refuses.
			let refused: ReadonlyArray<string> | undefined;
			const identity = yield* git.treeIdentity(spec.path).pipe(
				Effect.catchIf(
					(error) => error.reason === "work-tree-moved" || error.reason === "repository-config",
					(error) => {
						if (error.reason === "repository-config") refused = refusedRepositoryKeys(error) ?? [];
						else outside = true;
						return Effect.succeed(Option.none());
					},
				),
				Effect.mapError(fail(spec, "tree-identity")),
			);
			if (refused !== undefined) {
				const hasGit = yield* fs.exists(path.join(spec.path, ".git")).pipe(Effect.orElseSucceed(() => false));
				// No `.git` of its own: the refused config is the enclosing repository's (the project's), not a checkout's.
				if (!hasGit) return { _tag: "Directory", worktreeElsewhere: false, unusableGit: false } as const;
				return { _tag: "Refused", localConfig: refused } as const;
			}
			const own =
				Option.isSome(identity) &&
				(yield* Effect.zipWith(fs.realPath(spec.path), fs.realPath(identity.value.toplevel), (a, b) => a === b).pipe(
					Effect.orElseSucceed(() => false),
				));
			if (!own) {
				const hasGit = yield* fs.exists(path.join(spec.path, ".git")).pipe(Effect.orElseSucceed(() => false));
				// A directory that is not a repository but sits inside one (the project's) has no `.git` of its own. One that has
				// a `.git` either names a work tree that is not its own (the kit's refusal above) or has a `.git` git cannot use.
				const elsewhere = hasGit && outside;
				return { _tag: "Directory", worktreeElsewhere: elsewhere, unusableGit: hasGit && !elsewhere } as const;
			}

			const work = yield* git.workTreeState(spec.path).pipe(Effect.mapError(fail(spec, "work-tree-state")));
			const branch = Option.fromNullishOr(work.branch);
			const changes = yield* localChanges(spec, work);
			const counts =
				work.head === undefined
					? { following: "", ahead: 0, behind: 0, fetched: true }
					: yield* followFacts(spec, following === undefined ? spec.branch : Option.some(following));

			// The checkout's own origin, never trusted to be what the spec says: update fetches from `spec.url` alone.
			// Read AS WRITTEN: a plain `remoteUrl` applies the user's own `url.<base>.insteadOf` rewrites (the ssh or token
			// route), which would make every checkout read as wired elsewhere. A rewrite in the checkout's own config is refused
			// by the allow-list, and git applies the user's rewrite to the URL the fetch names.
			const origin = yield* git
				.remoteUrl(spec.path, { asWritten: true })
				.pipe(Effect.mapError(fail(spec, "remote-url")));
			let urlMismatch: Option.Option<string> = Option.none();
			if (Option.isNone(origin)) urlMismatch = Option.some("");
			else if (!(yield* sameRemote(origin.value, spec.url))) urlMismatch = Option.some(redactUrl(origin.value));
			return {
				_tag: "Work",
				work,
				branch,
				counts,
				changes,
				urlMismatch,
				localConfig: yield* localConfigKeys(spec),
			} as const;
		}).pipe(inCheckout);

	/**
	 * A repository the kit's untrusted mode refused to run git in: only `localConfig` (the refused key names) is known
	 * of the checkout itself, beside what the superproject says of a submodule. Every other fact reads as nothing found
	 * (no head, no branch, nothing compared, nothing dirty), and the checkout is skipped as `local-config` (or, first,
	 * `not-initialized`) before any of them is consulted.
	 */
	const refusedRepository = (localConfig: ReadonlyArray<string>): Repository => ({
		_tag: "Repository",
		head: "",
		branch: Option.none(),
		following: "",
		ahead: 0,
		behind: 0,
		fetched: false,
		dirty: false,
		dirtyPaths: [],
		nestedSubmodules: [],
		pin: Option.none(),
		urlMismatch: Option.none(),
		localConfig,
		operation: Option.none(),
	});

	const readStateRaw = (spec: MountSpec, following?: string): Effect.Effect<MountState, MountGitError> =>
		Effect.gen(function* () {
			const info = yield* statOption(spec, spec.path);
			if (Option.isNone(info)) return { _tag: "Missing" } as const;
			if (info.value.type !== "Directory") return { _tag: "Directory", file: true } as const;
			const entries = yield* fs.readDirectory(spec.path).pipe(Effect.mapError(fail(spec, "read-directory")));
			if (entries.length === 0) return { _tag: "Missing" } as const;
			const checkout = yield* readCheckout(spec, following);
			if (checkout._tag === "Directory") {
				return checkout.worktreeElsewhere
					? ({ _tag: "Directory", worktreeElsewhere: true } as const)
					: checkout.unusableGit
						? ({ _tag: "Directory", unusableGit: true } as const)
						: ({ _tag: "Directory" } as const);
			}
			// The checkout's own facts; a refused one reads as nothing found (see `refusedRepository`).
			const own: Repository =
				checkout._tag === "Refused"
					? refusedRepository(checkout.localConfig)
					: {
							_tag: "Repository",
							head: checkout.work.head ?? "",
							branch: checkout.branch,
							following: checkout.counts.following,
							ahead: checkout.counts.ahead,
							behind: checkout.counts.behind,
							fetched: checkout.counts.fetched,
							dirty: checkout.changes.dirty,
							dirtyPaths: checkout.changes.paths,
							nestedSubmodules: checkout.changes.nested,
							pin: Option.none(),
							urlMismatch: checkout.urlMismatch,
							localConfig: checkout.localConfig,
							operation: Option.fromNullishOr(checkout.work.operation),
						};
			let urlMismatch = own.urlMismatch;

			let pin: Option.Option<{ readonly commit: string; readonly moved: boolean; readonly staged?: boolean }> =
				Option.none();
			let notInitialized = false;
			let unregistered = false;
			if (spec.kind === "submodule") {
				const sub = yield* submoduleOf(spec);
				// A repository at a path the project does not register as a submodule is never adopted either.
				if (Option.isNone(sub)) notInitialized = unregistered = true;
				if (Option.isSome(sub)) {
					// git reports a conflicted gitlink (`U`) as not initialised too: that is the project's own conflict, not this state.
					notInitialized = !sub.value.initialized && !sub.value.conflicted;
					if (sub.value.recorded !== undefined) {
						const recorded = sub.value.recorded;
						// One read in the superproject (the consumer's own repository, so not under the untrusted mode): what its HEAD
						// records for the path. A ref that names nothing (no such path in HEAD, or no commit yet) means nothing is committed;
						// any other failure of the read is a failure, not that answer.
						const committed = yield* Option.match(relativeInside(spec), {
							onNone: () => Effect.succeed(Option.none<string>()),
							onSome: (relative) =>
								git.revParse(spec.superproject, `HEAD:${relative}`).pipe(
									Effect.map(Option.some),
									Effect.catchTag("UnknownRefError", () => Effect.succeed(Option.none<string>())),
									Effect.mapError(fail(spec, "superproject-pin")),
								),
						});
						pin = Option.some({
							commit: recorded,
							moved: sub.value.differs,
							...(Option.isNone(committed) || committed.value !== recorded ? { staged: true } : {}),
						});
					}
					if (
						Option.isNone(urlMismatch) &&
						!(yield* sameRemote(yield* registeredUrl(spec, sub.value.entry.url), spec.url))
					)
						urlMismatch = Option.some(redactUrl(sub.value.entry.url));
				}
			}
			return {
				...own,
				pin,
				urlMismatch,
				...(notInitialized ? { notInitialized: true as const } : {}),
				...(unregistered ? { unregistered: true as const } : {}),
			};
		});

	/**
	 * Where git keeps (or would keep) the git directory of the submodule named `name`: `modules/<name>` under the git
	 * directory of this very work tree. In a LINKED worktree that is `<common>/worktrees/<wt>/modules/<name>`, and the one
	 * under the common git directory belongs to the main work tree: git never uses it here, so it is no leftover. The name
	 * can differ from the path and may hold slashes. A superproject read, so not under the mode.
	 */
	const moduleDir = (spec: MountSpec, name: string): Effect.Effect<Option.Option<string>> =>
		git
			.gitDir(spec.superproject)
			.pipe(Effect.option, Effect.map(Option.map((root) => path.join(root, "modules", ...name.split("/")))));

	/** A module directory as a caller may read it: relative to the superproject, else to the common git dir, never absolute. */
	const describeModule = (spec: MountSpec, dir: string): Effect.Effect<string> =>
		Effect.gen(function* () {
			const inside = path.relative(spec.superproject, dir);
			if (inside !== "" && inside.split(path.sep)[0] !== ".." && !path.isAbsolute(inside)) return inside;
			const common = yield* git.commonDir(spec.superproject).pipe(Effect.option);
			if (Option.isSome(common)) {
				const under = path.relative(common.value, dir);
				if (under.split(path.sep)[0] !== ".." && !path.isAbsolute(under)) return `<common git dir>/${under}`;
			}
			return "<git directory>/modules";
		});

	/**
	 * The git directory of a registered submodule whose path is empty, when one is already there: `git submodule deinit`
	 * keeps it with its config and hooks, and `submodule update --init` would reuse it. See {@link moduleDir} for where.
	 */
	const leftoverOf = (spec: MountSpec): Effect.Effect<Option.Option<string>, MountGitError> =>
		spec.kind !== "submodule"
			? Effect.succeed(Option.none())
			: Effect.gen(function* () {
					const registered = yield* submoduleOf(spec);
					if (Option.isNone(registered)) return Option.none<string>();
					const dir = yield* moduleDir(spec, registered.value.entry.name);
					return Option.isSome(dir) && (yield* exists(spec, dir.value))
						? Option.some(yield* describeModule(spec, dir.value))
						: Option.none<string>();
				});

	const readState = (spec: MountSpec, following?: string): Effect.Effect<MountState, MountGitError> =>
		Effect.flatMap(readStateRaw(spec, following), (state) =>
			state._tag !== "Missing" || spec.kind !== "submodule"
				? Effect.succeed(state)
				: Effect.map(
						leftoverOf(spec),
						(left): MountState => (Option.isSome(left) ? { _tag: "Missing", leftoverModule: left.value } : state),
					),
		);

	// ---- writes (and the fetch: a write path, because it updates refs and runs what a checkout's config names) ----

	/** The remote's default branch, asked of the network (a clone with `--branch`, or a submodule, may not know it). */
	const followedOnline = (spec: MountSpec, state: Repository) =>
		state.following !== ""
			? Effect.succeed<Result.Result<string, string>>(Result.succeed(state.following))
			: refusable(spec, git.remoteHead(spec.path, spec.url).pipe(inCheckout)).pipe(
					Effect.map(
						Result.map((head) =>
							Option.match(head, { onNone: () => "", onSome: (ref) => ref.replace(/^refs\/heads\//, "") }),
						),
					),
					Effect.mapError(fail(spec, "remote-head")),
				);

	/**
	 * Whether `git submodule add` can take one commit of history: git then fetches only the remote's default branch, and
	 * fails on any other. Also `false` when the remote does not say which that is; the add itself then gives the reason.
	 */
	const addsShallow = (spec: MountSpec): Effect.Effect<boolean> =>
		Option.match(spec.branch, {
			onNone: () => Effect.succeed(true),
			onSome: (branch) =>
				git.remoteHead(spec.superproject, spec.url).pipe(
					Effect.map((head) => Option.contains(head, `refs/heads/${branch}`)),
					Effect.orElseSucceed(() => false),
				),
		});

	/** Names `spec.url` and an explicit refspec, never the remote `origin`: its `uploadpack` and `fetch` settings are not consulted. */
	const fetchBranch = (spec: MountSpec, branch: string) =>
		refusable(
			spec,
			git
				.fetch(spec.path, {
					remote: spec.url,
					ref: `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
					// The mode already says so; a mounted repository's own submodules are never fetched into.
					recurseSubmodules: false,
				})
				.pipe(
					Effect.map(() => "fetched" as "fetched" | "missing"),
					// The remote has no such branch (`origin/HEAD` names one that was deleted): a state, not a failure.
					Effect.catchTag("UnknownRefError", () => Effect.succeed("missing" as const)),
					// Behind the fetch, so a failure of it is the same `unavailable`.
					Effect.tap((step) =>
						step === "fetched"
							? joinHistory(spec.path, spec.url, branch).pipe(Effect.provideService(Git, git))
							: Effect.void,
					),
					inCheckout,
				),
		).pipe(Effect.mapError(fail(spec, "fetch")));

	/** Up to three of the paths that make a checkout dirty, with a count of the rest. */
	const dirtyDetail = (state: { readonly dirtyPaths?: ReadonlyArray<string> }): Option.Option<string> => {
		const paths = state.dirtyPaths ?? [];
		if (paths.length === 0) return Option.none();
		return Option.some(`local changes: ${namedWithRest(paths, 3)}`);
	};

	const missingBranch = (branch: string) => `the branch "${branch}" no longer exists on the remote`;

	/** How many skip-worktree paths the walk reads before it has enough to name. */
	const FLAGGED_LIMIT = 6;

	/** Whether the selection keeps `file`: an entry is the file itself or a directory above it. */
	const keeps = (wanted: ReadonlyArray<string>, file: string): boolean =>
		wanted.some((entry) => file === entry || file.startsWith(`${entry}/`));

	/**
	 * Edits a sparse change would delete without `status` ever showing them: tracked files outside the selection that are
	 * flagged skip-worktree or assume-unchanged and EXIST on disk (git hides their edits; files outside the current
	 * selection carry skip-worktree and are absent, so they never count). Stops at {@link FLAGGED_LIMIT} paths. Ignored and
	 * untracked files need no check: git leaves them where they are when the selection names exact paths.
	 */
	const hiddenEdits = (spec: MountSpec, wanted: ReadonlyArray<string>) =>
		Effect.gen(function* () {
			const flagged: Array<string> = [];
			for (const entry of yield* git.lsFiles(spec.path).pipe(Effect.mapError(fail(spec, "ls-files")))) {
				if (flagged.length >= FLAGGED_LIMIT) break;
				if (!(entry.skipWorktree || entry.assumeUnchanged) || keeps(wanted, entry.path)) continue;
				if (yield* fs.exists(path.join(spec.path, entry.path)).pipe(Effect.orElseSucceed(() => false)))
					flagged.push(entry.path);
			}
			return flagged;
		});

	/** What a sparse change did: skipped (dirty), and what git left behind. */
	const applySparse = (
		spec: MountSpec,
		dirty: boolean,
		why: Option.Option<string> = Option.none(),
	): Effect.Effect<SparseStep, MountGitError> =>
		Effect.gen(function* () {
			const nothing: SparseStep = { skip: Option.none(), detail: Option.none<string>() };
			const skipFor = (reason: MountSkipReason, detail: Option.Option<string> = Option.none()): SparseStep => ({
				skip: Option.some({ reason, detail }),
				detail: Option.none(),
			});
			const current = yield* git.sparseCheckoutList(spec.path).pipe(Effect.mapError(fail(spec, "sparse-list")));
			if (Option.isNone(spec.sparse)) {
				if (!current.enabled) return nothing;
				if (dirty) return skipFor("dirty", why);
				yield* git.sparseCheckoutDisable(spec.path).pipe(Effect.mapError(fail(spec, "sparse-disable")));
				return nothing;
			}
			const wanted = SparseCheckoutState.canonicalCone(spec.sparse.value);
			// Anchored at the checkout's root: without the slash git would match an entry of one segment at any depth.
			const patterns = wanted.map((entry) => `/${entry}`);
			if (current.enabled && !current.cone && sameList(current.patterns, patterns)) return nothing;
			if (dirty) return skipFor("dirty", why);
			const hidden = yield* hiddenEdits(spec, wanted);
			if (hidden.length > 0) {
				return skipFor(
					"dirty",
					Option.some(
						`tracked file(s) marked skip-worktree or assume-unchanged would be removed from the working tree: ${namedWithRest(hidden, 3)}`,
					),
				);
			}
			const result: SparseCheckoutSetResult = yield* git
				.sparseCheckoutSet(spec.path, patterns, { cone: false })
				.pipe(Effect.mapError(fail(spec, "sparse-set")));
			const left = [...result.leftBehind, ...result.untrackedDirectories];
			return {
				skip: Option.none(),
				detail:
					left.length === 0
						? Option.none<string>()
						: Option.some(`left in place outside the sparse selection: ${left.join(", ")}`),
			};
		}).pipe(inCheckout);

	const addExclude = (spec: MountSpec) =>
		Option.match(relativeInside(spec), {
			onNone: () => Effect.void,
			onSome: (relative) =>
				git.infoExcludeAdd(spec.superproject, `/${escapePattern(relative)}/`).pipe(
					// A superproject that is not a repository has no exclude file to write.
					Effect.catchTag("NotARepositoryError", () => Effect.succeed(false)),
					Effect.mapError(fail(spec, "exclude")),
					Effect.asVoid,
				),
		});

	const inspect = (spec: MountSpec, options: { readonly fetch: boolean }): Effect.Effect<MountState, MountGitError> =>
		Effect.gen(function* () {
			yield* validate(spec);
			const before = yield* readState(spec);
			// `fetch: true` is a write path: it never runs against a checkout wired to some other remote.
			if (
				!options.fetch ||
				before._tag !== "Repository" ||
				Option.isSome(before.urlMismatch) ||
				before.localConfig.length > 0
			)
				return before;
			const following = yield* followedOnline(spec, before);
			// An unreachable remote leaves the counts as last fetched, and says so.
			if (Result.isFailure(following)) return { ...before, fetchProblem: following.failure };
			if (following.success === "") return before;
			const fetched = yield* fetchBranch(spec, following.success);
			if (Result.isFailure(fetched)) return { ...before, fetchProblem: fetched.failure };
			if (fetched.success === "missing")
				return { ...before, fetched: false, followProblem: missingBranch(following.success) };
			const after = yield* readState(spec, following.success);
			return after._tag === "Repository" ? { ...after, fetchedNow: true } : after;
		});

	const finish = (
		spec: MountSpec,
		action: MountAction,
		extra: {
			readonly reason?: MountSkipReason;
			readonly detail?: Option.Option<string>;
			/** The followed branch was fetched (or cloned) successfully by this operation: the state's counts are current. */
			readonly fetched?: boolean;
		} = {},
	): Effect.Effect<MountOutcome, MountGitError> =>
		Effect.map(readState(spec), (read) => {
			const state: MountState =
				read._tag === "Repository" && extra.fetched === true ? { ...read, fetchedNow: true } : read;
			// A nested submodule a fast-forward left behind is worth a word on every outcome that did not skip.
			const nested = state._tag === "Repository" ? (state.nestedSubmodules ?? []) : [];
			const note =
				nested.length > 0 && action !== "skipped" && action !== "unavailable"
					? Option.some(
							`${String(nested.length)} nested submodule(s) not updated: ${nested.slice(0, 3).join(", ")}${nested.length > 3 ? ", and more" : ""}`,
						)
					: Option.none<string>();
			const own = extra.detail ?? Option.none<string>();
			return {
				action,
				reason: Option.fromNullishOr(extra.reason),
				detail:
					Option.isSome(own) && Option.isSome(note)
						? Option.some(`${own.value}; ${note.value}`)
						: Option.orElse(own, () => note),
				state,
			};
		});

	/** Sparse reapplied after a step that left the checkout clean; folds the outcome. */
	const withSparse = (
		spec: MountSpec,
		action: MountAction,
		dirty: boolean,
		why: Option.Option<string> = Option.none(),
		fetched = false,
	): Effect.Effect<MountOutcome, MountGitError> =>
		Effect.gen(function* () {
			const sparse = yield* applySparse(spec, dirty, why);
			return Option.isSome(sparse.skip)
				? yield* finish(spec, "skipped", { ...sparse.skip.value, fetched })
				: yield* finish(spec, action, { detail: sparse.detail, fetched });
		});

	/** When the repository's origin is not the declared remote: what to say instead of suggesting it be adopted or initialised. */
	const wrongOrigin = (pre: Repository): string | undefined =>
		Option.match(pre.urlMismatch, {
			onNone: () => undefined,
			onSome: (origin) =>
				origin === ""
					? "it has no origin remote, so it is not the repository this checkout declares"
					: `its origin is ${origin}, not the declared remote; it is not the repository this checkout declares`,
		});

	/** The skips every present checkout shares, in the order they are checked; `None` when the checkout may be touched. */
	const guard = (
		spec: MountSpec,
		pre: Repository,
	): Option.Option<{ readonly reason: MountSkipReason; readonly detail?: Option.Option<string> }> => {
		// Never adopted, whatever else is true of it: the reason that decides is the one the person can act on.
		if (pre.unregistered === true) {
			const relative = Option.getOrElse(relativeInside(spec), () => spec.path);
			return Option.some({
				reason: "not-initialized",
				detail: Option.some(
					wrongOrigin(pre) ??
						`run \`git submodule add ${redactUrl(spec.url)} ${relative}\` yourself if it is the one you want`,
				),
			});
		}
		if (Option.isSome(pre.operation)) return Option.some({ reason: "in-progress", detail: pre.operation });
		if (pre.localConfig.length > 0)
			return Option.some({ reason: "local-config", detail: localConfigDetail(pre.localConfig) });
		if (Option.isSome(pre.urlMismatch)) return Option.some({ reason: "url-mismatch" });
		// A repository somebody put at a registered submodule's path: `submodule update --init` would run `checkout <pin>` in
		// it with its own config. Left for the person to initialise (or not) by hand.
		if (pre.notInitialized === true) {
			const relative = Option.getOrElse(relativeInside(spec), () => spec.path);
			return Option.some({
				reason: "not-initialized",
				detail: Option.some(
					wrongOrigin(pre) ??
						`run \`git submodule init -- ${relative}\` yourself if this repository is the one you want`,
				),
			});
		}
		return Option.none();
	};

	/**
	 * The operation the project's own repository is stopped in, from the state files git keeps in its git directory.
	 * NEVER `workTreeState` (a `git status`): `status` in the consumer descends into every gitlink and runs those nested
	 * repositories' own programs (`core.fsmonitor`, a `post-index-change` hook), including a checkout this run skipped.
	 */
	const superprojectOperation = (spec: MountSpec): Effect.Effect<Option.Option<string>, MountGitError> =>
		git.operationInProgress(spec.superproject).pipe(Effect.mapError(fail(spec, "operation-in-progress")));

	/** Why the project's own repository must not be given a new pin right now; `None` when it may. */
	const projectBusy = (spec: MountSpec): Effect.Effect<Option.Option<string>, MountGitError> =>
		Effect.gen(function* () {
			const operation = yield* superprojectOperation(spec);
			if (Option.isSome(operation)) {
				return Option.some(`the project itself is in the middle of a ${operation.value}`);
			}
			const registered = yield* submoduleOf(spec);
			return Option.exists(registered, (sub) => sub.conflicted)
				? Option.some("the pinned commit is in conflict in the project")
				: Option.none<string>();
		});

	/** `update`'s fast-forward flow, shared by `mount` of a present clone. */
	const advance = (spec: MountSpec, pre: Repository): Effect.Effect<MountOutcome, MountGitError> =>
		Effect.gen(function* () {
			// A skip after the fetch has current counts; one before it (dirty, detached, another branch) has not.
			let fetchedHere = false;
			const skip = (reason: MountSkipReason, detail?: Option.Option<string>) =>
				finish(spec, "skipped", { reason, fetched: fetchedHere, ...(detail === undefined ? {} : { detail }) });
			const guarded = guard(spec, pre);
			if (Option.isSome(guarded)) return yield* skip(guarded.value.reason, guarded.value.detail);
			// The project's own repository next, before anything is fetched or moved (after `guard`: its `git status` asks the
			// nested repository at the path, whose own config `guard` has just vouched for): a pin staged into a merge, a rebase or a
			// conflicted gitlink would land in the user's operation (and `git add` would resolve the conflict with okfit's choice).
			if (spec.kind === "submodule") {
				const busy = yield* projectBusy(spec);
				if (Option.isSome(busy)) return yield* skip("in-progress", busy);
			}
			if (pre.dirty) return yield* skip("dirty", dirtyDetail(pre));
			if (Option.isNone(pre.branch) && spec.kind === "clone") return yield* skip("detached");
			if (pre.head === "") return yield* skip("unborn");
			const following = yield* followedOnline(spec, pre);
			if (Result.isFailure(following))
				return yield* finish(spec, "unavailable", { detail: Option.some(following.failure) });
			if (following.success === "") return yield* skip("no-followed-branch");
			if (Option.isSome(pre.branch) && pre.branch.value !== following.success) return yield* skip("other-branch");
			const fetched = yield* fetchBranch(spec, following.success);
			if (Result.isFailure(fetched))
				return yield* finish(spec, "unavailable", { detail: Option.some(fetched.failure) });
			if (fetched.success === "missing")
				return yield* skip("no-followed-branch", Option.some(missingBranch(following.success)));
			fetchedHere = true;
			const now = yield* readState(spec, following.success);
			if (now._tag !== "Repository") return yield* finish(spec, "skipped", { reason: "not-a-repository" });
			if (now.ahead > 0 && now.behind > 0) return yield* skip("diverged");
			if (now.ahead > 0) return yield* skip("ahead");
			const moves = now.behind > 0;
			if (moves) {
				// By its full name: git's lookup of a short `origin/<branch>` ranks a planted `refs/tags/origin/<branch>` higher.
				const merged = yield* git.mergeFastForward(spec.path, `refs/remotes/origin/${following.success}`).pipe(
					inCheckout,
					Effect.map(() => ({ stop: false }) as const),
					Effect.catchTag("FastForwardRefusedError", () =>
						Effect.succeed({ stop: true, reason: "diverged" as MountSkipReason } as const),
					),
					Effect.catchTag("DirtyWorktreeError", () =>
						Effect.succeed({ stop: true, reason: "dirty" as MountSkipReason } as const),
					),
					// The second line behind `guard`: an operation that began after the state was read.
					Effect.catchTag("OperationInProgressError", (error) =>
						Effect.succeed({ stop: true, reason: "in-progress" as MountSkipReason, detail: error.operation } as const),
					),
					Effect.mapError(fail(spec, "merge-fast-forward")),
				);
				if (merged.stop) return yield* skip(merged.reason, "detail" in merged ? Option.some(merged.detail) : undefined);
			}
			let action: MountAction = moves ? "fast-forwarded" : "unchanged";
			if (spec.kind === "submodule") {
				const pinMoved = Option.exists(now.pin, (pin) => pin.moved);
				if (moves || pinMoved) {
					yield* Option.match(relativeInside(spec), {
						onNone: () => Effect.void,
						onSome: (relative) =>
							// `git add` of a gitlink asks the nested repository about itself, and its index refresh runs the hooks and
							// fsmonitor of THAT repository: both are switched off for this one write (and only them: the
							// consumer's own config is otherwise theirs and honoured).
							git.add(spec.superproject, [relative]).pipe(stagingOnly, Effect.mapError(fail(spec, "stage-gitlink"))),
					});
					action = "pinned";
				}
			}
			return yield* withSparse(spec, action, false, Option.none(), true);
		});

	/**
	 * A checkout okfit would make from a local address (a path or `file://`) names it as `remote.origin.url`, which the
	 * kit's untrusted mode refuses (network remotes only), so every later read in it would be refused: it is skipped
	 * `local-config` before anything is cloned, initialised or staged.
	 */
	const localOriginSkip = (spec: MountSpec) =>
		finish(spec, "skipped", {
			reason: "local-config",
			detail: Option.some(
				"the checkout would name a local address as remote.origin.url, which okfit's untrusted git refuses; declare a network URL (a local repository can be reached through your own url.<base>.insteadOf)",
			),
		});

	const mountClone = (spec: MountSpec, state: MountState) =>
		Effect.gen(function* () {
			if (state._tag === "Repository") {
				const outcome = yield* advance(spec, state);
				// A skipped or unavailable outcome writes nothing anywhere, the superproject's exclude file included.
				if (outcome.action === "unchanged" || outcome.action === "fast-forwarded") yield* addExclude(spec);
				return outcome;
			}
			// A directory of other things, or a file or FIFO where the checkout goes, is not ours: decided from the state
			// read above, before any git command runs.
			if (state._tag === "Directory") return yield* finish(spec, "skipped", { reason: "not-a-repository" });
			if (isLocalAddress(spec.url)) return yield* localOriginSkip(spec);
			const cloned = yield* refusable(
				spec,
				git.clone(spec.superproject, {
					url: spec.url,
					directory: spec.path,
					...(Option.isSome(spec.branch) ? { branch: spec.branch.value } : {}),
					...(Option.isSome(spec.sparse) ? { sparse: true } : {}),
				}),
			).pipe(Effect.mapError(fail(spec, "clone")));
			if (Result.isFailure(cloned)) return yield* finish(spec, "unavailable", { detail: Option.some(cloned.failure) });
			const sparse = yield* applySparse(spec, false);
			yield* addExclude(spec);
			return yield* finish(spec, "cloned", { detail: sparse.detail, fetched: true });
		});

	/** What a failed `submodule add` left, named relative to the superproject. Nothing is ever removed here. */
	const leftBehind = (spec: MountSpec, relative: string, pathExisted: boolean, modulesBefore: ReadonlySet<string>) =>
		Effect.gen(function* () {
			const left: Array<string> = [];
			if (!pathExisted && (yield* fs.exists(spec.path).pipe(Effect.orElseSucceed(() => false)))) left.push(relative);
			for (const dir of Option.toArray(yield* moduleDir(spec, spec.name))) {
				if (!modulesBefore.has(dir) && (yield* fs.exists(dir).pipe(Effect.orElseSucceed(() => false))))
					left.push(yield* describeModule(spec, dir));
			}
			return left;
		});

	/** The skip for a leftover module directory: nothing is run and nothing is deleted. */
	const leftoverSkip = (module: string, relative: string) =>
		({
			reason: "leftover-module",
			detail: Option.some(
				`a git directory already exists at ${module} and okfit never initialises over one it did not create: remove it, or run \`git submodule update --init -- ${relative}\` by hand`,
			),
		}) as const;

	/**
	 * Moves a clean submodule forward to the commit the project records, when that is ahead of it: the project was pulled
	 * and a newer pin came with it. Local work, a commit the project does not have yet, another branch, or a pin the remote
	 * no longer serves leave the checkout where it is.
	 */
	const followPin = (spec: MountSpec, state: Repository): Effect.Effect<MountAction, MountGitError> =>
		Effect.gen(function* () {
			const pin = Option.getOrUndefined(state.pin);
			if (pin === undefined || !pin.moved || state.dirty || state.head === "") return "unchanged";
			if (Option.isSome(state.branch) && state.branch.value !== state.following) return "unchanged";
			if (Option.isSome(yield* projectBusy(spec))) return "unchanged";
			if (state.following !== "") {
				const fetched = yield* fetchBranch(spec, state.following);
				if (Result.isFailure(fetched) || fetched.success === "missing") return "unchanged";
			}
			const shared = yield* git.mergeBaseOption(spec.path, "HEAD", pin.commit).pipe(
				inCheckout,
				Effect.orElseSucceed(() => Option.none<string>()),
			);
			// Only a pin that HEAD leads to: never back, never across.
			if (!Option.contains(shared, state.head)) return "unchanged";
			return yield* git.mergeFastForward(spec.path, pin.commit).pipe(
				inCheckout,
				Effect.as<MountAction>("fast-forwarded"),
				Effect.catchTag(["FastForwardRefusedError", "DirtyWorktreeError", "OperationInProgressError"], () =>
					Effect.succeed<MountAction>("unchanged"),
				),
				Effect.mapError(fail(spec, "merge-fast-forward")),
			);
		});

	const mountSubmodule = (spec: MountSpec, state: MountState) =>
		Effect.gen(function* () {
			const relative = yield* Option.match(relativeInside(spec), {
				onNone: () => refuse(spec, "a submodule must be inside the superproject"),
				onSome: (value) => Effect.succeed(value),
			});
			const registered = yield* submoduleOf(spec);
			if (
				Option.isSome(registered) &&
				!(yield* sameRemote(yield* registeredUrl(spec, registered.value.entry.url), spec.url))
			) {
				return yield* finish(spec, "skipped", { reason: "url-mismatch" });
			}
			// `submodule update --init` clones from the superproject's CONFIG url when it is set, not from `.gitmodules`: a
			// rewritten `submodule.<name>.url` redirects the clone. A superproject-local `url.*.insteadOf` is the
			// consumer's own choice and stays trusted (it is not compared here).
			let configuredUrl: Option.Option<string> = Option.none();
			if (Option.isSome(registered)) {
				configuredUrl = yield* git
					.configGet(spec.superproject, `submodule.${registered.value.entry.name}.url`)
					.pipe(Effect.mapError(fail(spec, "config-get")));
				if (Option.isSome(configuredUrl) && !(yield* sameRemote(configuredUrl.value, spec.url))) {
					return yield* finish(spec, "skipped", { reason: "url-mismatch" });
				}
			}
			// A repository at the path is never run over. `guard` skips one that is in the middle of an operation, holds config
			// okfit cannot vouch for, is wired elsewhere, or sits at a registered path git reports not initialised (a hand-made
			// clone: `submodule update --init` would run `checkout <pin>` in it with its own config). Only an initialised one is
			// reconciled; one at an unregistered path is never adopted (`submodule add` would stage a gitlink at whatever it has
			// checked out).
			if (state._tag === "Repository") {
				const guarded = guard(spec, state);
				if (Option.isSome(guarded)) return yield* finish(spec, "skipped", guarded.value);
				if (Option.isSome(registered)) {
					const moved = yield* followPin(spec, state);
					return yield* withSparse(spec, moved, state.dirty, dirtyDetail(state));
				}
			}
			if (state._tag === "Directory") return yield* finish(spec, "skipped", { reason: "not-a-repository" });
			if (state._tag === "Missing" && state.leftoverModule !== undefined) {
				return yield* finish(spec, "skipped", leftoverSkip(state.leftoverModule, relative));
			}
			// Both writes below stage into the project's own repository: not while it is mid-operation or the pin conflicts.
			const busy = yield* projectBusy(spec);
			if (Option.isSome(busy)) return yield* finish(spec, "skipped", { reason: "in-progress", detail: busy });
			if (Option.isSome(registered)) {
				// The address the init clones from: the superproject's config url when set, else the registered one resolved.
				const cloneFrom = Option.isSome(configuredUrl)
					? configuredUrl.value
					: yield* registeredUrl(spec, registered.value.entry.url);
				if (isLocalAddress(cloneFrom)) return yield* localOriginSkip(spec);
				const updated = yield* refusable(
					spec,
					git.submoduleUpdate(spec.superproject, {
						init: true,
						paths: [relative],
						// git clones by the project's own `shallow` but fetches an older pin with all of its history.
						...(registered.value.entry.shallow === true ? { depth: 1 } : {}),
					}),
				).pipe(Effect.mapError(fail(spec, "submodule-update")));
				if (Result.isFailure(updated))
					return yield* finish(spec, "unavailable", { detail: Option.some(updated.failure) });
				const now = yield* readState(spec);
				if (now._tag === "Repository" && now.following !== "") {
					// The checkout is there and right: a remote that fails now only leaves the counts wrong until the next fetch.
					yield* joinHistory(spec.path, spec.url, now.following).pipe(
						Effect.provideService(Git, git),
						inCheckout,
						Effect.ignore,
					);
				}
				return yield* withSparse(spec, "initialized", false, Option.none(), true);
			}
			if (isLocalAddress(spec.url)) return yield* localOriginSkip(spec);
			const pathExisted = yield* exists(spec, spec.path);
			const modulesBefore = new Set<string>();
			for (const dir of Option.toArray(yield* moduleDir(spec, spec.name)))
				if (yield* exists(spec, dir)) modulesBefore.add(dir);
			const shallow = yield* addsShallow(spec);
			const added = yield* refusable(
				spec,
				git.submoduleAdd(spec.superproject, {
					url: spec.url,
					path: relative,
					name: spec.name,
					...(shallow ? { depth: 1 } : {}),
					...(Option.isSome(spec.branch) ? { branch: spec.branch.value } : {}),
				}),
			).pipe(
				Effect.catch((error) =>
					leftBehind(spec, relative, pathExisted, modulesBefore).pipe(
						Effect.flatMap((left) =>
							Effect.fail(
								new MountGitError({
									checkout: spec.path,
									operation: "submodule-add",
									message:
										left.length === 0
											? scrubbedFailureText(error, mountPaths(spec))
											: `${scrubbedFailureText(error, mountPaths(spec))}; the failed add left ${left.join(" and ")} behind and nothing was removed: ` +
												`clear it with \`git submodule deinit -f -- ${relative}\` and by deleting those paths by hand`,
								}),
							),
						),
					),
				),
			);
			if (Result.isFailure(added)) return yield* finish(spec, "unavailable", { detail: Option.some(added.failure) });
			// `.gitmodules` says it too, so that every other clone of the project (a CI checkout) is as small.
			yield* git
				.configSet(spec.superproject, `submodule.${spec.name}.shallow`, "true", { file: ".gitmodules" })
				.pipe(Effect.mapError(fail(spec, "gitmodules-shallow")));
			yield* git
				.add(spec.superproject, [".gitmodules"])
				.pipe(stagingOnly, Effect.mapError(fail(spec, "stage-gitmodules")));
			return yield* withSparse(spec, "added", false, Option.none(), true);
		});

	const mount = Effect.fn("MountPlumbing.mount")(function* (spec: MountSpec) {
		yield* validate(spec);
		// The state read comes first, so a checkout the untrusted mode cannot be applied to stops before any write.
		const state = yield* readState(spec);
		return yield* spec.kind === "clone" ? mountClone(spec, state) : mountSubmodule(spec, state);
	});

	const update = Effect.fn("MountPlumbing.update")(function* (spec: MountSpec) {
		yield* validate(spec);
		const state = yield* readState(spec);
		if (state._tag === "Missing" && state.leftoverModule !== undefined) {
			const relative = Option.getOrElse(relativeInside(spec), () => spec.path);
			return yield* finish(spec, "skipped", leftoverSkip(state.leftoverModule, relative));
		}
		// Nothing there is not "a directory that is no repository": `mount` is what puts it there.
		if (state._tag === "Missing") return yield* finish(spec, "skipped", { reason: "not-mounted" });
		if (state._tag !== "Repository") return yield* finish(spec, "skipped", { reason: "not-a-repository" });
		return yield* advance(spec, state);
	});

	return {
		inspect: Effect.fn("MountPlumbing.inspect")(inspect),
		mount,
		update,
	};
});

/**
 * The only module that runs git commands which change a checkout: clone, submodule add, fast-forward, sparse selection
 * and the gitlink stage. Its input is plain plumbing (a {@link MountSpec}); a later task maps okfit's bundle set onto it.
 *
 * @remarks
 * **Everything inside an existing checkout, read or write, runs in the kit's untrusted-repository mode** (the checkout
 * is another repository's content): its config cannot start fsmonitor, a hook, `uploadpack`, `core.gitProxy` or a
 * filter that only it defines, and a key whose name holds `=` is neutralised, not refused. `reuse: "scope"` reads the
 * mode's discovery once per segment of work; any write clears it. A skip is a returned outcome, never an error, and
 * leaves the checkout's working tree untouched. An access refusal (no such repository, no credentials, unreachable,
 * HTTP 401 or 403) is the `unavailable` action on the success channel; every other git failure is `MountGitError`.
 *
 * **The consumer's superproject is not under the mode.** The gitlink stage (`add`), `.git/info/exclude`,
 * `submoduleState`, `.gitmodules` and `submodule.<name>.url` reads run in the consumer's own repository, which is theirs
 * and trusted: a superproject-local `url.*.insteadOf` is the consumer's own choice and is honoured. `clone` and
 * `submodule add` of a MISSING checkout run there too and create the checkout, so there is no config of its own to
 * distrust yet; the kit closes `ext::` and `fd::` for them by default. A `submodule.<name>.url` in the superproject's
 * config that names another repository than the spec (`submodule update --init` clones from it, not from
 * `.gitmodules`) is a `url-mismatch` at `mount`.
 *
 * **Writes are not read-only, and `inspect({ fetch: true })` is one of them.** A fetch names the spec's URL and an
 * explicit refspec, never the remote `origin`, and a checkout whose `origin` is not the spec's URL is skipped as
 * `url-mismatch`. Nothing okfit runs recurses into the mounted repository's OWN submodules
 * (`fetch.recurseSubmodules=false`, `submodule.recurse=false`, never `recursive`): their config was never inspected.
 *
 * **A checkout whose own git config holds a key git does not write for a checkout is left alone; update it by hand.**
 * The local and worktree config is read before any fetch or write on a present checkout (and `inspect` reports the
 * keys as `localConfig`) against an ALLOW-LIST (`ALLOWED_KEYS`), not a deny-list: a key nobody thought of is refused.
 * `mount` and `update` skip it as `local-config` and `inspect({ fetch: true })` does not fetch. A checkout okfit made
 * has none. A skipped present clone gets no `.git/info/exclude` entry (a skipped outcome writes nothing), so it shows
 * as untracked in the superproject until it is updated by hand. Programs configured in the USER's global or system git
 * config (their own credential helper, their own git-lfs filter) run as usual: they are the user's own.
 *
 * **What a checkout follows.** `spec.branch`, else the remote default recorded as `origin/HEAD`, else the checked-out
 * branch. A clone okfit created always has `origin/HEAD`; a clone someone else made that sits on its own branch with
 * `origin/HEAD` unset follows THAT branch (set `origin/HEAD` with `git remote set-head origin <branch>` and it is skipped
 * as `other-branch` instead). A followed branch that no longer exists on the remote is `no-followed-branch` (and
 * `inspect({ fetch: true })` reports `fetched: false` with `followProblem`), never a failure.
 *
 * **A repository that uses submodules itself.** Nothing okfit runs recurses into the mounted repository's own nested
 * submodules and okfit never runs git inside one, so a fast-forward that moves a nested gitlink leaves the nested
 * checkout where it was. Those gitlinks are not local changes (they never make the checkout `dirty`); `nestedSubmodules`
 * names the ones that now differ and every outcome that did not skip says so in `detail`.
 *
 * **A leftover module directory is never reused.** `git submodule deinit` keeps the module's git directory
 * (`<git dir>/modules/<name>`; a LINKED worktree superproject keeps it under its own git directory, and never uses the
 * main work tree's) with its config and hooks, and `submodule update --init` would run them: a registered submodule whose path is empty but whose
 * module directory exists is `skipped` as `leftover-module` by `mount` and `update` (nothing is run, nothing deleted) and
 * `inspect` reports the directory as `leftoverModule` (relative to the superproject, else to the common git directory). `submodule add` of an unregistered one is refused by git itself over
 * an existing module directory.
 *
 * **Limits.** A fast-forward that overwrites an ignored file the remote now tracks is git's own contract and is not
 * guarded (a sparse change never deletes an ignored file, and one that would delete a tracked file flagged skip-worktree or
 * assume-unchanged that exists on disk is skipped as `dirty`).
 *
 * `core.ignorecase` (which git itself writes on macOS and Windows) makes git drop one of two incoming files whose names
 * differ only by case, silently and with a clean status. That is git's own behaviour and is not guarded.
 *
 * @public
 */
export class MountPlumbing extends Context.Service<
	MountPlumbing,
	{
		/** Where the checkout stands; with `fetch: false` no network command runs. */
		readonly inspect: (
			spec: MountSpec,
			options: { readonly fetch: boolean },
		) => Effect.Effect<MountState, MountGitError>;
		/** Puts the checkout there. A submodule goes to the commit the project records, and never past it. */
		readonly mount: (spec: MountSpec) => Effect.Effect<MountOutcome, MountGitError>;
		/**
		 * Fast-forwards the checkout to the followed branch; a submodule's gitlink is staged, never committed. Limit: a
		 * fast-forward overwrites an ignored file the remote now tracks, as git itself does; that is not guarded.
		 */
		readonly update: (spec: MountSpec) => Effect.Effect<MountOutcome, MountGitError>;
	}
>()("okfit/MountPlumbing") {
	/** Bind to a const once; each call of a layer-returning function would build twice. */
	static readonly layer: Layer.Layer<MountPlumbing, never, Git | FileSystem.FileSystem | Path.Path> = Layer.effect(
		this,
		make,
	);
}
