import { Effect, Option } from "effect";
import { BundleReadOnlyError } from "../errors.js";
import type { BundleEntry } from "./set.js";

/**
 * Which checkout a read-only refusal names: the checkouts whose `access = "read"` narrowed the bundle, else the checkout
 * it sits in (its own entry's `access` narrowed it).
 *
 * @public
 */
export const readOnlySource = (
	entry: BundleEntry,
): { readonly checkout?: string; readonly checkouts?: ReadonlyArray<string> } => {
	const [first] = entry.readOnlyBy ?? [];
	if (first !== undefined) {
		return entry.readOnlyBy !== undefined && entry.readOnlyBy.length > 1
			? { checkout: first, checkouts: entry.readOnlyBy }
			: { checkout: first };
	}
	return Option.isSome(entry.checkout) ? { checkout: entry.checkout.value } : {};
};

/**
 * Lets a write into `entry` proceed only when its access is `read-write`.
 *
 * @remarks
 * Call it before the first write and before any step that changes state elsewhere on the bundle's behalf (staging in
 * git). A `read` bundle fails {@link BundleReadOnlyError} naming the bundle and, when it came from one, its checkout.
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
