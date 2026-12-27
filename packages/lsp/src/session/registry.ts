import type { BundleEntry, BundlePathChoice } from "@okfit/engine";
import { bundleForPath, untrustedLine } from "@okfit/engine";
import type { Scope } from "effect";
import { Effect, Option, Path, Ref, Semaphore } from "effect";
import { makeConfigChanged } from "./configEvents.js";
import { makeFolders } from "./folders.js";
import type { RootEntry, State } from "./registryState.js";
import { NO_FOLDERS, declaredOf, fileLimitOf, foldersOver, stalledNow } from "./registryState.js";
import type {
	Refreshed,
	SessionForOptions,
	SessionHandle,
	SessionLookup,
	SessionRegistryOptions,
	SessionRegistryServices,
	SessionRegistryShape,
	SetResolution,
} from "./registryTypes.js";
import { makeRoots } from "./roots.js";

export type {
	SessionHandle,
	SessionLookup,
	SessionRegistryServices,
	SessionRegistryShape,
	SetResolution,
} from "./registryTypes.js";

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
 * The work is in the parts it is put together from: `folders.ts` (what each folder resolves to), `roots.ts` (the handles of
 * the roots they serve) and `configEvents.ts` (a config file that changed), over the one state of `registryState.ts`.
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
		const state = yield* Ref.make<State>(NO_FOLDERS);
		const book = yield* makeFolders(options, state);
		const { window, newEvent, isCurrent, mayRetry, logOnce, resolveFolder, resolveFolders } = book;
		const roots = makeRoots(options, state, window);
		const { served, syncShared, disposeEntry, announce, reconcile, ensure, warmSet, follow } = roots;
		const configChanged = yield* makeConfigChanged(options, state, book, roots);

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
				// A checkout can lie outside every folder, so when none over the path has a bundle there the rest are asked.
				let nearest: { readonly resolution: SetResolution; readonly choice: BundlePathChoice | undefined } | undefined;
				let chosen: Extract<BundlePathChoice, { readonly _tag: "Chosen" }> | undefined;
				const changed: Array<SessionHandle> = [];
				const folders = [...(yield* Ref.get(state)).folders.keys()];
				const over = foldersOver(folders, path);
				for (const asked of [over, folders.filter((folder) => !over.includes(folder))]) {
					if (chosen !== undefined || asked.length === 0) continue;
					for (const [folder, { resolution, held: isHeld }] of yield* resolveFolders(asked)) {
						const choice =
							isHeld && resolution._tag === "Resolved" ? bundleForPath(resolution.set, path, pathService) : undefined;
						nearest ??= { resolution, choice };
						if (!isHeld) continue;
						changed.push(...(yield* reconcile([folder])));
						if (resolution._tag === "Failed" || choice === undefined) continue;
						if (choice._tag === "NotPresent" && chosen === undefined) yield* logNotPresent(folder, choice.entry);
						if (choice._tag !== "Chosen") continue;
						chosen ??= choice;
						if (choice.entry.root === chosen.entry.root)
							changed.push(...(yield* ensure(folder, choice.entry.root)).changed);
					}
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

		const refreshFolders: SessionRegistryShape["refreshFolders"] = (folders) =>
			Effect.gen(function* () {
				const resolved = yield* resolveFolders(folders);
				const changed = yield* follow(resolved);
				return new Map([...resolved].map(([folder, { resolution }]) => [folder, { resolution, changed }] as const));
			});

		const refreshFolder: SessionRegistryShape["refreshFolder"] = (folder) =>
			Effect.gen(function* () {
				const resolved = yield* resolveFolder(folder);
				return { resolution: resolved.resolution, changed: yield* follow(new Map([[folder, resolved]])) };
			});

		const refreshStalled: SessionRegistryShape["refreshStalled"] = Effect.gen(function* () {
			const stalled = [...stalledNow(yield* Ref.get(state))];
			const waiting = stalled.filter(mayRetry);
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
				const followed = yield* follow(resolved);
				// Whoever resolved the others may not have brought the roots in line yet.
				const changed = [...followed, ...(yield* reconcile(folders.filter((folder) => !resolved.has(folder))))];
				const { settled } = yield* Ref.get(state);
				return new Map(
					folders.flatMap((folder) => {
						const resolution = resolved.get(folder)?.resolution ?? settled.get(folder)?.resolution;
						return resolution === undefined ? [] : [[folder, { resolution, changed }] as const];
					}),
				);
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

		const warm: SessionRegistryShape["warm"] = (...folders) =>
			Effect.gen(function* () {
				const warmed: Array<SessionHandle> = [];
				for (const [folder, { resolution, held }] of yield* resolveFolders(folders)) {
					if (!held) continue;
					yield* reconcile([folder]);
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
						const left = { ...current, folders, settled };
						for (const [root, entry] of current.roots) {
							const remaining = new Map(entry.folders);
							for (const folder of dropped) remaining.delete(folder);
							// Also when none of them served the root: one that did not load can have held it read-only.
							const next = served(entry, left, remaining);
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
							{ ...left, roots },
						];
					},
				);
				yield* syncShared;
				yield* Effect.forEach(disposed, disposeEntry, { discard: true });
				yield* book.leave(dropped, forgetInWindow);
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
			sessionAt: roots.sessionAt,
			sessions: roots.sessions,
			folders,
			refreshFolder,
			refreshFolders,
			refreshStalled,
			allowRetries: book.allowRetries,
			newEvent,
			outdated: book.outdated,
			refreshRoot,
			configChanged,
			mountPaths: book.mountPaths,
			moved: book.moved,
			declared: (root) => Effect.map(Ref.get(state), (current) => declaredOf(current, root)),
			fileLimit: (places) => Effect.map(Ref.get(state), (current) => fileLimitOf(current, places)),
			warm,
			referenceContext,
			failed: book.failed,
			profileFiles: window.profileFiles(),
		};
	});
