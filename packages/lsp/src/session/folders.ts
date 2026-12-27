/**
 * The registry's folder bookkeeping: what each workspace folder resolves to through the window, in the order of the events
 * that asked, and what is told of it (the set reports, the log, the stalled folders). It knows nothing of the roots.
 *
 * @packageDocumentation
 */

import type { FileSystem } from "effect";
import { Effect, Fiber, Option, Path, Queue, Ref, Semaphore } from "effect";
import { logLine } from "../internal/logLine.js";
import { isUnder } from "../internal/paths.js";
import type { Place } from "./places.js";
import { placeOf } from "./places.js";
import type { Settled, State } from "./registryState.js";
import { foldersOver, rootsIn } from "./registryState.js";
import type { SessionRegistryOptions, SessionRegistryShape, SetResolution } from "./registryTypes.js";
import { mountTurnsOf, outlineOf, placesOf, recordsOf, resolutionOf, showsRejectionOf } from "./setResolution.js";
import type { FoldersOutcome, WindowEngine } from "./window.js";
import { CONFIG_READ_LIMIT, makeWindowEngine } from "./window.js";

/** How many times in a row a folder whose files are read too slowly is resolved again with no user or file event. */
const MOST_RETRIES = 3;

/** How many events there had been, and how many late reads had ended, when a folder was asked for. */
export interface Asked {
	readonly events: number;
	readonly ended: number;
}

/** One answer of the window for a folder. */
interface Answer extends Omit<Settled, "loaded">, Asked {
	/** Whether a read of the folder's files ran over for this answer, and not for one before it. */
	readonly overran: boolean;
	/** The folder's place when the answer was asked for: `undefined` when the registry did not hold the folder. */
	readonly place: number | undefined;
}

/** An answer the registry took, or found overtaken by a later event's. */
export interface Recorded {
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
 * Builds the window and the bookkeeping of its folders over the registry's `state`.
 *
 * @remarks
 * Each answer is recorded in one step of `state`, outside any resolution, and what follows for the roots is the caller's:
 * `resolveFolder` and `resolveFolders` answer what was recorded, already reported.
 *
 * @internal
 */
export const makeFolders = (options: SessionRegistryOptions, state: Ref.Ref<State>) =>
	Effect.gen(function* () {
		const pathService = yield* Path.Path;
		const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
		const registryScope = yield* Effect.scope;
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
		const window: WindowEngine = yield* (options.makeWindow ?? makeWindowEngine)({
			onLateReadEnd: () => {
				ended++;
				Queue.offerUnsafe(lateReads, undefined);
			},
		});
		yield* Effect.forkScoped(
			Effect.forever(Effect.andThen(Queue.take(lateReads), options.onLateReadEnd ?? Effect.void)),
		);
		/** The last failure logged per folder; cleared when the folder resolves or is removed. */
		const lastLogged = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
		/** What each folder last resolved to: the sets that references and the set report are read from. */
		const resolutions: Effect.Effect<ReadonlyMap<string, SetResolution>> = Effect.map(
			Ref.get(state),
			({ settled }) => new Map([...settled].map(([folder, { resolution }]) => [folder, resolution] as const)),
		);

		/** Whether `folder` was resolved since the last event. */
		const isCurrent = ({ settled }: State, folder: string): boolean => settled.get(folder)?.events === events;

		/** What an answer that is asked for now is as of. */
		const asOf = (): Asked => ({ events, ended });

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

		/** Resolves `folder` through the window; records nothing. */
		const resolveOnly = (folder: string): Effect.Effect<Answer> =>
			Effect.flatMap(Ref.get(state), ({ folders }) => {
				const place = folders.get(folder);
				const asked = asOf();
				return Effect.map(window.resolve(folder, place), ({ sequence, stalled, overran, state: resolved }) => ({
					...asked,
					sequence,
					place,
					stalled,
					overran,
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

		/**
		 * Asks the disk where the bundle roots are that count once `answers` are recorded, those of the folders that keep what
		 * they had included: a directory can have been replaced since. Not for a folder whose files cannot be read in time,
		 * nor longer than one read may take: a root that is not answered for, or that the disk fails on, stays
		 * where it was. The answers wait for it, so a request that is cancelled meanwhile does not lose them.
		 */
		const locate = (
			answers: Iterable<Pick<Answer, "stalled" | "resolution">>,
		): Effect.Effect<ReadonlyMap<string, Place>> =>
			Effect.gen(function* () {
				const asked = rootsIn((yield* Ref.get(state)).settled, ({ stalled }) => stalled);
				for (const { stalled, resolution } of answers)
					if (!stalled && resolution._tag === "Resolved")
						for (const { root } of resolution.set.bundles) asked.add(root);
				const found = yield* Effect.forEach(
					asked,
					(root) =>
						Effect.map(
							Effect.interruptible(placeOf(root)).pipe(Effect.timeout(CONFIG_READ_LIMIT), Effect.option),
							Option.map((place) => [root, place] as const),
						),
					{ concurrency: "unbounded" },
				);
				return new Map(found.flatMap(Option.toArray));
			}).pipe(Effect.provideContext(services), Effect.uninterruptible);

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
		const record = (folder: string, answer: Answer, located: ReadonlyMap<string, Place>): Effect.Effect<Recording> =>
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
						// A folder that fails keeps the set it had, for what that declares alone.
						const loaded = resolution._tag === "Resolved" ? resolution.set : before?.loaded;
						const settled = new Map(current.settled).set(folder, { sequence, events, stalled, resolution, loaded });
						return [
							{ _tag: "Taken", before },
							{
								...current,
								settled,
								places: new Map(
									[...rootsIn(settled)].flatMap((root) => {
										const place = located.get(root) ?? current.places.get(root);
										return place === undefined ? [] : [[root, place] as const];
									}),
								),
							},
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
					const recorded = yield* record(folder, answer, yield* locate([answer]));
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
			asked: Asked,
			outcome: FoldersOutcome,
			passedOver: (folder: string) => boolean = () => false,
			resolvedBy: (folder: string) => boolean = () => true,
		): Effect.Effect<ReadonlyMap<string, Recorded>> =>
			Effect.gen(function* () {
				const taken = new Map<string, Recording>();
				const answers = new Map<string, Answer>();
				const { settled: held } = yield* Ref.get(state);
				for (const [folder, place] of places) {
					const now = outcome.states.get(folder);
					if (now === undefined) continue;
					const answer: Answer = {
						...asked,
						...(resolvedBy(folder) ? {} : { events: held.get(folder)?.events ?? -1 }),
						sequence: outcome.sequence,
						place,
						stalled: outcome.stalled.has(folder) || passedOver(folder),
						overran: outcome.overran.has(folder),
						resolution: resolutionOf(now),
					};
					answers.set(folder, answer);
				}
				const located = yield* locate(answers.values());
				for (const [folder, answer] of answers) taken.set(folder, yield* record(folder, answer, located));
				const recorded = recordedOf(taken);
				yield* report(recorded);
				return recorded;
			});

		/** {@link resolveFolder} for several folders, in one event of the window, so they share one wait for their files. */
		const resolveFolders = (folders: ReadonlyArray<string>): Effect.Effect<ReadonlyMap<string, ResolvedFolder>> =>
			Effect.gen(function* () {
				const resolved = new Map<string, ResolvedFolder>();
				const current = yield* Ref.get(state);
				const places = new Map(folders.map((folder) => [folder, current.folders.get(folder)] as const));
				const together = places.size > 1;
				const asked = asOf();
				const taken = together ? yield* recordAll(places, asked, yield* window.resolveAll(places)) : undefined;
				for (const folder of places.keys()) {
					const recorded = taken?.get(folder);
					// One on its own, or one that was removed and added again meanwhile, is resolved by itself.
					resolved.set(folder, recorded === undefined ? yield* resolveFolder(folder) : { held: true, ...recorded });
				}
				return resolved;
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

		const mountPaths: SessionRegistryShape["mountPaths"] = Effect.map(resolutions, (map) => [
			...new Set(
				[...map.values()]
					.flatMap((resolution) => [
						...recordsOf(resolution).map((directory) => ({ directory, turn: 0 })),
						...(resolution._tag === "Failed" ? [] : mountTurnsOf(pathService, resolution.set)),
					])
					.sort((a, b) => a.turn - b.turn)
					.map(({ directory }) => directory),
			),
		]);

		const moved: SessionRegistryShape["moved"] = (paths) =>
			Effect.gen(function* () {
				const current = yield* Ref.get(state);
				/** What each folder holds where something changed. */
				const held = new Map<string, ReadonlyArray<{ readonly path: string; readonly present: boolean }>>();
				/** The folders whose set was read from a record that changed: a settle writes it outside the editor. */
				const settled: Array<string> = [];
				for (const [folder, { stalled, resolution }] of current.settled) {
					// What it holds may be on the disk that did not answer: the next event that resolves it says what is there.
					if (stalled) continue;
					if (recordsOf(resolution).some((record) => paths.includes(record))) {
						settled.push(folder);
						continue;
					}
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
				if (asked.size === 0) return settled;
				// A path that cannot be asked about, or not in time, is taken as unchanged: the next full revalidate resolves the
				// folder anyway.
				const there = yield* window.present([...asked]);
				return [
					...settled,
					...[...held].flatMap(([folder, places]) =>
						places.some(({ path, present }) => (there.get(path) ?? present) !== present) ? [folder] : [],
					),
				];
			});

		/** Whether a folder that is stalled may be read again with no user or file event: see {@link MOST_RETRIES}. */
		const mayRetry = (folder: string): boolean => (overruns.get(folder) ?? 0) <= MOST_RETRIES;

		/** What is left to do for the folders `dropped` from the state: the log, the window and the set reports forget them. */
		const leave = (dropped: ReadonlyArray<string>, forgetInWindow: boolean): Effect.Effect<void> =>
			Effect.gen(function* () {
				yield* Effect.forEach(dropped, forgetLogged, { discard: true });
				for (const folder of dropped) overruns.delete(folder);
				if (forgetInWindow) yield* Effect.forEach(dropped, leaveWindow, { discard: true });
				if (options.onFolderDropped !== undefined) {
					yield* publishTurn.withPermit(Effect.forEach(dropped, options.onFolderDropped, { discard: true }));
				}
				// A folder that failed on a config file kept the others that hold it from showing its rejection.
				if (forgetInWindow) yield* publishSets([]);
			});

		return {
			window,
			resolutions,
			failed: Effect.map(resolutions, (held) =>
				[...held].flatMap(([folder, { _tag }]) => (_tag === "Failed" ? [folder] : [])),
			),
			newEvent,
			outdated,
			isCurrent,
			asOf,
			allowRetries,
			mayRetry,
			logOnce,
			resolveFolder,
			resolveFolders,
			recordAll,
			leave,
			mountPaths,
			moved,
		};
	});

/** What {@link makeFolders} answers. @internal */
export type Folders = Effect.Success<ReturnType<typeof makeFolders>>;
