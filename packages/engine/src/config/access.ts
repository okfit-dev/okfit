import { Effect, Option } from "effect";
import { BundleReadOnlyError } from "../errors.js";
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
	readonly table?: true;
}

/**
 * What a read-only refusal names: the checkouts whose `access = "read"` narrowed the bundle and the bundle's own ceiling,
 * each when it did. With neither, the project's `[bundles.<name>]` table narrowed it: the checkout it sits in, if any.
 *
 * @public
 */
export const readOnlySource = (entry: BundleEntry): ReadOnlySource => {
	const { ceiling } = entry;
	const own =
		ceiling === undefined ? {} : { ceiling, ...(entry.readOnlyTable === true ? { table: true as const } : {}) };
	const [first] = entry.readOnlyBy ?? [];
	if (first !== undefined) {
		return entry.readOnlyBy !== undefined && entry.readOnlyBy.length > 1
			? { ...own, checkout: first, checkouts: entry.readOnlyBy }
			: { ...own, checkout: first };
	}
	return ceiling === undefined && Option.isSome(entry.checkout) ? { checkout: entry.checkout.value } : own;
};

/**
 * How `read_only_by` names a bundle's own config beside checkout names, which can hold no dot.
 *
 * @public
 */
export const READ_ONLY_BY_CONFIG = "okfit.toml";

/**
 * The `read_only_by` of a listed bundle: the checkouts that narrowed it by name, `[bundles.<name>]` when that table did,
 * and `okfit.toml` when the bundle's own config did (or could not be read). Empty for a read-write bundle.
 *
 * @public
 */
export const readOnlyNames = (entry: BundleEntry): ReadonlyArray<string> => [
	...(entry.readOnlyBy ?? []),
	...(entry.readOnlyTable === true ? [`[bundles.${entry.name}]`] : []),
	...(entry.ceiling === undefined ? [] : [READ_ONLY_BY_CONFIG]),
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
