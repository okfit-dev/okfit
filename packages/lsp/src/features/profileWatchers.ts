/**
 * Dynamic registration of `workspace/didChangeWatchedFiles` for the files the loaded profiles were read from.
 *
 * @packageDocumentation
 */

import { LspUri } from "@effected/lsp";
import { Effect, Ref, Semaphore } from "effect";
import { URI_OPTIONS } from "../convert/platform.js";
import type { LspTransportShape } from "../protocol/LspTransport.js";
import type { SessionRegistryShape } from "../session/registry.js";

const METHOD = "workspace/didChangeWatchedFiles";
/** The one registration this server holds; it is replaced whole when the set of files changes. */
const REGISTRATION_ID = "okfit-profile-files";
/** The most profile files one registration watches: a profile is two files, and a window holds a handful of profiles. The extra files (the grants file, the user and system config files) come on top of it. */
export const MAX_WATCHED_PROFILE_FILES = 256;
/**
 * The most mount directories one registration watches, besides the files. Another repository can decide how many bundles a
 * checkout holds, so the number is bounded; a directory past it is noticed gone by the next full revalidate.
 */
export const MAX_WATCHED_MOUNTS = 256;
/** How long a client has to answer a registration: the notification queue waits on it, so a client that never answers must not hold it. */
const ANSWER_WITHIN = "10 seconds";
/** What a glob pattern reads as more than a name: a file named so is not watched, since the pattern would match others. */
const GLOB_CHARACTERS = /[*?[\]{}!\\]/u;

/**
 * One watcher for the file at `file`: a relative pattern whose base is the directory (a URI, so no glob character in it
 * means anything) and whose pattern is the file's own name. `undefined` for a name that holds a glob character or is no
 * name.
 */
const watcherFor = (file: string) => {
	const slash = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"));
	const base = slash <= 0 ? file.slice(0, slash + 1) : file.slice(0, slash);
	const name = file.slice(slash + 1);
	if (name === "" || GLOB_CHARACTERS.test(name) || base === "") return undefined;
	return { globPattern: { baseUri: LspUri.fromPath(base, URI_OPTIONS), pattern: name }, kind: 7 };
};

/**
 * What {@link makeProfileWatchers} answers.
 *
 * @internal
 */
export interface ProfileWatchers {
	/**
	 * Registers the watchers for the files the loaded profiles were read from, in place of the ones registered before, when
	 * the files are not the ones already registered. Does nothing for a client that did not declare dynamic registration of
	 * file watching with relative patterns. A client that refuses the registration is logged once and asked no more.
	 */
	readonly sync: Effect.Effect<void>;
}

/**
 * Keeps one dynamic registration of `workspace/didChangeWatchedFiles` in step with the files the registry's loaded
 * profiles were read from.
 *
 * @remarks
 * The files come from the engine, which confined each to the repository of the config that names the profile before it
 * read it: nothing here derives a pattern from a manifest's text, and a pattern is only the directory and name of a
 * path the engine already holds. The client's change events come back through the same `workspace/didChangeWatchedFiles`
 * notification the config files use, and the registry sends the ones on the engine's record to the engine.
 *
 * @internal
 */
export const makeProfileWatchers = (
	transport: LspTransportShape,
	registry: SessionRegistryShape,
	supported: () => boolean,
	/** Files watched besides the profiles': the user's profile-code grants file and the user and system config files, whose change re-judges every profile. */
	extraFiles: Effect.Effect<ReadonlyArray<string>> = Effect.succeed([]),
	/** Directories watched besides the files, most wanted first (`registry.mountPaths`): the first {@link MAX_WATCHED_MOUNTS} of them. */
	mounts: Effect.Effect<ReadonlyArray<string>> = Effect.succeed([]),
): Effect.Effect<ProfileWatchers> =>
	Effect.gen(function* () {
		/** The files registered now, sorted and joined: what a later `sync` compares with. `undefined`: nothing registered. */
		const registered = yield* Ref.make<string | undefined>(undefined);
		const refused = yield* Ref.make(false);
		/** One registration at a time: a resolution that moves the files while a request is in flight waits its turn and then compares. */
		const turn = yield* Semaphore.make(1);

		const sync = turn
			.withPermit(
				Effect.gen(function* () {
					if (!supported() || (yield* Ref.get(refused))) return;
					// The cap bounds the profile files only: the extra files (the grants file) are never cut, or a grant that changes
					// while the server runs would go unheard in a window with many profiles.
					const extra = [...new Set(yield* extraFiles)].sort();
					const profiles = [...new Set(yield* registry.profileFiles)]
						.filter((file) => !extra.includes(file))
						.sort()
						.slice(0, MAX_WATCHED_PROFILE_FILES);
					const directories = (yield* mounts).slice(0, MAX_WATCHED_MOUNTS).sort();
					const files = [...profiles, ...extra, ...directories];
					const watchers = files.flatMap((file) => {
						const watcher = watcherFor(file);
						return watcher === undefined ? [] : [watcher];
					});
					const key = watchers.length === 0 ? undefined : files.join("\0");
					if (key === (yield* Ref.get(registered))) return;
					const before = yield* Ref.get(registered);
					if (before !== undefined) {
						yield* transport
							.sendRequest("client/unregisterCapability", {
								unregisterations: [{ id: REGISTRATION_ID, method: METHOD }],
							})
							.pipe(Effect.timeout(ANSWER_WITHIN));
						yield* Ref.set(registered, undefined);
					}
					if (key === undefined) return;
					yield* transport
						.sendRequest("client/registerCapability", {
							registrations: [{ id: REGISTRATION_ID, method: METHOD, registerOptions: { watchers } }],
						})
						.pipe(Effect.timeout(ANSWER_WITHIN));
					yield* Ref.set(registered, key);
				}),
			)
			.pipe(
				Effect.catch(() =>
					Effect.andThen(
						Ref.set(refused, true),
						Effect.logWarning(
							"okfit-lsp: the client refused to watch profile files; a profile is read again when its config changes",
						),
					),
				),
			);

		return { sync };
	});
