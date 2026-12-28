import type { Git } from "@effected/git";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { DiagnosticRange } from "@okfit/core";
import type {
	BundleEntry,
	BundlePathChoice,
	BundleSet,
	PluginResolver,
	ProfileResolver,
	ReferenceContext,
	RenderedDiagnostic,
	RevalidateTier,
} from "@okfit/engine";
import type { GitHistory } from "@okfit/profiles";
import type { Duration, Effect, FileSystem, Option, Path } from "effect";
import { Context } from "effect";
import type { Digest } from "effect/crypto";
import type { FilePlace } from "./places.js";
import type { Scheduler } from "./scheduler.js";
import type { Declared, ReadOnlyLimit } from "./serving.js";
import type { RootSession, makeWindowEngine } from "./window.js";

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
	 * Whether the bundle is the project's own (`set.own`) for every live workspace folder that declares it. One that is another
	 * folder's mount is another repository's text, so `false` wins, as `read` does for the access, and as long.
	 */
	readonly own: boolean;
	/**
	 * The narrowest access any live workspace folder declares for this root, whatever the bundle's state there: `read` wins
	 * over `read-write`, also that of a bundle around this one, whose files these are too. A folder whose config stopped
	 * loading keeps the `read` of its last one that did, and an answer counts from the step that records it.
	 */
	readonly access: "read" | "read-write";
	/**
	 * What makes the bundle read-only, whose own name and checkouts a refusal gives; it can be another folder's than `entry`.
	 * `undefined` while the access is `read-write`.
	 */
	readonly limit: ReadOnlyLimit | undefined;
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
	 * The bundle choice for the path: of the nearest folder that has a bundle over it, else of the owning folder, or of the
	 * first folder when none owns the path. `undefined` when there is no folder or that one's set failed to resolve.
	 */
	readonly choice: BundlePathChoice | undefined;
	/** The set resolution of the owning folder, or of the first one when none owns the path; `undefined` with no folder. */
	readonly resolution: SetResolution | undefined;
	/** The handles this resolve installed because their root's entry changed; each is already scheduled for a full revalidate. */
	readonly changed: ReadonlyArray<SessionHandle>;
}

/**
 * What resolving a folder again came to: what it resolves to now, and the fresh handles that installed, those of every
 * folder that was resolved in the same event.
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
	 * decides) and gets or installs its session. When none of them has a bundle there the other folders are asked, since a
	 * checkout can be mounted from outside every folder.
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
	 * a project's own config names comes before what a checkout holds. The in-flight records of the checkouts okfit
	 * submits from are among them, there or not: a settle writes one outside the editor.
	 */
	readonly mountPaths: Effect.Effect<ReadonlyArray<string>>;
	/**
	 * The folders whose last resolution one of the changes in `paths` made wrong: a bundle or checkout it holds as present
	 * is gone from disk, or one it holds as not mounted is there, and a changed path is at, under or above it. And a folder
	 * whose checkouts' in-flight records (`checkout-unsettled`) are among `paths`.
	 */
	readonly moved: (paths: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<string>>;
	/** What the folders declare of the bundle at `root`, and of one around it, whether or not they serve it or it has a session. */
	readonly declared: (root: string) => Effect.Effect<Declared>;
	/**
	 * What has one of the files at `places` read-only: a bundle that holds it in any folder's last config that loaded, also
	 * when the file was looked up through another bundle inside or around that one.
	 */
	readonly fileLimit: (places: ReadonlyArray<FilePlace>) => Effect.Effect<ReadOnlyLimit | undefined>;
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
	 * Builds the window that every folder operation goes through: `makeWindowEngine` when it is left out. A test wraps that
	 * one to answer sets of its own, and the registry takes the same path either way.
	 */
	readonly makeWindow?: typeof makeWindowEngine;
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
	| FileSystem.FileSystem
	| Path.Path
	| AppDirs
	| Xdg
	| Git
	| GitHistory
	| Digest.Digest
	| ProfileResolver
	| PluginResolver;
