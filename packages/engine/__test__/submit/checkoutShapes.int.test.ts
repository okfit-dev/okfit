/**
 * @module-tag int
 */

// Checkouts and knowledge repositories of another shape than a full clone with a root okfit.toml.
//
// A submodule holds one commit of history: the one the project pins. When the followed branch has moved on since, the
// two were fetched apart and share no commit, so git cannot tell that the pin is simply older. A submit has to.

import { rmSync } from "node:fs";
import { assert, layer } from "@effect/vitest";
import { GitFixture } from "@effected/git/testing";
import { Effect } from "effect";
import { submitCheckouts } from "../../src/submit/index.js";
import { networkUrl } from "../utils/network.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, submitPlatform } from "../utils/submitWorld.js";

layer(submitPlatform)("submitCheckouts, other shapes", (it) => {
	it.effect(
		"one commit of history, behind the followed branch: the change is submitted, and only it is a local commit",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld("");
				rmSync(world.checkout, { recursive: true });
				yield* GitFixture.git(world.consumer, ["clone", "-q", "--depth", "1", world.remote.url, world.checkout]);
				yield* GitFixture.git(world.checkout, ["remote", "set-url", "origin", networkUrl(world.remote.url)]);
				const pin = yield* GitFixture.git(world.checkout, ["rev-parse", "HEAD"]);
				yield* world.remote.push({ "alpha/second.md": NOTE("") }, "second");
				yield* world.remote.push({ "alpha/third.md": NOTE("") }, "third");
				// As `git submodule update` does for a pin that is not the newest commit: the newest is there too, alone.
				yield* GitFixture.git(world.checkout, [
					"fetch",
					"-q",
					"--depth",
					"1",
					world.remote.url,
					"+refs/heads/main:refs/remotes/origin/main",
				]);
				assert.strictEqual(yield* world.localCommits, 1, "the control: git counts the pin as a commit of its own");
				yield* world.write("alpha/idea.md", NOTE("\n\nMore."));

				const outcomes = yield* submitCheckouts(yield* world.set, optionsFor("fix-a"));
				assert.deepStrictEqual(
					outcomes.map((outcome) => outcome._tag),
					["Submitted"],
					JSON.stringify(outcomes),
				);
				assert.strictEqual(yield* world.localCommits, 1);
				// The history between the pin and the branch is there now, so the two compare as they are.
				assert.strictEqual(yield* GitFixture.git(world.checkout, ["merge-base", pin, "origin/main"]), pin);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a repository that keeps its config in .config is submitted to by it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld("", { config: ".config/okfit.toml" });
			yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
			const outcomes = yield* submitCheckouts(yield* world.set, optionsFor("fix-a"));
			assert.deepStrictEqual(
				outcomes.map((outcome) => outcome._tag),
				["Submitted"],
				JSON.stringify(outcomes),
			);
		}).pipe(Effect.provide(github.layer));
	});
});
