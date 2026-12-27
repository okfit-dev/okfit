import type { FileSystem } from "effect";
import { Effect, Option, Path } from "effect";
import { BundleReadOnlyError } from "../errors.js";
import { withinRoot } from "../validate/repository.js";
import type { CeilingHeld } from "./ceiling.js";
import { ceilingWalk } from "./ceiling.js";
import type { BundleCeiling, BundleEntry } from "./set.js";

/**
 * What makes a bundle read-only, as a refusal names it (the fields of `BundleReadOnlyError`).
 *
 * @public
 */
export interface ReadOnlySource {
	readonly checkout?: string;
	readonly checkouts?: ReadonlyArray<string>;
	readonly ceiling?: BundleCeiling;
	readonly ceilingRoot?: string;
	readonly table?: true;
	/** The bundle is a mounted code repository's own, which nothing writes from another project. */
	readonly repository?: true;
}

/**
 * What a read-only refusal names: the checkouts whose `access = "read"` narrowed the bundle and the bundle's own ceiling,
 * each when it did. With neither, the project's `[bundles.<name>]` table narrowed it: the checkout it sits in, if any.
 *
 * @public
 */
export const readOnlySource = (entry: BundleEntry): ReadOnlySource => {
	const { ceiling } = entry;
	const repository = entry.repositoryBundle === true ? { repository: true as const } : {};
	const own =
		ceiling === undefined
			? repository
			: {
					...repository,
					ceiling,
					...(entry.ceilingRoot === undefined ? {} : { ceilingRoot: entry.ceilingRoot }),
					...(entry.readOnlyTable === true ? { table: true as const } : {}),
				};
	const [first] = entry.readOnlyBy ?? [];
	if (first !== undefined) {
		return entry.readOnlyBy !== undefined && entry.readOnlyBy.length > 1
			? { ...own, checkout: first, checkouts: entry.readOnlyBy }
			: { ...own, checkout: first };
	}
	return ceiling === undefined && entry.repositoryBundle !== true && Option.isSome(entry.checkout)
		? { checkout: entry.checkout.value }
		: own;
};

/**
 * How `read_only_by` names a bundle's own config beside checkout names, which can hold no dot.
 *
 * @public
 */
export const READ_ONLY_BY_CONFIG = "okfit.toml";

/**
 * How `read_only_by` says that the bundle is a mounted code repository's own, beside checkout names, which can hold no space.
 *
 * @public
 */
export const READ_ONLY_BY_REPOSITORY = "code repository";

/**
 * The `read_only_by` of a listed bundle: the checkouts that narrowed it by name, `[bundles.<name>]` when that table did,
 * and `okfit.toml` when the bundle's own config did, or that of a bundle around it (or could not be read), and
 * `code repository` when it is a mounted code repository's own. Empty for a read-write bundle.
 *
 * @public
 */
export const readOnlyNames = (entry: BundleEntry): ReadonlyArray<string> => [
	...(entry.readOnlyBy ?? []),
	...(entry.readOnlyTable === true ? [`[bundles.${entry.name}]`] : []),
	...(entry.ceiling === undefined ? [] : [READ_ONLY_BY_CONFIG]),
	...(entry.repositoryBundle === true ? [READ_ONLY_BY_REPOSITORY] : []),
];

/**
 * Lets a write into `entry` proceed only when its access is `read-write`.
 *
 * @remarks
 * Call it before the first write and before any step that changes state elsewhere on the bundle's behalf (staging in
 * git). A `read` bundle fails {@link BundleReadOnlyError} naming the bundle and what
 * made it so.
 *
 * @public
 */
export const assertWritable = (entry: BundleEntry): Effect.Effect<void, BundleReadOnlyError> =>
	entry.access === "read-write"
		? Effect.void
		: Effect.fail(
				new BundleReadOnlyError({
					bundle: entry.name,
					root: entry.root,
					...readOnlySource(entry),
				}),
			);

/**
 * Splits `entries` into the bundles a writer may change and the `read` ones it must skip, each in its given order.
 *
 * @public
 */
export const writableOf = (
	entries: ReadonlyArray<BundleEntry>,
): { readonly writable: ReadonlyArray<BundleEntry>; readonly skipped: ReadonlyArray<BundleEntry> } => ({
	writable: entries.filter((entry) => entry.access === "read-write"),
	skipped: entries.filter((entry) => entry.access !== "read-write"),
});

/**
 * The guard each writer runs on its `entry` before it writes: {@link assertWritable}, or nothing for a dry run, which
 * reports and writes nothing.
 *
 * @internal
 */
export const guardWrite = (entry: BundleEntry, dryRun: boolean): Effect.Effect<void, BundleReadOnlyError> =>
	dryRun ? Effect.void : assertWritable(entry);

/**
 * Which of `files` (absolute, whether or not they exist) lie in a bundle whose own config makes it read-only for the
 * project that declares `entry`: `entry`'s own root, a bundle around it or one inside it.
 *
 * @remarks
 * Each config on the way is read now, not when the set was resolved, so a key added since holds the write. A bundle
 * the project declares over another repository's directory may contain one of that repository's bundles, whose files are
 * then files of both. Nothing is asked of an entry that was not made by `resolveBundleSet`.
 *
 * @internal
 */
export const heldFiles = (
	entry: BundleEntry,
	files: ReadonlyArray<string>,
): Effect.Effect<ReadonlyMap<string, CeilingHeld>, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const held = new Map<string, CeilingHeld>();
		const { ceilingScope } = entry;
		if (ceilingScope === undefined || files.length === 0) return held;
		const path = yield* Path.Path;
		const walk = yield* ceilingWalk(ceilingScope);
		const answers = new Map<string, CeilingHeld | undefined>();
		for (const file of files) {
			const directory = path.dirname(file);
			if (!answers.has(directory)) answers.set(directory, yield* walk.over(directory));
			const holder = answers.get(directory);
			if (holder !== undefined) held.set(file, holder);
		}
		return held;
	});

/**
 * The guard each writer runs on the files it is about to write into `entry`, after {@link guardWrite} and before the first
 * write: it fails {@link BundleReadOnlyError} when one lies in a bundle whose own config makes it read-only
 * ({@link heldFiles}). A dry run writes nothing and is not held.
 *
 * @internal
 */
export const guardFiles = (
	entry: BundleEntry,
	files: ReadonlyArray<string>,
	dryRun: boolean,
): Effect.Effect<void, BundleReadOnlyError, FileSystem.FileSystem | Path.Path> =>
	dryRun ? Effect.void : assertFilesWritable(entry, files);

/**
 * Lets a write of `files` (absolute, by real path or as the entry spells its root) into the read-write `entry` proceed only
 * when none lies in a bundle whose own config makes it read-only for the project: the bundle itself, one around it or one
 * inside it.
 *
 * @remarks
 * The configs are read when it is called. A front end that writes through an editor calls it; the engine's own writers do.
 *
 * @public
 */
export const assertFilesWritable = (
	entry: BundleEntry,
	files: ReadonlyArray<string>,
): Effect.Effect<void, BundleReadOnlyError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const [holder] = (yield* heldFiles(entry, files)).values();
		if (holder === undefined) return;
		const path = yield* Path.Path;
		const own = holder.root === (entry.realRoot ?? entry.root);
		const inside = !own && withinRoot(entry.realRoot ?? entry.root, holder.root, path);
		return yield* new BundleReadOnlyError({
			bundle: entry.name,
			root: entry.root,
			ceiling: holder.ceiling,
			...(own ? {} : { ceilingRoot: holder.root }),
			...(inside ? { place: "inside" as const } : {}),
		});
	});
