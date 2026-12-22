import type { FileSystem } from "effect";
import { Effect, Option, Path } from "effect";
import type { BundleEntry, BundleSet } from "../config/set.js";
import type { LoadedSet } from "./references.js";
import type { PathOps } from "./repository.js";
import { realOrAbsent, withinRoot } from "./repository.js";

/** Whether one of the two directories holds the other (or they are the same one). */
const overlaps = (a: string, b: string, path: PathOps): boolean => withinRoot(a, b, path) || withinRoot(b, a, path);

/**
 * Per present bundle of `selected`, by `entry.root`: the roots of the bundles its validation needs, itself included.
 * A selected bundle that is not present has no entry.
 *
 * @remarks
 * A bundle needs itself and every present bundle a value under one of its declared reference roots could land in: the
 * two directories overlap, as written or by real path (the containment `resolveReference` tests, turned round). The
 * references of a referenced bundle are not followed.
 *
 * The rule reads declarations, not the values the concepts write: a reference that is declared and never used counts,
 * and a root that covers a whole repository names every bundle in it. A root whose real path cannot be resolved is
 * compared as written only; resolving a value under it reports the failure.
 *
 * @internal
 */
export const neededBundles = (
	set: BundleSet,
	selected: ReadonlyArray<BundleEntry>,
): Effect.Effect<ReadonlyMap<string, ReadonlySet<string>>, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const present = set.bundles.filter((bundle) => bundle.state === "present");
		/** The roots of the bundles each reference root overlaps, by its directory: several bundles may name one. */
		const reached = new Map<string, ReadonlyArray<string>>();
		const reachedFrom = (local: string) =>
			Effect.gen(function* () {
				const known = reached.get(local);
				if (known !== undefined) return known;
				const real = yield* realOrAbsent(local).pipe(Effect.orElseSucceed(() => Option.none<string>()));
				const roots = present
					.filter(
						(bundle) =>
							overlaps(bundle.root, local, path) ||
							(bundle.realRoot !== undefined && Option.isSome(real) && overlaps(bundle.realRoot, real.value, path)),
					)
					.map((bundle) => bundle.root);
				reached.set(local, roots);
				return roots;
			});
		const needed = new Map<string, ReadonlySet<string>>();
		for (const entry of selected) {
			if (entry.state !== "present") continue;
			const roots = new Set([entry.root]);
			for (const { local } of entry.references.values()) {
				if (Option.isNone(local)) continue;
				for (const root of yield* reachedFrom(local.value)) roots.add(root);
			}
			needed.set(entry.root, roots);
		}
		return needed;
	});

/**
 * `set` holding only the loaded bundles whose root is in `roots`; `localOnly` is unchanged.
 *
 * @internal
 */
export const narrowedTo = (set: LoadedSet, roots: ReadonlySet<string>): LoadedSet => ({
	loaded: new Map([...set.loaded].filter(([root]) => roots.has(root))),
	localOnly: set.localOnly,
});
