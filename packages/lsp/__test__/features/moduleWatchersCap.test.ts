import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { MAX_WATCHED_MODULES, MAX_WATCHED_MOUNTS, makeModuleWatchers } from "../../src/features/moduleWatchers.js";
import type { LspTransportShape } from "../../src/protocol/LspTransport.js";
import type { SessionRegistryShape } from "../../src/session/registry.js";

// The cap on watched files must never push the user's own config off the list: a `load_plugins = false` written while the
// server runs re-judges every project, so a window with many plugins still has to hear about it.

interface Watcher {
	readonly globPattern: { readonly baseUri: string; readonly pattern: string };
}

const USER_CONFIG = "/home/okfit/config.toml";

/** A registry that answers only the modules, and a transport that records the registrations it is asked for. */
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
	const registry = { moduleFiles: Effect.succeed(files) } as unknown as SessionRegistryShape;
	return { registered, transport, registry };
};

describe("the watched-file cap", () => {
	it.effect("keeps the user's config on the watch list when the modules pass the cap", () =>
		Effect.gen(function* () {
			// names sort before the user's config's path, so a cap applied after sorting the lot would drop it
			const files = Array.from({ length: MAX_WATCHED_MODULES + 50 }, (_, i) => `/a/p${i}/plugin.js`);
			const { registered, transport, registry } = harness(files);
			const watchers = yield* makeModuleWatchers(transport, registry, () => true, Effect.succeed([USER_CONFIG]));
			yield* watchers.sync;
			const [only] = registered;
			assert.isDefined(only);
			assert.isTrue((only ?? []).some((watcher) => watcher.globPattern.pattern === "config.toml"));
			assert.lengthOf(only ?? [], MAX_WATCHED_MODULES + 1);
		}),
	);

	it.effect("keeps the user's config when its path sorts after every module too", () =>
		Effect.gen(function* () {
			const files = Array.from({ length: MAX_WATCHED_MODULES + 50 }, (_, i) => `/z/p${i}/plugin.js`);
			const { registered, transport, registry } = harness(files);
			const watchers = yield* makeModuleWatchers(transport, registry, () => true, Effect.succeed(["/a/config.toml"]));
			yield* watchers.sync;
			const [only] = registered;
			assert.isTrue((only ?? []).some((watcher) => watcher.globPattern.pattern === "config.toml"));
		}),
	);

	it.effect(
		"cuts the mount directories at their own cap, from the end, and neither the user's config nor the modules",
		() =>
			Effect.gen(function* () {
				const files = Array.from({ length: MAX_WATCHED_MODULES }, (_, i) => `/a/p${i}/plugin.js`);
				// The last names sort first: the cap must keep the order it is given, not an order of its own.
				const mounts = Array.from({ length: MAX_WATCHED_MOUNTS + 50 }, (_, i) => `/m/${String(9999 - i)}`);
				const { registered, transport, registry } = harness(files);
				const watchers = yield* makeModuleWatchers(
					transport,
					registry,
					() => true,
					Effect.succeed([USER_CONFIG]),
					Effect.succeed(mounts),
				);
				yield* watchers.sync;
				const paths = (registered[0] ?? []).map((watcher) => watcher.globPattern.pattern);
				assert.lengthOf(paths, 1 + MAX_WATCHED_MODULES + MAX_WATCHED_MOUNTS);
				assert.include(paths, "config.toml");
				assert.include(paths, String(9999 - (MAX_WATCHED_MOUNTS - 1)));
				assert.notInclude(paths, String(9999 - MAX_WATCHED_MOUNTS));
			}),
	);
});
