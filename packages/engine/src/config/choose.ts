import type { Option, Path } from "effect";
import { withinRoot } from "../validate/repository.js";
import type { BundleEntry, BundleSet } from "./set.js";

/**
 * Which single bundle one call acts on, or why none can be chosen.
 *
 * @public
 */
export type BundleChoice =
	| { readonly _tag: "Chosen"; readonly entry: BundleEntry }
	| { readonly _tag: "Unknown"; readonly name: string; readonly declared: ReadonlyArray<string> }
	/** The bundle's state is `not-mounted` or `invalid`. */
	| { readonly _tag: "NotPresent"; readonly entry: BundleEntry }
	| { readonly _tag: "Ambiguous"; readonly present: ReadonlyArray<string> }
	/** No bundle of the set is present. */
	| { readonly _tag: "None"; readonly declared: ReadonlyArray<string> };

/**
 * The one bundle a call acts on: the one `name` matches exactly, else (unnamed) the project's own bundle when
 * `preferOwn` is set and it is present, else the only present bundle.
 *
 * @remarks
 * Pure: it reads the set and never the disk. With `preferOwn` and an own bundle that is declared but not present, the
 * result is `NotPresent` for it, so a caller can word that case itself.
 *
 * @public
 */
export const chooseBundle = (
	set: BundleSet,
	name: Option.Option<string>,
	options?: { readonly preferOwn?: boolean },
): BundleChoice => {
	const declared = set.bundles.map((entry) => entry.name);
	if (name._tag === "Some") {
		const found = set.bundles.find((entry) => entry.name === name.value);
		if (found === undefined) return { _tag: "Unknown", name: name.value, declared };
		return found.state === "present" ? { _tag: "Chosen", entry: found } : { _tag: "NotPresent", entry: found };
	}
	if (options?.preferOwn === true && set.own._tag === "Some") {
		const own = set.own.value;
		return own.state === "present" ? { _tag: "Chosen", entry: own } : { _tag: "NotPresent", entry: own };
	}
	const present = set.bundles.filter((entry) => entry.state === "present");
	const [only] = present;
	if (only === undefined) return { _tag: "None", declared };
	return present.length === 1
		? { _tag: "Chosen", entry: only }
		: { _tag: "Ambiguous", present: present.map((e) => e.name) };
};

/**
 * Which bundle of a set contains one document, or why none does.
 *
 * @public
 */
export type BundlePathChoice =
	/** `path` is the document's path respelled onto `entry.root` (it differs only when the match was on `realRoot`). */
	| { readonly _tag: "Chosen"; readonly entry: BundleEntry; readonly path: string }
	/** An `invalid` bundle contains the path. */
	| { readonly _tag: "NotPresent"; readonly entry: BundleEntry }
	/** No bundle root of the set contains the path; `present` names the present bundles in set order. */
	| { readonly _tag: "Outside"; readonly present: ReadonlyArray<string> };

/** `absolutePath` spelled under `entry.root` when `root`, `realRoot` or `spelledRoot` contains it, else `undefined`. */
const respell = (entry: BundleEntry, absolutePath: string, path: Path.Path): string | undefined => {
	if (withinRoot(entry.root, absolutePath, path)) return absolutePath;
	for (const root of [entry.realRoot, entry.spelledRoot]) {
		if (root === undefined || !withinRoot(root, absolutePath, path)) continue;
		const rel = path.relative(root, absolutePath);
		return rel === "" ? entry.root : path.join(entry.root, rel);
	}
	return undefined;
};

/**
 * The bundle whose root contains `absolutePath`, matched against each entry's `root` and then its `realRoot`.
 *
 * @remarks
 * Pure: it reads the set and never the disk. The set refuses nested bundles, so the first match is the only one. A
 * `not-mounted` entry has no files and is skipped.
 *
 * @public
 */
export const bundleForPath = (set: BundleSet, absolutePath: string, path: Path.Path): BundlePathChoice => {
	for (const entry of set.bundles) {
		if (entry.state === "not-mounted") continue;
		const respelled = respell(entry, absolutePath, path);
		if (respelled === undefined) continue;
		return entry.state === "present" ? { _tag: "Chosen", entry, path: respelled } : { _tag: "NotPresent", entry };
	}
	return { _tag: "Outside", present: set.bundles.filter((e) => e.state === "present").map((e) => e.name) };
};
