import { Git, GitCommandError } from "@effected/git";
import { GitHistory } from "@okfit/profiles";
import { Effect, Layer } from "effect";
import { InFlightRecord } from "../../src/submit/index.js";
import { testEnv } from "./configEnv.js";
import { GitFixtureRewrite } from "./network.js";
import { TestPlatform } from "./platform.js";

/**
 * While `on`, a push runs and then reports failure, and the next `failedReads` fetches of an `okf/` branch fail typed.
 * `reads` counts the fetches of an `okf/` branch asked for after such a push. A file's tests share it: each resets it whole.
 */
export const lostAck = { on: false, failedReads: 0, reads: 0, pushed: false };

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
