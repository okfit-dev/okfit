/**
 * @module-tag int
 */

// `Derivation.generatedAt` reads a concept's history from the repository the concept sits in, which can be a declared
// checkout whose own `.git/config` is not trusted. Every git spawn it makes, `GitHistory.pathLog`'s `git log` included,
// runs in untrusted mode. `core.fsmonitor` does not fire on a log or a blob read, so the proof is read from git's trace2
// log: a spawn in the mode carries `-c core.fsmonitor=false`, and the control (the same `GitHistory.pathLog` called
// without the mode) does not. Real git in a temp directory outside the repository, under the kit's `GitFixture`.

import { NodeServices } from "@effect/platform-node";
import { assert, layer } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, FileSystem, Layer, Path } from "effect";
import { Derivation } from "../../src/provenance/Derivation.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { isUntrusted, subcommand, traced } from "../utils/spawnTrace.js";

const TestLayer = Layer.mergeAll(Git.layer, GitHistory.layer, GitFixture.layer).pipe(
	Layer.provideMerge(NodeServices.layer),
);

layer(TestLayer)("untrusted mode on Derivation.generatedAt's git reads", (it) => {
	it.effect("every spawn, the history log included, runs in the mode; the control does not", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const history = yield* GitHistory;
			const dir = yield* fs.makeTempDirectoryScoped({ prefix: "okfit-untrusted-" });
			const repo = yield* fs.realPath(dir);
			const file = path.join(repo, "a.md");
			yield* GitFixture.git(repo, ["init", "-q"]);
			yield* fs.writeFileString(file, "---\ntype: Module\n---\n\none\n");
			yield* GitFixture.git(repo, ["add", "-A"]);
			yield* GitFixture.git(repo, ["commit", "-q", "-m", "one"]);
			yield* fs.writeFileString(file, "---\ntype: Module\n---\n\ntwo\n");
			yield* GitFixture.git(repo, ["add", "-A"]);
			yield* GitFixture.git(repo, ["commit", "-q", "-m", "two"]);

			// The control: the same history call without the mode carries no override.
			const control = yield* traced(repo, history.pathLog(repo, "a.md"));
			assert.isAbove(control.spawns.length, 0);
			assert.deepStrictEqual(control.spawns.filter(isUntrusted), []);

			const { result, spawns } = yield* traced(repo, Derivation.generatedAt({ file }));
			assert.strictEqual(result._tag, "committed");
			const subs = spawns.map(subcommand);
			for (const expected of ["rev-parse", "show", "log"]) assert.include(subs, expected);
			assert.deepStrictEqual(
				spawns.filter((argv) => !isUntrusted(argv)).map(subcommand),
				[],
				"a read ran outside the mode",
			);
		}),
	);
});
