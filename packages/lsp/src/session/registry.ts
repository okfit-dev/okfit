import type { Git } from "@effected/git";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { DiagnosticRange } from "@okfit/core";
import type {
	BundleEntry,
	BundlePathChoice,
	BundleSet,
	FolderState,
	ProfileResolver,
	ReferenceContext,
	RenderedDiagnostic,
	RevalidateTier,
} from "@okfit/engine";
import { bundleForPath, describeFolderError, untrustedLine } from "@okfit/engine";
import type { GitHistory } from "@okfit/profiles";
import type { Duration, FileSystem } from "effect";
import { Context, Effect, Equal, Exit, Fiber, Option, Path, Queue, Ref, Scope, Semaphore } from "effect";
import type { Digest } from "effect/crypto";
import { logLine } from "../internal/logLine.js";
import { holdingRoot, isConfigFileName, isUnder } from "../internal/paths.js";
import type { Scheduler } from "./scheduler.js";
import { makeScheduler } from "./scheduler.js";
import type { Seen, Serving } from "./serving.js";
import { isOwn, seenIn, servingOf } from "./serving.js";
import type { FoldersOutcome, RootSession, WindowEngine } from "./window.js";
import { makeWindowEngine } from "./window.js";

/**
 * One bundle root's live session: its resolved bundle root, the window engine's view of it, the scheduler a feature
 * calls into to debounce a revalidate for it, and the entry of the bundle set it was installed from.
 *
 * @remarks
 * A root keeps its scheduler for as long as some folder serves it. When a fresh resolution changes the root's entry the
 * registry installs a new handle object (a new `entry`, `session`, `own` and `name`) around the same scheduler, so a
 * feature that remembers a handle (a per-handle cache) starts again, and `registry.sessions` always answers the
 * current one.
 *
 * @internal
 */
export interface SessionHandle {
	/**
	 * Absolute workspace folder whose view of the root this handle has, whole. Several folders can resolve to one bundle
	 * root and share its session: the first, in workspace order, that holds the code of its profile decides, else the first
	 * whose own bundle it is, else the first that serves it (`decidingView`). The registry keys by `bundleRoot` and installs a new handle when another folder decides.
	 */
	readonly folder: string;
	/** Absolute, resolved bundle root (`entry.root`); the registry's key for this session. */
	readonly bundleRoot: string;
	/** The bundle's name in its set (`entry.name`). */
	readonly name: string;
	/**
	 * Whether the bundle is the project's own (`set.own`) for every live workspace folder that serves it. One that is another
	 * folder's mount is another repository's text, so `false` wins, as `read` does for the access.
	 */
	readonly own: boolean;
	/** The narrowest access any live workspace folder resolved for this root: `read` wins over `read-write`. */
	readonly access: "read" | "read-write";
	/**
	 * The entry that makes the bundle read-only, whose own name and checkouts a refusal gives; it can be another folder's
	 * than `entry`. `undefined` while the access is `read-write`.
	 */
	readonly readOnlyEntry: BundleEntry | undefined;
	/** {@link SessionHandle.folder}'s entry, which the handle was installed from. */
	readonly entry: BundleEntry;
	/** The window engine's view of the root: its buffers and what its last validation left. */
	readonly session: RootSession;
	readonly scheduler: Scheduler;
}

/**
 * The outcome of resolving one workspace folder's bundle set: the set, or why it could not be resolved.
 *
 * @remarks
 * `Failed` names the config file the failure is shown on when there is one, and the range in it when the parser gave one.
 * That is the file the failure is about, or the project's config file when the set it describes could not be built.
 *
 * @internal
 */
export type SetResolution =
	| { readonly _tag: "Resolved"; readonly set: BundleSet }
	| {
			readonly _tag: "Failed";
			readonly message: string;
			readonly configPath: Option.Option<string>;
			readonly range: Option.Option<DiagnosticRange>;
	  };

/**
 * Options for {@link SessionRegistryShape.sessionFor}.
 *
 * @internal
 */
export interface SessionForOptions {
	/** Answer a {@link SessionLookup} (set resolution outcome, bundle choice, changed sessions) rather than only the handle. */
	readonly resolve?: boolean;
}

/**
 * What resolving the owning folder's set for one document path found.
 *
 * @internal
 */
export interface SessionLookup {
	readonly handle: Option.Option<SessionHandle>;
	/**
	 * The bundle choice for the path: of the nearest folder that has a bundle over it, else of the owning folder. `undefined`
	 * when no folder owns the path or the owning folder's set failed to resolve.
	 */
	readonly choice: BundlePathChoice | undefined;
	/** The set resolution of the owning folder; `undefined` when no folder owns the path. */
	readonly resolution: SetResolution | undefined;
	/** The handles this resolve installed because their root's entry changed; each is already scheduled for a full revalidate. */
	readonly changed: ReadonlyArray<SessionHandle>;
}

/**
 * What resolving a folder again came to: what it resolves to now, and the fresh handles that installed.
 *
 * @internal
 */
export interface Refreshed {
	readonly resolution: SetResolution;
	readonly changed: ReadonlyArray<SessionHandle>;
}

/**
 * The registry a protocol handler drives: workspace folders in, one session
 * per served bundle root out. Folder set changes never install a session
 * eagerly; a session is installed the first time `sessionFor` (or `warm`) meets
 * a document or folder of it.
 *
 * @internal
 */
export interface SessionRegistryShape {
	/** Absolute paths; replaces the whole folder set. A bundle root no remaining folder resolves to is disposed. */
	readonly setFolders: (folders: ReadonlyArray<string>) => Effect.Effect<void>;
	/** Absolute paths; adds folders lazily, nothing is installed. */
	readonly addFolders: (folders: ReadonlyArray<string>) => Effect.Effect<void>;
	/** Absolute paths; drops the folders, disposing each bundle root whose last folder this was. */
	readonly removeFolders: (folders: ReadonlyArray<string>) => Effect.Effect<void>;
	/**
	 * Resolves the bundle set of every folder over `path` fresh, chooses the bundle by `path` (the nearest folder with one
	 * decides) and gets or installs its session.
	 * With `{ resolve: true }` answers the whole {@link SessionLookup} (the path respelled onto the bundle root is
	 * `choice.path`); without options answers the handle alone.
	 */
	readonly sessionFor: {
		(path: string, options: { readonly resolve: true }): Effect.Effect<SessionLookup>;
		(path: string, options?: SessionForOptions): Effect.Effect<Option.Option<SessionHandle>>;
	};
	/** The live session whose root (or real root) contains `path`; never resolves a set and never installs. */
	readonly sessionAt: (path: string) => Effect.Effect<Option.Option<SessionHandle>>;
	/** Every live session, one per bundle root however many folders share it (for watched-files fan-out). */
	readonly sessions: Effect.Effect<ReadonlyArray<SessionHandle>>;
	/** The current workspace folder set, in insertion order (the order `setFolders`/`addFolders` added them). */
	readonly folders: Effect.Effect<ReadonlyArray<string>>;
	/**
	 * Re-resolves `folder`'s set. A root whose entry changed keeps its scheduler and gets a fresh handle (`changed`; each
	 * is announced to `onEntryChanged` and scheduled for a full revalidate, and nothing is disposed or cleared), a root the
	 * folder no longer serves is released (the last folder releasing one disposes it), and nothing new is installed, but
	 * for a folder that recovers from a failed resolution, whose bundles are served again.
	 */
	readonly refreshFolder: (folder: string) => Effect.Effect<Refreshed>;
	/** `refreshFolder` for each of `folders`, in one event: they wait for their files together. */
	readonly refreshFolders: (folders: ReadonlyArray<string>) => Effect.Effect<ReadonlyMap<string, Refreshed>>;
	/**
	 * Resolves again, in one event, the folders whose files could not be read in time the last time they were asked for,
	 * and answers every folder that still cannot be. The roots of each that can be now are scheduled for a full
	 * revalidate, changed or not: the ones asked for meanwhile were passed over. A folder whose read ran over three times
	 * more in a row is left alone, until `allowRetries` names it or something else reads it in time.
	 */
	readonly refreshStalled: Effect.Effect<ReadonlyArray<string>>;
	/**
	 * A user or file event asks for the workspace folders over `path`, or for every folder without one: `refreshStalled`
	 * may read each three more times. Reads nothing itself. The event calls it before it resolves them; a request that a
	 * client sends by itself is no such event.
	 */
	readonly allowRetries: (path?: string) => Effect.Effect<void>;
	/**
	 * Something happened after which what the folders last resolved to may be out of date: `refreshRoot` resolves each of
	 * them again, once, before it answers from it. Reads nothing itself. An event calls it before anything it resolves or
	 * schedules, so that what the event resolved serves the revalidates it starts, and no older answer does. `allowRetries`
	 * and every change of the folder set do it too.
	 */
	readonly newEvent: Effect.Effect<void>;
	/** The workspace folders that were not resolved since the last `newEvent`. */
	readonly outdated: Effect.Effect<ReadonlyArray<string>>;
	/**
	 * `refreshFolder` for the folder that decides `handle`'s root now (the one the handle was installed for may be gone),
	 * unless it was resolved since the last `newEvent`: the roots of one folder that one event revalidates share an answer.
	 * And, when its files could not be read in time, for the others that serve the root. `None` when the root is no longer
	 * live or no folder holds it, and when none of them could be read: the bundle is most likely behind the same stalled
	 * disk, and what it last published stands. A full revalidate calls it first.
	 */
	readonly refreshRoot: (handle: SessionHandle) => Effect.Effect<Option.Option<Refreshed>>;
	/**
	 * Config files changed or vanished on disk: every path in `paths` that is named like a config file or is on the
	 * window's record of config files goes to the window as one event, and every folder the window has resolved is
	 * brought in line with what its set resolves to now (sets republished, entries changed or released as
	 * `refreshFolder` does). Schedules nothing but what an entry change schedules.
	 */
	readonly configChanged: (paths: ReadonlyArray<string>) => Effect.Effect<void>;
	/** The workspace folders whose last bundle set resolution failed (a config that will not load, a set that will not resolve). */
	readonly failed: Effect.Effect<ReadonlyArray<string>>;
	/**
	 * The files the loaded profiles were read from, by real path (manifests and code modules): what a client is asked to
	 * watch, so a profile edited in place is read again. Every path was confined by the engine before it was read.
	 */
	readonly profileFiles: Effect.Effect<ReadonlyArray<string>>;
	/**
	 * The directories whose coming or going changes a set: every declared checkout and every bundle that is not a project's
	 * own, there or not, of each folder's last resolution, and the directories above each inside its project. What a client is
	 * asked to watch, since an editor that sees a directory removed as a whole reports nothing in it. Most wanted first: what
	 * a project's own config names comes before what a checkout holds.
	 */
	readonly mountPaths: Effect.Effect<ReadonlyArray<string>>;
	/**
	 * The folders whose last resolution one of the changes in `paths` made wrong: a bundle or checkout it holds as present
	 * is gone from disk, or one it holds as not mounted is there, and a changed path is at, under or above it.
	 */
	readonly moved: (paths: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<string>>;
	/**
	 * Resolves the sets of `folders`, in one event, and installs a session for every present bundle that has none; answers
	 * every live session of the sets.
	 */
	readonly warm: (...folders: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<SessionHandle>>;
	/**
	 * What the named references of `handle`'s bundle resolve against, as the engine answers it (`Engine.referenceContext`).
	 * `None` when the bundle declares no references or no folder that holds it has a resolved set.
	 */
	readonly referenceContext: (handle: SessionHandle) => Effect.Effect<Option.Option<ReferenceContext>>;
}

/**
 * Service tag for {@link SessionRegistryShape}.
 *
 * @internal
 */
export class SessionRegistry extends Context.Service<SessionRegistry, SessionRegistryShape>()(
	"@okfit/lsp/SessionRegistry",
) {}

/**
 * Constructor options for {@link makeSessionRegistry}.
 *
 * @internal
 */
export interface SessionRegistryOptions {
	readonly delay: Duration.Input;
	/** Threaded straight to `makeScheduler`'s `SchedulerOptions.maxWait` for every session this registry installs. */
	readonly maxWait: Duration.Input;
	/** Called by the scheduler for a session; the registry owns neither publishing nor `now`. */
	readonly onRevalidate: (handle: SessionHandle, tier: RevalidateTier) => Effect.Effect<void>;
	/**
	 * Called with a bundle root's last handle whenever the root stops being served: `removeFolders` or `setFolders`
	 * dropping the last folder that maps to it, or a resolution that no longer serves it (the set dropped it, or the
	 * folder failed to resolve), so the caller can clear whatever it published for that session. Called once per root,
	 * never per folder, and never for a change of the root's entry.
	 */
	readonly onDispose: (oldHandle: SessionHandle) => Effect.Effect<void>;
	/**
	 * Resolves one folder's bundle set. Defaults to the window engine's resolution of the folder; a test supplies set
	 * doubles.
	 */
	readonly resolveSet?: (folder: string) => Effect.Effect<SetResolution>;
	/**
	 * Called after every resolution of a folder's set, resolved or failed, with the config files the window holds a
	 * rejection of (the set report is published from it). Called too for a folder that was not resolved again, with the
	 * resolution it already had, when a rejection it shows appeared, changed or went because another folder was resolved
	 * or removed. One call at a time, and none for a folder after `onFolderDropped`.
	 */
	readonly onResolve?: (
		folder: string,
		resolution: SetResolution,
		rejections: ReadonlyArray<RenderedDiagnostic>,
	) => Effect.Effect<void>;
	/**
	 * Called once per change of a folder's set, after `onResolve`: a resolution holds a bundle the last one did not, or
	 * lacks one it did, or a mounted bundle's state differs. A folder that stops resolving has lost its bundles. Never for a
	 * folder's first resolution, nor for its removal.
	 */
	readonly onSetChanged?: (folder: string) => Effect.Effect<void>;
	/**
	 * Called when the files a folder's set is resolved from could not be read in time (`CONFIG_READ_LIMIT`), once until they
	 * can be read again. `kept` is whether the folder is still served from what it last resolved to; one that never
	 * resolved serves nothing.
	 */
	readonly onStalled?: (folder: string, kept: boolean) => Effect.Effect<void>;
	/**
	 * Called when a read that ran over `CONFIG_READ_LIMIT` has ended, at least once after the last of several that end
	 * together, so a folder that `onStalled` named can be read again: the caller runs `refreshStalled` in its turn, which
	 * limits how often a folder that is always late is read.
	 */
	readonly onLateReadEnd?: Effect.Effect<void>;
	/** Called when a workspace folder is dropped (its set report is cleared from it). */
	readonly onFolderDropped?: (folder: string) => Effect.Effect<void>;
	/**
	 * Called with the fresh handle a root gets when a resolution changes its entry (and with the handles of a folder
	 * that recovers from a failed resolution, or that can be read again after `onStalled`), after it is installed and before its full revalidate is scheduled. The
	 * old handle is never disposed; nothing is cleared.
	 */
	readonly onEntryChanged?: (handle: SessionHandle) => Effect.Effect<void>;
	/** Called with each live handle whose folder holds a config file a config event accepted. */
	readonly onConfigAccepted?: (handle: SessionHandle) => Effect.Effect<void>;
}

/**
 * Every service the session registry and the sessions it installs need.
 *
 * @public
 */
export type SessionRegistryServices =
	FileSystem.FileSystem | Path.Path | AppDirs | Xdg | Git | GitHistory | Digest.Digest | ProfileResolver;

/** How many times in a row a folder whose files are read too slowly is resolved again with no user or file event. */
const MOST_RETRIES = 3;

/** A live handle and the scope that owns its scheduler. */
interface Built {
	readonly handle: SessionHandle;
	readonly scope: Scope.Closeable;
	/** What the folders decide together, as every handle of the root answers it: {@link RootEntry.serving}, once committed. */
	readonly shared: { current: Serving };
}

/** One bundle root's live session plus what each workspace folder resolving to it saw; disposed when `folders` empties. */
interface RootEntry extends Built {
	readonly folders: ReadonlyMap<string, Seen>;
	/** What `folders` come to by the workspace's order ({@link servingOf}); the handle is installed from it. */
	readonly serving: Serving;
}

/** What a folder last resolved to, and the number of the answer it is from: a higher one is of a later event. */
interface Settled {
	readonly sequence: number;
	/** How many events there had been when the folder was asked for: an event after it makes the answer out of date. */
	readonly events: number;
	/** Whether the folder's files could not be read in time, so `resolution` is what it had, or a failure that says so. */
	readonly stalled: boolean;
	readonly resolution: SetResolution;
}

/** One answer of the window (or of a test's `resolveSet`) for a folder. */
interface Answer extends Settled {
	/** Whether a read of the folder's files ran over for this answer, and not for one before it. */
	readonly overran: boolean;
	/** How many late reads had ended when the answer was asked for. */
	readonly ended: number;
	/** The folder's place when the answer was asked for: `undefined` when the registry did not hold the folder. */
	readonly place: number | undefined;
}

/** An answer the registry took, or found overtaken by a later event's. */
interface Recorded {
	readonly _tag: "Recorded";
	/** What is in force for the folder now. */
	readonly resolution: SetResolution;
	/** Whether the folder had failed until this answer. */
	readonly wasFailed: boolean;
	/** Whether the answer changed which bundles the folder holds, or their state. */
	readonly setChanged: boolean;
}

/** What recording an answer came to: see `record`. */
type Recording = { readonly _tag: "Gone" | "Returned" } | Recorded;

/** What a folder was resolved to; `held` is whether the registry still holds it. */
interface ResolvedFolder {
	readonly held: boolean;
	readonly resolution: SetResolution;
	readonly wasFailed: boolean;
}

/** The answers of `taken` that were recorded. */
const recordedOf = (taken: ReadonlyMap<string, Recording>): ReadonlyMap<string, Recorded> =>
	new Map([...taken].flatMap(([folder, recording]) => (recording._tag === "Recorded" ? [[folder, recording]] : [])));

/**
 * The registry's whole state: the workspace folders, each with its place in their order, what each last resolved to, and
 * the live roots.
 */
interface State {
	readonly folders: ReadonlyMap<string, number>;
	/** The place the next folder takes. None is taken twice, so a folder that was removed and added again has a new one. */
	readonly nextPlace: number;
	readonly settled: ReadonlyMap<string, Settled>;
	readonly roots: ReadonlyMap<string, RootEntry>;
}

/** {@link servingOf} for `seen` in the workspace's order; `undefined` when no folder is left. */
const servingIn = (order: State["folders"], seen: Iterable<Seen>): Serving | undefined => {
	const place = ({ folder }: Seen): number => order.get(folder) ?? Number.POSITIVE_INFINITY;
	const [first, ...rest] = [...seen].sort((a, b) => (place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : 0));
	return first === undefined ? undefined : servingOf([first, ...rest]);
};

/** What `folder` sees of `root` as it last resolved; `undefined` when it does not serve the root. */
const seesNow = (current: State, folder: string, root: string): Seen | undefined => {
	const resolution = current.settled.get(folder)?.resolution;
	if (resolution?._tag !== "Resolved") return undefined;
	const { set } = resolution;
	const entry = set.bundles.find((candidate) => servable(set, candidate) && candidate.root === root);
	return entry === undefined ? undefined : seenIn(folder, set, entry);
};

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
const sameSeen = (before: Seen, next: Seen): boolean =>
	fingerprint(before) === fingerprint(next) &&
	Equal.equals(before.entry.config, next.entry.config) &&
	Equal.equals(before.entry.profile, next.entry.profile) &&
	Equal.equals(before.entry.references, next.entry.references);

/**
 * Whether `entry` has a session to serve: a present bundle, or the project's own bundle before `okfit init` creates its
 * directory (the session's first revalidate fails and says so). A mounted bundle that is not there has nothing to serve.
 */
const servable = (set: BundleSet, entry: BundleEntry): boolean =>
	entry.state === "present" || (entry.state === "not-mounted" && isOwn(set, entry));

/** The folders in `folders` that `path` is under, longest first. */
const foldersOver = (folders: Iterable<string>, path: string): ReadonlyArray<string> =>
	[...folders].filter((folder) => isUnder(folder, path)).sort((a, b) => b.length - a.length);

/**
 * What a folder's state is as a set resolution: its set, or the failure with the file and range its site gives. A failure to
 * build the set goes on the project's config file: its own path can be a directory or a file of a bundle outside the folder,
 * and its message names that path.
 */
const resolutionOf = (state: FolderState): SetResolution => {
	if (state._tag === "Resolved") return { _tag: "Resolved", set: state.set };
	const { error, site } = state;
	return {
		_tag: "Failed",
		message: describeFolderError(error, site.phase),
		configPath: site.phase === "bundle-set" ? site.projectConfig : site.path,
		range: site.range,
	};
};

/**
 * The bundles a resolution holds, by name, root and state, whatever their order: what
 * {@link SessionRegistryOptions.onSetChanged} compares. The project's own bundle counts without its state: it is served
 * whatever that is, so a change of it is an entry change and revalidates.
 */
const outlineOf = (resolution: SetResolution): string =>
	resolution._tag === "Failed"
		? "[]"
		: JSON.stringify(
				resolution.set.bundles
					.map((entry) => JSON.stringify([entry.name, entry.root, isOwn(resolution.set, entry) ? "own" : entry.state]))
					.sort(),
			);

/** Every directory a resolution holds a checkout or a bundle at, with the state it holds it in. */
const placesOf = (
	resolution: SetResolution,
): ReadonlyArray<{ readonly path: string; readonly state: BundleEntry["state"] }> =>
	resolution._tag === "Failed"
		? []
		: [
				...resolution.set.checkouts.map(({ path, state }) => ({ path, state })),
				...resolution.set.bundles.map(({ root, state }) => ({ path: root, state })),
			];

/** The directories from below `base` down to `directory`, itself included; `directory` alone when it is not under `base`. */
const downTo = (path: Path.Path, base: string, directory: string): ReadonlyArray<string> => {
	const chain = [directory];
	if (!isUnder(base, directory)) return chain;
	for (let above = path.dirname(directory); above !== base && isUnder(base, above); above = path.dirname(above)) {
		chain.unshift(above);
	}
	return chain;
};

/**
 * The directories of a set's mounts, each with its turn, lowest first, since a client is asked for a bounded number of
 * them: 0 for those the project's own config names, then what each checkout holds, counted from 1. Which bundles a
 * checkout holds can be the other repository's to say, so the checkouts take turns and none can crowd out another.
 */
const mountTurnsOf = (
	path: Path.Path,
	set: BundleSet,
): ReadonlyArray<{ readonly directory: string; readonly turn: number }> => {
	const named = set.checkouts.flatMap((checkout) => downTo(path, set.projectRoot, checkout.path));
	const held = new Map<string, Set<string>>();
	for (const entry of set.bundles) {
		if (isOwn(set, entry)) continue;
		const checkout = set.checkouts.find(({ name }) => Option.contains(entry.checkout, name));
		if (checkout === undefined) {
			named.push(...downTo(path, set.projectRoot, entry.root));
			continue;
		}
		const directories = held.get(checkout.name) ?? new Set<string>();
		for (const directory of downTo(path, checkout.path, entry.root)) directories.add(directory);
		held.set(checkout.name, directories);
	}
	return [
		...named.map((directory) => ({ directory, turn: 0 })),
		...[...held.values()].flatMap((directories) =>
			[...directories].map((directory, index) => ({ directory, turn: index + 1 })),
		),
	];
};

/** Every config file a resolution names: the sources of its set and the config file of each bundle. */
const configFilesOf = (resolution: SetResolution | undefined): ReadonlyArray<string> => {
	if (resolution === undefined) return [];
	if (resolution._tag === "Failed") return Option.toArray(resolution.configPath);
	return [
		...resolution.set.sources.map((source) => source.path),
		...resolution.set.bundles.flatMap((entry) => (entry.configPath === undefined ? [] : [entry.configPath])),
	];
};

/** Whether a folder's set report shows the rejection of `file`: it is under the folder, or its set or failure names it. */
const showsRejectionOf = (folder: string, resolution: SetResolution, file: string): boolean =>
	isUnder(folder, file) || configFilesOf(resolution).includes(file);

/**
 * Builds a {@link SessionRegistryShape}: bookkeeping over one window engine. Workspace folders map onto one handle per
 * served bundle root, lazily. Each folder's whole bundle set is resolved by the window (own bundle, mounted bundles, a
 * set with no own bundle) and a document's bundle is the one whose root contains its path (`bundleForPath`). Two
 * folders resolving a root (a repository and a checkout opened on its own, say) share one handle: the root entry
 * reference-counts the folders mapped to it, answers what they come to together (`serving.ts`: one folder's entry whole, the
 * narrowest access of all), and is disposed only when the last of them goes.
 *
 * Open, save, commands and watched changes resolve the set fresh; a failed resolution is logged once per distinct
 * message per folder. A fresh resolution whose entry for a live root differs installs a new handle for the root around
 * the same scheduler (nothing is disposed or cleared) and schedules its full revalidate; a root the folder no longer
 * serves is released.
 *
 * **Atomicity and lock order.** All state lives in one `Ref` and every transition is a single synchronous
 * `Ref.modify`, so no lock is ever held across I/O. Set resolution runs outside it, and a caller that installed a
 * session another installed first discards its own. Cleanup -- `Scope.close` (which awaits an in-flight publish's chain
 * fiber) and `onDispose` (transport I/O) -- always runs after the transition that detached the entry, on exactly the
 * entry that transition removed.
 *
 * @internal
 */
export const makeSessionRegistry = (
	options: SessionRegistryOptions,
): Effect.Effect<SessionRegistryShape, never, SessionRegistryServices | Scope.Scope> =>
	Effect.gen(function* () {
		const pathService = yield* Path.Path;
		const registryScope = yield* Scope.Scope;
		/** How many reads that ran over have ended, and the word that one did. */
		let ended = 0;
		const lateReads = yield* Queue.sliding<void>(1);
		/**
		 * How many reads of each stalled folder ran over in a row, since it was last read in time or an event asked for it.
		 * The first is the one that a retry follows, whoever asked for it.
		 */
		const overruns = new Map<string, number>();
		/** How many events there have been: see {@link SessionRegistryShape.newEvent}. */
		let events = 0;
		const newEvent: SessionRegistryShape["newEvent"] = Effect.sync(() => {
			events++;
		});
		const window: WindowEngine = yield* makeWindowEngine({
			onLateReadEnd: () => {
				ended++;
				Queue.offerUnsafe(lateReads, undefined);
			},
		});
		yield* Effect.forkScoped(
			Effect.forever(Effect.andThen(Queue.take(lateReads), options.onLateReadEnd ?? Effect.void)),
		);
		const state = yield* Ref.make<State>({ folders: new Map(), nextPlace: 0, settled: new Map(), roots: new Map() });
		/** The last failure logged per folder; cleared when the folder resolves or is removed. */
		const lastLogged = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
		/** What each folder last resolved to: the sets that references and the set report are read from. */
		const resolutions: Effect.Effect<ReadonlyMap<string, SetResolution>> = Effect.map(
			Ref.get(state),
			({ settled }) => new Map([...settled].map(([folder, { resolution }]) => [folder, resolution] as const)),
		);

		/** The folders whose files could not be read in time when they were last asked for. */
		const stalledNow = ({ settled }: State): ReadonlySet<string> =>
			new Set([...settled].flatMap(([folder, last]) => (last.stalled ? [folder] : [])));

		/** Whether `folder` was resolved since the last event. */
		const isCurrent = ({ settled }: State, folder: string): boolean => settled.get(folder)?.events === events;

		/** Forgets the last failure logged for `folder` (the folder resolved, or was removed). */
		const forgetLogged = (folder: string): Effect.Effect<void> =>
			Ref.update(lastLogged, (map) => {
				if (!map.has(folder)) return map;
				const next = new Map(map);
				next.delete(folder);
				return next;
			});

		/** Logs `message` as a warning unless it is the last one logged for `folder`. */
		const logOnce = (folder: string, message: string): Effect.Effect<void> =>
			Effect.gen(function* () {
				// A message can quote another repository's files (a config key, a bundle name): one plain, capped line.
				const line = logLine(message);
				if ((yield* Ref.get(lastLogged)).get(folder) === line) return;
				yield* Effect.logWarning(line);
				yield* Ref.update(lastLogged, (map) => new Map(map).set(folder, line));
			});

		/** Lets every handle of each root answer what the root's folders last came to. */
		const syncShared: Effect.Effect<void> = Effect.flatMap(Ref.get(state), (current) =>
			Effect.sync(() => {
				for (const entry of current.roots.values()) entry.shared.current = entry.serving;
			}),
		);

		/** Closes a disposed root entry's scope, then runs `onDispose` on its handle. */
		const disposeEntry = (entry: RootEntry): Effect.Effect<void> =>
			Effect.andThen(Scope.close(entry.scope, Exit.void), options.onDispose(entry.handle));

		/** Closes a built session that never got installed (it never published, so no `onDispose`). */
		const discard = (built: Built): Effect.Effect<void> => Scope.close(built.scope, Exit.void);

		/** One handle from the deciding folder's entry; the same `shared` and `scheduler` carry across a change of it. */
		const handleOf = (
			{ folder, entry }: Seen,
			shared: Built["shared"],
			scheduler: Scheduler,
			session: RootSession = window.session(entry.root, entry.config, entry.profileProse),
		): SessionHandle => ({
			folder,
			bundleRoot: entry.root,
			name: entry.name,
			get own() {
				return shared.current.own;
			},
			get access() {
				return shared.current.access;
			},
			get readOnlyEntry() {
				return shared.current.readOnlyEntry;
			},
			entry,
			session,
			scheduler,
		});

		/**
		 * `old` once `folders` serve its root, in the workspace's order `order`; `undefined` when none does. The handle is
		 * replaced, and `changed` holds the new one, when another folder decides, when what that folder sees differs, or when
		 * the access does: any other change of a folder is no change of the root.
		 */
		const served = (
			old: RootEntry,
			order: State["folders"],
			folders: ReadonlyMap<string, Seen>,
		): { readonly entry: RootEntry; readonly changed: ReadonlyArray<SessionHandle> } | undefined => {
			const serving = servingIn(order, folders.values());
			if (serving === undefined) return undefined;
			const before = old.serving;
			const same = before.access === serving.access && sameSeen(before.decides, serving.decides);
			if (same && before.decides.folder === serving.decides.folder) {
				return { entry: { ...old, folders, serving }, changed: [] };
			}
			// Another folder that sees the very same bundle keeps its session. It is validated again all the same: what its
			// references resolve against is the rest of that folder's set, which no entry holds.
			const session = same ? old.handle.session : undefined;
			const handle = handleOf(serving.decides, old.shared, old.handle.scheduler, session);
			return { entry: { ...old, handle, folders, serving }, changed: [handle] };
		};

		/** Numbers the answers of a test's `resolveSet`, each from when it was asked for. */
		let asked = 0;
		/** Resolves `folder` through the window (or the test's `resolveSet`); records nothing. */
		const resolveOnly = (folder: string): Effect.Effect<Answer> =>
			Effect.flatMap(Ref.get(state), ({ folders }) => {
				const place = folders.get(folder);
				const before = ended;
				const asOf = events;
				if (options.resolveSet !== undefined) {
					const sequence = ++asked;
					return Effect.map(options.resolveSet(folder), (resolution) => ({
						sequence,
						events: asOf,
						place,
						stalled: false,
						overran: false,
						ended: before,
						resolution,
					}));
				}
				return Effect.map(window.resolve(folder, place), ({ sequence, stalled, overran, state: resolved }) => ({
					sequence,
					events: asOf,
					place,
					stalled,
					overran,
					ended: before,
					resolution: resolutionOf(resolved),
				}));
			});

		/**
		 * Takes a folder the registry dropped out of the window, unless the registry holds it again by then. On a fiber of the
		 * registry's own: a request that is cancelled while the removal waits its turn does not leave the folder in the window.
		 */
		const leaveWindow = (folder: string): Effect.Effect<void> =>
			Effect.flatMap(
				Effect.forkIn(
					window.remove(
						folder,
						Effect.map(Ref.get(state), ({ folders }) => folders.has(folder)),
					),
					registryScope,
					{ startImmediately: true },
				),
				Fiber.join,
			);

		/** Held while set reports are published or cleared, so of two of one folder the later is the newer. */
		const publishTurn = yield* Semaphore.make(1);
		/** The rejection of each config file, as text, that the published set reports were made from. */
		let reported: ReadonlyMap<string, string> = new Map();
		/**
		 * Publishes the set report of each of `named`, and first that of every other folder which shows a rejection that
		 * appeared, changed or went since the last call: what one folder comes to decides whether the file it shares with
		 * another has a rejection to show. The rejections are read once for all of them. An event that commits meanwhile
		 * publishes what it moved when its own turn comes.
		 */
		const publishSets = (named: ReadonlyArray<string>): Effect.Effect<void> => {
			const { onResolve } = options;
			if (onResolve === undefined) return Effect.void;
			return Effect.uninterruptible(
				publishTurn.withPermit(
					Effect.gen(function* () {
						const rejections = yield* window.rejections();
						const now = new Map(
							[...Map.groupBy(rejections, ({ file }) => file)].map(
								([file, held]) => [file, JSON.stringify(held)] as const,
							),
						);
						const moved = [...new Set([...reported.keys(), ...now.keys()])].filter(
							(file) => reported.get(file) !== now.get(file),
						);
						reported = now;
						const others = [...(yield* resolutions)].flatMap(([folder, resolution]) =>
							!named.includes(folder) && moved.some((file) => showsRejectionOf(folder, resolution, file))
								? [folder]
								: [],
						);
						for (const folder of [...others, ...named]) {
							const resolution = (yield* resolutions).get(folder);
							// The folder was dropped meanwhile: its report is cleared in the next turn, or was in the last.
							if (resolution !== undefined) yield* onResolve(folder, resolution, rejections);
						}
					}),
				),
			);
		};

		/**
		 * Records an answer: the set the folder is served from, and the log line of a failure. It is taken in one step, so an
		 * answer that a later event's overtook changes nothing. `report` says what was recorded.
		 *
		 * `Gone`: the registry no longer holds the folder (removed while its resolution ran). It leaves nothing behind, and
		 * is taken out of the window again, since that resolution may have put it back after the removal. `Returned`: the
		 * folder was removed and added again meanwhile, so the answer is about a folder the window may have dropped since:
		 * nothing is recorded, and the folder is to be resolved for its new place.
		 */
		const record = (folder: string, answer: Answer): Effect.Effect<Recording> =>
			Effect.gen(function* () {
				const { resolution } = answer;
				const taken = yield* Ref.modify(
					state,
					(
						current,
					): readonly [
						(
							| { readonly _tag: "Gone" | "Returned" }
							| { readonly _tag: "Overtaken"; readonly by: SetResolution }
							| { readonly _tag: "Taken"; readonly before: Settled | undefined }
						),
						State,
					] => {
						if (!current.folders.has(folder)) return [{ _tag: "Gone" }, current];
						if (current.folders.get(folder) !== answer.place) return [{ _tag: "Returned" }, current];
						const before = current.settled.get(folder);
						if (before !== undefined && before.sequence > answer.sequence) {
							return [{ _tag: "Overtaken", by: before.resolution }, current];
						}
						const { sequence, events, stalled } = answer;
						const settled = new Map(current.settled).set(folder, { sequence, events, stalled, resolution });
						return [
							{ _tag: "Taken", before },
							{ ...current, settled },
						];
					},
				);
				if (taken._tag === "Overtaken") {
					return { _tag: "Recorded", resolution: taken.by, wasFailed: false, setChanged: false };
				}
				if (taken._tag !== "Taken") {
					if (taken._tag === "Gone") yield* leaveWindow(folder);
					return { _tag: taken._tag };
				}
				if (resolution._tag === "Resolved") {
					yield* forgetLogged(folder);
				} else {
					yield* logOnce(folder, `okfit-lsp: bundle set for ${folder}: ${resolution.message}`);
				}
				if (!answer.stalled) {
					overruns.delete(folder);
				} else {
					// One answered at once waits for a read that is still to end, which counts even when an event came since.
					const late = overruns.get(folder) ?? 0;
					overruns.set(folder, answer.overran ? late + 1 : Math.max(late, 1));
					// Said once, until the folder can be read again.
					if (taken.before?.stalled !== true && options.onStalled !== undefined)
						yield* options.onStalled(folder, resolution._tag === "Resolved");
					// A late read that ended before this was on record found no such folder to resolve again.
					if (answer.ended !== ended) yield* Queue.offer(lateReads, undefined);
				}
				const before = taken.before?.resolution;
				return {
					_tag: "Recorded",
					resolution,
					wasFailed: before?._tag === "Failed",
					setChanged: before !== undefined && outlineOf(before) !== outlineOf(resolution),
				};
			});

		/** Publishes the set reports of what one event recorded, together, then says which sets it changed. */
		const report = (recorded: ReadonlyMap<string, Recorded>): Effect.Effect<void> =>
			Effect.gen(function* () {
				yield* publishSets([...recorded.keys()]);
				if (options.onSetChanged === undefined) return;
				for (const [folder, { setChanged }] of recorded) if (setChanged) yield* options.onSetChanged(folder);
			});

		/**
		 * Resolves `folder`'s set and records it; a failure is logged (once per distinct message). `held` is whether the
		 * registry still holds the folder; one that was removed and added again meanwhile is resolved again.
		 */
		const resolveFolder = (folder: string): Effect.Effect<ResolvedFolder> =>
			Effect.gen(function* () {
				for (;;) {
					const answer = yield* resolveOnly(folder);
					const recorded = yield* record(folder, answer);
					if (recorded._tag === "Recorded") {
						yield* report(new Map([[folder, recorded]]));
						return { held: true, ...recorded };
					}
					if (recorded._tag === "Gone") return { held: false, resolution: answer.resolution, wasFailed: false };
				}
			});

		/**
		 * Records what one event of the window came to for each of `places`, and publishes it together. A folder that was
		 * stalled and that the event passed over is stalled still, and one that the event did not resolve is as old as it was.
		 */
		const recordAll = (
			places: ReadonlyMap<string, number | undefined>,
			asked: { readonly ended: number; readonly events: number },
			outcome: FoldersOutcome,
			passedOver: (folder: string) => boolean = () => false,
			resolvedBy: (folder: string) => boolean = () => true,
		): Effect.Effect<ReadonlyMap<string, Recording>> =>
			Effect.gen(function* () {
				const taken = new Map<string, Recording>();
				const { settled: held } = yield* Ref.get(state);
				for (const [folder, place] of places) {
					const now = outcome.states.get(folder);
					if (now === undefined) continue;
					const answer: Answer = {
						sequence: outcome.sequence,
						events: resolvedBy(folder) ? asked.events : (held.get(folder)?.events ?? -1),
						place,
						stalled: outcome.stalled.has(folder) || passedOver(folder),
						overran: outcome.overran.has(folder),
						ended: asked.ended,
						resolution: resolutionOf(now),
					};
					taken.set(folder, yield* record(folder, answer));
				}
				yield* report(recordedOf(taken));
				return taken;
			});

		/** {@link resolveFolder} for several folders, in one event of the window, so they share one wait for their files. */
		const resolveFolders = (folders: ReadonlyArray<string>): Effect.Effect<ReadonlyMap<string, ResolvedFolder>> =>
			Effect.gen(function* () {
				const resolved = new Map<string, ResolvedFolder>();
				const current = yield* Ref.get(state);
				const places = new Map(folders.map((folder) => [folder, current.folders.get(folder)] as const));
				const together = places.size > 1 && options.resolveSet === undefined;
				const asked = { ended, events };
				const taken = together ? yield* recordAll(places, asked, yield* window.resolveAll(places)) : undefined;
				for (const folder of places.keys()) {
					const recorded = taken?.get(folder);
					// One on its own, or one that was removed and added again meanwhile, is resolved by itself.
					resolved.set(
						folder,
						recorded?._tag === "Recorded" ? { held: true, ...recorded } : yield* resolveFolder(folder),
					);
				}
				return resolved;
			});

		/** A handle and its scheduler from what the one folder that serves the root saw. */
		const buildSession = (seen: Seen): Effect.Effect<Built> =>
			Effect.gen(function* () {
				const scope = yield* Scope.make();
				const shared = { current: servingOf([seen]) };
				const root = seen.entry.root;
				// The scheduler outlives a change of entry, so it revalidates whichever handle the root has when it runs.
				const scheduler = yield* Effect.provideService(
					Scope.Scope,
					scope,
				)(
					makeScheduler({
						delay: options.delay,
						maxWait: options.maxWait,
						run: (tier) =>
							Effect.flatMap(Ref.get(state), (current) => {
								const live = current.roots.get(root);
								return live === undefined ? Effect.void : options.onRevalidate(live.handle, tier);
							}),
					}),
				);
				return { handle: handleOf(seen, shared, scheduler), scope, shared };
			});

		/** A handle whose entry changed (or that a recovered folder serves again): announced, then its full revalidate is scheduled. */
		const announce = (handle: SessionHandle): Effect.Effect<void> =>
			Effect.gen(function* () {
				if (options.onEntryChanged !== undefined) yield* options.onEntryChanged(handle);
				yield* handle.scheduler.schedule("full");
			});

		/**
		 * Moves `root` to what `update` makes of the folders that serve it, in one step: none left disposes it, and a change
		 * of the deciding folder, its entry or the access installs a fresh handle around the same scheduler, which is
		 * announced and answered.
		 */
		const moveRoot = (
			root: string,
			update: (folders: ReadonlyMap<string, Seen>, current: State) => ReadonlyMap<string, Seen>,
		): Effect.Effect<ReadonlyArray<SessionHandle>> =>
			Effect.gen(function* () {
				const { disposed, changed } = yield* Ref.modify(
					state,
					(
						current,
					): readonly [
						{ readonly disposed: RootEntry | undefined; readonly changed: ReadonlyArray<SessionHandle> },
						State,
					] => {
						const old = current.roots.get(root);
						if (old === undefined) return [{ disposed: undefined, changed: [] }, current];
						const next = served(old, current.folders, update(old.folders, current));
						const roots = new Map(current.roots);
						if (next === undefined) roots.delete(root);
						else roots.set(root, next.entry);
						return [
							{ disposed: next === undefined ? old : undefined, changed: next?.changed ?? [] },
							{ ...current, roots },
						];
					},
				);
				yield* syncShared;
				if (disposed !== undefined) yield* disposeEntry(disposed);
				yield* Effect.forEach(changed, announce, { discard: true });
				return changed;
			});

		/**
		 * Brings every live root in line with what `folder` last resolved to: one its set no longer serves is released for the
		 * folder, and any it serves has what the folder sees of it now, whether or not the folder served it before (the engine
		 * counts a folder from the resolution that reaches the root, and the two must follow the same one). Each root is moved
		 * by the resolution in force when it is, so two that run at once leave what the later one does. Installs nothing new.
		 */
		const reconcile = (folder: string): Effect.Effect<ReadonlyArray<SessionHandle>> =>
			Effect.gen(function* () {
				const changed: Array<SessionHandle> = [];
				for (const root of (yield* Ref.get(state)).roots.keys()) {
					changed.push(
						...(yield* moveRoot(root, (serving, current) => {
							// Removed, or added again and not resolved yet: the folder has nothing to say of the root.
							if (!current.settled.has(folder)) return serving;
							const seen = seesNow(current, folder, root);
							const folders = new Map(serving);
							if (seen === undefined) folders.delete(folder);
							else folders.set(folder, seen);
							return folders;
						})),
					);
				}
				return changed;
			});

		/**
		 * The live handle for `root` with `folder` attached, installing one when the root has none. `changed` holds it when
		 * attaching the folder replaced the one before. The folder serves the root as it last resolved: a set that no longer
		 * serves it, or a folder that is gone, attaches and installs nothing, and the handle is `undefined` when no other
		 * folder serves the root.
		 */
		const ensure = (
			folder: string,
			root: string,
		): Effect.Effect<{
			readonly handle: SessionHandle | undefined;
			readonly changed: ReadonlyArray<SessionHandle>;
		}> =>
			Effect.gen(function* () {
				for (;;) {
					const changed = yield* moveRoot(root, (folders, current) => {
						const seen = seesNow(current, folder, root);
						return seen === undefined ? folders : new Map(folders).set(folder, seen);
					});
					const current = yield* Ref.get(state);
					const live = current.roots.get(root);
					if (live !== undefined) return { handle: live.handle, changed };
					const seen = seesNow(current, folder, root);
					if (seen === undefined) return { handle: undefined, changed };
					const built = yield* buildSession(seen);
					const installed = yield* Ref.modify(state, (now): readonly [boolean, State] => {
						// Another caller installed one, or the folder moved on, while this one was built.
						if (now.roots.has(root) || now.settled.get(folder) !== current.settled.get(folder)) return [false, now];
						const next = { ...built, folders: new Map([[folder, seen]]), serving: servingOf([seen]) };
						return [true, { ...now, roots: new Map(now.roots).set(root, next) }];
					});
					if (installed) return { handle: built.handle, changed: [] };
					yield* discard(built);
				}
			});

		/** Logs an invalid bundle that contains a requested path, once per distinct message. */
		const logNotPresent = (folder: string, entry: BundleEntry): Effect.Effect<void> =>
			logOnce(
				`${folder}\u0000${entry.name}`,
				`okfit-lsp: bundle "${entry.name}" in ${folder} cannot be served: ${
					entry.issues.map((issue) => untrustedLine(issue.message)).join("; ") || "its config or path is refused"
				}`,
			);

		const lookup = (path: string): Effect.Effect<SessionLookup> =>
			Effect.gen(function* () {
				// Every workspace folder over the path is resolved, the nearest first, so the answer does not depend on which of
				// them a document was opened in before. The first with a bundle over the path decides the bundle; each other one
				// that serves the same root records what it resolved, so the session keeps the narrowest access any of them sees.
				let nearest: { readonly resolution: SetResolution; readonly choice: BundlePathChoice | undefined } | undefined;
				let chosen: Extract<BundlePathChoice, { readonly _tag: "Chosen" }> | undefined;
				const changed: Array<SessionHandle> = [];
				const over = yield* resolveFolders([...foldersOver((yield* Ref.get(state)).folders.keys(), path)]);
				for (const [folder, { resolution, held: isHeld }] of over) {
					const choice =
						isHeld && resolution._tag === "Resolved" ? bundleForPath(resolution.set, path, pathService) : undefined;
					nearest ??= { resolution, choice };
					if (!isHeld) continue;
					changed.push(...(yield* reconcile(folder)));
					if (resolution._tag === "Failed" || choice === undefined) continue;
					if (choice._tag === "NotPresent" && chosen === undefined) yield* logNotPresent(folder, choice.entry);
					if (choice._tag !== "Chosen") continue;
					chosen ??= choice;
					if (choice.entry.root === chosen.entry.root)
						changed.push(...(yield* ensure(folder, choice.entry.root)).changed);
				}
				const live = chosen === undefined ? undefined : (yield* Ref.get(state)).roots.get(chosen.entry.root);
				return {
					handle: Option.fromNullishOr(live?.handle),
					choice: chosen ?? nearest?.choice,
					resolution: nearest?.resolution,
					changed,
				};
			});

		const sessionFor = ((path: string, sessionOptions?: SessionForOptions) =>
			sessionOptions?.resolve === true
				? lookup(path)
				: Effect.map(lookup(path), (found) => found.handle)) as SessionRegistryShape["sessionFor"];

		const sessionAt = (path: string): Effect.Effect<Option.Option<SessionHandle>> =>
			Effect.map(Ref.get(state), (current) => {
				// Two folders' sets can place different roots over one file. Which session answers must not depend on which was
				// installed first: the narrowest access wins (a read-only bundle's file never gets a writable session), then the
				// deepest root.
				const holding = [...current.roots.values()]
					.map((entry) => entry.handle)
					.filter(({ entry }) => holdingRoot(entry, path) !== undefined)
					.sort(
						(a, b) =>
							Number(b.access === "read") - Number(a.access === "read") || b.bundleRoot.length - a.bundleRoot.length,
					);
				return Option.fromNullishOr(holding[0]);
			});

		/** A session for every bundle of `set` that has files to serve, with those that `folder` joining them replaced. */
		const warmSet = (
			folder: string,
			set: BundleSet,
		): Effect.Effect<{
			readonly handles: ReadonlyArray<SessionHandle>;
			readonly changed: ReadonlyArray<SessionHandle>;
		}> =>
			Effect.map(
				Effect.forEach(
					set.bundles.filter((entry) => servable(set, entry)),
					(entry) => ensure(folder, entry.root),
				),
				(ensured) => ({
					handles: ensured.flatMap(({ handle }) => (handle === undefined ? [] : [handle])),
					changed: ensured.flatMap(({ changed }) => changed),
				}),
			);

		/**
		 * A folder whose set could not be resolved before and now can recovers: its bundles are served again, each announced
		 * like a handle whose entry changed so it revalidates, but for those in `announced`.
		 */
		const recover = (
			folder: string,
			resolution: SetResolution,
			wasFailed: boolean,
			announced: ReadonlyArray<SessionHandle>,
		): Effect.Effect<ReadonlyArray<SessionHandle>> =>
			Effect.gen(function* () {
				if (!wasFailed || resolution._tag !== "Resolved") return [];
				const { handles, changed } = yield* warmSet(folder, resolution.set);
				const recovered = handles.filter((handle) => !announced.includes(handle));
				// One that the folder joining it replaced is announced already.
				yield* Effect.forEach(
					recovered.filter((handle) => !changed.includes(handle)),
					announce,
					{ discard: true },
				);
				return recovered;
			});

		/** What follows once an answer for `folder` is recorded: its roots follow it, and a folder that had failed is served again. */
		const follow = (
			folder: string,
			{ resolution, wasFailed }: Pick<Recorded, "resolution" | "wasFailed">,
		): Effect.Effect<ReadonlyArray<SessionHandle>> =>
			Effect.gen(function* () {
				const changed = yield* reconcile(folder);
				return [...changed, ...(yield* recover(folder, resolution, wasFailed, changed))];
			});

		const refreshFolders: SessionRegistryShape["refreshFolders"] = (folders) =>
			Effect.gen(function* () {
				const refreshed = new Map<string, Refreshed>();
				for (const [folder, resolved] of yield* resolveFolders(folders)) {
					const changed = resolved.held ? yield* follow(folder, resolved) : [];
					refreshed.set(folder, { resolution: resolved.resolution, changed });
				}
				return refreshed;
			});

		const refreshFolder: SessionRegistryShape["refreshFolder"] = (folder) =>
			Effect.gen(function* () {
				const resolved = yield* resolveFolder(folder);
				return { resolution: resolved.resolution, changed: resolved.held ? yield* follow(folder, resolved) : [] };
			});

		const refreshStalled: SessionRegistryShape["refreshStalled"] = Effect.gen(function* () {
			const stalled = [...stalledNow(yield* Ref.get(state))];
			const waiting = stalled.filter((folder) => (overruns.get(folder) ?? 0) <= MOST_RETRIES);
			if (waiting.length === 0) return stalled;
			const refreshed = yield* refreshFolders(waiting);
			const current = yield* Ref.get(state);
			const still = stalledNow(current);
			const announced = new Set([...refreshed.values()].flatMap(({ changed }) => changed));
			for (const { handle, folders } of current.roots.values()) {
				if (announced.has(handle) || !waiting.some((folder) => folders.has(folder) && !still.has(folder))) continue;
				yield* announce(handle);
			}
			return [...still];
		});

		const allowRetries: SessionRegistryShape["allowRetries"] = (path) =>
			Effect.andThen(
				newEvent,
				Effect.sync(() => {
					if (path === undefined) overruns.clear();
					else for (const folder of foldersOver(overruns.keys(), path)) overruns.delete(folder);
				}),
			);

		const outdated: SessionRegistryShape["outdated"] = Effect.map(Ref.get(state), (current) =>
			[...current.folders.keys()].filter((folder) => !isCurrent(current, folder)),
		);

		/**
		 * Held while {@link share} resolves, so of several revalidates that need one folder the first resolves it and the
		 * others find its answer. Only that: what follows an answer can close a scope whose revalidate waits here, and no folder
		 * operation of the window waits for it.
		 */
		const shareTurn = yield* Semaphore.make(1);
		/**
		 * `refreshFolders`, but for those of `folders` that were resolved since the last event: they answer what they settled
		 * on. The wait for the turn can be interrupted, as every wait of the window can.
		 */
		const share = (folders: ReadonlyArray<string>): Effect.Effect<ReadonlyMap<string, Refreshed>> =>
			Effect.gen(function* () {
				const resolved = yield* Effect.scoped(
					Effect.andThen(
						Effect.interruptible(shareTurn.takeScoped(1)),
						Effect.flatMap(Ref.get(state), (current) =>
							resolveFolders(folders.filter((folder) => !isCurrent(current, folder))),
						),
					),
				);
				const answers = new Map<string, Refreshed>();
				for (const folder of folders) {
					const fresh = resolved.get(folder);
					if (fresh !== undefined) {
						const changed = fresh.held ? yield* follow(folder, fresh) : [];
						answers.set(folder, { resolution: fresh.resolution, changed });
						continue;
					}
					// Whoever resolved it may not have brought the roots in line yet.
					const changed = yield* reconcile(folder);
					const held = (yield* Ref.get(state)).settled.get(folder);
					if (held !== undefined) answers.set(folder, { resolution: held.resolution, changed });
				}
				return answers;
			});

		const refreshRoot: SessionRegistryShape["refreshRoot"] = (handle) =>
			Effect.gen(function* () {
				const current = yield* Ref.get(state);
				const live = current.roots.get(handle.bundleRoot);
				if (live === undefined) return Option.none();
				// The folder that decides now, which may not be the one the handle was installed for.
				const { folder } = live.serving.decides;
				if (!current.folders.has(folder)) return Option.none();
				const refreshed = (yield* share([folder])).get(folder);
				if (!stalledNow(yield* Ref.get(state)).has(folder)) return Option.fromNullishOr(refreshed);
				// The bundle can be read all the same: another folder that serves it may be on a disk that answers.
				const others = [...live.folders.keys()].filter((other) => other !== folder);
				if (others.length === 0) return Option.none();
				const answers = yield* share(others);
				const still = stalledNow(yield* Ref.get(state));
				return Option.fromNullishOr([...answers].find(([other]) => !still.has(other))?.[1]);
			});

		/** Every config file the window has on record: the rejected ones, the files of its loaded profiles, and those the folders' sets and failures name. */
		const configFilesOnRecord: Effect.Effect<ReadonlySet<string>> = Effect.gen(function* () {
			const known = new Set<string>();
			for (const rejection of yield* window.rejections()) known.add(rejection.file);
			for (const file of yield* window.profileFiles()) known.add(file);
			for (const resolution of (yield* resolutions).values()) {
				for (const file of configFilesOf(resolution)) known.add(file);
			}
			return known;
		});

		const configChanged: SessionRegistryShape["configChanged"] = (paths) =>
			Effect.gen(function* () {
				const known = yield* configFilesOnRecord;
				const files = [...new Set(paths)].filter((file) => isConfigFileName(file) || known.has(file));
				if (files.length === 0) return;
				// The engine looks for each file itself, within its limit, and takes one that is gone off its record.
				// The folders as they are before the event: one that comes back during it is resolved when something asks for it.
				const held = yield* Ref.get(state);
				const { folders: watched } = held;
				const waiting = stalledNow(held);
				const asked = { ended, events };
				const outcome = yield* window.configChanged(files, [], [...watched.keys()]);
				// The event may concern another folder only, and then says nothing of one that is stalled.
				const passedOver = (folder: string) => waiting.has(folder) && !outcome.folders.has(pathService.resolve(folder));
				// The engine resolves the folders that hold a file whose text moved. One that kept its state all the same had the
				// text refused, and holds the file. Any other was not read, and what it settled on is as old as it was.
				const refused = files.filter((file) => outcome.rejected.includes(pathService.resolve(file)));
				const resolvedBy = (folder: string) => {
					if (outcome.stalled.has(folder) || outcome.folders.has(pathService.resolve(folder))) return true;
					const holds = configFilesOf(held.settled.get(folder)?.resolution);
					return refused.some((file) => holds.includes(file));
				};
				// Every folder the window has resolved is brought in line, not only those the event resolved to a new state:
				// a rejection moves the set report of each folder whose set names the file, and a folder that kept its state
				// has nothing to reconcile but still republishes.
				let recorded: ReadonlyMap<string, Recorded>;
				if (options.resolveSet === undefined) {
					recorded = recordedOf(yield* recordAll(watched, asked, outcome, passedOver, resolvedBy));
				} else {
					const taken = new Map<string, Recording>();
					for (const folder of watched.keys()) taken.set(folder, yield* record(folder, yield* resolveOnly(folder)));
					recorded = recordedOf(taken);
					yield* report(recorded);
				}
				for (const [folder, taken] of recorded) yield* follow(folder, taken);
				if (options.onConfigAccepted === undefined || outcome.accepted.length === 0) return;
				const resolved = yield* resolutions;
				for (const entry of (yield* Ref.get(state)).roots.values()) {
					const accepted = outcome.accepted.some((file) =>
						[...entry.folders.keys()].some(
							(folder) => isUnder(folder, file) || configFilesOf(resolved.get(folder)).includes(file),
						),
					);
					if (accepted) yield* options.onConfigAccepted(entry.handle);
				}
			});

		const mountPaths: SessionRegistryShape["mountPaths"] = Effect.map(resolutions, (map) => [
			...new Set(
				[...map.values()]
					.flatMap((resolution) => (resolution._tag === "Failed" ? [] : mountTurnsOf(pathService, resolution.set)))
					.sort((a, b) => a.turn - b.turn)
					.map(({ directory }) => directory),
			),
		]);

		const moved: SessionRegistryShape["moved"] = (paths) =>
			Effect.gen(function* () {
				const current = yield* Ref.get(state);
				/** What each folder holds where something changed. */
				const held = new Map<string, ReadonlyArray<{ readonly path: string; readonly present: boolean }>>();
				for (const [folder, { stalled, resolution }] of current.settled) {
					// What it holds may be on the disk that did not answer: the next event that resolves it says what is there.
					if (stalled) continue;
					const places = placesOf(resolution).filter(
						({ path, state }) =>
							state !== "invalid" && paths.some((changed) => isUnder(path, changed) || isUnder(changed, path)),
					);
					held.set(
						folder,
						places.map(({ path, state }) => ({ path, present: state === "present" })),
					);
				}
				const asked = new Set([...held.values()].flatMap((places) => places.map(({ path }) => path)));
				if (asked.size === 0) return [];
				// A path that cannot be asked about, or not in time, is taken as unchanged: the next full revalidate resolves the
				// folder anyway.
				const there = yield* window.present([...asked]);
				return [...held].flatMap(([folder, places]) =>
					places.some(({ path, present }) => (there.get(path) ?? present) !== present) ? [folder] : [],
				);
			});

		const warm: SessionRegistryShape["warm"] = (...folders) =>
			Effect.gen(function* () {
				const warmed: Array<SessionHandle> = [];
				for (const [folder, { resolution, held }] of yield* resolveFolders(folders)) {
					if (!held) continue;
					yield* reconcile(folder);
					if (resolution._tag === "Resolved") warmed.push(...(yield* warmSet(folder, resolution.set)).handles);
				}
				return warmed;
			});

		const referenceContext: SessionRegistryShape["referenceContext"] = (handle) =>
			window.referenceContext(handle.bundleRoot);

		const dropFolders = (removed: (current: State) => Iterable<string>, forgetInWindow: boolean): Effect.Effect<void> =>
			Effect.gen(function* () {
				yield* newEvent;
				const { dropped, disposed, changed } = yield* Ref.modify(
					state,
					(
						current,
					): readonly [
						{
							readonly dropped: ReadonlyArray<string>;
							readonly disposed: ReadonlyArray<RootEntry>;
							readonly changed: ReadonlyArray<SessionHandle>;
						},
						State,
					] => {
						const dropped = [...removed(current)].filter((folder) => current.folders.has(folder));
						const folders = new Map(current.folders);
						const settled = new Map(current.settled);
						for (const folder of dropped) {
							folders.delete(folder);
							settled.delete(folder);
						}
						const roots = new Map(current.roots);
						const disposed: Array<RootEntry> = [];
						const changed: Array<SessionHandle> = [];
						for (const [root, entry] of current.roots) {
							const remaining = new Map(entry.folders);
							for (const folder of dropped) remaining.delete(folder);
							if (remaining.size === entry.folders.size) continue;
							const next = served(entry, folders, remaining);
							if (next === undefined) {
								roots.delete(root);
								disposed.push(entry);
							} else {
								roots.set(root, next.entry);
								changed.push(...next.changed);
							}
						}
						return [
							{ dropped, disposed, changed },
							{ ...current, folders, settled, roots },
						];
					},
				);
				yield* syncShared;
				yield* Effect.forEach(disposed, disposeEntry, { discard: true });
				yield* Effect.forEach(dropped, forgetLogged, { discard: true });
				for (const folder of dropped) overruns.delete(folder);
				if (forgetInWindow) yield* Effect.forEach(dropped, leaveWindow, { discard: true });
				if (options.onFolderDropped !== undefined) {
					yield* publishTurn.withPermit(Effect.forEach(dropped, options.onFolderDropped, { discard: true }));
				}
				// A folder that failed on a config file kept the others that hold it from showing its rejection.
				if (forgetInWindow) yield* publishSets([]);
				// Last: the window has forgotten the folders, so a revalidate reads each root as the folder that decides now does.
				yield* Effect.forEach(changed, announce, { discard: true });
			});

		const addFolders = (added: ReadonlyArray<string>): Effect.Effect<void> =>
			Effect.andThen(
				newEvent,
				Ref.update(state, (current) => {
					const folders = new Map(current.folders);
					let { nextPlace } = current;
					for (const folder of added) if (!folders.has(folder)) folders.set(folder, nextPlace++);
					return { ...current, folders, nextPlace };
				}),
			);

		const setFolders = (next: ReadonlyArray<string>): Effect.Effect<void> => {
			const nextSet = new Set(next);
			return Effect.andThen(
				dropFolders((current) => [...current.folders.keys()].filter((folder) => !nextSet.has(folder)), true),
				addFolders(next),
			);
		};

		const removeFolders = (removed: ReadonlyArray<string>): Effect.Effect<void> => dropFolders(() => removed, true);

		const sessions: Effect.Effect<ReadonlyArray<SessionHandle>> = Effect.map(Ref.get(state), (current) =>
			[...current.roots.values()].map((entry) => entry.handle),
		);

		const folders: Effect.Effect<ReadonlyArray<string>> = Effect.map(Ref.get(state), (current) => [
			...current.folders.keys(),
		]);

		// The window is disposed with this scope: its folders need not be taken out of it one by one.
		yield* Effect.addFinalizer(() => dropFolders((current) => current.folders.keys(), false));

		return {
			setFolders,
			addFolders,
			removeFolders,
			sessionFor,
			sessionAt,
			sessions,
			folders,
			refreshFolder,
			refreshFolders,
			refreshStalled,
			allowRetries,
			newEvent,
			outdated,
			refreshRoot,
			configChanged,
			mountPaths,
			moved,
			warm,
			referenceContext,
			failed: Effect.map(resolutions, (held) =>
				[...held].flatMap(([folder, { _tag }]) => (_tag === "Failed" ? [folder] : [])),
			),
			profileFiles: window.profileFiles(),
		};
	});
