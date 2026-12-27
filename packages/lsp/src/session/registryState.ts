/**
 * The session registry's one state, and what is read from it alone.
 *
 * @packageDocumentation
 */

import type { BundleSet } from "@okfit/engine";
import type { Scope } from "effect";
import { Equal, Option } from "effect";
import { isUnder } from "../internal/paths.js";
import type { SessionHandle, SetResolution } from "./registryTypes.js";
import type { ReadOnlyLimit, Seen, Serving } from "./serving.js";
import { seenIn, servingOf } from "./serving.js";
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
	 * Only its read-only limits still count then ({@link limitOn}). `undefined` when none has loaded since the folder was added.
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
}

/** The state of a registry that holds no folder. */
export const NO_FOLDERS: State = { folders: new Map(), nextPlace: 0, settled: new Map(), roots: new Map() };

/** The folders whose files could not be read in time when they were last asked for. */
export const stalledNow = ({ settled }: State): ReadonlySet<string> =>
	new Set([...settled].flatMap(([folder, last]) => (last.stalled ? [folder] : [])));

/** What `folder` sees of `root` as it last resolved; `undefined` when it does not serve the root. */
export const seesNow = (current: State, folder: string, root: string): Seen | undefined => {
	const resolution = current.settled.get(folder)?.resolution;
	if (resolution?._tag !== "Resolved") return undefined;
	const { set } = resolution;
	const entry = set.bundles.find((candidate) => servable(set, candidate) && candidate.root === root);
	return entry === undefined ? undefined : seenIn(folder, set, entry);
};

/**
 * What holds `root` read-only by what the folders last resolved to: the first folder of the workspace that loads and has it
 * so, else the first whose last config that loaded did. A config that stops loading never widens what may be written, so
 * such a folder keeps the limit until it loads again or is removed; a read-write access it had grants nothing. A bundle
 * that config had as `invalid` was not limited by it, and one whose checkout was not in place yet is.
 */
export const limitOn = (current: State, root: string): ReadOnlyLimit | undefined => {
	let left: ReadOnlyLimit | undefined;
	for (const folder of current.folders.keys()) {
		const last = current.settled.get(folder);
		if (last?.resolution._tag === "Resolved") {
			const seen = seesNow(current, folder, root);
			if (seen?.entry.access === "read") return { entry: seen.entry, unloaded: undefined };
			continue;
		}
		const entry = last?.loaded?.bundles.find(
			(candidate) => candidate.root === root && candidate.access === "read" && candidate.state !== "invalid",
		);
		if (entry !== undefined) left ??= { entry, unloaded: folder };
	}
	return left;
};

/** {@link servingOf} for what `seen` see of `root`, in the workspace's order; `undefined` when no folder is left. */
export const servingIn = (current: State, root: string, seen: Iterable<Seen>): Serving | undefined => {
	const place = ({ folder }: Seen): number => current.folders.get(folder) ?? Number.POSITIVE_INFINITY;
	const [first, ...rest] = [...seen].sort((a, b) => (place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : 0));
	return first === undefined ? undefined : servingOf([first, ...rest], limitOn(current, root));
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
		Option.getOrNull(entry.checkout),
		entry.profileName,
		entry.state,
		entry.held ?? null,
		(entry.ruleModules ?? []).map(({ id, state, held, source }) => [id, state, held ?? null, source?.digest ?? null]),
		own,
	]);

/**
 * Whether what a folder saw before and what it resolves to now are the same for a handle: the fields above, the config
 * and profile the session answers `config()` from (the engine compares its own inputs the same way), and where its
 * references lead, which only this server's validation reads.
 */
export const sameSeen = (before: Seen, next: Seen): boolean =>
	fingerprint(before) === fingerprint(next) &&
	Equal.equals(before.entry.config, next.entry.config) &&
	Equal.equals(before.entry.profile, next.entry.profile) &&
	Equal.equals(before.entry.references, next.entry.references);

/** The folders in `folders` that `path` is under, longest first. */
export const foldersOver = (folders: Iterable<string>, path: string): ReadonlyArray<string> =>
	[...folders].filter((folder) => isUnder(folder, path)).sort((a, b) => b.length - a.length);
