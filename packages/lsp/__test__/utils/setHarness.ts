import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { LspUri } from "@effected/lsp";
import type { Layer, Scope } from "effect";
import { Effect, Logger } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import type { ClientCapabilities, InitializeResult } from "../../src/protocol/types.js";
import type { ServeServices } from "../../src/server.js";
import { serve } from "../../src/server.js";
import type { Harness } from "./harness.js";
import { makeHarness, notify, request } from "./harness.js";
import { testPlatform } from "./platform.js";
import type { SetFixture } from "./sets.js";
import { copyMountedSet } from "./sets.js";

/** A running server over a copied `mounted-set` fixture, the one workspace folder being `root`. */
export interface SetHarness extends Harness {
	readonly root: string;
	/** The `file:` URI of `relative` under `root`. */
	readonly uriOf: (relative: string) => string;
	/** `textDocument/didOpen` of `relative`, read from disk. */
	readonly open: (relative: string) => Effect.Effect<void>;
	/** Waits for the next completed revalidate of the bundle at `relativeRoot`: before it no concept is loaded. */
	readonly loaded: (relativeRoot: string) => Effect.Effect<unknown, "no notification">;
	/** `relative` as it is on disk now. */
	readonly read: (relative: string) => Effect.Effect<string>;
	/** `workspace/didChangeWatchedFiles` for `relative` paths (type 2, changed). */
	readonly watch: (...relative: ReadonlyArray<string>) => Effect.Effect<void>;
	/** `workspace/didChangeWorkspaceFolders` removing the one folder. */
	readonly removeFolder: Effect.Effect<void>;
}

/** Options for {@link makeSetHarnessWith}. */
export interface SetHarnessOptions {
	/** The platform `serve` runs under; defaults to `testPlatform()`. */
	readonly platform?: Layer.Layer<ServeServices>;
	/** The client capabilities `initialize` sends. */
	readonly clientCapabilities?: ClientCapabilities;
	/** The fixture to copy; defaults to `mounted-set`. */
	readonly fixture?: SetFixture;
	/** The workspace folders `initialize` sends, relative to the copied root, in order; defaults to the root alone (`""`). */
	readonly folders?: ReadonlyArray<string>;
	/** Runs on the copied fixture root before the server starts (arming a checkout, say). */
	readonly prepare?: (root: string) => Effect.Effect<void>;
	/** The logger `serve` runs under; defaults to none. A test capturing the server's log passes `captureLogs().layer`. */
	readonly logger?: Layer.Layer<never>;
}

/** {@link makeSetHarnessWith} with the defaults. */
export const makeSetHarness: Effect.Effect<SetHarness, never, Scope.Scope> = Effect.suspend(() => makeSetHarnessWith());

/** Copies the fixture, forks `serve` over it and initializes with `root` as the one workspace folder. */
export const makeSetHarnessWith = (options: SetHarnessOptions = {}): Effect.Effect<SetHarness, never, Scope.Scope> =>
	Effect.gen(function* () {
		const { root } = yield* copyMountedSet(options.fixture);
		if (options.prepare !== undefined) yield* options.prepare(root);
		const harness = yield* makeHarness;
		yield* Effect.forkScoped(
			serve(harness.transport, { delay: "10 millis" }).pipe(
				Effect.provide(options.platform ?? testPlatform()),
				Effect.provide(options.logger ?? Logger.layer([])),
			),
		);
		const folder = LspUri.fromPath(root, URI_OPTIONS);
		yield* request<InitializeResult>(harness.client, "initialize", {
			processId: null,
			rootUri: folder,
			capabilities: options.clientCapabilities ?? {},
			workspaceFolders: (options.folders ?? [""]).map((relative) => ({
				uri: LspUri.fromPath(join(root, relative), URI_OPTIONS),
				name: "set",
			})),
		});
		yield* notify(harness.client, "initialized", {});
		const uriOf = (relative: string): string => LspUri.fromPath(join(root, relative), URI_OPTIONS);
		const open = (relative: string) =>
			Effect.gen(function* () {
				const text = yield* read(relative);
				yield* notify(harness.client, "textDocument/didOpen", {
					textDocument: { uri: uriOf(relative), languageId: "markdown", version: 1, text },
				});
			});
		const loaded = (relativeRoot: string) =>
			harness.nextNotification(
				(n) =>
					n.method === "okfit/bundleChanged" &&
					(n.params as { rootUri: string; reason: string }).rootUri === uriOf(relativeRoot) &&
					(n.params as { reason: string }).reason === "revalidated",
				"20 seconds",
			);
		const read = (relative: string) => Effect.promise(() => readFile(join(root, relative), "utf8"));
		const watch = (...relative: ReadonlyArray<string>) =>
			notify(harness.client, "workspace/didChangeWatchedFiles", {
				changes: relative.map((entry) => ({ uri: uriOf(entry), type: 2 })),
			});
		const removeFolder = notify(harness.client, "workspace/didChangeWorkspaceFolders", {
			event: { added: [], removed: [{ uri: folder, name: "set" }] },
		});
		return { ...harness, root, uriOf, open, loaded, read, watch, removeFolder };
	});
