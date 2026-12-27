import { assert, describe, it } from "@effect/vitest";
import { Diagnostic } from "@okfit/core";
import { Effect, Option } from "effect";
import { makeRevalidatePublisher } from "../../src/features/diagnostics.js";
import { makeDocumentMemory } from "../../src/session/documents.js";
import type { SessionHandle, SetResolution } from "../../src/session/registry.js";
import { makeSessionRegistry } from "../../src/session/registry.js";
import type { RootSession } from "../../src/session/window.js";
import { makeRecordingTransport } from "../utils/fakeTransport.js";
import { HOSTILE, captureLogs, isPlainLine } from "../utils/logs.js";
import { testPlatform } from "../utils/platform.js";
import { entryAt, setOf } from "../utils/sets.js";
import { windowAnswering } from "../utils/setWindow.js";

/** Another repository's text reaches a log line only as one plain, capped line. */
const CAP = 2000;

describe("log lines that carry a mounted repository's text", () => {
	it.effect("a failed set resolution is logged as one plain capped line", () => {
		const logs = captureLogs();
		return Effect.gen(function* () {
			const registry = yield* makeSessionRegistry({
				delay: "10 millis",
				maxWait: "10 seconds",
				onRevalidate: () => Effect.void,
				onDispose: () => Effect.void,
				makeWindow: windowAnswering(() => ({
					_tag: "Failed",
					message: HOSTILE,
					configPath: Option.none(),
					range: Option.none(),
				})),
			});
			yield* registry.setFolders(["/p"]);
			yield* registry.sessionFor("/p/x.md", { resolve: true });
			const warnings = logs.lines.filter((line) => line.level === "Warn");
			assert.isAbove(warnings.length, 0, "control: the failure was logged");
			for (const line of warnings) assert.isTrue(isPlainLine(line.text, CAP + 200), line.text.slice(0, 80));
		}).pipe(Effect.scoped, Effect.provide(testPlatform()), Effect.provide(logs.layer));
	});

	it.effect("a failed revalidate and an unplaceable set finding are logged as one plain capped line", () => {
		const logs = captureLogs();
		return Effect.gen(function* () {
			const { transport } = makeRecordingTransport();
			const publisher = yield* makeRevalidatePublisher(transport, yield* makeDocumentMemory());
			const session = {
				revalidate: () => Effect.succeed({ _tag: "Failed", error: new Error(HOSTILE) }),
			} as unknown as RootSession;
			const handle = {
				folder: "/p",
				bundleRoot: "/p/okf",
				name: "okf",
				own: true,
				access: "read-write",
				entry: entryAt("/p/okf"),
				session,
				scheduler: { schedule: () => Effect.void, settle: Effect.void },
			} as unknown as SessionHandle;
			yield* publisher.publish(handle, "edit");
			const resolution: SetResolution = {
				_tag: "Resolved",
				set: {
					...setOf([entryAt("/p/okf")]),
					issues: [Diagnostic.make({ file: "", code: "bundle-config-invalid", severity: "error", message: HOSTILE })],
					sources: [],
				},
			};
			yield* publisher.publishSet("/p", resolution);
			const warnings = logs.lines.filter((line) => line.level === "Warn");
			assert.strictEqual(warnings.length, 2, "control: both were logged");
			for (const line of warnings) assert.isTrue(isPlainLine(line.text, CAP + 200), line.text.slice(0, 80));
		}).pipe(Effect.scoped, Effect.provide(testPlatform()), Effect.provide(logs.layer));
	});

	it.effect(
		"an unplaced set finding is warned about once per folder and message, and again when it changes or returns",
		() => {
			const logs = captureLogs();
			return Effect.gen(function* () {
				const { transport } = makeRecordingTransport();
				const publisher = yield* makeRevalidatePublisher(transport, yield* makeDocumentMemory());
				const unplaced = (message: string): SetResolution => ({
					_tag: "Resolved",
					set: {
						...setOf([entryAt("/p/okf")]),
						issues: [Diagnostic.make({ file: "", code: "bundle-config-invalid", severity: "error", message })],
						sources: [],
					},
				});
				const clean: SetResolution = { _tag: "Resolved", set: setOf([entryAt("/p/okf")]) };
				const warned = () => logs.lines.filter((line) => line.level === "Warn").length;

				yield* publisher.publishSet("/p", unplaced("first"));
				assert.strictEqual(warned(), 1, "control: the first finding is warned about");
				yield* publisher.publishSet("/p", unplaced("first"));
				yield* publisher.publishSet("/p", unplaced("first"));
				assert.strictEqual(warned(), 1, "the same finding again is not");
				yield* publisher.publishSet("/other", unplaced("first"));
				assert.strictEqual(warned(), 2, "another folder has its own memory");
				yield* publisher.publishSet("/p", unplaced("second"));
				assert.strictEqual(warned(), 3, "a changed message is warned about");
				yield* publisher.publishSet("/p", clean);
				yield* publisher.publishSet("/p", unplaced("second"));
				assert.strictEqual(warned(), 4, "a finding that returns after a clean resolution is warned about again");
				yield* publisher.clearSet("/p");
				yield* publisher.publishSet("/p", unplaced("second"));
				assert.strictEqual(warned(), 5, "a cleared folder forgets what it warned about");
			}).pipe(Effect.scoped, Effect.provide(testPlatform()), Effect.provide(logs.layer));
		},
	);
});
