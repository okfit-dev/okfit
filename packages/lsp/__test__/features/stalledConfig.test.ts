import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { vi } from "vitest";
import type { ConceptsResult } from "../../src/features/concepts.js";
import type { InitializeResult } from "../../src/protocol/types.js";
import { serve } from "../../src/server.js";
import { CONFIG_READ_LIMIT } from "../../src/session/window.js";
import { copyFixtureProject } from "../utils/fixture.js";
import type { RecordedNotification } from "../utils/harness.js";
import { makeHarness, notify, request } from "../utils/harness.js";
import { captureLogs } from "../utils/logs.js";
import { armedRead, letGoAndRearm, platformWithArmedRead } from "../utils/windowEngine.js";

/** How many reads that ran over the limit have ended, as the engine told the server under test. */
const late = vi.hoisted(() => ({ ended: 0 }));

// The window is the real one; the mock only counts what the engine says of a late read.
vi.mock("../../src/session/window.js", async (importOriginal) => {
	const original = await importOriginal<typeof import("../../src/session/window.js")>();
	return {
		...original,
		makeWindowEngine: (options: Parameters<typeof original.makeWindowEngine>[0] = {}) =>
			original.makeWindowEngine({
				...options,
				onLateReadEnd: () => {
					late.ended++;
					options.onLateReadEnd?.();
				},
			}),
	};
});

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
			assert.include(told?.message, `okfit could not read the config of ${a} in time (it waits 10 seconds at most).`);
			assert.include(told?.message, "It keeps the config it read last");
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

	/** A server over one project, which holds the reads of its config once `held` is armed. The clock is the test's. */
	const serving = Effect.gen(function* () {
		const { root } = yield* copyFixtureProject({ okfVersion: "0.3" });
		const held = armedRead(join(root, ".okfit.toml"));
		const h = yield* makeHarness;
		const seen: Array<RecordedNotification> = [];
		const server = yield* Effect.forkScoped(
			serve(h.transport, { delay: "1 millis" }).pipe(
				Effect.scoped,
				Effect.provide(platformWithArmedRead(held)),
				Effect.provide(captureLogs().layer),
			),
		);
		yield* request<InitializeResult>(h.client, "initialize", {
			processId: null,
			rootUri: null,
			capabilities: {},
			workspaceFolders: [{ uri: `file://${root}`, name: "project" }],
		});
		yield* notify(h.client, "initialized", {});
		/** Lets the server work, its debounces included, until `done`; the time that passes is far below the limit. */
		const until = (done: () => boolean) =>
			Effect.gen(function* () {
				while (!done()) {
					yield* macrotask;
					yield* TestClock.adjust("1 millis");
					seen.push(...(yield* h.pollNotifications));
				}
			});
		/** Lets the server run for a while with the clock still. */
		const turns = Effect.gen(function* () {
			for (let turn = 0; turn < 50; turn++) yield* macrotask;
		});
		const uriOf = (name: string) => `file://${root}/okf/modules/${name}.md`;
		const document = (name: string) => ({ uri: uriOf(name), languageId: "markdown", version: 1, text: `# ${name}\n` });
		const open = (name: string) => notify(h.client, "textDocument/didOpen", { textDocument: document(name) });
		const revalidated = () => seen.filter(({ method }) => method === "okfit/bundleChanged").length;
		const published = (name: string) =>
			seen.findLast(
				({ method, params }) =>
					method === "textDocument/publishDiagnostics" && (params as { readonly uri: string }).uri === uriOf(name),
			)?.params as { readonly diagnostics: ReadonlyArray<unknown> } | undefined;
		const ask = <A>(method: string) =>
			Effect.gen(function* () {
				const asking = yield* Effect.forkChild(request<A>(h.client, method, {}), { startImmediately: true });
				yield* until(() => asking.pollUnsafe() !== undefined);
				return yield* Fiber.join(asking);
			});
		const release = Effect.suspend(() => {
			held.armed = false;
			return Deferred.succeed(held.release, undefined);
		});
		return { h, root, held, server, seen, until, turns, open, uriOf, revalidated, published, ask, release };
	});

	it.effect(
		"serves a project that was only slow, and a document edited meanwhile, with nothing more from the user",
		() =>
			Effect.gen(function* () {
				const { h, held, seen, until, turns, open, uriOf, revalidated, published, release } = yield* serving;
				held.armed = true;
				yield* open("alpha");
				yield* Deferred.await(held.arrived);
				yield* TestClock.adjust(CONFIG_READ_LIMIT);
				yield* until(() => seen.some(({ method }) => method === "window/showMessage"));
				// Edited before any event that resolves its folder, so it is remembered as served by no bundle.
				yield* notify(h.client, "textDocument/didChange", {
					textDocument: { uri: uriOf("beta"), version: 2 },
					contentChanges: [{ text: "# Beta\n" }],
				});
				yield* turns;
				assert.deepStrictEqual([revalidated(), published("alpha")], [0, undefined], "control: nothing is served yet");

				yield* release;
				yield* until(
					() => (published("alpha")?.diagnostics.length ?? 0) > 0 && (published("beta")?.diagnostics.length ?? 0) > 0,
				);
				assert.strictEqual(seen.filter(({ method }) => method === "window/showMessage").length, 1);
			}).pipe(Effect.scoped),
	);

	it.effect("reads the config again once for each read that ran over, and never on a clock", () =>
		Effect.gen(function* () {
			const { h, root, held, until, turns, open, revalidated, release } = yield* serving;
			yield* open("alpha");
			yield* until(() => revalidated() > 0);
			held.armed = true;
			yield* notify(h.client, "workspace/didChangeWatchedFiles", {
				changes: [{ uri: `file://${root}/.okfit.toml`, type: 2 }],
			});
			yield* Deferred.await(held.arrived);
			yield* TestClock.adjust(CONFIG_READ_LIMIT);
			yield* turns;
			yield* TestClock.adjust("1 hour");
			yield* turns;
			assert.strictEqual(held.begun, 1, "nothing reads it again while the read is under way");

			const before = revalidated();
			yield* release;
			yield* until(() => revalidated() > before);
			yield* turns;
			const settled = revalidated();
			yield* TestClock.adjust("1 hour");
			yield* turns;
			assert.strictEqual(revalidated(), settled);
		}).pipe(Effect.scoped),
	);

	it.effect("reads a config that is always late three times by itself, then waits for an event", () =>
		Effect.gen(function* () {
			const { h, root, held, seen, until, turns, open, ask, revalidated, release } = yield* serving;
			yield* open("alpha");
			yield* until(() => revalidated() > 0);
			const change = notify(h.client, "workspace/didChangeWatchedFiles", {
				changes: [{ uri: `file://${root}/.okfit.toml`, type: 2 }],
			});
			/** Waits for a read to begin, and lets the clock pass the limit. */
			const runsOver = Effect.gen(function* () {
				yield* Deferred.await(held.arrived);
				yield* TestClock.adjust(CONFIG_READ_LIMIT);
				yield* turns;
			});
			/** The read under way ends, late, and the server has the time to act on that, which waits for no file. */
			const endsLate = Effect.gen(function* () {
				const before = late.ended;
				yield* letGoAndRearm(held);
				while (late.ended === before) yield* macrotask;
				yield* turns;
			});
			const spent = (begun: number) =>
				Effect.gen(function* () {
					yield* runsOver;
					for (let again = 0; again < 3; again++) {
						yield* endsLate;
						yield* runsOver;
					}
					yield* endsLate;
					yield* TestClock.adjust("1 hour");
					yield* turns;
					assert.strictEqual(held.begun, begun, "the event's own read and three more");
				});
			held.armed = true;
			yield* change;
			yield* spent(4);
			// A document that no bundle serves asks for no read of its own either.
			yield* notify(h.client, "textDocument/didOpen", {
				textDocument: { uri: `file://${root}/README.md`, languageId: "markdown", version: 1, text: "# Read me\n" },
			});
			yield* spent(8);

			// What the client asks for by itself is no event: its read is one more, and its end starts none.
			const asking = yield* Effect.forkChild(ask("okfit/bundles"), { startImmediately: true });
			yield* runsOver;
			yield* Fiber.join(asking);
			yield* endsLate;
			assert.strictEqual(held.begun, 9);

			yield* change;
			yield* spent(13);
			// An event while the read is under way starts none, and counts from then.
			yield* change;
			yield* runsOver;
			yield* endsLate;
			yield* runsOver;
			yield* change;
			yield* turns;
			assert.strictEqual(held.begun, 15);
			for (let again = 0; again < 3; again++) {
				yield* endsLate;
				yield* runsOver;
			}
			yield* endsLate;
			assert.strictEqual(held.begun, 18);
			seen.push(...(yield* h.pollNotifications));
			assert.strictEqual(seen.filter(({ method }) => method === "window/showMessage").length, 1);

			const before = revalidated();
			yield* release;
			yield* open("beta");
			yield* until(() => revalidated() > before);
		}).pipe(Effect.scoped),
	);

	it.effect(
		"answers okfit/concepts with the bundle once the config could be read, though the first ask found none",
		() =>
			Effect.gen(function* () {
				const { held, until, ask, revalidated, release } = yield* serving;
				// The set is known, and no bundle of it is loaded.
				yield* ask("okfit/bundles");
				held.armed = true;
				const first = yield* Effect.forkChild(ask<ConceptsResult>("okfit/concepts"), { startImmediately: true });
				yield* Deferred.await(held.arrived);
				yield* TestClock.adjust(CONFIG_READ_LIMIT);
				assert.deepStrictEqual((yield* Fiber.join(first)).bundles, [], "control: nothing is loaded while it stalls");
				const before = revalidated();
				yield* release;
				yield* until(() => revalidated() > before);
				assert.lengthOf((yield* ask<ConceptsResult>("okfit/concepts")).bundles, 1);
			}).pipe(Effect.scoped),
	);

	for (const [name, begin] of [
		[
			"an event waits behind a request that stalled",
			({ h, held, open }: Effect.Success<typeof serving>) =>
				Effect.gen(function* () {
					held.armed = true;
					yield* Effect.forkScoped(request(h.client, "okfit/bundles", {}));
					yield* Deferred.await(held.arrived);
					yield* open("alpha");
				}),
		],
		[
			"a revalidate waits behind an event that stalled",
			({ h, root, held, turns }: Effect.Success<typeof serving>) =>
				Effect.gen(function* () {
					// The save schedules a revalidate, whose debounce only the test's clock ends.
					yield* notify(h.client, "textDocument/didSave", {
						textDocument: { uri: `file://${root}/okf/modules/alpha.md` },
					});
					yield* turns;
					held.armed = true;
					yield* notify(h.client, "workspace/didChangeWatchedFiles", {
						changes: [{ uri: `file://${root}/.okfit.toml`, type: 2 }],
					});
					yield* Deferred.await(held.arrived);
					yield* TestClock.adjust("1 millis");
				}),
		],
	] as const) {
		it.effect(`exits at once when ${name}`, () =>
			Effect.gen(function* () {
				const rig = yield* serving;
				yield* rig.open("alpha");
				yield* rig.until(() => rig.revalidated() > 0);
				yield* begin(rig);
				yield* rig.turns;
				yield* notify(rig.h.client, "exit", null);
				// The clock does not move any more, and nothing releases the read.
				yield* Fiber.join(rig.server);
				assert.strictEqual(rig.held.begun, 1);
			}).pipe(Effect.scoped),
		);
	}
});
