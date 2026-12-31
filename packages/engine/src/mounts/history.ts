import { Git } from "@effected/git";
import { Effect, Option } from "effect";

/**
 * Fetches the rest of the history of a shallow checkout when `HEAD` and the followed branch as last fetched share no
 * commit in it. Each was then fetched alone, as `git submodule update` does for a pin that is not the newest commit, and
 * git would count them as diverged. Nothing is asked of the network in any other case.
 *
 * @remarks
 * Names `url` and an explicit refspec, never the remote `origin`: its `uploadpack` and `fetch` settings are not
 * consulted. The caller runs it in the untrusted mode, as every git call in a checkout.
 *
 * @internal
 */
export const joinHistory = (dir: string, url: string, branch: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const tracking = `refs/remotes/origin/${branch}`;
		if (!(yield* git.isShallow(dir)) || !(yield* git.refExists(dir, tracking))) return;
		if (Option.isSome(yield* git.mergeBaseOption(dir, "HEAD", tracking))) return;
		yield* git.fetch(dir, {
			remote: url,
			ref: `+refs/heads/${branch}:${tracking}`,
			unshallow: true,
			recurseSubmodules: false,
		});
	});
