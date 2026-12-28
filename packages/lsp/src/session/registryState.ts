/**
 * The session registry's one state, and what is read from it alone.
 *
 * @packageDocumentation
 */

import type { BundleEntry, BundleSet } from "@okfit/engine";
import type { Scope } from "effect";
import { Equal, Option } from "effect";
import { holdingRoot, isUnder } from "../internal/paths.js";
import type { FilePlace, Place } from "./places.js";
import type { SessionHandle, SetResolution } from "./registryTypes.js";
import type { Declared, ReadOnlyLimit, Seen, Serving } from "./serving.js";
import { isOwn, seenIn, servingOf } from "./serving.js";
import { servable } from "./setResolution.js";

/** A live handle and the scope that owns its scheduler. */
export interface Built {
	readonly handle: SessionHandle;
	readonly scope: Scope.Closeable;
	/** What the folders decide together, as every handle of the root answers it: {@link RootEntry.serving}, once committed. */
	readonly shared: { current: Serving };
}

/** One bundle root's live session plus what each workspace folder resolving to it saw; disposed when `folders` empties. */
export interface RootEntry extends Built {
	readonly folders: ReadonlyMap<string, Seen>;
	/** What `folders` come to by the workspace's order ({@link servingIn}); the handle is installed from it. */
	readonly serving: Serving;
}

/** What a folder last resolved to, and the number of the answer it is from: a higher one is of a later event. */
export interface Settled {
	readonly sequence: number;
	/** How many events there had been when the folder was asked for: an event after it makes the answer out of date. */
	readonly events: number;
	/** Whether the folder's files could not be read in time, so `resolution` is what it had, or a failure that says so. */
	readonly stalled: boolean;
	readonly resolution: SetResolution;
	/**
	 * The set of the folder's last config that loaded: the one in force, or what a folder that has `Failed` had before.
	 * Only what it declares still counts then ({@link declaredOf}). `undefined` when none has loaded since the folder was added.
	 */
	readonly loaded: BundleSet | undefined;
}

/**
 * The registry's whole state: the workspace folders, each with its place in their order, what each last resolved to, and
 * the live roots.
 */
export interface State {
	readonly folders: ReadonlyMap<string, number>;
	/** The place the next folder takes. None is taken twice, so a folder that was removed and added again has a new one. */
	readonly nextPlace: number;
	readonly settled: ReadonlyMap<string, Settled>;
	readonly roots: ReadonlyMap<string, RootEntry>;
	/** Where each bundle root of the sets in `settled` is on the disk, by its path, as last asked when a folder was recorded. */
	readonly places: ReadonlyMap<string, Place>;
}

/** The state of a registry that holds no folder. */
export const NO_FOLDERS: State = {
	folders: new Map(),
	nextPlace: 0,
	settled: new Map(),
	roots: new Map(),
	places: new Map(),
};

/** The folders whose files could not be read in time when they were last asked for. */
export const stalledNow = ({ settled }: State): ReadonlySet<string> =>
	new Set([...settled].flatMap(([folder, last]) => (last.stalled ? [folder] : [])));

/** The bundle roots of every folder's last config that loaded, but for those of a folder in `except`. */
export const rootsIn = (settled: State["settled"], except: (last: Settled) => boolean = () => false): Set<string> =>
	new Set(
		[...settled.values()].flatMap((last) => (except(last) ? [] : (last.loaded?.bundles ?? []).map(({ root }) => root))),
	);

/** Whether the roots `a` and `b` are one directory, however each is spelled. */
const isSameRoot = ({ places }: State, a: string, b: string): boolean => {
	const id = places.get(a)?.id;
	return a === b || (id !== undefined && id === places.get(b)?.id);
};

/** What `folder` sees of `root` as it last resolved; `undefined` when it does not serve the root. */
export const seesNow = (current: State, folder: string, root: string): Seen | undefined => {
	const resolution = current.settled.get(folder)?.resolution;
	if (resolution?._tag !== "Resolved") return undefined;
	const { set } = resolution;
	const entry = set.bundles.find((candidate) => servable(set, candidate) && candidate.root === root);
	return entry === undefined ? undefined : seenIn(folder, set, entry);
};

/**
 * What has the bundles that `holds` picks read-only, by every folder's last config that loaded and whatever the state of
 * the bundle there: a mounted bundle that breaks its own config, or a folder whose config stops loading, never widens what
 * may be written. It holds until the folder loads again or is removed. A folder that loads gives the limit before one that
 * does not, and the first of the workspace among equals. A read-write access grants nothing. The engine gives `read` to a
 * bundle whose own config it cannot read, since that may say so: this counts as any other.
 */
const limitWhere = (current: State, holds: (entry: BundleEntry) => boolean): ReadOnlyLimit | undefined => {
	let failed: ReadOnlyLimit | undefined;
	for (const folder of current.folders.keys()) {
		const last = current.settled.get(folder);
		const entry = last?.loaded?.bundles.find((candidate) => candidate.access === "read" && holds(candidate));
		if (last === undefined || entry === undefined) continue;
		if (last.resolution._tag === "Resolved") return { entry, unloaded: undefined };
		failed ??= { entry, unloaded: folder };
	}
	return failed;
};

/**
 * What has one of the files at `files` read-only, whichever bundle it is asked for through: a bundle of any folder that
 * holds it. Folders can place bundles inside one another's, which one set cannot.
 */
export const fileLimitOf = (current: State, files: ReadonlyArray<FilePlace>): ReadOnlyLimit | undefined =>
	limitWhere(current, (entry) => {
		const id = current.places.get(entry.root)?.id;
		return files.some(
			({ spellings, over }) =>
				spellings.some((path) => holdingRoot(entry, path) !== undefined) || (id !== undefined && over.includes(id)),
		);
	});

/** What has `root` itself read-only, however each folder spells it, and not a bundle around it ({@link limitWhere}). */
export const rootLimitOf = (current: State, root: string): ReadOnlyLimit | undefined =>
	limitWhere(current, (entry) => isSameRoot(current, entry.root, root));

/**
 * What the folders declare of `root`, however each spells it, in their last config that loaded. A bundle that is read-only
 * around it limits it too, as {@link fileLimitOf} does each of its files; one inside it does not. A mount never turns into
 * the user's own text because its folder stops loading.
 */
export const declaredOf = (current: State, root: string): Declared => ({
	limit:
		rootLimitOf(current, root) ??
		fileLimitOf(current, [{ spellings: [root], over: current.places.get(root)?.over ?? [] }]),
	mounted: [...current.folders.keys()].some((folder) => {
		const set = current.settled.get(folder)?.loaded;
		return set?.bundles.some((entry) => isSameRoot(current, entry.root, root) && !isOwn(set, entry)) === true;
	}),
});

/** {@link servingOf} for what `seen` see of `root`, in the workspace's order; `undefined` when no folder is left. */
export const servingIn = (current: State, root: string, seen: Iterable<Seen>): Serving | undefined => {
	const place = ({ folder }: Seen): number => current.folders.get(folder) ?? Number.POSITIVE_INFINITY;
	const [first, ...rest] = [...seen].sort((a, b) => (place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : 0));
	return first === undefined ? undefined : servingOf([first, ...rest], declaredOf(current, root));
};

/** What each folder that serves `root` sees of it, as the folders last resolved. */
export const seenBy = (current: State, root: string): ReadonlyMap<string, Seen> =>
	new Map(
		[...current.settled.keys()].flatMap((folder) => {
			const seen = seesNow(current, folder, root);
			return seen === undefined ? [] : [[folder, seen] as const];
		}),
	);

/** What a change of entry compares: every entry field the handle is installed from or the editor enforces. */
const fingerprint = ({ entry, own }: Seen): string =>
	JSON.stringify([
		entry.name,
		entry.root,
		entry.realRoot ?? null,
		entry.spelledRoot ?? null,
		entry.projectRoot,
		entry.configPath ?? null,
		entry.access,
		entry.readOnlyBy ?? [],
		entry.readOnlyTable ?? false,
		entry.ceiling ?? null,
		entry.ceilingRoot ?? null,
		entry.repositoryBundle ?? false,
		entry.absence ?? null,
		Option.getOrNull(entry.checkout),
		entry.unmanagedCheckout ?? false,
		entry.profileName,
		entry.state,
		entry.held ?? null,
		(entry.ruleModules ?? []).map(({ id, state, held, source }) => [id, state, held ?? null, source?.digest ?? null]),
		own,
	]);

/**
 * Whether what a folder saw before and what it resolves to now are the same for a handle: the fields above, the config,
 * profile and plugins the session answers `config()` from (the engine compares its own inputs the same way), and where its
 * references lead, which only this server's validation reads.
 */
export const sameSeen = (before: Seen, next: Seen): boolean =>
	fingerprint(before) === fingerprint(next) &&
	Equal.equals(before.entry.config, next.entry.config) &&
	Equal.equals(before.entry.profile, next.entry.profile) &&
	Equal.equals(before.entry.composition, next.entry.composition) &&
	Equal.equals(before.entry.references, next.entry.references);

/** The folders in `folders` that `path` is under, longest first. */
export const foldersOver = (folders: Iterable<string>, path: string): ReadonlyArray<string> =>
	[...folders].filter((folder) => isUnder(folder, path)).sort((a, b) => b.length - a.length);
