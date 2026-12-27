import { Option, Schema } from "effect";
import type { CheckoutGit, CheckoutReport } from "../mounts/run.js";
import { ENGINE_VERSION } from "../version.js";
import type { Distribution } from "./distribution.js";
import { DistributionField } from "./distribution.js";

/** What git reports about one present checkout; keys that are absent or empty are omitted. @public */
export const BundlesCheckoutGit = Schema.Struct({
	head: Schema.String,
	/** Absent when HEAD is detached. */
	branch: Schema.optionalKey(Schema.String),
	following: Schema.String,
	ahead: Schema.Number,
	behind: Schema.Number,
	dirty: Schema.Boolean,
	/** `false`: `ahead` and `behind` are 0 because nothing was compared, not because the checkout is current. */
	fetched: Schema.Boolean,
	/** Present (`true`) when this command fetched the followed branch successfully, so `ahead` and `behind` are against the remote as it is now; absent: they are as last fetched. */
	fetched_now: Schema.optionalKey(Schema.Literal(true)),
	/** `bundles --fetch` only: the remote refused the fetch (git's refusal, one scrubbed line); the counts are as last fetched. */
	fetch_problem: Schema.optionalKey(Schema.String),
	/** A submodule's recorded commit, whether HEAD moved off it, and (`true`, else absent) whether a new pin is staged in the project's repository and not committed yet. */
	pin: Schema.optionalKey(
		Schema.Struct({ commit: Schema.String, moved: Schema.Boolean, staged: Schema.optionalKey(Schema.Literal(true)) }),
	),
	/** The remote the checkout is wired to when it is not the declared one. */
	url_mismatch: Schema.optionalKey(Schema.String),
	/** The checkout has no `origin` remote at all. */
	no_origin: Schema.optionalKey(Schema.Literal(true)),
	/** Gitlinks of the mounted repository's own submodules (never initialised or recursed into), relative to the checkout. */
	nested_submodules: Schema.optionalKey(Schema.Array(Schema.String)),
	/** The paths that make the checkout dirty (the plumbing's own list; it may be capped). */
	dirty_paths: Schema.optionalKey(Schema.Array(Schema.String)),
	/** Why the followed branch could not be compared (for example its remote branch is missing). */
	follow_problem: Schema.optionalKey(Schema.String),
	/** The operation in progress (`merge`, `rebase`, ...). */
	operation: Schema.optionalKey(Schema.String),
	/** Keys of the checkout's own git config okfit cannot vouch for (names only). */
	local_config: Schema.optionalKey(Schema.Array(Schema.String)),
	/** A repository sits at the path of a registered submodule that git reports not initialised: `mount` and `update` skip it as `not-initialized`. */
	not_initialized: Schema.optionalKey(Schema.Literal(true)),
});
/** @public */
export type BundlesCheckoutGit = typeof BundlesCheckoutGit.Type;

/** One checkout of the `bundles` envelope. @public */
export const BundlesCheckout = Schema.Struct({
	name: Schema.String,
	repo: Schema.String,
	/** Project-relative with `/` when inside the project root, else absolute. */
	path: Schema.String,
	kind: Schema.Literals(["submodule", "clone", "path"]),
	managed: Schema.Boolean,
	access: Schema.Literals(["read", "read-write"]),
	declared_in: Schema.Literals(["project", "local"]),
	/** Present and `true` when the config marks the checkout private: a public file must not name the concepts of its bundles. */
	private: Schema.optionalKey(Schema.Literal(true)),
	state: Schema.Literals(["missing", "present", "unmanaged-directory", "invalid", "unavailable"]),
	action: Schema.optionalKey(
		Schema.Literals([
			"added",
			"initialized",
			"cloned",
			"fast-forwarded",
			"pinned",
			"unchanged",
			"skipped",
			"unavailable",
		]),
	),
	reason: Schema.optionalKey(
		Schema.Literals([
			"dirty",
			"ahead",
			"diverged",
			"other-branch",
			"detached",
			"url-mismatch",
			"not-a-repository",
			"not-mounted",
			"in-progress",
			"ignored-files",
			"local-config",
			"unborn",
			"no-followed-branch",
			"leftover-module",
			"not-initialized",
			"unmanaged",
			"invalid",
			"config",
		]),
	),
	detail: Schema.optionalKey(Schema.String),
	error: Schema.optionalKey(Schema.String),
	git: Schema.optionalKey(BundlesCheckoutGit),
	bundles: Schema.Array(
		Schema.Struct({
			name: Schema.String,
			state: Schema.Literals(["present", "not-mounted", "invalid"]),
			private: Schema.optionalKey(Schema.Literal(true)),
		}),
	),
	/** Where the checkout really is when a consumer link moved it off `path`: project-relative with `/` when inside, else absolute. */
	resolved_path: Schema.optionalKey(Schema.String),
	/** A `missing` submodule checkout whose module directory is still there (a leftover git refuses to initialise over). */
	leftover_module: Schema.optionalKey(Schema.String),
	/** Why the checkout contributes no bundles when its content could not be read (a root `okfit.toml` that does not parse, a bad discovery pattern, a link out): the set's own words. */
	bundles_problem: Schema.optionalKey(Schema.String),
	/** Why a present checkout gives no bundle although nothing went wrong, as one clause. */
	no_bundles: Schema.optionalKey(Schema.String),
	/** The checkout's path holds a file, not a directory (state `unmanaged-directory`). */
	file_in_the_way: Schema.optionalKey(Schema.Literal(true)),
	/** The path has a `.git` of its own whose config points the work tree at another directory (state `unmanaged-directory`). */
	worktree_elsewhere: Schema.optionalKey(Schema.Literal(true)),
	/** The path has a `.git` of its own that git cannot use, and no `core.worktree` (state `unmanaged-directory`). */
	unusable_git: Schema.optionalKey(Schema.Literal(true)),
	purpose: Schema.optionalKey(Schema.String),
	/** The checkout declares a `url` to fetch from; the URL itself is never printed, it may carry credentials. */
	url_set: Schema.optionalKey(Schema.Literal(true)),
});
/** @public */
export type BundlesCheckout = typeof BundlesCheckout.Type;

/**
 * `okfit bundles`, `bundles mount` and `bundles update`'s envelope, schema 1, snake_case. The exit code is decided here and
 * nowhere else. It is 64 when the write ran and the set could not be resolved again (`set_error`), or when a `mount` or
 * `update` has an `invalid` row in scope, or the LIST named a checkout whose row is `invalid` (slice 1, or a `config`
 * row): `config_error` says which (every other checkout was still processed). Else it is 1 when any checkout has an
 * `error` (a git failure). Else 0: an `unavailable` or skipped checkout is 0, and so is an invalid row of an unnamed list.
 *
 * @public
 */
export const BundlesEnvelope = Schema.Struct({
	schema: Schema.Literal(1),
	okfit_version: Schema.String,
	engine_version: Schema.String,
	distribution: DistributionField,
	command: Schema.Literals(["bundles", "bundles mount", "bundles update"]),
	project_root: Schema.String,
	checkouts: Schema.Array(BundlesCheckout),
	/** Set when a `mount` or `update` changed the checkouts but the set could not be resolved again afterwards: the message; `exit_code` is then 64. */
	set_error: Schema.optionalKey(Schema.String),
	/** Set when a `mount` or `update` met checkouts it can never mount as declared (rows with state `invalid`): which, and what to do. `exit_code` is then 64. */
	config_error: Schema.optionalKey(Schema.String),
	exit_code: Schema.Literals([0, 1, 64]),
});
/** @public */
export type BundlesEnvelope = typeof BundlesEnvelope.Type;

const gitOf = (git: CheckoutGit): BundlesCheckoutGit => ({
	head: git.head,
	...(Option.isSome(git.branch) ? { branch: git.branch.value } : {}),
	following: git.following,
	ahead: git.ahead,
	behind: git.behind,
	dirty: git.dirty,
	fetched: git.fetched,
	...(git.fetchedNow === true ? { fetched_now: true as const } : {}),
	...(git.fetchProblem === undefined ? {} : { fetch_problem: git.fetchProblem }),
	...(Option.isSome(git.pin)
		? {
				pin: {
					commit: git.pin.value.commit,
					moved: git.pin.value.moved,
					...(git.pin.value.staged === true ? { staged: true as const } : {}),
				},
			}
		: {}),
	...(Option.isSome(git.urlMismatch) && git.urlMismatch.value !== "" ? { url_mismatch: git.urlMismatch.value } : {}),
	// The plumbing says "no origin" as `Some("")`.
	...(Option.isSome(git.urlMismatch) && git.urlMismatch.value === "" ? { no_origin: true as const } : {}),
	...(git.nestedSubmodules !== undefined && git.nestedSubmodules.length > 0
		? { nested_submodules: [...git.nestedSubmodules] }
		: {}),
	...(git.followProblem === undefined ? {} : { follow_problem: git.followProblem }),
	...(git.dirtyPaths !== undefined && git.dirtyPaths.length > 0 ? { dirty_paths: [...git.dirtyPaths] } : {}),
	...(Option.isSome(git.operation) ? { operation: git.operation.value } : {}),
	...(git.localConfig.length > 0 ? { local_config: [...git.localConfig] } : {}),
	...(git.notInitialized === true ? { not_initialized: true as const } : {}),
});

/**
 * Builds the envelope from the reports of `inspectCheckouts`, `mountCheckouts` or `updateCheckouts`. `projectRoot` is the
 * absolute project root.
 *
 * @public
 */
export const bundlesEnvelope = (input: {
	readonly okfitVersion: string;
	readonly command: BundlesEnvelope["command"];
	readonly projectRoot: string;
	readonly checkouts: ReadonlyArray<CheckoutReport>;
	/** The caller named checkouts (`names` was not empty): an `invalid` row among them then makes `exit_code` 1. */
	readonly named?: boolean;
	/** The write ran but the set could not be resolved again: its message. Forces `exit_code` 64 and is carried as `set_error`. */
	readonly setError?: string;
	readonly distribution?: Distribution;
}): BundlesEnvelope => {
	// A write that meets a checkout it can never mount as declared fails the run (64) after processing the rest, and so does
	// a list that NAMES one. An unnamed list only reports the row.
	const unmountable =
		input.command === "bundles" && input.named !== true
			? []
			: input.checkouts.filter((report) => report.state === "invalid");
	const configError =
		unmountable.length === 0
			? undefined
			: `${String(unmountable.length)} checkout(s) cannot be ${input.command === "bundles" ? "used" : "mounted"} as declared: ${unmountable.map((report) => report.name).join(", ")}; fix the config (see the invalid rows above)`;
	return {
		schema: 1,
		okfit_version: input.okfitVersion,
		engine_version: ENGINE_VERSION,
		distribution: input.distribution ?? null,
		command: input.command,
		project_root: input.projectRoot,
		checkouts: input.checkouts.map((report) => ({
			name: report.name,
			repo: report.repo,
			path: report.path,
			kind: report.kind,
			managed: report.managed,
			access: report.access,
			declared_in: report.declaredIn,
			...(report.private === true ? { private: true as const } : {}),
			state: report.state,
			...(Option.isSome(report.action) ? { action: report.action.value } : {}),
			...(Option.isSome(report.reason) ? { reason: report.reason.value } : {}),
			...(Option.isSome(report.detail) ? { detail: report.detail.value } : {}),
			...(Option.isSome(report.error) ? { error: report.error.value } : {}),
			...(Option.isSome(report.git) ? { git: gitOf(report.git.value) } : {}),
			bundles: report.bundles.map((bundle) => ({
				name: bundle.name,
				state: bundle.state,
				...(bundle.private === true ? { private: true as const } : {}),
			})),
			...(Option.isSome(report.purpose) ? { purpose: report.purpose.value } : {}),
			...(report.urlSet ? { url_set: true as const } : {}),
			...(Option.isSome(report.resolvedPath) ? { resolved_path: report.resolvedPath.value } : {}),
			...(Option.isSome(report.leftoverModule) ? { leftover_module: report.leftoverModule.value } : {}),
			...(report.fileInTheWay === true ? { file_in_the_way: true as const } : {}),
			...(report.worktreeElsewhere === true ? { worktree_elsewhere: true as const } : {}),
			...(report.unusableGit === true ? { unusable_git: true as const } : {}),
			...(report.bundlesProblem === undefined ? {} : { bundles_problem: report.bundlesProblem }),
			...(report.noBundles === undefined ? {} : { no_bundles: report.noBundles }),
		})),
		...(input.setError === undefined ? {} : { set_error: input.setError }),
		...(configError === undefined ? {} : { config_error: configError }),
		exit_code:
			input.setError !== undefined || configError !== undefined
				? 64
				: input.checkouts.some((report) => Option.isSome(report.error))
					? 1
					: 0,
	};
};
