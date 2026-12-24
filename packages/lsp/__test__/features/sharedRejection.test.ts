import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { Effect } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import { makeRevalidatePublisher } from "../../src/features/diagnostics.js";
import { makeDocumentMemory } from "../../src/session/documents.js";
import { makeSessionRegistry } from "../../src/session/registry.js";
import { makeRecordingTransport } from "../utils/fakeTransport.js";
import { copyFixtureProject } from "../utils/fixture.js";
import type { Published } from "../utils/harness.js";
import { testPlatform } from "../utils/platform.js";

const platform = testPlatform();

/** Text of a local config file that never loads, first broken one way, then another. */
const BROKEN = "[lint\nbroken = ";
const BROKEN_AGAIN = "\n\n[actors\nagent = ";

/**
 * A project resolved as folder `a`, then a local override beside its config that has never loaded, which `a` shows as
 * its rejection. `b` is a folder in the project, so it finds the same config and the same local file.
 */
const setup = Effect.gen(function* () {
	const { root: a } = yield* copyFixtureProject({ okfVersion: "0.3" });
	const b = join(a, "nested");
	const local = join(a, ".okfit.local.toml");
	yield* Effect.promise(() => mkdir(b));
	const { transport, notifications } = makeRecordingTransport();
	const publisher = yield* makeRevalidatePublisher(transport, yield* makeDocumentMemory());
	const registry = yield* makeSessionRegistry({
		delay: "10 millis",
		maxWait: "10 seconds",
		onRevalidate: () => Effect.void,
		onDispose: () => Effect.void,
		onResolve: publisher.publishSet,
		onFolderDropped: publisher.clearSet,
	});
	/** What the editor shows on the local file now: the last set it was sent. */
	const shown = () => {
		const uri = LspUri.fromPath(local, URI_OPTIONS);
		return (
			notifications
				.map((sent) => sent.params as Published)
				.findLast((sent) => sent.uri === uri)
				?.diagnostics.map(({ code, range }) => [code, range.start.line]) ?? []
		);
	};
	const write = (text: string) => Effect.promise(() => writeFile(local, text, "utf8"));
	yield* registry.setFolders([a]);
	yield* registry.refreshFolder(a);
	yield* write(BROKEN);
	yield* registry.configChanged([local]);
	assert.deepStrictEqual(shown(), [["config-invalid", 0]], "control: the first folder shows the rejection");
	return { a, b, registry, shown, write };
});

describe("a config rejection two workspace folders hold (#625)", () => {
	it.effect("leaves the folder that showed it as soon as another folder fails on the file", () =>
		Effect.gen(function* () {
			const { b, registry, shown, write } = yield* setup;
			// The text moved since the first folder was resolved, so what it showed is not what the second one finds.
			yield* write(BROKEN_AGAIN);
			yield* registry.addFolders([b]);
			const { resolution } = yield* registry.refreshFolder(b);
			assert.strictEqual(resolution._tag, "Failed", "control: a folder with no earlier good config fails on the file");
			assert.deepStrictEqual(shown(), [["config-invalid", 2]]);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("is shown again as soon as the folder that failed on the file is removed", () =>
		Effect.gen(function* () {
			const { a, b, registry, shown } = yield* setup;
			yield* registry.addFolders([b]);
			yield* registry.refreshFolder(b);
			yield* registry.refreshFolder(a);
			assert.deepStrictEqual(shown(), [["config-invalid", 0]], "control: the failed folder's own diagnostic");
			yield* registry.removeFolders([b]);
			assert.deepStrictEqual(shown(), [["config-invalid", 0]]);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);

	it.effect("does not send a folder's report again when no rejection it shows has moved", () =>
		Effect.gen(function* () {
			const { root: a } = yield* copyFixtureProject({ okfVersion: "0.3" });
			const { root: b } = yield* copyFixtureProject({ okfVersion: "0.3" });
			const resolved: Array<string> = [];
			const registry = yield* makeSessionRegistry({
				delay: "10 millis",
				maxWait: "10 seconds",
				onRevalidate: () => Effect.void,
				onDispose: () => Effect.void,
				onResolve: (folder) => Effect.sync(() => void resolved.push(folder)),
			});
			yield* registry.setFolders([a, b]);
			yield* registry.refreshFolder(a);
			yield* Effect.promise(() => writeFile(join(b, ".okfit.local.toml"), BROKEN, "utf8"));
			yield* registry.refreshFolder(b);
			assert.deepStrictEqual(resolved, [a, b]);
		}).pipe(Effect.scoped, Effect.provide(platform)),
	);
});
