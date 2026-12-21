import { AppDirs } from "@effected/xdg";
import { Context, Effect, FileSystem, Layer, Path } from "effect";
import { GRANTS_FILE_NAME, readGrants } from "./store.js";

/**
 * What the grants say about one root: `absent` (nothing is granted there), `granted` (a pinned grant: only the pinned
 * digests run), `track` (a path-only grant: whatever the path holds runs), `environment` (the front end's override covers the
 * root: whatever the path holds runs, and file ownership is not asked) or `unreadable` (the grants file cannot be trusted, so
 * nothing counts; `why` says why, as words that follow the file's name).
 *
 * `owner` is the user id a `--foreign-owner` grant recorded (`null` for none); `covers` maps each pinned manifest (relative to
 * the root, `/` separators) to its revision digest; `at` is when the grant was made. `source` names what granted it for
 * `environment` (the variable).
 *
 * @public
 */
export interface GrantLookup {
	readonly state: "absent" | "granted" | "track" | "environment" | "unreadable";
	readonly root: string;
	readonly owner: number | null;
	readonly covers: ReadonlyMap<string, string>;
	readonly at: string | null;
	/** For `unreadable`: the grants file's path and why it cannot be trusted (words that follow its name). */
	readonly file?: string | undefined;
	readonly why?: string | undefined;
	/** For `unreadable`: what to do about it (the words that follow "to fix it": the file is deleted, a directory's write permission removed). */
	readonly fix?: string | undefined;
	readonly source?: string | undefined;
}

/**
 * What answers the question "has the user granted profile code to this root?". `lookup` takes a real path and never fails:
 * a grants file that cannot be read is the answer `unreadable`.
 *
 * @public
 */
export interface ProfileGrantsValue {
	readonly lookup: (root: string) => Effect.Effect<GrantLookup, never, FileSystem.FileSystem | Path.Path>;
}

/**
 * The answer when nothing is granted: what `okfit trust` resolves a repository under, so nothing it reads is imported.
 *
 * @public
 */
export const grantsNothing = (root: string): GrantLookup => ({
	state: "absent",
	root,
	owner: null,
	covers: new Map(),
	at: null,
});

/**
 * The user's profile-code grants. The default grants nothing, so a library consumer that provides nothing runs no profile
 * code from a path or a package: the front ends provide {@link profileGrantsFromFile}. The engine reads no environment.
 *
 * @public
 */
export const ProfileGrants = Context.Reference<ProfileGrantsValue>("okfit/ProfileGrants", {
	defaultValue: () => ({ lookup: (root) => Effect.succeed(grantsNothing(root)) }),
});

/**
 * The grants held in the file at `file` (see {@link readGrants}), read at every lookup: one `lstat` of the file (and of its directory when the file is absent), one capped read. The key is
 * the real path of the root, so a link to a granted root is the same root and a moved repository is not.
 *
 * @public
 */
export const profileGrantsFromFile = (file: string): ProfileGrantsValue => ({
	lookup: (root) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const real = yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => root));
			const read = yield* readGrants(file);
			if (read._tag === "Absent") return grantsNothing(real);
			if (read._tag === "Unusable")
				return { ...grantsNothing(real), state: "unreadable" as const, file, why: read.why, fix: read.fix };
			const grant = read.file.grants.find((each) => each.root === real);
			if (grant === undefined) return grantsNothing(real);
			return {
				state: grant.mode === "track" ? ("track" as const) : ("granted" as const),
				root: real,
				owner: grant.owner,
				covers: new Map(grant.profiles.map((profile) => [profile.manifest, profile.digest] as const)),
				at: grant.at,
			};
		}),
});

/**
 * The path of the grants file in the application's data directory: where `okfit trust` writes and where an editor watches.
 *
 * @public
 */
export const profileGrantsPath: Effect.Effect<string, never, AppDirs | Path.Path> = Effect.gen(function* () {
	const dirs = yield* AppDirs;
	const path = yield* Path.Path;
	return path.join(dirs.dirs.data, GRANTS_FILE_NAME);
});

/**
 * The layer a front end provides: the grants of the file in the application's data directory ({@link GRANTS_FILE_NAME}).
 * Bind it once at the composition root.
 *
 * @public
 */
export const profileGrantsLayer: Layer.Layer<never, never, AppDirs | Path.Path> = Layer.effect(
	ProfileGrants,
	Effect.map(profileGrantsPath, profileGrantsFromFile),
);

/**
 * What the front end read from the environment (`OKFIT_TRUSTED_ROOTS`): `roots` is `"any"` (every root), a list of absolute
 * paths, or `undefined` (unset). `source` names the variable for the notes that mention it. The engine reads no environment:
 * a front end builds this with {@link parseTrustedRoots}.
 *
 * @public
 */
export interface GrantOverrideValue {
	readonly roots: "any" | ReadonlyArray<string> | undefined;
	readonly source: string;
}

/**
 * The override a front end provides for a run that no person is at (CI, a container): the roots it lists count as granted in
 * track mode, and file ownership is not asked there. The default is none. A repository cannot set it: no config key names it.
 *
 * @public
 */
export const GrantOverride = Context.Reference<GrantOverrideValue>("okfit/GrantOverride", {
	defaultValue: () => ({ roots: undefined, source: "OKFIT_TRUSTED_ROOTS" }),
});

/**
 * Reads the value of `OKFIT_TRUSTED_ROOTS`: `*` (an entry that is exactly that) is every root, otherwise the absolute entries
 * of the list (split on `delimiter`: `:` on POSIX, `;` on Windows). An empty or unset value is no override. Entries that are
 * not absolute are dropped and counted in `ignored`, so the front end can warn that the variable names them. `isAbsolute` is
 * the platform's rule (`node:path`).
 *
 * @public
 */
export const parseTrustedRoots = (
	value: string | undefined,
	options: { readonly delimiter: string; readonly isAbsolute: (entry: string) => boolean; readonly source?: string },
): { readonly override: GrantOverrideValue; readonly ignored: number } => {
	const source = options.source ?? "OKFIT_TRUSTED_ROOTS";
	if (value === undefined || value === "") return { override: { roots: undefined, source }, ignored: 0 };
	const entries = value.split(options.delimiter).filter((entry) => entry !== "");
	if (entries.includes("*")) return { override: { roots: "any", source }, ignored: 0 };
	const roots = entries.filter((entry) => options.isAbsolute(entry));
	return { override: { roots, source }, ignored: entries.length - roots.length };
};

/**
 * The one line a front end tells the user when {@link parseTrustedRoots} dropped `ignored` entries (never called with zero).
 *
 * @public
 */
export const ignoredRootsNote = (source: string, ignored: number): string =>
	`${source} names ${ignored} ${ignored === 1 ? "entry that is not an absolute path" : "entries that are not absolute paths"}; ignored`;

/**
 * The grant that applies to `root` (a real path): the override when it covers the root, else what the grants file says.
 * Never fails.
 *
 * @internal
 */
export const lookupGrant = (spelled: string): Effect.Effect<GrantLookup, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		// A link to a granted root is the same root: both sides are compared by real path.
		const root = yield* fs.realPath(spelled).pipe(Effect.orElseSucceed(() => spelled));
		const override = yield* GrantOverride;
		const environment = (): GrantLookup => ({ ...grantsNothing(root), state: "environment", source: override.source });
		if (override.roots === "any") return environment();
		if (override.roots !== undefined) {
			for (const entry of override.roots) {
				const real = yield* fs.realPath(entry).pipe(Effect.orElseSucceed(() => path.resolve(entry)));
				if (real === root) return environment();
			}
		}
		const grants = yield* ProfileGrants;
		return yield* grants.lookup(root);
	});
