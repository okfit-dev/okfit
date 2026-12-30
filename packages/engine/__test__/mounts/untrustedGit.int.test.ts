/**
 * @module-tag int
 */

// A bundle inside a checkout is read from a repository whose own `.git/config` is not trusted: `core.fsmonitor` names a
// program git runs on every index refresh. The engine's read-only git calls run in untrusted mode, so the program never
// runs; the control calls the same `Git` member without the mode and shows the program running, so the test can fail.
// Real git in a temp directory outside the repository, under the kit's `GitFixture` environment.

import { assert, layer } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { changeSince } from "@okfit/engine";
import { DateTime, Effect, FileSystem, Layer, Path } from "effect";
import { asConsumerRepository } from "../../src/provenance/RepositoryGit.js";
import { GitFixtureRewrite } from "../utils/network.js";
import { PlainPlatform } from "../utils/platform.js";

const TestLayer = Layer.mergeAll(Git.layer, GitFixtureRewrite).pipe(Layer.provideMerge(PlainPlatform));

/** A repository holding one committed concept under `okf/`, edited afterwards, whose config runs a marker-writing fsmonitor hook. */
const makeCheckout = (dir: string, marker: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const repo = path.join(dir, "checkout");
		yield* fs.makeDirectory(path.join(repo, "okf"), { recursive: true });
		yield* GitFixture.git(repo, ["init", "-q"]);
		const concept = path.join(repo, "okf", "a.md");
		yield* fs.writeFileString(concept, "---\ntype: note\n---\n\none\n");
		yield* GitFixture.git(repo, ["add", "-A"]);
		yield* GitFixture.git(repo, ["commit", "-q", "-m", "seed"]);
		yield* fs.writeFileString(concept, "---\ntype: note\n---\n\ntwo\n");
		const hook = path.join(dir, `hook-${path.basename(marker)}.sh`);
		yield* fs.writeFileString(hook, `#!/bin/sh\nprintf ran >> '${marker}'\n`);
		yield* fs.chmod(hook, 0o755);
		yield* GitFixture.git(repo, ["config", "core.fsmonitor", hook]);
		return { repo, concept };
	});

layer(TestLayer)("untrusted mode on the engine's read-only git calls", (it) => {
	it.effect("the control: the member called without the mode runs the repository's fsmonitor program", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const git = yield* Git;
			const dir = yield* fs.makeTempDirectoryScoped({ prefix: "okfit-untrusted-" });
			const marker = path.join(dir, "control.marker");
			const { repo } = yield* makeCheckout(dir, marker);
			assert.isFalse(yield* fs.exists(marker));
			yield* git.diffFile(repo, "HEAD", "okf/a.md");
			assert.isTrue(yield* fs.exists(marker), "git must have run the fsmonitor program, or the test proves nothing");
		}),
	);

	it.effect("changeSince reads the diff without running it", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const dir = yield* fs.makeTempDirectoryScoped({ prefix: "okfit-untrusted-" });
			const marker = path.join(dir, "engine.marker");
			const { concept } = yield* makeCheckout(dir, marker);
			// Granted the consumer's trust (the kit's pin form): the pins are what this test proves.
			const result = yield* asConsumerRepository(
				changeSince({ file: concept, at: DateTime.makeUnsafe("2030-01-01T00:00:00Z") }),
			);
			// The read still answered: the edit shows in the diff.
			assert.strictEqual(result._tag, "diff");
			if (result._tag === "diff") assert.include(result.patch, "+two");
			assert.isFalse(yield* fs.exists(marker), "the fsmonitor program ran");
		}),
	);
});
