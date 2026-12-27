import type { BundleLoadError, Diagnostic, LinkGraph, LoadedBundle, OkfitConfig } from "@okfit/core";
import { OKF_SPEC_VERSION } from "@okfit/core";
import type {
	CitedSignal,
	DiagnosticsByFile,
	Engine,
	EngineChange,
	EngineFolderServices,
	FolderState,
	MigrationFixKind,
	MigrationFixPlan,
	ProfileProse,
	ReferenceContext,
	RenderedDiagnostic,
	RevalidateError,
	RevalidateTier,
	SecretsStatus,
} from "@okfit/engine";
import { makeEngine, plainLine, projectFolder, secretsNote } from "@okfit/engine";
import type { ConceptSignal } from "@okfit/profiles";
import type { PlatformError, Scope } from "effect";
import { DateTime, Effect, Option, Path, Semaphore } from "effect";

/**
 * One bundle root's view of the window engine: the editor buffers that shadow its files and what its last validation
 * left, each answered from the engine, and `revalidate`, which validates it.
 *
 * @remarks
 * `open` and `change` pass the document's version on to the engine when it is given, and `close` forgets the buffer. A
 * buffer is shared by the whole window: the engine keys it by absolute path, so a file under two roots is one buffer.
 *
 * @internal
 */
export interface RootSession {
	/** Absolute, resolved bundle root. */
	readonly root: string;
	/** Shadows `path` with an editor buffer. Validates nothing. */
	readonly open: (path: string, text: string, version?: number) => Effect.Effect<void>;
	/** Replaces the buffer of `path`. Validates nothing. */
	readonly change: (path: string, text: string, version?: number) => Effect.Effect<void>;
	/** Drops the buffer of `path`, so the file on disk is read again. Validates nothing. */
	readonly close: (path: string) => Effect.Effect<void>;
	/** The bundle of the last validation that succeeded; `None` before one. */
	readonly bundle: () => Effect.Effect<Option.Option<LoadedBundle>>;
	/** The link graph of {@link RootSession.bundle}. */
	readonly graph: () => Effect.Effect<Option.Option<LinkGraph>>;
	/** Every concept's trust signal from the last validation that succeeded, keyed by concept id. */
	readonly signals: () => Effect.Effect<Option.Option<ReadonlyMap<string, ConceptSignal>>>;
	/**
	 * What the files the concept `id` cites say of its verification, read now or kept from the last validation; `None` for an
	 * id the bundle does not have. For an answer the user asked for, never for an edit.
	 */
	readonly cited: (id: string) => Effect.Effect<Option.Option<CitedSignal>>;
	/** Whether the root was checked for secrets, as of its last validation; `None` before one, and when its config turns the check off. */
	readonly secrets: () => Effect.Effect<Option.Option<SecretsStatus>>;
	/** The config the caller holds for the root (the bundle entry's), handed back as given. */
	readonly config: () => OkfitConfig;
	/** The strings of {@link RootSession.config} a profile wrote and the bundle's own files did not override. */
	readonly profileProse: () => ProfileProse;
	/**
	 * Asks for a refresh: the root's next `full` revalidate is dispatched with `refresh: true`, so every opaque check runs
	 * again whatever its policy says, once. An `edit` revalidate leaves the request for the `full` one. The request is the
	 * window's, keyed by root, so it outlives a change of the root's entry, and it is forgotten when the root leaves the window (its last folder removed, or the set dropping it).
	 */
	readonly requestRefresh: () => Effect.Effect<void>;
	/** Validates this root on `tier` (`now` read once by the caller) and answers what it came to. */
	readonly revalidate: (options: {
		readonly now: DateTime.Utc;
		readonly tier: RevalidateTier;
	}) => Effect.Effect<RootOutcome>;
	/**
	 * The diagnostics that carry a fix if the bundle-relative `file` held `text`, as the engine's `fixesIn` gives them.
	 * Every edit is an offset into `text`, which has no byte order mark.
	 */
	readonly fixesIn: (file: string, text: string) => Effect.Effect<ReadonlyArray<Diagnostic>>;
	/**
	 * Plans the safe migration fixes of the bundle over the open buffers, as the engine's `planMigration` does. `None`
	 * for a root the engine holds no inputs for, or a bundle that does not read as older than OKF 0.3. Writes nothing.
	 */
	readonly planMigration: (options: {
		readonly files?: ReadonlyArray<string>;
		readonly only?: ReadonlyArray<MigrationFixKind>;
		readonly now: DateTime.Utc;
	}) => Effect.Effect<Option.Option<MigrationFixPlan>, PlatformError.PlatformError | BundleLoadError>;
}

/**
 * What validating one bundle root came to.
 *
 * @remarks
 * `Validated` carries the engine's own `changed` (only the files whose diagnostics moved since the root's last
 * validation, keyed by bundle-relative posix path, `""` for bundle-level) and `current` (every file's diagnostics).
 * `Refused` is a bundle the engine would not read (a declared checkout whose config it refuses): it carries the finding
 * and no `current`, so the diagnostics the root published earlier are the caller's to clear. `Failed` is a validation
 * that could not finish; the last result stays as it was. `Unknown` is a root the engine holds no inputs for (no folder
 * reaches it as a present bundle).
 *
 * @internal
 */
export type RootOutcome =
	| {
			readonly _tag: "Validated";
			readonly changed: DiagnosticsByFile;
			readonly current: DiagnosticsByFile;
			readonly bundle: LoadedBundle;
	  }
	| { readonly _tag: "Refused"; readonly finding: Diagnostic }
	| { readonly _tag: "Failed"; readonly error: RevalidateError }
	| { readonly _tag: "Unknown" };

/**
 * What one event came to for the folders asked about: `states` as they are after it, `folders` those it resolved to a new
 * state, `stalled` those whose files could not be read in time, `overran` those of them whose read ran over during this
 * event, and the config files it accepted and rejected.
 *
 * @internal
 */
export interface FoldersOutcome {
	readonly sequence: number;
	readonly states: ReadonlyMap<string, FolderState>;
	readonly stalled: ReadonlySet<string>;
	readonly overran: ReadonlySet<string>;
	readonly folders: ReadonlyMap<string, FolderState>;
	readonly accepted: ReadonlyArray<string>;
	readonly rejected: ReadonlyArray<string>;
}

/**
 * The engine of one editor window: every workspace folder, every bundle root they reach and every open buffer, over one
 * {@link Engine}. It adds no span of its own: `Engine.dispatch` covers a validation, and a buffer edit opens none.
 *
 * @remarks
 * `resolve`, `remove` and `configChanged` are the window's folder operations. They take one turn at a time, each for its
 * whole body (the event and the reads that answer it), so another operation of the window never commits between the two,
 * and none is interrupted part-way. An interrupt stops one while it waits for its turn or for its folders' files, before
 * anything is applied: the operation then did nothing. The wait for files is also bounded ({@link CONFIG_READ_LIMIT},
 * for all the folders of one operation together), so a read that never answers holds no other operation for longer.
 * `revalidate`, the session's members, `folder` and `rejections` take no turn.
 *
 * @internal
 */
export interface WindowEngine {
	/**
	 * Adds or re-resolves a workspace folder from disk in one event that validates nothing, and answers what the folder
	 * resolved to with the config files that event accepted and rejected. `state` is the one this event resolved the folder
	 * to, else the one it kept; a `remove` of the window waits its turn, so it cannot drop the folder in between.
	 * `stalled` is whether the folder's files could not be read in time: `state` is then the one it had, or a failure for a
	 * folder that had none. `overran` is whether a read of them ran over during this event, not before it. An interrupt that arrives while the files are read ends it with nothing applied, and one that
	 * arrives later waits for it to finish. `order` is the folder's
	 * place among the workspace folders, which decides whose entry a root several of them hold is validated with.
	 * `sequence` numbers this answer among those of `resolve` and `configChanged`: a higher one is of a later event.
	 */
	readonly resolve: (
		folder: string,
		order?: number,
	) => Effect.Effect<{
		readonly sequence: number;
		readonly stalled: boolean;
		readonly overran: boolean;
		readonly state: FolderState;
		readonly accepted: ReadonlyArray<string>;
		readonly rejected: ReadonlyArray<string>;
	}>;
	/**
	 * {@link WindowEngine.resolve} for several folders in one event, each with its place, so they wait for their files
	 * together: at most one limit, however many they are. Answers as {@link WindowEngine.configChanged} does for them.
	 */
	readonly resolveAll: (folders: ReadonlyMap<string, number | undefined>) => Effect.Effect<FoldersOutcome>;
	/**
	 * Drops a workspace folder and, with it, the bundle roots no other folder reaches. Takes its turn after a running
	 * folder operation; an interrupt while it waits for that turn leaves the folder. `unless` is asked in that turn, as one step with the removal: when it
	 * answers `true` the folder stays. A folder that came back while its removal waited is kept this way, and one that comes
	 * back later is put back by the `resolve` that follows, which takes its turn after this.
	 */
	readonly remove: (folder: string, unless?: Effect.Effect<boolean>) => Effect.Effect<void>;
	/** What a workspace folder resolves to now; `None` for a folder the engine does not know. */
	readonly folder: (folder: string) => Effect.Effect<Option.Option<FolderState>>;
	/**
	 * Config files changed or vanished on disk: one event, validating nothing; answers the folders that resolved to a new
	 * state, what each of `asked` that the engine knows resolves to after the event, and the config files it accepted and
	 * rejected. `stalled` is those of `asked` whose files could not be read in time; `sequence` and an interrupt are as
	 * {@link WindowEngine.resolve} has them. Takes its turn after a running folder operation.
	 */
	readonly configChanged: (
		changed: ReadonlyArray<string>,
		removed: ReadonlyArray<string>,
		asked?: ReadonlyArray<string>,
	) => Effect.Effect<FoldersOutcome>;
	/**
	 * Whether something is on disk at each of `paths`, as the engine's `present` answers it: within one limit for all of
	 * them, without those that cannot be asked about or did not answer. Takes no turn.
	 */
	readonly present: (paths: ReadonlyArray<string>) => Effect.Effect<ReadonlyMap<string, boolean>>;
	/** Validates one bundle root on `tier`; `now` is read once by the caller. */
	readonly revalidate: (root: string, tier: RevalidateTier, now: DateTime.Utc) => Effect.Effect<RootOutcome>;
	/** What the named references of the bundle at `root` resolve against, as the engine answers it. Takes no turn. */
	readonly referenceContext: (root: string) => Effect.Effect<Option.Option<ReferenceContext>>;
	/** The view of one root; `config` is the entry's config the caller holds. */
	readonly session: (root: string, config: OkfitConfig, profileProse?: ProfileProse) => RootSession;
	/**
	 * The rejection of every config file on record, as the engine renders it: one diagnostic per file, `file` the absolute
	 * path of the config file, only for a file that still has a last good value in force (a file that was never good is
	 * reported by its folder's or its bundle's own failure).
	 *
	 * @remarks
	 * Unsanitised on purpose: the message and the quoted text of a rejection of a mounted bundle's config are another
	 * repository's content, and the front end decides what to show of them.
	 */
	readonly rejections: () => Effect.Effect<ReadonlyArray<RenderedDiagnostic>>;
	/**
	 * The files the engine's loaded profiles were read from, by real path: each manifest and code module (config sources of
	 * role `profile`). The engine confined every one to the repository of the config that names the profile before it read
	 * it, so a front end that watches exactly these watches nothing a profile merely asked for.
	 */
	readonly profileFiles: () => Effect.Effect<ReadonlyArray<string>>;
}

/**
 * How long one folder operation waits, in all, for its folders' config files (and what else their resolution reads) before
 * the window goes on without those that did not answer. A local project resolves in milliseconds, and a disk that has to
 * spin up or a large profile module in a few seconds. A cold network mount can take longer: its folders are resolved again
 * once the read has ended, a few times in a row at most. An operation that comes after waits its turn behind the stalled one for this long at most, and
 * then waits for nothing that is still under way, but a folder that stalls on a file nothing has read yet costs its own
 * operation the limit again, until as many reads are late as the engine allows.
 */
export const CONFIG_READ_LIMIT = "10 seconds";

/**
 * The clock of an event that validates nothing: a folder or buffer change reads no time, and the engine never reads a
 * clock of its own, so a fixed value stands in.
 */
const UNUSED_NOW = DateTime.makeUnsafe(0);

/**
 * The checks the language server leaves to a save-time `okfit validate`: the untracked-resource lint, the finding that the
 * local config file is tracked and the finding that a public file names a private bundle's concept all ask git, which a
 * keystroke never does, and no session holds the files the last one reads. Check ids, as `EngineOptions.disabledChecks`
 * reads them.
 */
const LOCAL_CHECKS: ReadonlySet<string> = new Set(["untracked", "config-local-tracked", "private-concept-named"]);

/**
 * Builds the window's engine: it resolves each folder's bundle set, validates every bundle those sets reach with the
 * migration report toward OKF 0.3, and captures the services once. The scope's finalizer disposes the engine.
 *
 * @internal
 */
export const makeWindowEngine = (
	options: {
		/** The engine's `onLateReadEnd`: a read that outlasted {@link CONFIG_READ_LIMIT} has ended. */
		readonly onLateReadEnd?: () => void;
	} = {},
): Effect.Effect<WindowEngine, never, EngineFolderServices | Scope.Scope> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const engine: Engine = yield* makeEngine({
			disabledChecks: LOCAL_CHECKS,
			migrationTarget: OKF_SPEC_VERSION,
			configReadLimit: CONFIG_READ_LIMIT,
			...options,
		});

		/** One event that validates nothing, on the `edit` tier, so no step runs and no diagnostics move. */
		const commit = (changes: ReadonlyArray<EngineChange>) =>
			engine.dispatch({ changes, now: UNUSED_NOW, tier: "edit", validate: "none" });
		const buffer = (file: string, text: string, version: number | undefined) => ({
			path: file,
			text,
			// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
			...(version === undefined ? {} : { version }),
		});

		/**
		 * Held by `resolve`, `remove` and `configChanged` for the whole of their body, so no other folder operation of this
		 * window commits between a folder event and the reads that answer it. It is taken before the engine's own queue and
		 * nothing that holds the queue takes it, so the two cannot wait on each other. `revalidate`, the session's members
		 * and `rejections` never take it.
		 */
		const folderTurn = yield* Semaphore.make(1);
		/**
		 * One folder operation: one turn at a time, and never interrupted once it has its turn, but where the engine waits for
		 * files. The wait for the turn can be interrupted even in a fiber that cannot be: nothing has been done by then. The
		 * permit is held by a scope, so one that was taken as the interrupt came is given back.
		 */
		const exclusive = <A>(body: Effect.Effect<A>): Effect.Effect<A> =>
			Effect.uninterruptible(Effect.scoped(Effect.andThen(Effect.interruptible(folderTurn.takeScoped(1)), body)));

		/** The roots that asked for a refresh, until the `full` revalidate that carries it. */
		const refreshing = new Set<string>();
		/** What was last logged of each root's secrets, so a state is said once and not on every event. */
		const noted = new Map<string, string>();
		/** A bundle that is not checked for secrets has no finding to show it, so the server's log does. */
		const noteSecrets = (root: string) =>
			Effect.gen(function* () {
				const note = Option.getOrUndefined(Option.map(yield* engine.secretsStatus(root), secretsNote));
				if (note === noted.get(root)) return;
				if (note === undefined) {
					noted.delete(root);
					return;
				}
				noted.set(root, note);
				yield* Effect.logWarning(plainLine(`${root}: ${note}`));
			});
		/** Forgets the request of a root the engine no longer knows (its last folder left, or the set dropped it). */
		const forgetLeft = Effect.gen(function* () {
			const known = new Set((yield* engine.bundles()).map(({ root }) => root));
			for (const root of refreshing) if (!known.has(root)) refreshing.delete(root);
			for (const root of noted.keys()) if (!known.has(root)) noted.delete(root);
		});

		const resolve: WindowEngine["resolve"] = (folder, order) =>
			exclusive(
				Effect.gen(function* () {
					const key = path.resolve(folder);
					const outcome = yield* commit([{ _tag: "FolderAdded", folder: projectFolder(folder, { order }) }]);
					// The state this event resolved the folder to, else the one it kept.
					const state = outcome.folders.get(key) ?? Option.getOrUndefined(yield* engine.folder(folder));
					// Under the folder turn no remove can commit between the event and this read: the engine holding no state is a bug.
					if (state === undefined) {
						return yield* Effect.die(new Error("the engine holds no state for a folder this window just resolved"));
					}
					yield* forgetLeft;
					const { sequence, accepted, rejected } = outcome;
					const stalled = outcome.stalled.includes(key);
					return { sequence, stalled, overran: outcome.overran.includes(key), state, accepted, rejected };
				}),
			);

		/** One event over several folders, and what each of `asked` is after it. */
		const folderEvent = (
			changes: ReadonlyArray<EngineChange>,
			asked: Iterable<string>,
		): Effect.Effect<FoldersOutcome> =>
			exclusive(
				Effect.gen(function* () {
					const outcome = yield* commit(changes);
					yield* forgetLeft;
					// Read under the turn, so each state is of this event and no later one.
					const states = new Map<string, FolderState>();
					const stalled = new Set<string>();
					const overran = new Set<string>();
					for (const folder of asked) {
						const held = yield* engine.folder(folder);
						if (Option.isSome(held)) states.set(folder, held.value);
						if (outcome.stalled.includes(path.resolve(folder))) stalled.add(folder);
						if (outcome.overran.includes(path.resolve(folder))) overran.add(folder);
					}
					const { sequence, folders, accepted, rejected } = outcome;
					return { sequence, states, stalled, overran, folders, accepted, rejected };
				}),
			);

		const revalidate: WindowEngine["revalidate"] = (root, tier, now) =>
			Effect.gen(function* () {
				const key = path.resolve(root);
				// Short-circuit: only a `full` revalidate takes the request, an `edit` one leaves it.
				const refresh = tier === "full" && refreshing.delete(key);
				const outcome = yield* engine.dispatch({
					changes: [],
					now,
					tier,
					validate: [key],
					// exactOptionalPropertyTypes: omit the key rather than set it to undefined.
					...(refresh ? { refresh } : {}),
				});
				if (tier === "full") yield* noteSecrets(key);
				const one = outcome.bundles.get(key);
				// The engine validates only the roots that have inputs: a root no folder reaches is not in the outcome.
				if (one === undefined) return { _tag: "Unknown" } as const;
				switch (one._tag) {
					case "Validated":
						return { _tag: "Validated", changed: one.changed, current: one.current, bundle: one.bundle } as const;
					case "Refused":
						return { _tag: "Refused", finding: one.finding } as const;
					case "Failed":
						return { _tag: "Failed", error: one.error } as const;
				}
			});

		const rejections: WindowEngine["rejections"] = () =>
			Effect.gen(function* () {
				const found: Array<RenderedDiagnostic> = [];
				for (const source of yield* engine.sources()) {
					if (source.kind !== "config" || Option.isNone(source.rejection)) continue;
					for (const diagnostic of yield* engine.diagnosticsFor(source.path)) {
						// The file's own findings are bundle-relative; its rejection is the one whose file is the absolute path.
						if (diagnostic.file === source.path) found.push(diagnostic);
					}
				}
				return found;
			});

		const profileFiles: WindowEngine["profileFiles"] = () =>
			Effect.map(engine.sources(), (sources) =>
				sources.flatMap((source) => (source.kind === "config" && source.digest !== undefined ? [source.path] : [])),
			);

		return {
			resolve,
			profileFiles,
			remove: (folder, unless = Effect.succeed(false)) =>
				exclusive(
					Effect.gen(function* () {
						if (yield* unless) return;
						yield* commit([{ _tag: "FolderRemoved", folder }]);
						yield* forgetLeft;
					}),
				),
			folder: (folder) => engine.folder(folder),
			referenceContext: (root) => engine.referenceContext(root),
			resolveAll: (folders) =>
				folderEvent(
					[...folders].map(
						([folder, order]) => ({ _tag: "FolderAdded", folder: projectFolder(folder, { order }) }) as const,
					),
					folders.keys(),
				),
			configChanged: (changed, removed, asked = []) =>
				folderEvent(
					[
						...changed.map((file) => ({ _tag: "ConfigChanged", path: file }) as const),
						...removed.map((file) => ({ _tag: "ConfigRemoved", path: file }) as const),
					],
					asked,
				),
			present: engine.present,
			revalidate,
			session: (root, config, profileProse = new Set<string>()): RootSession => {
				const key = path.resolve(root);
				return {
					root: key,
					open: (file, text, version) =>
						Effect.asVoid(commit([{ _tag: "DocumentOpened", ...buffer(file, text, version) }])),
					change: (file, text, version) =>
						Effect.asVoid(commit([{ _tag: "DocumentChanged", ...buffer(file, text, version) }])),
					close: (file) => Effect.asVoid(commit([{ _tag: "DocumentClosed", path: file }])),
					bundle: () => engine.bundle(key),
					graph: () => engine.graph(key),
					signals: () => engine.signals(key),
					cited: (id) => engine.cited(key, id),
					secrets: () => engine.secretsStatus(key),
					config: () => config,
					profileProse: () => profileProse,
					requestRefresh: () => Effect.sync(() => void refreshing.add(key)),
					revalidate: ({ now, tier }) => revalidate(key, tier, now),
					fixesIn: (file, text) => engine.fixesIn(key, file, text),
					planMigration: (options) => engine.planMigration(key, options),
				};
			},
			rejections,
		};
	});
