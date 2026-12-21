import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LspUri } from "@effected/lsp";
import { ProfileResolver } from "@okfit/engine";
import { Effect, Layer, Option } from "effect";
import { URI_OPTIONS } from "../../src/convert/platform.js";
import type { Published } from "../utils/harness.js";
import { makeServeHarness } from "../utils/harness.js";
import { fileNaming } from "../utils/hostileProfile.js";
import { testPlatform } from "../utils/platform.js";

// A finding of a profile's check names a file, and the server publishes it on that file's document. A profile is
// third-party code, so a file that is no place inside the bundle must never become a document the server publishes on.

const OPEN = "okf/modules/alpha.md";

/** The fixture served under a profile `hx` whose check reports on `files`, initialized, with `OPEN` open. */
const serving = (files: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const platform = Layer.mergeAll(testPlatform(), ProfileResolver.layer({ builtins: [fileNaming(files)] }));
		const h = yield* makeServeHarness({ platform });
		yield* Effect.promise(() => appendFile(join(h.root, ".okfit.toml"), '\n[bundle]\nprofile = "hx"\n'));
		yield* h.initialize;
		yield* h.open(OPEN);
		return h;
	});

const ofCheck = (publish: Published) => publish.diagnostics.filter((diagnostic) => diagnostic.code === "hx/c");

describe("a profile finding's file in the editor", () => {
	it.live(
		"publishes on no document outside the bundle, and says so on the bundle's index",
		() =>
			Effect.gen(function* () {
				const h = yield* serving(["../../outside.md", "modules/alpha.md"]);
				// The one failure is bundle-level: it lands on the root index.
				const index = yield* h.drainUntil(
					(publish) => publish.uri === h.uriOf("okf/index.md") && ofCheck(publish).length > 0,
					"20 seconds",
				);
				assert.include(String(ofCheck(index)[0]?.message), "no place in the bundle");
				const bundleRoot = `${join(h.root, "okf")}/`;
				for (const publish of [index, ...(yield* h.drainPublished)]) {
					const path = LspUri.toPath(publish.uri, URI_OPTIONS);
					assert.isTrue(Option.isSome(path) && path.value.startsWith(bundleRoot), publish.uri);
					// The check's findings are one failure, so not even the finding on a good file is published.
					if (publish.uri !== h.uriOf("okf/index.md")) assert.lengthOf(ofCheck(publish), 0, publish.uri);
				}
			}),
		60_000,
	);

	it.live(
		"control: the same check naming only places inside the bundle publishes on them",
		() =>
			Effect.gen(function* () {
				const h = yield* serving(["modules/alpha.md"]);
				const alpha = yield* h.drainUntil(
					(publish) => publish.uri === h.uriOf(OPEN) && ofCheck(publish).length > 0,
					"20 seconds",
				);
				assert.lengthOf(ofCheck(alpha), 1);
			}),
		60_000,
	);
});
