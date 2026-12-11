import type { Git } from "@effected/git";
import { TreeIdentity } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { AnyCheck } from "@okfit/core";
import { Check, Facts, GitFacts } from "@okfit/core";
import type { Layer } from "effect";
import { Effect, Option } from "effect";
import { ROOT } from "./bundle.js";

/** The repository the working `Git` double answers for: the bundle's parent. */
export const TREE = TreeIdentity.make({ toplevel: "/repo", commonDir: "/repo/.git" });

/**
 * A `Git` double that answers what a revision read asks (`treeIdentity`, `revParse`, `gitDir`) and records every call.
 * `head.value` is what `HEAD` resolves to now: a test moves it to move the git revision.
 */
export const revisionGit = (): {
	readonly layer: Layer.Layer<Git>;
	readonly recorder: ReturnType<typeof GitFixture.recorder>;
	readonly head: { value: string };
} => {
	const recorder = GitFixture.recorder();
	const head = { value: "aaaa" };
	const layer = recorder.layerTest({
		treeIdentity: () => Effect.succeed(Option.some(TREE)),
		revParse: () => Effect.succeed(head.value),
		gitDir: () => Effect.succeed("/repo/.git"),
	});
	return { layer, recorder, head };
};

/**
 * A memoized document check that requires `git`: it asks `GitFacts` for the tree identity and records the file of each
 * run. It reads only the document, so the git revision is what moves it beyond its own text.
 */
export const gitProbe = (runs: Array<string>, id = "git-probe"): AnyCheck =>
	Check.make({
		id,
		codes: ["footnote-undefined"],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		requires: ["git"],
		reads: { document: Facts.Document },
		run: ({ file }) =>
			Effect.gen(function* () {
				const git = yield* GitFacts;
				runs.push(file ?? "");
				yield* git.treeIdentity(ROOT);
				return [];
			}),
	});
