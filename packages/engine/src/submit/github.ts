import type { PullRequestWithMergeState } from "@effected/github";
import {
	BranchRulesSummary,
	CheckRun,
	GitHubClient,
	GitHubRepository,
	PullRequest,
	Repo,
	Ruleset,
} from "@effected/github";
import { Config, Context, Effect, Layer, Option, Redacted, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { SubmitRefusal } from "./policy.js";
import { githubRepoRef } from "./rules.js";

/**
 * One pull request and where it stands: `PullRequest.get` for open, closed or merged, and `PullRequest.mergeState` for
 * the review decision and the merge queue.
 *
 * @public
 */
export type PullRequestState = PullRequestWithMergeState;

/**
 * Where an in-flight pull request stands for a submit: gone (`merged`, `closed`), moving without a human (`queued`,
 * `awaiting-checks`), or waiting for a review (`awaiting-approval`).
 *
 * @public
 */
export type PullRequestStanding = "merged" | "closed" | "queued" | "awaiting-checks" | "awaiting-approval";

/**
 * Classify a pull request for the in-flight check. Pure.
 *
 * @remarks
 * A merge queue entry wins over the review decision: `AWAITING_CHECKS` is `awaiting-checks`, every other queue state
 * `queued`. Out of the queue, `awaiting-approval` needs `reviewDecision` `REVIEW_REQUIRED`; anything else (no review
 * required, approved, changes requested) is `awaiting-checks`, which holds the next submit.
 *
 * @public
 */
export const classify = (state: PullRequestState): PullRequestStanding => {
	if (state.pullRequest.merged) return "merged";
	if (state.pullRequest.state === "closed") return "closed";
	const queue = state.mergeState.mergeQueueEntry;
	if (Option.isSome(queue)) return queue.value.state === "AWAITING_CHECKS" ? "awaiting-checks" : "queued";
	return Option.getOrUndefined(state.mergeState.reviewDecision) === "REVIEW_REQUIRED"
		? "awaiting-approval"
		: "awaiting-checks";
};

/**
 * Where an in-flight pull request stands for `settle`: a {@link PullRequestStanding}, or one of the three standings that
 * each call for a different action: `conflicting` (it conflicts with its base), `check-failed` (a required check
 * failed) and `dequeued` (it fell out of the merge queue).
 *
 * @public
 */
export type SettleStanding = PullRequestStanding | "conflicting" | "check-failed" | "dequeued";

/**
 * The required checks that failed on a pull request's head commit, by sanitized name: one line, at most 80 characters, control and format characters replaced.
 *
 * @public
 */
export interface HeadChecks {
	readonly failedRequired: ReadonlyArray<string>;
}

/**
 * A check's name as okfit may print it: control characters, format characters (bidirectional overrides, zero-width
 * characters) and line and paragraph separators become `?`, so it is one line that reads as it is stored, and at most
 * 80 code points. A check name is repository-controlled text, so nothing else from a check is ever
 * shown. Pure.
 *
 * @public
 */
export const checkName = (raw: string): string =>
	Array.from(raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?"))
		.slice(0, 80)
		.join("");

/**
 * Classify a pull request for `settle`. Pure; {@link classify} is unchanged and answers the in-flight check.
 *
 * @remarks
 * In order: merged, closed, a merge queue entry (`AWAITING_CHECKS` is `awaiting-checks`, any other state `queued`), a
 * `DIRTY` merge state (`conflicting`), a failed required check (`check-failed`), a required review
 * (`awaiting-approval`), a `CLEAN` pull request with no auto-merge request when `wantsAutoMerge` (`dequeued`), and
 * otherwise `awaiting-checks`.
 *
 * @public
 */
export const classifyForSettle = (
	state: PullRequestState,
	checks: HeadChecks,
	wantsAutoMerge: boolean,
): SettleStanding => {
	if (state.pullRequest.merged) return "merged";
	if (state.pullRequest.state === "closed") return "closed";
	const { mergeState } = state;
	if (Option.isSome(mergeState.mergeQueueEntry)) {
		return mergeState.mergeQueueEntry.value.state === "AWAITING_CHECKS" ? "awaiting-checks" : "queued";
	}
	if (mergeState.mergeStateStatus === "DIRTY") return "conflicting";
	if (checks.failedRequired.length > 0) return "check-failed";
	if (Option.getOrUndefined(mergeState.reviewDecision) === "REVIEW_REQUIRED") return "awaiting-approval";
	if (wantsAutoMerge && mergeState.mergeStateStatus === "CLEAN" && Option.isNone(mergeState.autoMergeRequest)) {
		return "dequeued";
	}
	return "awaiting-checks";
};

const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required"]);

const nonEmpty = (text: string): Option.Option<Redacted.Redacted<string>> => {
	const trimmed = text.trim();
	return trimmed === "" ? Option.none() : Option.some(Redacted.make(trimmed));
};

const fromEnv = (name: string) =>
	Config.option(Config.String(name)).pipe(
		Effect.map(Option.flatMap(nonEmpty)),
		Effect.orElseSucceed(() => Option.none<Redacted.Redacted<string>>()),
	);

/** `gh auth token`: its stdout when it exits 0, none when gh is missing, logged out or slow. */
const fromGh = Effect.gen(function* () {
	const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
	const handle = yield* spawner.spawn(
		ChildProcess.make("gh", ["auth", "token"], { stdin: "ignore", stderr: "ignore" }),
	);
	const [text, code] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode], {
		concurrency: "unbounded",
	});
	return code === 0 ? nonEmpty(text) : Option.none<Redacted.Redacted<string>>();
}).pipe(
	Effect.scoped,
	Effect.timeoutOption("10 seconds"),
	Effect.map(Option.flatten),
	Effect.orElseSucceed(() => Option.none<Redacted.Redacted<string>>()),
);

/**
 * The token a submit talks to GitHub with: `injected` (a GitHub App's, slice 5), else `GH_TOKEN`, else `GITHUB_TOKEN`
 * (both through the ambient `ConfigProvider`), else what `gh auth token` prints. An empty value counts as unset. None
 * at all is a {@link SubmitRefusal} `no-token` whose `checkout` is empty, for the caller to fill.
 *
 * @remarks
 * The token is only ever held as a `Redacted`; no message, error or log line carries its value.
 *
 * @public
 */
export const resolveToken = (
	injected: Option.Option<Redacted.Redacted<string>>,
): Effect.Effect<Redacted.Redacted<string>, SubmitRefusal, ChildProcessSpawner.ChildProcessSpawner> =>
	Effect.gen(function* () {
		for (const source of [
			Effect.succeed(Option.flatMap(injected, (token) => nonEmpty(Redacted.value(token)))),
			fromEnv("GH_TOKEN"),
			fromEnv("GITHUB_TOKEN"),
			fromGh,
		]) {
			const token = yield* source;
			if (Option.isSome(token)) return token.value;
		}
		return yield* new SubmitRefusal({
			checkout: "",
			code: "no-token",
			message:
				"no GitHub token: set GH_TOKEN or GITHUB_TOKEN, or sign in with `gh auth login`; the token is never printed",
		});
	});

/**
 * The checks classic branch protection requires on `branch`, which the rules API leaves out. Read from the branch
 * itself, since the protection endpoints need an administrator. A branch that cannot be read, or gives no answer within
 * three seconds, names none: the limit is shorter than the one on the whole read, so the checks the rulesets require
 * are still judged.
 */
const classicChecks = (branch: string) =>
	Effect.gen(function* () {
		const { owner, repo } = yield* Repo;
		const data = yield* (yield* GitHubClient).request("GET /repos/{owner}/{repo}/branches/{branch}", {
			owner,
			repo,
			branch,
		});
		// GitHub's description says `protection` is always there; an unprotected branch may come without it.
		return (data.protection as typeof data.protection | undefined)?.required_status_checks?.contexts ?? [];
	}).pipe(
		Effect.timeout("3 seconds"),
		Effect.orElseSucceed((): ReadonlyArray<string> => []),
	);

/**
 * How a submit reaches GitHub: the client and pull request services for a token. The live layer authenticates
 * `GitHubClient` with the token; a test swaps the whole service for recorded or in-memory doubles.
 *
 * @public
 */
export class SubmitGitHub extends Context.Service<
	SubmitGitHub,
	{
		/** The client and pull request services for `token`. Build it once per run. */
		readonly connect: (token: Redacted.Redacted<string>) => Layer.Layer<GitHubClient | PullRequest>;
		/**
		 * The required checks of pull request `pr` (by a ruleset or by classic branch protection) whose latest run on `headSha` failed, timed out, was cancelled or needs
		 * an action, as sanitized names. Runs with the services `connect` built and a `Repo`. Never fails: a typed read
		 * failure, or no answer within ten seconds, is `{ failedRequired: [] }`. A defect is a bug and is not hidden.
		 */
		readonly headChecks: (
			pr: number,
			headSha: string,
		) => Effect.Effect<HeadChecks, never, GitHubClient | PullRequest | Repo>;
	}
>()("okfit/SubmitGitHub") {
	/** The live services over `GitHubClient.layerFromToken`, sending requests through the global `fetch`. */
	static readonly layer: Layer.Layer<SubmitGitHub> = Layer.succeed(this)({
		connect: (token) =>
			PullRequest.layer.pipe(
				Layer.provideMerge(GitHubClient.layerFromToken({ token })),
				Layer.provide(FetchHttpClient.layer),
			),
		headChecks: (pr, headSha) =>
			Effect.gen(function* () {
				// The required names come from the pull request's base branch: its rulesets, and its classic protection.
				const { base } = yield* (yield* PullRequest).get(pr);
				const [rules, classic] = yield* Effect.all([(yield* Ruleset).branchRules(base), classicChecks(base)], {
					concurrency: 2,
				});
				const required = [...BranchRulesSummary.fromRules(rules).requiredChecks, ...classic];
				if (required.length === 0) return { failedRequired: [] };
				const runs = yield* (yield* CheckRun).list(headSha, { filter: "latest" });
				const failed = runs
					.filter((run) => required.includes(run.name) && run.conclusion != null && FAILED.has(run.conclusion))
					.map((run) => checkName(run.name));
				return { failedRequired: [...new Set(failed)] };
			}).pipe(
				Effect.provide(Layer.mergeAll(Ruleset.layer, CheckRun.layer)),
				Effect.timeoutOption("10 seconds"),
				Effect.map(Option.getOrElse((): HeadChecks => ({ failedRequired: [] }))),
				Effect.catch(() => Effect.succeed<HeadChecks>({ failedRequired: [] })),
			),
	});
}

/**
 * Whether GitHub says the repository `repo` (a normalised identity, `github.com/owner/name`) is public.
 * Fails closed: another host, a private or internal repository, an answer that is not plainly public (a body that is
 * not an object included), a failed call and no answer within `timeoutMillis` (default 2000) are all `false`.
 *
 * @internal
 */
export const isPublicRepository = (repo: string, timeoutMillis = 2000): Effect.Effect<boolean, never, GitHubClient> =>
	Option.match(githubRepoRef(repo), {
		onNone: () => Effect.succeed(false),
		onSome: (ref) =>
			Effect.gen(function* () {
				// The kit answers public only when both `visibility` and `private` say so; anything else fails or answers
				// private or internal, and the recovery below turns every failure into "not public".
				return (yield* (yield* GitHubRepository).visibility) === "public";
			}).pipe(
				Effect.provide(GitHubRepository.layer),
				Repo.provide(ref),
				Effect.timeoutOption(timeoutMillis),
				Effect.map(Option.getOrElse(() => false)),
				Effect.orElseSucceed(() => false),
			),
	});
