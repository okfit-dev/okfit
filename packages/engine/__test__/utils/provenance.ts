import type { CommitLogEntry } from "@effected/git";
import { Git, GitCommandError, GitStamp, TreeIdentity } from "@effected/git";
import { DateTime, Effect, Layer, Option } from "effect";
import { GitHistory } from "../../src/provenance/GitHistory.js";

/** The instant the scripted history's one commit was made: no concept stamped with another instant matches it. */
export const COMMITTED_AT = "2026-06-01T08:00:00Z";

/** A concept stamped at an instant that is not {@link COMMITTED_AT}, with no recorded digest: tier 2 reports it. */
export const unmigratedConcept = (title: string, at = "2020-01-01T00:00:00Z"): string =>
	`---\ntype: Module\ntitle: ${title}\ngenerated:\n  by: human:okfit-test\n  at: ${at}\n---\n\n# ${title}\n\nBody.\n`;

/** A concept whose recorded body digest is not its body's: tier 1 reports it, with no git call. */
export const digestDriftedConcept = (title: string): string =>
	`---\ntype: Module\ntitle: ${title}\ngenerated:\n  by: human:okfit-test\n  at: ${COMMITTED_AT}\nx-okfit-integrity:\n  generated:\n    body: 0123456789abcdef\n---\n\n# ${title}\n\nBody.\n`;

/** How often the scripted git history was asked for a path's log. */
export interface HistoryCalls {
	count: number;
	/** How many of the first `Git.log` calls fail (a transient `index.lock`, a timeout); counted in `count` too. */
	failFirst?: number;
	/** When given, the repository-relative path of every `Git.show` read is appended. */
	shown?: Array<string>;
}

/** The one commit every path of {@link committedTree} has. */
const COMMIT = {
	sha: "0123456789abcdef0123456789abcdef01234567",
	authoredAt: DateTime.makeUnsafe(COMMITTED_AT),
	committedAt: DateTime.makeUnsafe(COMMITTED_AT),
	authorName: "Author",
	authorEmail: "author@example.com",
};

/**
 * `Git` and `GitHistory` doubles over a committed tree: the repository is `/repo`, HEAD holds the text `seed` holds
 * at each path, and every path has one commit at {@link COMMITTED_AT}. `calls.count` counts the history reads the git tier
 * makes of `Git.log` (the engine's check asks `GitFacts`, which is the kit's `Git`), and `GitHistory` answers the same
 * log for the callers that read it.
 */
export const committedTree = (
	seed: Readonly<Record<string, string>>,
	calls: HistoryCalls,
): { readonly git: Layer.Layer<Git>; readonly history: Layer.Layer<GitHistory> } => ({
	git: Git.layerTest({
		repoRoot: () => Effect.succeed("/repo"),
		// Both the revision read and the git tier ask: the repository is `/repo`, `HEAD` never moves, and there is no index file.
		treeIdentity: () => Effect.succeed(Option.some(TreeIdentity.make({ toplevel: "/repo", commonDir: "/repo/.git" }))),
		stamp: () => Effect.succeed(GitStamp.make({ head: COMMIT.sha })),
		show: (_cwd: string, _ref: string, file: string) =>
			Effect.suspend(() => {
				calls.shown?.push(file);
				return Effect.succeed(Option.fromNullishOr(seed[`/repo/${file}`]));
			}),
		log: (_cwd, options) =>
			Effect.suspend(() => {
				calls.count += 1;
				if (calls.count <= (calls.failFirst ?? 0))
					return Effect.fail(
						new GitCommandError({
							kind: "failed",
							args: ["log"],
							cwd: "/repo",
							stderr: "fatal: Unable to create index.lock\n",
							detail: "fatal: Unable to create index.lock\n",
						}),
					);
				return Effect.succeed([{ ...COMMIT, paths: options?.paths ?? [] }] as unknown as ReadonlyArray<CommitLogEntry>);
			}),
	}),
	history: Layer.succeed(GitHistory, {
		pathLog: (_root: string, file: string) => Effect.succeed([{ ...COMMIT, path: file }]),
	} as unknown as GitHistory["Service"]),
});
