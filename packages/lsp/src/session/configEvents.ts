/**
 * The registry's config events: what a config file that changed or vanished does to the folders and their roots.
 *
 * @packageDocumentation
 */

import { Effect, Path, Ref } from "effect";
import { isConfigFileName, isUnder } from "../internal/paths.js";
import type { Folders } from "./folders.js";
import type { State } from "./registryState.js";
import { stalledNow } from "./registryState.js";
import type { SessionRegistryOptions, SessionRegistryShape } from "./registryTypes.js";
import type { Roots } from "./roots.js";
import { configFilesOf } from "./setResolution.js";

/**
 * Builds `configChanged`: see {@link SessionRegistryShape.configChanged}.
 *
 * @internal
 */
export const makeConfigChanged = (
	options: SessionRegistryOptions,
	state: Ref.Ref<State>,
	folders: Folders,
	roots: Roots,
): Effect.Effect<SessionRegistryShape["configChanged"], never, Path.Path> =>
	Effect.gen(function* () {
		const pathService = yield* Path.Path;
		const { window } = folders;

		/** Every config file the window has on record: the rejected ones, the files of its loaded profiles, and those the folders' sets and failures name. */
		const configFilesOnRecord: Effect.Effect<ReadonlySet<string>> = Effect.gen(function* () {
			const known = new Set<string>();
			for (const rejection of yield* window.rejections()) known.add(rejection.file);
			for (const file of yield* window.profileFiles()) known.add(file);
			for (const resolution of (yield* folders.resolutions).values()) {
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
				const asked = folders.asOf();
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
				const recorded = yield* folders.recordAll(watched, asked, outcome, passedOver, resolvedBy);
				yield* roots.follow(recorded);
				if (options.onConfigAccepted === undefined || outcome.accepted.length === 0) return;
				const resolved = yield* folders.resolutions;
				for (const entry of (yield* Ref.get(state)).roots.values()) {
					const accepted = outcome.accepted.some((file) =>
						[...entry.folders.keys()].some(
							(folder) => isUnder(folder, file) || configFilesOf(resolved.get(folder)).includes(file),
						),
					);
					if (accepted) yield* options.onConfigAccepted(entry.handle);
				}
			});

		return configChanged;
	});
