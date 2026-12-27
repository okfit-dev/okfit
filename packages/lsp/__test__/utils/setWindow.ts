import type { FolderState } from "@okfit/engine";
import { BundleSetConfigError } from "@okfit/engine";
import { Effect, Option } from "effect";
import type { SetResolution } from "../../src/session/registry.js";
import type { FoldersOutcome, WindowEngine } from "../../src/session/window.js";
import { makeWindowEngine } from "../../src/session/window.js";

/** The engine's state for a resolution: the registry reads the set or the failure's text back from it. */
const stateOf = (resolution: SetResolution): FolderState =>
	resolution._tag === "Resolved"
		? // The registry reads the set alone, and no double has a project config to resolve.
			({ _tag: "Resolved", set: resolution.set } as FolderState)
		: {
				_tag: "Failed",
				error: BundleSetConfigError.make({ reason: resolution.message, declarations: [] }),
				site: {
					phase: "bundle-set",
					path: Option.none(),
					projectConfig: resolution.configPath,
					range: resolution.range,
				},
			};

/**
 * The registry's `makeWindow` for a test that needs no config on disk: the real window, but every folder resolves to what
 * `answer` says when it is asked, in a folder's own resolution and in a config event alike. A config event resolves every
 * folder, and accepts and rejects no file.
 */
export const windowAnswering =
	(answer: (folder: string) => SetResolution): typeof makeWindowEngine =>
	(options) =>
		Effect.map(makeWindowEngine(options), (window): WindowEngine => {
			let sequence = 0;
			const event = (folders: Iterable<string>) =>
				Effect.sync((): FoldersOutcome => {
					const states = new Map([...folders].map((folder) => [folder, stateOf(answer(folder))] as const));
					return {
						sequence: ++sequence,
						states,
						folders: states,
						stalled: new Set(),
						overran: new Set(),
						accepted: [],
						rejected: [],
					};
				});
			return {
				...window,
				resolve: (folder) =>
					Effect.map(event([folder]), ({ sequence, states }) => ({
						sequence,
						stalled: false,
						overran: false,
						state: states.get(folder) as FolderState,
						accepted: [],
						rejected: [],
					})),
				resolveAll: (folders) => event(folders.keys()),
				configChanged: (_changed, _removed, asked = []) => event(asked),
			};
		});

/** The real window, but each folder that `failing` holds when it is asked has a config that does not load. */
export const windowFailing =
	(failing: ReadonlySet<string>): typeof makeWindowEngine =>
	(options) =>
		Effect.map(makeWindowEngine(options), (window): WindowEngine => {
			const failed = stateOf({
				_tag: "Failed",
				message: "fails",
				configPath: Option.none(),
				range: Option.none(),
			});
			const stateIn = (folder: string, state: FolderState) => (failing.has(folder) ? failed : state);
			const outcome = (found: FoldersOutcome): FoldersOutcome => ({
				...found,
				states: new Map([...found.states].map(([folder, state]) => [folder, stateIn(folder, state)] as const)),
				folders: new Map([...found.folders].map(([folder, state]) => [folder, stateIn(folder, state)] as const)),
			});
			return {
				...window,
				resolve: (folder, ...rest) =>
					Effect.map(window.resolve(folder, ...rest), (found) => ({ ...found, state: stateIn(folder, found.state) })),
				resolveAll: (...args) => Effect.map(window.resolveAll(...args), outcome),
				configChanged: (...args) => Effect.map(window.configChanged(...args), outcome),
			};
		});
