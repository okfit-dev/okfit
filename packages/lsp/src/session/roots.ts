/**
 * The registry's roots: one handle for each bundle root that some folder serves, installed, moved and disposed as what the
 * folders resolved to says.
 *
 * @packageDocumentation
 */

import type { BundleSet } from "@okfit/engine";
import { Effect, Exit, Option, Ref, Scope } from "effect";
import { holdingRoot } from "../internal/paths.js";
import type { Recorded } from "./folders.js";
import type { Built, RootEntry, State } from "./registryState.js";
import { declaredOf, rootLimitOf, sameSeen, seenBy, seesNow, servingIn } from "./registryState.js";
import type { SessionHandle, SessionRegistryOptions, SetResolution } from "./registryTypes.js";
import type { Scheduler } from "./scheduler.js";
import { makeScheduler } from "./scheduler.js";
import type { Seen, Serving } from "./serving.js";
import { servable } from "./setResolution.js";
import type { RootSession, WindowEngine } from "./window.js";

/**
 * Builds the bookkeeping of the bundle roots over the registry's `state` and its `window`.
 *
 * @remarks
 * Every transition is one `Ref.modify`. What follows it (closing a scope, `onDispose`, announcing a handle) runs after it,
 * on exactly what it detached or installed.
 *
 * @internal
 */
export const makeRoots = (options: SessionRegistryOptions, state: Ref.Ref<State>, window: WindowEngine) => {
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
	): SessionHandle => {
		// An answer that narrows the root holds from the step that records it, before the root is moved to follow it.
		const declared = () => declaredOf(Ref.getUnsafe(state), entry.root);
		const limit = () => shared.current.limit ?? declared().limit;
		return {
			folder,
			bundleRoot: entry.root,
			name: entry.name,
			get own() {
				return shared.current.own && !declared().mounted;
			},
			get access() {
				return limit() === undefined ? "read-write" : "read";
			},
			get limit() {
				return limit();
			},
			entry,
			session,
			scheduler,
		};
	};

	/**
	 * `old` once `folders` serve its root in the state `current`; `undefined` when none does. The handle is
	 * replaced, and `changed` holds the new one, when another folder decides, when what that folder sees differs, or when
	 * the access does: any other change of a folder is no change of the root.
	 */
	const served = (
		old: RootEntry,
		current: State,
		folders: ReadonlyMap<string, Seen>,
	): { readonly entry: RootEntry; readonly changed: ReadonlyArray<SessionHandle> } | undefined => {
		const serving = servingIn(current, old.handle.bundleRoot, folders.values());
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

	/** A handle and its scheduler from what the folders that serve the root come to. */
	const buildSession = (serving: Serving): Effect.Effect<Built> =>
		Effect.gen(function* () {
			const scope = yield* Scope.make();
			const shared = { current: serving };
			const root = serving.decides.entry.root;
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
			return { handle: handleOf(serving.decides, shared, scheduler), scope, shared };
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
					const next = served(old, current, update(old.folders, current));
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
	 * Brings every live root in line with what each of `folders` last resolved to: one its set no longer serves is released
	 * for the folder, and any it serves has what the folder sees of it now, whether or not the folder served it before (the
	 * engine counts a folder from the resolution that reaches the root, and the two must follow the same one). Each root is
	 * moved once, for all of them, by the resolutions in force when it is, so folders that share a root and that one event
	 * resolved install one handle, and two events that run at once leave what the later one does. Installs nothing new.
	 */
	const reconcile = (folders: ReadonlyArray<string>): Effect.Effect<ReadonlyArray<SessionHandle>> =>
		Effect.gen(function* () {
			const changed: Array<SessionHandle> = [];
			for (const root of (yield* Ref.get(state)).roots.keys()) {
				changed.push(
					...(yield* moveRoot(root, (serving, current) => {
						const next = new Map(serving);
						for (const folder of folders) {
							// Removed, or added again and not resolved yet: the folder has nothing to say of the root.
							if (!current.settled.has(folder)) continue;
							const seen = seesNow(current, folder, root);
							if (seen === undefined) next.delete(folder);
							else next.set(folder, seen);
						}
						return next;
					})),
				);
			}
			return changed;
		});

	/**
	 * The live handle for `root` with `folder` attached, installing one when the root has none: for every folder that sees
	 * the root as it last resolved, so what the root is does not depend on which folder asked for it first. `changed` holds
	 * the handle when attaching the folder replaced the one before. The folder serves the root as it last resolved: a set
	 * that no longer serves it, or a folder that is gone, attaches and installs nothing, and the handle is `undefined` when
	 * no other folder serves the root.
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
				const folders = seenBy(current, root);
				const serving = folders.has(folder) ? servingIn(current, root, folders.values()) : undefined;
				if (serving === undefined) return { handle: undefined, changed };
				const built = yield* buildSession(serving);
				const installed = yield* Ref.modify(state, (now): readonly [boolean, State] => {
					// Another caller installed one, or a folder moved on, while this one was built.
					if (now.roots.has(root) || now.settled !== current.settled || now.folders !== current.folders) {
						return [false, now];
					}
					return [true, { ...now, roots: new Map(now.roots).set(root, { ...built, folders, serving }) }];
				});
				if (installed) return { handle: built.handle, changed: [] };
				yield* discard(built);
			}
		});

	/** The live handle whose root holds `path`. */
	const sessionAt = (path: string): Effect.Effect<Option.Option<SessionHandle>> =>
		Effect.map(Ref.get(state), (current) => {
			// Two folders' sets can place different roots over one file. Which session answers must not depend on which was
			// installed first: the narrowest access wins (a read-only bundle's file never gets a writable session), then the
			// deepest root. Its own access: one that a bundle around it narrows does not come before that bundle.
			const isReadOnly = ({ bundleRoot }: SessionHandle) => rootLimitOf(current, bundleRoot) !== undefined;
			const holding = [...current.roots.values()]
				.map((entry) => entry.handle)
				.filter(({ entry }) => holdingRoot(entry, path) !== undefined)
				.sort((a, b) => Number(isReadOnly(b)) - Number(isReadOnly(a)) || b.bundleRoot.length - a.bundleRoot.length);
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

	/**
	 * What follows once the answers of one event are recorded: the roots follow them, and each folder that had failed is
	 * served again. A folder the registry no longer holds changes nothing.
	 */
	const follow = (
		answers: ReadonlyMap<string, Pick<Recorded, "resolution" | "wasFailed">>,
	): Effect.Effect<ReadonlyArray<SessionHandle>> =>
		Effect.gen(function* () {
			const changed = [...(yield* reconcile([...answers.keys()]))];
			for (const [folder, { resolution, wasFailed }] of answers) {
				changed.push(...(yield* recover(folder, resolution, wasFailed, changed)));
			}
			return changed;
		});

	/** Every live handle. */
	const sessions: Effect.Effect<ReadonlyArray<SessionHandle>> = Effect.map(Ref.get(state), (current) =>
		[...current.roots.values()].map((entry) => entry.handle),
	);

	return {
		sessions,
		sessionAt,
		served,
		syncShared,
		disposeEntry,
		announce,
		reconcile,
		ensure,
		warmSet,
		follow,
	};
};

/** What {@link makeRoots} answers. @internal */
export type Roots = ReturnType<typeof makeRoots>;
