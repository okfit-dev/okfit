import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import type { InitializeResult } from "../../src/protocol/types.js";
import { serve } from "../../src/server.js";
import { CONFIG_READ_LIMIT } from "../../src/session/window.js";
import { copyFixtureProject } from "../utils/fixture.js";
import type { RecordedNotification } from "../utils/harness.js";
import { makeHarness, notify, request } from "../utils/harness.js";
import { captureLogs } from "../utils/logs.js";
import { armedRead, platformWithArmedRead } from "../utils/windowEngine.js";

const macrotask = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));

describe("a server whose client's folder does not answer (#623)", () => {
	it.effect("tells the user once, serves the other folder and answers shutdown", () =>
		Effect.gen(function* () {
			const { root: a } = yield* copyFixtureProject({ okfVersion: "0.3" });
			const { root: b } = yield* copyFixtureProject({ okfVersion: "0.3" });
			const held = armedRead(join(a, ".okfit.toml"));
			const logs = captureLogs();
			const h = yield* makeHarness;
			const seen: Array<RecordedNotification> = [];
			/** Lets the server work, its debounces included, until `done`; the time that passes is far below the limit. */
			const until = (done: () => boolean) =>
				Effect.gen(function* () {
					while (!done()) {
						yield* macrotask;
						yield* TestClock.adjust("1 millis");
						seen.push(...(yield* h.pollNotifications));
					}
				});
			const messages = () =>
				seen.flatMap(({ method, params }) =>
					method === "window/showMessage" ? [params as { readonly type: number; readonly message: string }] : [],
				);
			const revalidated = (root: string) =>
				seen.filter(({ method, params }) => method === "okfit/bundleChanged" && JSON.stringify(params).includes(root))
					.length;
			const open = (root: string) =>
				notify(h.client, "textDocument/didOpen", {
					textDocument: {
						uri: `file://${root}/okf/modules/alpha.md`,
						languageId: "markdown",
						version: 1,
						text: "# Alpha\n",
					},
				});
			const serving = yield* Effect.forkScoped(
				serve(h.transport, { delay: "1 millis" }).pipe(
					Effect.scoped,
					Effect.provide(platformWithArmedRead(held)),
					Effect.provide(logs.layer),
				),
			);
			yield* request<InitializeResult>(h.client, "initialize", {
				processId: null,
				rootUri: `file://${a}`,
				capabilities: {},
				workspaceFolders: [a, b].map((root) => ({ uri: `file://${root}`, name: root })),
			});
			yield* notify(h.client, "initialized", {});
			yield* open(a);
			yield* until(() => revalidated(a) > 0);

			held.armed = true;
			const change = { changes: [{ uri: `file://${a}/.okfit.toml`, type: 2 }] };
			yield* notify(h.client, "workspace/didChangeWatchedFiles", change);
			yield* open(b);
			yield* Deferred.await(held.arrived);
			assert.deepStrictEqual([messages(), revalidated(b)], [[], 0], "control: both wait for the read");
			yield* TestClock.adjust(CONFIG_READ_LIMIT);
			yield* until(() => revalidated(b) > 0);
			yield* notify(h.client, "workspace/didChangeWatchedFiles", change);
			// Answered while the read is still held: every unit queued before it has run by then.
			const stopping = yield* Effect.forkChild(request(h.client, "shutdown", undefined), { startImmediately: true });
			yield* until(() => stopping.pollUnsafe() !== undefined);

			const [told, ...more] = messages();
			assert.strictEqual(told?.type, 2);
			assert.include(told?.message, `okfit could not read the config of ${a} within 10 seconds.`);
			assert.include(told?.message, "the config it read last");
			assert.deepStrictEqual(more, []);
			assert.strictEqual(held.over, 0, "control: the read is still under way");

			yield* notify(h.client, "exit", null);
			yield* Fiber.join(serving);
			assert.deepStrictEqual(
				logs.lines.filter((l) => l.level !== "Info" && l.text.startsWith("okfit-lsp")).map((l) => l.text),
				[`okfit-lsp: ${told?.message}`],
			);
		}).pipe(Effect.scoped),
	);
});
