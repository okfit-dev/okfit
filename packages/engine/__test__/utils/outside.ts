import type { Git } from "@effected/git";
import { GitCommandError, GitStamp, TreeIdentity } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { AnyCheck } from "@okfit/core";
import { Check, Facts, GitFacts } from "@okfit/core";
import type { Layer } from "effect";
import { Effect, Option } from "effect";
import { ROOT } from "./bundle.js";

/** The repository the working `Git` double answers for: the bundle's parent. */
export const TREE = TreeIdentity.make({ toplevel: "/repo", commonDir: "/repo/.git" });

/**
 * A `Git` double that answers what a revision read asks (`treeIdentity`, `stamp`) and records every call.
 * `head.value` is what `HEAD` resolves to now: a test moves it to move the git revision.
 */
export const revisionGit = (): {
	readonly layer: Layer.Layer<Git>;
	readonly recorder: ReturnType<typeof GitFixture.recorder>;
	readonly head: { value: string };
	/** While `value` is true, git cannot answer: the revision read fails the way a git that is missing or broken would. */
	readonly down: { value: boolean };
	/** The paths `untrackedFiles` answers now: a test adds one as a file is created, with `HEAD` and the index as they were. */
	readonly untracked: Array<string>;
} => {
	const recorder = GitFixture.recorder();
	const head = { value: "aaaa" };
	const down = { value: false };
	const untracked: Array<string> = [];
	const layer = recorder.layerTest({
		untrackedFiles: () => Effect.sync(() => [...untracked]),
		treeIdentity: () =>
			down.value
				? Effect.fail(new GitCommandError({ args: ["rev-parse"], cwd: ROOT, stderr: "git is down", kind: "failed" }))
				: Effect.succeed(Option.some(TREE)),
		stamp: () => Effect.sync(() => GitStamp.make({ head: head.value })),
	});
	return { layer, recorder, head, down, untracked };
};

/**
 * A memoized document check that requires `git`: it asks `GitFacts` for the tree identity and records the file of each
 * run. It reads only the document, so the git revision is what moves it beyond its own text. `asks` says for which files
 * it asks git at all (every file by default): a run that asks nothing depends on no git revision.
 */
export const gitProbe = (
	runs: Array<string>,
	id = "git-probe",
	asks: (file: string) => boolean = () => true,
): AnyCheck =>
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
				if (asks(file ?? "")) yield* git.treeIdentity(ROOT);
				return [];
			}),
	});

/**
 * A memoized document check that requires `git` and `disk` and reads what the work tree holds: it records the untracked
 * paths each run saw, in the order the runs went.
 */
export const worktreeProbe = (seen: Array<ReadonlyArray<string>>): AnyCheck =>
	Check.make({
		id: "worktree-probe",
		codes: ["footnote-undefined"],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		requires: ["git", "disk"],
		reads: { document: Facts.Document },
		run: () =>
			Effect.gen(function* () {
				const git = yield* GitFacts;
				seen.push(yield* git.untrackedFiles(ROOT));
				return [];
			}),
	});

/**
 * {@link gitProbe} that answers `[]` when git cannot answer instead of failing its run: the result it stores is then a
 * success made at whatever git revision was read, which is the case a failed run does not already settle.
 */
export const tolerantGitProbe = (runs: Array<string>, id = "git-probe"): AnyCheck =>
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
				yield* git.treeIdentity(ROOT).pipe(Effect.ignore);
				return [];
			}),
	});
