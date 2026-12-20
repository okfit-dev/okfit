import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { copyMountedSetProject } from "./utils/fixtureProject.js";
import { makeHarness } from "./utils/harness.js";
import { RLO, TAG_A, UNSAFE, stringsOf } from "./utils/unsafeText.js";

describe("the own bundle's name when its directory is hostile (#581)", () => {
	it.effect("is shown cleaned, and a client that passes that name back reaches the bundle", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const hostile = `okf${RLO}${TAG_A}`;
			renameSync(`${root}/okf`, `${root}/${hostile}`);
			const config = `${root}/.config/okfit.toml`;
			writeFileSync(config, readFileSync(config, "utf8").replace('path = "okf"', `path = "${hostile}"`));
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			const listed = yield* harness.callTool("list_bundles", {});
			assert.notOk(listed.isError, listed.content[0]?.text);
			const strings = stringsOf(listed.structuredContent);
			// control: the own bundle is listed, under the name its directory has without the hidden characters
			assert.isTrue(strings.includes("okf"));
			for (const text of strings) assert.notMatch(text, UNSAFE);
			const named = yield* harness.callTool("list_concepts", { bundle: "okf" });
			assert.notOk(named.isError, named.content[0]?.text);
			assert.strictEqual((named.structuredContent as { bundle: string }).bundle, "okf");
			assert.isAbove((named.structuredContent as { total: number }).total, 0);
		}).pipe(Effect.scoped),
	);
});
