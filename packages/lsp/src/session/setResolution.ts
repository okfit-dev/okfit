/**
 * What a folder's set resolution says, read from the resolution alone: its text, its files, its bundles and its directories.
 *
 * @packageDocumentation
 */

import type { BundleEntry, BundleSet, FolderState } from "@okfit/engine";
import { describeFolderError } from "@okfit/engine";
import type { Path } from "effect";
import { Option } from "effect";
import { isUnder } from "../internal/paths.js";
import type { SetResolution } from "./registryTypes.js";
import { isOwn } from "./serving.js";

/**
 * What a folder's state is as a set resolution: its set, or the failure with the file and range its site gives. A failure to
 * build the set goes on the project's config file: its own path can be a directory or a file of a bundle outside the folder,
 * and its message names that path.
 */
export const resolutionOf = (state: FolderState): SetResolution => {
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
export const outlineOf = (resolution: SetResolution): string =>
	resolution._tag === "Failed"
		? "[]"
		: JSON.stringify(
				resolution.set.bundles
					.map((entry) => JSON.stringify([entry.name, entry.root, isOwn(resolution.set, entry) ? "own" : entry.state]))
					.sort(),
			);

/** Every directory a resolution holds a checkout or a bundle at, with the state it holds it in. */
export const placesOf = (
	resolution: SetResolution,
): ReadonlyArray<{ readonly path: string; readonly state: BundleEntry["state"] }> =>
	resolution._tag === "Failed"
		? []
		: [
				...resolution.set.checkouts.map(({ path, state }) => ({ path, state })),
				...resolution.set.bundles.map(({ root, state }) => ({ path: root, state })),
			];

/** The in-flight records a resolution's `checkout-unsettled` findings were read from, there or not. */
export const recordsOf = (resolution: SetResolution): ReadonlyArray<string> =>
	resolution._tag === "Failed" ? [] : (resolution.set.unsettled?.records ?? []);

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
export const mountTurnsOf = (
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
export const configFilesOf = (resolution: SetResolution | undefined): ReadonlyArray<string> => {
	if (resolution === undefined) return [];
	if (resolution._tag === "Failed") return Option.toArray(resolution.configPath);
	return [
		...resolution.set.sources.map((source) => source.path),
		...resolution.set.bundles.flatMap((entry) => (entry.configPath === undefined ? [] : [entry.configPath])),
	];
};

/** Whether a folder's set report shows the rejection of `file`: it is under the folder, or its set or failure names it. */
export const showsRejectionOf = (folder: string, resolution: SetResolution, file: string): boolean =>
	isUnder(folder, file) || configFilesOf(resolution).includes(file);

/**
 * Whether `entry` has a session to serve: a present bundle, or the project's own bundle before `okfit init` creates its
 * directory (the session's first revalidate fails and says so). A mounted bundle that is not there has nothing to serve.
 */
export const servable = (set: BundleSet, entry: BundleEntry): boolean =>
	entry.state === "present" || (entry.state === "not-mounted" && isOwn(set, entry));
