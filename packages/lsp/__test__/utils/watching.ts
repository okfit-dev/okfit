import { basename, dirname } from "node:path";
import { assert } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { Effect } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import { notify } from "./harness.js";

/** The request that registers watchers. */
export const REGISTER = "client/registerCapability";
/** The request that takes them back. */
export const UNREGISTER = "client/unregisterCapability";

/** One watcher of a registration. */
export interface Watcher {
	readonly globPattern: { readonly baseUri: string; readonly pattern: string };
	readonly kind: number;
}

/** The user's and the system's own config files, watched beside the modules. */
export const isUserFileWatcher = (watcher: Watcher): boolean => watcher.globPattern.pattern === "config.toml";

/** The watchers of every registration the server asked for, in order. */
export const allRegistrations = (requests: ReadonlyArray<{ readonly method: string; readonly params: unknown }>) =>
	requests
		.filter((request) => request.method === REGISTER)
		.map(
			(request) =>
				(request.params as { registrations: ReadonlyArray<{ registerOptions: { watchers: ReadonlyArray<Watcher> } }> })
					.registrations[0]?.registerOptions.watchers ?? [],
		);

/** Those of {@link allRegistrations} that name a module, without the watchers of the user's files: the first registration, made before any module is read, holds those alone. */
export const registrations = (requests: ReadonlyArray<{ readonly method: string; readonly params: unknown }>) =>
	allRegistrations(requests)
		.map((watchers) => watchers.filter((watcher) => !isUserFileWatcher(watcher)))
		.filter((watchers) => watchers.length > 0);

/** Waits until the server has asked `count` times for `method`; fails the test when it has not within ten seconds. */
export const asked = (
	h: { readonly serverRequests: ReadonlyArray<{ readonly method: string }> },
	method: string,
	count = 1,
) =>
	Effect.gen(function* () {
		for (let turn = 0; turn < 200; turn++) {
			if (h.serverRequests.filter((request) => request.method === method).length >= count) return;
			yield* Effect.sleep("50 millis");
		}
		assert.fail(`the server never sent ${method} ${count} time(s)`);
	});

/** Waits until the server has registered `count` times for modules (the first registration holds the user's files alone). */
export const registeredModules = (
	h: { readonly serverRequests: ReadonlyArray<{ readonly method: string; readonly params: unknown }> },
	count = 1,
) =>
	Effect.gen(function* () {
		for (let turn = 0; turn < 200; turn++) {
			if (registrations(h.serverRequests).length >= count) return;
			yield* Effect.sleep("50 millis");
		}
		assert.fail(`the server never registered modules ${count} time(s)`);
	});

/** The watcher the server asks for on `file`. */
export const patternOf = (file: string): Watcher => ({
	globPattern: { baseUri: LspUri.fromPath(dirname(file), URI_OPTIONS), pattern: basename(file) },
	kind: 7,
});

/** A `workspace/didChangeWatchedFiles` notification for `files` (changed). */
export const watched = (h: { readonly client: Parameters<typeof notify>[0] }, files: ReadonlyArray<string>) =>
	notify(h.client, "workspace/didChangeWatchedFiles", {
		changes: files.map((file) => ({ uri: LspUri.fromPath(file, URI_OPTIONS), type: 2 })),
	});

/** The findings of the plugin `wp`'s check in a publish. */
export const noteOn = (publish: {
	readonly diagnostics: ReadonlyArray<{ readonly code?: string | number; readonly message: string }>;
}) => publish.diagnostics.filter((diagnostic) => diagnostic.code === "wp/note");
