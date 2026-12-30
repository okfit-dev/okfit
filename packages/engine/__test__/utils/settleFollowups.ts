import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Git, GitCommandError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, Layer } from "effect";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { InFlightRecord } from "../../src/submit/index.js";
import { testEnv } from "./configEnv.js";
import { GitFixtureRewrite } from "./network.js";
import { TestPlatform } from "./platform.js";
import type { SettleWorld } from "./settleWorld.js";
import { NOTE } from "./submitWorld.js";

/**
 * While `on`, a push runs and then reports failure, and the next `failedReads` fetches of an `okf/` branch fail typed.
 * `reads` counts the fetches of an `okf/` branch asked for after such a push, and `next` runs between the push and its
 * failure: what someone else does to the remote. A file's tests share it: each resets it whole.
 */
export const lostAck = {
	on: false,
	failedReads: 0,
	reads: 0,
	pushed: false,
	next: Effect.void as Effect.Effect<unknown>,
};

const hungUp = (command: string, cwd: string) =>
	new GitCommandError({
		kind: "failed",
		args: [command],
		cwd,
		exitCode: 128,
		stderr: "fatal: the remote end hung up unexpectedly",
	});

/** `submitPlatform` with `Git.push` and `Git.fetch` wrapped by {@link lostAck}. */
export const lostAckPlatform = Layer.mergeAll(
	Layer.effect(
		Git,
		Effect.gen(function* () {
			const git = yield* Git;
			return Git.of({
				...git,
				push: (cwd, options) =>
					lostAck.on
						? git.push(cwd, options).pipe(
								Effect.tap(() =>
									Effect.sync(() => {
										lostAck.pushed = true;
									}),
								),
								Effect.andThen(Effect.suspend(() => lostAck.next)),
								Effect.andThen(Effect.fail(hungUp("push", cwd))),
							)
						: git.push(cwd, options),
				fetch: (cwd, options) =>
					Effect.suspend(() => {
						if (!lostAck.on || !lostAck.pushed || !options.ref.includes("refs/heads/okf/"))
							return git.fetch(cwd, options);
						lostAck.reads++;
						return lostAck.reads <= lostAck.failedReads ? Effect.fail(hungUp("fetch", cwd)) : git.fetch(cwd, options);
					}),
			});
		}),
	).pipe(Layer.provide(Git.layer)),
	GitHistory.layer,
	GitFixtureRewrite,
	InFlightRecord.layer,
).pipe(Layer.provideMerge(testEnv), Layer.provideMerge(TestPlatform));

/**
 * The tree and branch a run killed during a replay leaves: a registered worktree on `okfit-submit/<topic>`, or with
 * `detached` one killed before it made the branch. Its path.
 */
export const plantLeftover = (
	world: SettleWorld,
	topic: string,
	over: { readonly tree?: string; readonly detached?: boolean } = {},
) =>
	Effect.gen(function* () {
		const tree = over.tree ?? join(world.dir, "okfit-submit-Ab12Cd", "tree");
		mkdirSync(dirname(tree), { recursive: true });
		yield* GitFixture.git(world.checkout, ["worktree", "add", "-q", "--detach", tree, "origin/main"]);
		if (over.detached !== true) yield* GitFixture.git(tree, ["checkout", "-q", "-b", `okfit-submit/${topic}`]);
		return tree;
	});

/** One commit on a leftover's branch with `message`; `file` names what it adds. */
export const commitIn = (tree: string, message: string, file = "beta/left.md") =>
	Effect.gen(function* () {
		writeFileSync(join(tree, file), NOTE("\n\nLeft."));
		yield* GitFixture.git(tree, ["add", "-A"]);
		yield* GitFixture.git(tree, ["commit", "-q", "-m", message]);
	});
