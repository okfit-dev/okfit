import { Git, GitRemote } from "@effected/git";
import { ErrorText } from "@effected/kit";
import { PosixPath } from "@effected/walker";
import type { Access } from "@okfit/core";
import { Effect, FileSystem, Option, Path, Runtime, Schema } from "effect";
import type { BundleSet, BundleState, CheckoutEntry } from "../config/set.js";
import { BundleSetConfigError } from "../config/set.js";
import { scrubbedFailureText } from "../failureText.js";
import { PROJECT_CONFIG_NAMES } from "../init/scaffold.js";
import { withoutTrailingSlashes } from "../trailingSlashes.js";
import { withinRoot } from "../validate/repository.js";
import type { MountAction, MountOutcome, MountSkipReason, MountSpec, MountState } from "./plumbing.js";
import { MountGitError, MountPlumbing, mountPaths } from "./plumbing.js";

/**
 * `names` named a checkout the set does not declare.
 *
 * @public
 */
export class UnknownCheckoutError extends Schema.TaggedError<UnknownCheckoutError>()("UnknownCheckoutError", {
	name: Schema.String,
	declared: Schema.Array(Schema.String),
}) {
	/** A refused request: the caller named a checkout the set does not hold (exit 64). */
	override readonly [Runtime.errorExitCode] = 64;
	override get message(): string {
		return `unknown checkout "${this.name}"; declared: ${this.declared.length === 0 ? "none" : this.declared.join(", ")}`;
	}
}

/**
 * Git could not be asked about the project root (git missing, a dubious-ownership refusal, an unreadable repository):
 * not the same as "the project is no repository", so nothing was run. `message` is git's own.
 *
 * @public
 */
export class ProjectGitError extends Schema.TaggedError<ProjectGitError>()("ProjectGitError", {
	message: Schema.String,
}) {
	/** A git failure on the project's own repository: exit 1, as for any other git failure of the `bundles` commands. */
	override readonly [Runtime.errorExitCode] = 1;
}

/**
 * What git says about a present checkout: the plumbing's own `Repository` state, carried through whole.
 *
 * @public
 */
export type CheckoutGit = Extract<MountState, { readonly _tag: "Repository" }>;

/**
 * Where a checkout stands in a report.
 *
 * - `missing`: nothing there (or an empty directory, or a submodule registered and not initialised).
 * - `present`: the top of a work tree of its own; {@link CheckoutReport.git} says what git reports.
 * - `unmanaged-directory`: a directory that is not a work tree of its own (okfit makes nothing of it).
 * - `invalid`: slice 1 refused the path (it goes through a link stored in another checkout that leaves it); no git ran.
 * - `unavailable`: a `mount` or `update` was refused by the remote. What is on disk afterwards is told by `git` (`Some`
 *   when a repository is there, `None` when nothing was made) and `action` is `unavailable` too.
 *
 * @public
 */
export type CheckoutReportState = "missing" | "present" | "unmanaged-directory" | "invalid" | "unavailable";

/**
 * One declared checkout as a front end renders it.
 *
 * @public
 */
export interface CheckoutReport {
	readonly name: string;
	/** The repository, normalised. */
	readonly repo: string;
	/** Project-relative with `/` separators when inside the project root, else the absolute path. */
	readonly path: string;
	readonly kind: "submodule" | "clone" | "path";
	readonly managed: boolean;
	readonly access: Access;
	readonly declaredIn: "project" | "local";
	/** The checkout is private, and every bundle in it. Absent when it is not. */
	readonly private?: true;
	readonly state: CheckoutReportState;
	/** Whole plumbing state of a present checkout; `None` otherwise. */
	readonly git: Option.Option<CheckoutGit>;
	/**
	 * The bundles the set says this checkout contributes, with their state in the set passed in. Never re-resolved: after
	 * a `mount` or `update` the set is stale, and the front end resolves again.
	 */
	readonly bundles: ReadonlyArray<{ readonly name: string; readonly state: BundleState; readonly private?: true }>;
	/** `None` for the list. */
	readonly action: Option.Option<MountAction>;
	/** `invalid`: slice 1 refused the path; `config`: the declaration cannot be managed here (list mode: `detail` says why). */
	readonly reason: Option.Option<MountSkipReason | "unmanaged" | "invalid" | "config">;
	readonly detail: Option.Option<string>;
	/** A git failure on this checkout (message only, credentials already redacted); the other checkouts still ran. */
	readonly error: Option.Option<string>;
	readonly purpose: Option.Option<string>;
	/** The checkout declares a `url`; the value is never reported (it may carry credentials). */
	readonly urlSet: boolean;
	/**
	 * Where the checkout really is when that is not where it was written (a consumer link on the way): project-relative
	 * with `/` when inside the project root, else absolute. `None` when the written path is the real one.
	 */
	readonly resolvedPath: Option.Option<string>;
	/** A `missing` submodule checkout whose module directory is still there (the plumbing's `leftoverModule`), as a project-relative path when inside the project. */
	readonly leftoverModule: Option.Option<string>;
	/** The checkout's path holds a file, not a directory (state `unmanaged-directory`): a file is in the way. */
	readonly fileInTheWay?: true;
	/** The path has a `.git` of its own whose config points the work tree at another directory (state `unmanaged-directory`): it is left alone. */
	readonly worktreeElsewhere?: true;
	/** The path has a `.git` of its own that git cannot use (a corrupt one; state `unmanaged-directory`): it is left alone. */
	readonly unusableGit?: true;
	/**
	 * Why the checkout's bundles were not resolved (its root `okfit.toml` does not parse, a discovery pattern does not
	 * compile, a link leaves it): the set's own words, as `validate` reports them. Absent when nothing went wrong; the
	 * checkout is then listed with the bundles the set holds.
	 */
	readonly bundlesProblem?: string;
	/** Why a present checkout gives no bundle although nothing went wrong, as one clause. */
	readonly noBundles?: string;
}

/**
 * The remote URL git clones a checkout from, decided by the repository as the consumer wrote it.
 *
 * @remarks
 * `owner/name` is GitHub (`https://github.com/owner/name.git`), a scheme-less `host/owner/name` is
 * `https://host/owner/name.git`, and anything the kit's `GitRemote.parse` reads as a URL, an scp address or a transport
 * is used as written. A path form that is absolute is a local repository used as written; one that starts with `./` or
 * `../` is resolved by `resolveLocal` (the caller's base: the project root, since a checkout entry does not carry the
 * directory of the config file that declared it). A `~` is NOT expanded: `~/x` is a relative path under that base
 * (documented, not endorsed).
 *
 * @public
 */
export const mountUrl = (repo: string, resolveLocal: (relative: string) => string = (relative) => relative): string => {
	const text = repo.trim();
	const parsed = GitRemote.parse(text);
	if (Option.isNone(parsed)) return text;
	const form = parsed.value;
	if (form._tag !== "GitRemotePath") return text;
	const written = form.path;
	if (written.startsWith("/")) return written;
	if (written === "." || written === ".." || /^(\.{1,2}\/|~)/.test(written)) return resolveLocal(written);
	const bare = withoutTrailingSlashes(written).replace(/\.git$/, "");
	return bare.split("/").length >= 3 ? `https://${bare}.git` : `https://github.com/${bare}.git`;
};

/**
 * Where a checkout is fetched from: the `url` key as written (a relative local path resolved against the project root;
 * every other form untouched), else the URL derived from the repository as written.
 *
 * @internal
 */
export const fetchUrl = (entry: CheckoutEntry, resolveLocal: (relative: string) => string): string =>
	Option.match(entry.url, {
		onNone: () => mountUrl(entry.repoRaw, resolveLocal),
		onSome: (url) => {
			const parsed = GitRemote.parse(url.trim());
			return Option.isSome(parsed) && parsed.value._tag === "GitRemotePath" && !parsed.value.path.startsWith("/")
				? resolveLocal(parsed.value.path)
				: url.trim();
		},
	});

const stateOf = (
	state: MountState,
): {
	readonly state: CheckoutReportState;
	readonly git: Option.Option<CheckoutGit>;
	readonly leftover: Option.Option<string>;
	readonly file: boolean;
	readonly elsewhere: boolean;
	readonly unusable: boolean;
} =>
	state._tag === "Repository"
		? {
				state: "present",
				git: Option.some(state),
				leftover: Option.none(),
				file: false,
				elsewhere: false,
				unusable: false,
			}
		: {
				state: state._tag === "Missing" ? "missing" : "unmanaged-directory",
				git: Option.none(),
				leftover: Option.fromNullishOr(state._tag === "Missing" ? state.leftoverModule : undefined),
				file: state._tag === "Directory" && state.file === true,
				elsewhere: state._tag === "Directory" && state.worktreeElsewhere === true,
				unusable: state._tag === "Directory" && state.unusableGit === true,
			};

/** The repository that owns `.gitmodules` and `.git/info/exclude` for a top-level checkout. */
interface Project {
	/** The project root's real path. */
	readonly real: string;
	/** The work tree the plumbing runs a checkout's superproject operations in; `real` when the project is no repository. */
	readonly superproject: string;
	readonly inWorkTree: boolean;
}

type Mode =
	| { readonly _tag: "list"; readonly fetch: boolean; readonly quick?: true }
	| { readonly _tag: "mount" }
	| { readonly _tag: "update" };

/** What a local config file may not write on a submodule checkout. */
const SUBMODULE_FIXED_KEYS = ["kind", "path", "repo", "url", "branch"] as const;

const declarationOf = (entry: CheckoutEntry): string => `[checkouts.${entry.name}] (${entry.declaredIn} config)`;

const refuse = (reason: string, entry: CheckoutEntry): BundleSetConfigError =>
	new BundleSetConfigError({ reason, declarations: [declarationOf(entry)] });

const run = (set: BundleSet, names: ReadonlyArray<string>, mode: Mode) =>
	Effect.gen(function* () {
		const plumbing = yield* MountPlumbing;
		const git = yield* Git;
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;

		// Selection: declaration order, a name given twice once, an unknown name refuses before anything runs.
		const declared = set.checkouts.map((entry) => entry.name);
		for (const name of names) {
			if (!declared.includes(name)) return yield* new UnknownCheckoutError({ name, declared });
		}
		const wanted = new Set(names);
		const selected = names.length === 0 ? set.checkouts : set.checkouts.filter((entry) => wanted.has(entry.name));

		// The project root and its git work tree, asked once and only when some checkout will be handed to the plumbing.
		const usable = selected.filter((entry) => entry.state !== "invalid");
		const project: Option.Option<Project> =
			usable.length === 0
				? Option.none()
				: Option.some(
						yield* Effect.gen(function* () {
							const real = yield* fs.realPath(set.projectRoot).pipe(Effect.orElseSucceed(() => set.projectRoot));
							// `None` is "not a work tree" (a submodule is then refused with that reason); a failure to ask is not.
							const identity = yield* git
								.treeIdentity(real)
								.pipe(
									Effect.mapError(
										(error) =>
											new ProjectGitError({ message: scrubbedFailureText(error, [[real, "<project>"]]).trimEnd() }),
									),
								);
							return Option.isSome(identity)
								? ({ real, superproject: identity.value.toplevel, inWorkTree: true } as const)
								: ({ real, superproject: real, inWorkTree: false } as const);
						}),
					);

		// Config errors, all before the first plumbing call. Only the SELECTION is judged: a misconfigured checkout the
		// caller did not name does not block the one they did.
		/** `target` relative to `base` with `/` separators, or as given when it lies outside `base`. */
		const displayRelative = (target: string, base: string): string => {
			const relative = PosixPath.relative(base, target);
			return relative === ".." || relative.startsWith("../") || relative.startsWith("/") ? target : relative;
		};
		const displayPath = (target: string): string => displayRelative(target, set.projectRoot);
		const localFile = Option.match(Option.fromNullishOr(set.sources.find((source) => source.tier === "local")), {
			onNone: () => "the local config",
			onSome: (source) => displayPath(source.path),
		});
		// Each segment is compared to `.git` after case-folding and trimming trailing spaces and dots, which Windows ignores
		// (`.git `, `.git.`). The 8.3 short names (`git~1`) are out of scope.
		const isGitSegment = (target: string) =>
			target.split(/[\\/]+/).some((segment) => segment.replace(/[ .]+$/, "").toLowerCase() === ".git");
		const problemOf = (entry: CheckoutEntry): BundleSetConfigError | undefined => {
			if (!entry.managed) return undefined;
			if (entry.declaredIn === "local" && entry.kind === "submodule") {
				return refuse(
					`checkout "${entry.name}" is declared in the local config with kind = "submodule"; a submodule changes committed files (.gitmodules and the gitlink), so declare it with kind = "clone" there`,
					entry,
				);
			}
			// The git-ignored local file may not change committed files: on a submodule it may not move or retarget it.
			if (entry.kind === "submodule") {
				const written = SUBMODULE_FIXED_KEYS.find((key) => entry.localKeys?.includes(key));
				if (written !== undefined) {
					return refuse(
						`the local config (${localFile}) sets "${written}" on submodule checkout "${entry.name}"; a submodule changes committed files (.gitmodules and the gitlink), so only access, bundles, purpose, layout and start_here may be set there; put "${written}" in the project config or declare a clone`,
						entry,
					);
				}
			}
			if (entry.state === "invalid" || Option.isNone(project)) return undefined;
			const root = project.value;
			const real = entry.real ?? entry.path;
			// Case-insensitive, any segment, written form or real path: a case-folding filesystem reads `.GIT` as `.git`.
			if (isGitSegment(entry.path) || isGitSegment(real)) {
				return refuse(`checkout "${entry.name}" is inside a .git directory (${displayPath(entry.path)})`, entry);
			}
			// A managed checkout may not sit inside another declared checkout (managed or not): by real path.
			const holder = set.checkouts.find(
				(other) =>
					other.name !== entry.name &&
					other.state !== "invalid" &&
					other.real !== undefined &&
					withinRoot(other.real, real, path),
			);
			if (holder !== undefined) {
				return new BundleSetConfigError({
					reason: `checkout "${entry.name}" lies inside checkout "${holder.name}", which is another repository; move one of them`,
					declarations: [declarationOf(entry), declarationOf(holder)],
				});
			}
			// The other direction: it may not contain another declared checkout either, whether or not that one is selected.
			const held = set.checkouts.find(
				(other) =>
					other.name !== entry.name &&
					other.state !== "invalid" &&
					other.real !== undefined &&
					withinRoot(real, other.real, path),
			);
			if (held !== undefined) {
				return new BundleSetConfigError({
					reason: `checkout "${entry.name}" contains checkout "${held.name}", which is another repository; move one of them`,
					declarations: [declarationOf(entry), declarationOf(held)],
				});
			}
			// A bundle the consumer holds itself (not inside any declared checkout): a managed checkout may not sit strictly
			// inside its root. Equal to the root is the "repository that is one bundle" case and stays legal. Compared by the
			// real root when the bundle exists, and by the written root always (a bundle directory not created yet).
			const ownBundle = set.bundles.find(
				(bundle) =>
					Option.isNone(bundle.checkout) &&
					bundle.state !== "invalid" &&
					[bundle.root, bundle.realRoot].some(
						(root) =>
							root !== undefined &&
							[entry.path, real].some((target) => target !== root && withinRoot(root, target, path)),
					),
			);
			if (ownBundle !== undefined) {
				return new BundleSetConfigError({
					reason: `checkout "${entry.name}" lies inside bundle "${ownBundle.name}", which the project itself holds; a checkout there would write into the bundle's own directory. Move the checkout or the bundle`,
					declarations: [declarationOf(entry), `bundle "${ownBundle.name}" (${ownBundle.declaredIn} config)`],
				});
			}
			if (entry.kind === "clone") {
				return withinRoot(real, root.real, path)
					? refuse(`checkout "${entry.name}" may not be the project root or contain it`, entry)
					: undefined;
			}
			if (!root.inWorkTree) {
				return refuse(
					`checkout "${entry.name}" has kind = "submodule" but the project root is not inside a git work tree, so there is no repository to hold the submodule; use kind = "clone"`,
					entry,
				);
			}
			if (!withinRoot(set.projectRoot, entry.path, path) || !withinRoot(root.real, real, path) || real === root.real) {
				return refuse(
					`checkout "${entry.name}" has kind = "submodule" but its path is outside the project root, or leaves it through a link; a submodule belongs to the project's own repository, so move it inside or use kind = "clone"`,
					entry,
				);
			}
			return undefined;
		};
		const problems = new Map<string, BundleSetConfigError>();
		for (const entry of selected) {
			const problem = problemOf(entry);
			if (problem === undefined) continue;
			// A run that writes fails whole, before any call; the list reports the checkout's own row and goes on.
			if (mode._tag !== "list") return yield* problem;
			problems.set(entry.name, problem);
		}

		const bundlesOf = (entry: CheckoutEntry) =>
			set.bundles
				.filter((bundle) => Option.exists(bundle.checkout, (name) => name === entry.name))
				.map((bundle) => ({
					name: bundle.name,
					state: bundle.state,
					...(bundle.private === undefined ? {} : { private: true as const }),
				}));
		/** Where the checkout really is, when a consumer link moved it off the written path. */
		const resolvedPathOf = (entry: CheckoutEntry): Option.Option<string> =>
			Option.flatMap(project, (root) => {
				if (entry.real === undefined) return Option.none();
				const expected = withinRoot(set.projectRoot, entry.path, path)
					? path.resolve(root.real, path.relative(set.projectRoot, entry.path))
					: entry.path;
				return entry.real === expected ? Option.none() : Option.some(displayRelative(entry.real, root.real));
			});
		/** The report fields a plumbing state decides. */
		const fromState = (state: MountState) => {
			const found = stateOf(state);
			return {
				state: found.state,
				git: found.git,
				// Display text from the plumbing (superproject-relative or a placeholder form): never path arithmetic on it.
				leftoverModule: found.leftover,
				...(found.file ? { fileInTheWay: true as const } : {}),
				...(found.elsewhere ? { worktreeElsewhere: true as const } : {}),
				...(found.unusable ? { unusableGit: true as const } : {}),
			};
		};
		const report = (
			entry: CheckoutEntry,
			fields: Partial<
				Pick<
					CheckoutReport,
					| "state"
					| "git"
					| "action"
					| "reason"
					| "detail"
					| "error"
					| "leftoverModule"
					| "fileInTheWay"
					| "worktreeElsewhere"
				>
			>,
		): CheckoutReport => ({
			name: entry.name,
			repo: entry.repo,
			path: displayPath(entry.path),
			kind: entry.kind,
			managed: entry.managed,
			access: entry.access,
			declaredIn: entry.declaredIn,
			...(entry.private === undefined ? {} : { private: true as const }),
			state: entry.state === "not-mounted" ? "missing" : "present",
			git: Option.none(),
			bundles: bundlesOf(entry),
			action: Option.none(),
			reason: Option.none(),
			detail: Option.none(),
			error: Option.none(),
			purpose: entry.purpose,
			urlSet: Option.isSome(entry.url),
			resolvedPath: resolvedPathOf(entry),
			leftoverModule: Option.none(),
			...(entry.bundlesProblem === undefined ? {} : { bundlesProblem: entry.bundlesProblem }),
			...(entry.noBundles === undefined ? {} : { noBundles: entry.noBundles }),
			...fields,
		});

		const specOf = (entry: CheckoutEntry, root: Project): MountSpec => ({
			name: entry.name,
			url: fetchUrl(entry, (relative) => path.resolve(set.projectRoot, relative)),
			// The path the resolver placed: the plumbing trusts it and never follows a link again.
			path: entry.real ?? entry.path,
			// An unmanaged checkout is only ever inspected: the clone reads touch the least of the superproject.
			kind: entry.kind === "submodule" ? "submodule" : "clone",
			superproject: root.superproject,
			// Without its config a repository's bundles cannot be found, so that comes along whatever the list says.
			sparse: entry.managed ? Option.map(entry.sparse, (paths) => [...paths, ...PROJECT_CONFIG_NAMES]) : Option.none(),
			branch: entry.branch,
		});

		/**
		 * Whether a repository sits at a submodule's path although git does not have that submodule initialised (the project
		 * registers none, or registers it uninitialised): `mount` would skip it. Reads only `.gitmodules` and `git submodule
		 * status`, which run nothing in a nested repository.
		 */
		const strandedAt = (spec: MountSpec): Effect.Effect<boolean, MountGitError> =>
			Effect.gen(function* () {
				if (!(yield* fs.exists(path.join(spec.path, ".git")).pipe(Effect.orElseSucceed(() => false)))) return false;
				const sub = yield* git.submoduleState(spec.superproject, path.relative(spec.superproject, spec.path)).pipe(
					Effect.mapError(
						(error) =>
							new MountGitError({
								checkout: spec.path,
								operation: "submodule-state",
								message: scrubbedFailureText(error, mountPaths(spec)),
							}),
					),
				);
				return Option.isNone(sub) || (!sub.value.initialized && !sub.value.conflicted);
			});

		const one = (entry: CheckoutEntry): Effect.Effect<CheckoutReport> => {
			const problem = problems.get(entry.name);
			if (problem !== undefined) {
				return Effect.succeed(
					report(entry, { state: "invalid", reason: Option.some("config"), detail: Option.some(problem.message) }),
				);
			}
			if (entry.state === "invalid" || Option.isNone(project)) {
				return Effect.succeed(report(entry, { state: "invalid", reason: Option.some("invalid") }));
			}
			const spec = specOf(entry, project.value);
			// `quick` (the advice `context` prints) asks git only about a managed checkout that is not mounted, where a leftover
			// module directory decides whether a mount would be skipped: a present one keeps what the set already says.
			const quick = mode._tag === "list" && mode.quick === true && entry.state !== "not-mounted";
			const inspected = (fetch: boolean): Effect.Effect<CheckoutReport, MountGitError> =>
				quick
					? entry.managed && entry.kind === "submodule"
						? Effect.map(strandedAt(spec), (stranded) =>
								report(entry, stranded ? { reason: Option.some("not-initialized" as const) } : {}),
							)
						: Effect.succeed(report(entry, {}))
					: // An unmanaged checkout that is not mounted is `missing` with no call. A managed one is asked (read-only, never
						// fetched) so the report can say why a `mount` will skip it (a leftover module directory).
						entry.state === "not-mounted" && !entry.managed
						? Effect.succeed(report(entry, { state: "missing" }))
						: Effect.map(plumbing.inspect(spec, { fetch }), (found) => report(entry, fromState(found)));
			const attempt: Effect.Effect<CheckoutReport, MountGitError> = (() => {
				if (mode._tag === "list") return inspected(entry.managed && mode.fetch && entry.state !== "not-mounted");
				if (!entry.managed) {
					return Effect.map(inspected(false), (found) => ({ ...found, reason: Option.some("unmanaged" as const) }));
				}
				const call = mode._tag === "mount" ? plumbing.mount(spec) : plumbing.update(spec);
				return Effect.map(call, (outcome: MountOutcome) =>
					report(entry, {
						...fromState(outcome.state),
						...(outcome.action === "unavailable" ? { state: "unavailable" as const } : {}),
						action: Option.some(outcome.action),
						reason: outcome.reason,
						detail: outcome.detail,
					}),
				);
			})();
			return attempt.pipe(
				// One checkout's git failure is its own entry; the others still run.
				Effect.catchTag("MountGitError", (error) =>
					Effect.succeed(report(entry, { error: Option.some(error.message) })),
				),
				// A defect while handling one checkout (the plumbing's or the mapping's) is that row's error too, never the end of the run.
				Effect.catchDefect((defect) =>
					Effect.succeed(
						report(entry, {
							error: Option.some(`internal error: ${ErrorText.describe(defect)}`),
						}),
					),
				),
			);
		};

		// Sequential on purpose: two submodule operations in one superproject contend for `.git/index.lock`.
		return yield* Effect.forEach(selected, one, { concurrency: 1 });
	});

/**
 * Where each selected checkout stands, with no network command unless `fetch` is set (and then only for a managed one).
 * `names` empty is every checkout; the result is in declaration order.
 *
 * @remarks
 * A checkout whose slice 1 state is `invalid` is never handed to the plumbing. An unmanaged one (`kind = "path"`, or
 * no kind) is read through the plumbing's untrusted read mode (read-only, and protected from the directory's own git
 * config) and never fetched, even under `fetch`; one that is not mounted reports `missing` with no call. A checkout
 * whose declaration cannot be managed here fails {@link BundleSetConfigError} before any call. One checkout's git
 * failure lands in its own report (`error`), never as a failure of the whole.
 *
 * @public
 */
export const inspectCheckouts = Effect.fn("Checkouts.inspect")(function* (
	set: BundleSet,
	options: { readonly fetch: boolean; readonly names: ReadonlyArray<string> },
) {
	return yield* run(set, options.names, { _tag: "list", fetch: options.fetch });
});

/**
 * What the list would say about every checkout, read cheaply, for the orientation `context` prints: nothing is fetched
 * and git is asked only about a managed checkout that is not mounted (a leftover module directory means `mount` will
 * skip it). A checkout the list reports `invalid` (the boundary, or a declaration that cannot be managed here) comes back
 * `invalid`; the rest keep what the set already says. One checkout's git failure is its row's `error`, never a failure.
 *
 * @public
 */
export const adviseCheckouts = Effect.fn("Checkouts.advise")(function* (set: BundleSet) {
	return yield* run(set, [], { _tag: "list", fetch: false, quick: true });
});

/**
 * Puts each selected managed checkout in place: clones or adds what is missing, and leaves what is there alone.
 *
 * @remarks
 * **Access.** `access = "read"` does not stop a mount or an update: fetching a read-only reference checkout and
 * fast-forwarding it is how it stays current. `read` forbids okfit and agents from EDITING content there (slice 1's
 * writers, slice 3's enforcement).
 *
 * **Boundary.** A checkout whose state is `invalid` gets no plumbing call of any kind (reports `invalid`). The plumbing
 * is handed the real path slice 1's resolver placed (`CheckoutEntry.real`), so it never follows a link again. A
 * managed checkout may not have a `.git` segment (any case, written or real path), and may not sit inside another
 * declared checkout, managed or not (compared by real path). A `kind = "submodule"` must lie inside the project root
 * (lexically and by real path) and the project must be inside a git work tree. A `kind = "clone"` may be outside the
 * project (the consumer's own links are followed) but may not be or contain the project root.
 *
 * **The local file.** `okfit.local.toml` is git-ignored, so it may not change committed files: a checkout declared
 * there with `kind = "submodule"` is refused, and on a checkout whose effective kind is `submodule` the local file may
 * set only `access`, `bundles`, `purpose`, `layout` and `start_here` (never `kind`, `path`, `repo`, `url` or `branch`).
 * It may take over a path or clone checkout as a clone, and move a clone. Each failure is a {@link BundleSetConfigError}
 * naming the key and the checkout, raised before any call and only for checkouts in the selection.
 *
 * A submodule the local file re-declares as `kind = "clone"` is read as a clone: its pin is not tracked, a fast-forward
 * does not restage the gitlink, and the exclude entry it gets does not hide the tracked gitlink.
 *
 * **Superproject.** Every checkout is given the project's own git work tree as `superproject` (the work tree
 * containing the project root; the project root itself when it is no repository, where a clone works and no exclude is
 * written).
 *
 * **Staleness.** The `set` passed in is not re-resolved: `bundles[].state` in the reports is what it said before the
 * write, and the front end resolves again. Checkouts run one after another (two submodule operations in one
 * superproject contend for `.git/index.lock`), and a failure on one is its `error`, not the end of the run.
 * An unmanaged checkout reports `reason: "unmanaged"` and no action.
 *
 * **Limits.** A typed git failure (`MountGitError`) is that checkout's `error` (message only) and the run goes on. So
 * is any defect met while handling one checkout, in okfit's own mapping of the answer or thrown by the plumbing service
 * itself: its row's `error` reads `internal error: <message>`, and the other checkouts still run. Every string the plumbing returns (`detail`, `leftoverModule`, `urlMismatch`, `dirtyPaths`,
 * `followProblem`, `nestedSubmodules`) is display text or a checkout-relative path, carried through unchanged: it is
 * never resolved against the project. Between resolving the set and cloning there is a window, the whole command: a directory swapped for a
 * symbolic link in it is followed, and the part of a path that does not exist yet can be created as a link by anyone
 * who can write there. That is the plan's accepted limit.
 *
 * @public
 */
export const mountCheckouts = Effect.fn("Checkouts.mount")(function* (
	set: BundleSet,
	options: { readonly names: ReadonlyArray<string> },
) {
	return yield* run(set, options.names, { _tag: "mount" });
});

/**
 * Fast-forwards each selected managed checkout; same boundary, access, staleness and failure rules as
 * {@link mountCheckouts}. A submodule's gitlink is staged, never committed.
 *
 * @public
 */
export const updateCheckouts = Effect.fn("Checkouts.update")(function* (
	set: BundleSet,
	options: { readonly names: ReadonlyArray<string> },
) {
	return yield* run(set, options.names, { _tag: "update" });
});
