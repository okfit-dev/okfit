import type { BundleSet } from "@okfit/engine";
import { Effect, Option } from "effect";
import { makeSessionRegistry } from "../../src/session/registry.js";
import type { SessionRegistryOptions, SetResolution } from "../../src/session/registryTypes.js";
import { windowAnswering } from "./setWindow.js";

export const resolved = (set: BundleSet): SetResolution => ({ _tag: "Resolved", set });

/**
 * A registry over a window of set doubles (`windowAnswering`): folders answer whatever `answers` holds now, one that it
 * does not hold has failed, and every call is counted. `options` adds to what the registry is made with.
 */
export const makeRegistry = (answers: Map<string, SetResolution>, options: Partial<SessionRegistryOptions> = {}) =>
	Effect.gen(function* () {
		const resolves: Array<string> = [];
		const disposed: Array<string> = [];
		const entryChanged: Array<string> = [];
		const registry = yield* makeSessionRegistry({
			delay: "10 millis",
			maxWait: "10 seconds",
			onRevalidate: () => Effect.void,
			onDispose: (handle) => Effect.sync(() => void disposed.push(handle.name)),
			onEntryChanged: (handle) => Effect.sync(() => void entryChanged.push(handle.name)),
			makeWindow: windowAnswering((folder) => {
				resolves.push(folder);
				return (
					answers.get(folder) ?? {
						_tag: "Failed",
						message: "no double",
						configPath: Option.none(),
						range: Option.none(),
					}
				);
			}),
			...options,
		});
		return { registry, resolves, disposed, entryChanged };
	});
