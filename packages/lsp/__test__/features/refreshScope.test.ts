import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Logger, Option, Scope } from "effect";
import { makeRevalidatePublisher } from "../../src/features/diagnostics.js";
import type { InitializeResult } from "../../src/protocol/types.js";
import { serve } from "../../src/server.js";
import { makeDocumentMemory } from "../../src/session/documents.js";
import type { SessionHandle, SessionRegistryShape } from "../../src/session/registry.js";
import { makeRecordingTransport } from "../utils/fakeTransport.js";
import { copyFixtureProject } from "../utils/fixture.js";
import { makeHarness, notify, request } from "../utils/harness.js";
import { captureLogs } from "../utils/logs.js";
import { testPlatform } from "../utils/platform.js";
import { armedRead, platformWithArmedRead } from "../utils/windowEngine.js";

/** Lets every other fiber that can run do so, many times over; waits on no clock. */
const turns = Effect.gen(function* () {
	for (let turn = 0; turn < 200; turn++) yield* Effect.yieldNow;
});

describe("the refresh a full revalidate runs on a fiber of its own (#627)", () => {
	it.effect("ends before the scope the publisher was built in is closed", () =>
		Effect.gen(function* () {
			const started = yield* Deferred.make<void>();
			const release = yield* Deferred.make<void>();
			const events: Array<string> = [];
			const registry = {
				refreshRoot: () =>
					Effect.gen(function* () {
						yield* Deferred.succeed(started, undefined);
						yield* Deferred.await(release);
						events.push("refresh over");
						return Option.none();
					}),
			} as unknown as SessionRegistryShape;
			const scope = yield* Scope.make();
			const { transport } = makeRecordingTransport();
			const publisher = yield* Scope.provide(
				makeRevalidatePublisher(transport, yield* makeDocumentMemory(), { registry: () => registry }),
				scope,
			);
			const publishing = yield* Effect.forkChild(publisher.publish({} as SessionHandle, "full"));
			yield* Deferred.await(started);
			// The chain that asked for it can still end without waiting for it: a release closes that chain's own scope.
			yield* Fiber.interrupt(publishing);
			assert.deepStrictEqual(events, [], "control: the refresh is still running");

			const closing = yield* Effect.forkChild(
				Effect.andThen(
					Scope.close(scope, Exit.void),
					Effect.sync(() => void events.push("scope closed")),
				),
			);
			yield* turns;
			yield* Deferred.succeed(release, undefined);
			yield* Fiber.join(closing);
			assert.deepStrictEqual(events, ["refresh over", "scope closed"]);
		}).pipe(Effect.provide(testPlatform())),
	);

	it.effect("does not begin once that scope is closed", () =>
		Effect.gen(function* () {
			let refreshes = 0;
			const registry = {
				refreshRoot: () =>
					Effect.sync(() => {
						refreshes++;
						return Option.none();
					}),
			} as unknown as SessionRegistryShape;
			const scope = yield* Scope.make();
			const { transport } = makeRecordingTransport();
			const publisher = yield* Scope.provide(
				makeRevalidatePublisher(transport, yield* makeDocumentMemory(), { registry: () => registry }),
				scope,
			);
			yield* publisher.publish({} as SessionHandle, "full");
			assert.strictEqual(refreshes, 1, "control: a full revalidate refreshes while the scope is open");
			yield* Scope.close(scope, Exit.void);
			yield* Effect.exit(publisher.publish({} as SessionHandle, "full"));
			yield* turns;
			assert.strictEqual(refreshes, 1);
		}).pipe(Effect.provide(testPlatform())),
	);

	for (const [name, end] of [
		["the client exits without shutdown", "exit"],
		["the input closes", "closed"],
	] as const) {
		it.live(`is over when the server is, when ${name} during a revalidate`, () =>
			Effect.gen(function* () {
				const { root } = yield* copyFixtureProject({ okfVersion: "0.3" });
				const held = armedRead(join(root, ".okfit.toml"));
				const logs = captureLogs();
				const h = yield* makeHarness;
				const events: Array<string> = [];
				const listened = yield* Deferred.make<string>();
				const serving = yield* Effect.forkScoped(
					serve(h.transport, { delay: "10 millis" }).pipe(
						Effect.tap((outcome) => Deferred.succeed(listened, outcome.reason)),
						Effect.scoped,
						Effect.ensuring(Effect.sync(() => void events.push("server over"))),
						Effect.provide(platformWithArmedRead(held)),
						Effect.provide(Logger.layer([])),
						Effect.provide(logs.layer),
					),
				);
				const uri = `file://${root}`;
				const alpha = `${uri}/okf/modules/alpha.md`;
				yield* request<InitializeResult>(h.client, "initialize", {
					processId: null,
					rootUri: uri,
					capabilities: {},
					workspaceFolders: [{ uri, name: "project" }],
				});
				yield* notify(h.client, "initialized", {});
				yield* notify(h.client, "textDocument/didOpen", {
					textDocument: { uri: alpha, languageId: "markdown", version: 1, text: "# Alpha\n" },
				});
				yield* h.nextNotification((n) => n.method === "okfit/bundleChanged", "20 seconds");

				// The next read of the config is the refresh of the revalidate that this event schedules.
				held.armed = true;
				yield* notify(h.client, "workspace/didChangeWatchedFiles", { changes: [{ uri: alpha, type: 2 }] });
				yield* Deferred.await(held.arrived);

				if (end === "exit") yield* notify(h.client, "exit", null);
				else yield* h.closeClientOutput;
				assert.strictEqual(yield* Deferred.await(listened), end);
				yield* turns;
				yield* Effect.sync(() => void events.push("read released"));
				yield* Deferred.succeed(held.release, undefined);
				yield* Fiber.join(serving);
				yield* turns;
				assert.deepStrictEqual(events, ["read released", "server over"]);
				assert.strictEqual(held.over, held.begun);
				assert.deepStrictEqual(
					logs.lines.filter((line) => line.level !== "Info").map((line) => line.text),
					[],
				);
			}).pipe(Effect.scoped),
		);
	}
});
