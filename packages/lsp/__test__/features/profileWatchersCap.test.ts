import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import {
	MAX_WATCHED_MOUNTS,
	MAX_WATCHED_PROFILE_FILES,
	makeProfileWatchers,
} from "../../src/features/profileWatchers.js";
import type { LspTransportShape } from "../../src/protocol/LspTransport.js";
import type { SessionRegistryShape } from "../../src/session/registry.js";

// The cap on watched files must never push the user's grants file off the list: a grant that changes while the server runs
// re-judges every profile, so a window with many profile files still has to hear about it.

interface Watcher {
	readonly globPattern: { readonly baseUri: string; readonly pattern: string };
}

const GRANTS = "/data/okfit/profile-grants.json";

/** A registry that answers only the profile files, and a transport that records the registrations it is asked for. */
const harness = (files: ReadonlyArray<string>) => {
	const registered: Array<ReadonlyArray<Watcher>> = [];
	const transport = {
		sendRequest: (method: string, params: unknown) =>
			Effect.sync(() => {
				if (method === "client/registerCapability") {
					const { registrations } = params as {
						registrations: ReadonlyArray<{ registerOptions: { watchers: ReadonlyArray<Watcher> } }>;
					};
					registered.push(registrations[0]?.registerOptions.watchers ?? []);
				}
				return null;
			}),
	} as unknown as LspTransportShape;
	const registry = { profileFiles: Effect.succeed(files) } as unknown as SessionRegistryShape;
	return { registered, transport, registry };
};

describe("the watched-file cap", () => {
	it.effect("keeps the grants file on the watch list when the profile files pass the cap", () =>
		Effect.gen(function* () {
			// names sort before the grants file's path, so a cap applied after sorting the lot would drop it
			const files = Array.from({ length: MAX_WATCHED_PROFILE_FILES + 50 }, (_, i) => `/a/p${i}/okfit-profile.toml`);
			const { registered, transport, registry } = harness(files);
			const watchers = yield* makeProfileWatchers(transport, registry, () => true, Effect.succeed([GRANTS]));
			yield* watchers.sync;
			const [only] = registered;
			assert.isDefined(only);
			assert.isTrue((only ?? []).some((watcher) => watcher.globPattern.pattern === "profile-grants.json"));
			assert.lengthOf(only ?? [], MAX_WATCHED_PROFILE_FILES + 1);
		}),
	);

	it.effect("keeps the grants file when its path sorts after every profile file too", () =>
		Effect.gen(function* () {
			const files = Array.from({ length: MAX_WATCHED_PROFILE_FILES + 50 }, (_, i) => `/z/p${i}/okfit-profile.toml`);
			const { registered, transport, registry } = harness(files);
			const watchers = yield* makeProfileWatchers(
				transport,
				registry,
				() => true,
				Effect.succeed(["/a/profile-grants.json"]),
			);
			yield* watchers.sync;
			const [only] = registered;
			assert.isTrue((only ?? []).some((watcher) => watcher.globPattern.pattern === "profile-grants.json"));
		}),
	);

	it.effect(
		"cuts the mount directories at their own cap, from the end, and neither the grants nor the profile files",
		() =>
			Effect.gen(function* () {
				const files = Array.from({ length: MAX_WATCHED_PROFILE_FILES }, (_, i) => `/a/p${i}/okfit-profile.toml`);
				// The last names sort first: the cap must keep the order it is given, not an order of its own.
				const mounts = Array.from({ length: MAX_WATCHED_MOUNTS + 50 }, (_, i) => `/m/${String(9999 - i)}`);
				const { registered, transport, registry } = harness(files);
				const watchers = yield* makeProfileWatchers(
					transport,
					registry,
					() => true,
					Effect.succeed([GRANTS]),
					Effect.succeed(mounts),
				);
				yield* watchers.sync;
				const paths = (registered[0] ?? []).map((watcher) => watcher.globPattern.pattern);
				assert.lengthOf(paths, 1 + MAX_WATCHED_PROFILE_FILES + MAX_WATCHED_MOUNTS);
				assert.include(paths, "profile-grants.json");
				assert.include(paths, String(9999 - (MAX_WATCHED_MOUNTS - 1)));
				assert.notInclude(paths, String(9999 - MAX_WATCHED_MOUNTS));
			}),
	);
});
