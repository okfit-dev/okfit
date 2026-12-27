import { Git } from "@effected/git";
import { Effect, Option } from "effect";
import type { CheckoutEntry } from "../config/set.js";
import { inCheckout as untrusted } from "./edits.js";
import { LOCAL_BRANCH } from "./policy.js";
import { REPLAY_PREFIX } from "./publish.js";

/**
 * The branch a checkout follows on `origin`, from what is on disk: the declared `branch`, else `origin/HEAD`, else the
 * checked-out branch unless it is okfit's own. None when none of them names one.
 *
 * @internal
 */
export const followedOffline = (checkout: CheckoutEntry, dir: string) =>
	Effect.gen(function* () {
		if (Option.isSome(checkout.branch)) return Option.some(checkout.branch.value);
		const git = yield* Git;
		const head = yield* git.defaultBranch(dir);
		if (Option.isSome(head)) return head;
		const current = yield* git.currentBranch(dir);
		return Option.isSome(current) && current.value !== LOCAL_BRANCH && !current.value.startsWith(REPLAY_PREFIX)
			? current
			: Option.none<string>();
	}).pipe(untrusted);
