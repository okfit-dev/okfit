import { MemoryFileSystem } from "@effected/memfs";
import type { LoadedBundle } from "@okfit/core";
import { Layer, Option } from "effect";
import type { ReferenceRoot } from "../../src/config/set.js";
import type { ReferenceContext } from "../../src/validate/references.js";
import { TestPlatform } from "./platform.js";

/** A reference root named `name`, local at `local` or absent when `local` is undefined; `own` puts it in the consumer's repository. */
export const rootOf = (
	name: string,
	local: string | undefined,
	repo = "o/n",
	path = "",
	missing = false,
	own = false,
): ReferenceRoot => ({
	name,
	repo,
	path,
	local: local === undefined ? Option.none() : Option.some(local),
	missing,
	...(own ? { own: true as const } : {}),
});

/** A context declaring `roots`, with `loaded` bundles by their root. */
export const contextOf = (
	roots: ReadonlyArray<ReferenceRoot>,
	options: {
		readonly loaded?: ReadonlyArray<{ readonly name: string; readonly bundle: LoadedBundle }>;
		readonly localOnly?: ReadonlyArray<string>;
		readonly declaredIn?: "project" | "local";
	} = {},
): ReferenceContext => ({
	references: new Map(roots.map((root) => [root.name, root])),
	loaded: new Map((options.loaded ?? []).map((entry) => [entry.bundle.root, entry])),
	localOnly: new Set(options.localOnly ?? []),
	declaredIn: options.declaredIn ?? "project",
});

/**
 * A `FileSystem` observed by the kit's recorder, mirrored into `calls` as `<method> <path>` (one entry per path
 * argument, in call order) for every member that is called: a test asserts that no call names a path that must never be
 * touched. A member core derives from another records both (`readFileString`, then `readFile`).
 */
export const recordedFileSystem = (calls: Array<string>) =>
	MemoryFileSystem.layerSpied(
		MemoryFileSystem.recorder({
			onCall: (method, paths) => {
				for (const path of paths) calls.push(`${method} ${path}`);
			},
		}).spies,
	);

/** The live test platform with its `FileSystem` observed: see {@link recordedFileSystem}. */
export const recordingPlatform = (calls: Array<string>) => Layer.provideMerge(recordedFileSystem(calls), TestPlatform);
