// The GitHub half of a submit: where an in-flight pull request stands, and which token the submit uses. The token
// order is injected, GH_TOKEN, GITHUB_TOKEN, then `gh auth token`; the env doubles are ConfigProviders and gh is a
// fake spawner, so nothing reads the real environment or runs the real gh.
import { assert, describe, it } from "@effect/vitest";
import { GitHubClient, GitHubFixtures, PullRequest, Repo, RepoRef } from "@effected/github";
import { Cause, ConfigProvider, Effect, Exit, Fiber, Layer, Option, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { SubmitGitHub, isPublicRepository } from "../../src/submit/github.js";
import type { PullRequestState } from "../../src/submit/index.js";
import { checkName, classify, classifyForSettle, resolveToken } from "../../src/submit/index.js";
import { fakePulls, fakeSpawner, mergeState, pullRequest } from "../utils/submit.js";

const state = (
	over: Parameters<typeof pullRequest>[0],
	standing: Parameters<typeof mergeState>[1] = {},
): PullRequestState => ({ pullRequest: pullRequest(over), mergeState: mergeState(1, standing) });

describe("classify", () => {
	it("a merged pull request is merged, whatever its queue says", () => {
		assert.strictEqual(classify(state({ state: "closed", merged: true }, { queue: "QUEUED" })), "merged");
	});

	it("a closed, unmerged pull request is closed", () => {
		assert.strictEqual(classify(state({ state: "closed" }, { review: "REVIEW_REQUIRED" })), "closed");
	});

	it("a queue entry awaiting checks is awaiting-checks", () => {
		assert.strictEqual(classify(state({}, { queue: "AWAITING_CHECKS" })), "awaiting-checks");
	});

	it("every other queue state is queued, even when a review is still required", () => {
		for (const queue of ["QUEUED", "LOCKED", "MERGEABLE", "UNMERGEABLE"] as const) {
			assert.strictEqual(classify(state({}, { queue, review: "REVIEW_REQUIRED" })), "queued", queue);
		}
	});

	it("out of the queue, a required review is awaiting-approval", () => {
		assert.strictEqual(classify(state({}, { review: "REVIEW_REQUIRED" })), "awaiting-approval");
	});

	it("out of the queue, no review, approved or changes requested is awaiting-checks", () => {
		assert.strictEqual(classify(state({})), "awaiting-checks");
		assert.strictEqual(classify(state({}, { review: "APPROVED" })), "awaiting-checks");
		assert.strictEqual(classify(state({}, { review: "CHANGES_REQUESTED" })), "awaiting-checks");
	});
});

describe("classifyForSettle", () => {
	const none = { failedRequired: [] };
	const failed = { failedRequired: ["Validate"] };

	const table: ReadonlyArray<{
		readonly name: string;
		readonly over?: Parameters<typeof pullRequest>[0];
		readonly standing?: Parameters<typeof mergeState>[1];
		readonly checks?: { readonly failedRequired: ReadonlyArray<string> };
		readonly wants?: boolean;
		readonly expected: string;
	}> = [
		{ name: "merged", over: { state: "closed", merged: true }, standing: { queue: "QUEUED" }, expected: "merged" },
		{ name: "closed", over: { state: "closed" }, standing: { status: "DIRTY" }, expected: "closed" },
		{
			name: "a queue entry awaiting checks",
			standing: { queue: "AWAITING_CHECKS", status: "DIRTY" },
			checks: failed,
			expected: "awaiting-checks",
		},
		{
			name: "any other queue entry wins over a conflict, a failed check and a review",
			standing: { queue: "QUEUED", status: "DIRTY", review: "REVIEW_REQUIRED" },
			checks: failed,
			expected: "queued",
		},
		{ name: "a conflict", standing: { status: "DIRTY" }, expected: "conflicting" },
		{
			name: "a conflict beats a failed check",
			standing: { status: "DIRTY" },
			checks: failed,
			expected: "conflicting",
		},
		{ name: "a failed required check", standing: { status: "BLOCKED" }, checks: failed, expected: "check-failed" },
		{
			name: "a failed check beats a required review",
			standing: { review: "REVIEW_REQUIRED" },
			checks: failed,
			expected: "check-failed",
		},
		{ name: "a required review", standing: { review: "REVIEW_REQUIRED" }, expected: "awaiting-approval" },
		{
			name: "clean, no auto-merge, wanted: dequeued",
			standing: { status: "CLEAN" },
			wants: true,
			expected: "dequeued",
		},
		{
			name: "clean, no auto-merge, not wanted",
			standing: { status: "CLEAN" },
			wants: false,
			expected: "awaiting-checks",
		},
		{
			name: "clean with auto-merge on, wanted",
			standing: { status: "CLEAN", autoMerge: true },
			wants: true,
			expected: "awaiting-checks",
		},
		{ name: "unknown", standing: { status: "UNKNOWN" }, wants: true, expected: "awaiting-checks" },
	];

	for (const row of table) {
		it(row.name, () => {
			assert.strictEqual(
				classifyForSettle(state(row.over ?? {}, row.standing), row.checks ?? none, row.wants ?? false),
				row.expected,
			);
		});
	}
});

describe("checkName", () => {
	it("is one line of at most 80 characters, control characters replaced", () => {
		const name = checkName(`a\nb\u0007${"x".repeat(200)}`);
		assert.strictEqual(name.length, 80);
		assert.strictEqual(name.slice(0, 5), "a?b?x");
		assert.notMatch(name, /\p{Cc}/u);
	});

	it("leaves an ordinary name alone", () => {
		assert.strictEqual(checkName("Validate / lint"), "Validate / lint");
	});

	it("replaces format characters: a bidirectional override and a zero-width space", () => {
		const name = checkName("lint\u202Etxt.exe\u200Bok");
		assert.strictEqual(name, "lint?txt.exe?ok");
		assert.notMatch(name, /\p{Cf}/u);
	});
});

describe("SubmitGitHub.headChecks", () => {
	const RULES = "GET /repos/{owner}/{repo}/rules/branches/{branch}";
	const RUNS = "GET /repos/{owner}/{repo}/commits/{ref}/check-runs";
	const origin = { ruleset_id: 1, ruleset_source: "o/kb", ruleset_source_type: "Repository" };
	const required = (...contexts: ReadonlyArray<string>) => ({
		type: "required_status_checks",
		...origin,
		parameters: {
			strict_required_status_checks_policy: false,
			required_status_checks: contexts.map((context) => ({ context })),
		},
	});
	const BRANCH = "GET /repos/{owner}/{repo}/branches/{branch}";
	/** A branch as GitHub answers it: with classic protection requiring `contexts`, or with none. */
	const branch = (...contexts: ReadonlyArray<string>) => ({
		name: "main",
		protected: contexts.length > 0,
		protection: { enabled: contexts.length > 0, required_status_checks: { contexts, checks: [] } },
	});
	const run = (name: string, conclusion: string | null) => ({
		id: 1,
		name,
		status: conclusion === null ? "in_progress" : "completed",
		conclusion,
		head_sha: "a".repeat(40),
	});

	const read = (
		paginate: NonNullable<Parameters<typeof GitHubClient.layerFixture>[0]["paginate"]>,
		pullsLayer?: Layer.Layer<PullRequest>,
		request: Readonly<Record<string, unknown>> = { [BRANCH]: branch() },
	) => {
		const pulls = fakePulls();
		pulls.pulls.set(1, { info: pullRequest({ number: 1, base: "main" }), standing: {} });
		return Effect.gen(function* () {
			const access = yield* SubmitGitHub;
			return yield* access.headChecks(1, "a".repeat(40));
		}).pipe(
			Effect.provide(SubmitGitHub.layer),
			Effect.provide(pullsLayer ?? pulls.layer),
			Effect.provide(GitHubClient.layerFixture({ paginate, request })),
			Repo.provide(RepoRef.make({ owner: "o", repo: "kb" })),
		);
	};

	it.effect("names the required checks whose latest run failed, sanitized, and no others", () =>
		Effect.gen(function* () {
			const checks = yield* read({
				[RULES]: [required("Validate", "Lint\nline", "Test", "Build")],
				[RUNS]: [
					run("Validate", "failure"),
					run("Lint\nline", "timed_out"),
					run("Test", "success"),
					run("Build", null),
					run("Docs", "failure"),
				],
			});
			assert.deepStrictEqual(checks, { failedRequired: ["Validate", "Lint?line"] });
		}),
	);

	it.effect("a check only classic branch protection requires counts, once with one a ruleset requires too", () =>
		Effect.gen(function* () {
			const checks = yield* read(
				{
					[RULES]: [required("Validate")],
					[RUNS]: [run("Validate", "failure"), run("Classic", "failure"), run("Docs", "failure")],
				},
				undefined,
				{ [BRANCH]: branch("Classic", "Validate") },
			);
			assert.deepStrictEqual(checks, { failedRequired: ["Validate", "Classic"] });
		}),
	);

	it.effect("a branch that cannot be read leaves the checks the rulesets require", () =>
		Effect.gen(function* () {
			const checks = yield* read(
				{ [RULES]: [required("Validate")], [RUNS]: [run("Validate", "failure"), run("Classic", "failure")] },
				undefined,
				{ [BRANCH]: GitHubFixtures.failure({ status: 403, body: { message: "Resource not accessible" } }) },
			);
			assert.deepStrictEqual(checks, { failedRequired: ["Validate"] });
		}),
	);

	it.effect("a branch read that never answers leaves the checks the rulesets require", () =>
		Effect.gen(function* () {
			const pulls = fakePulls();
			pulls.pulls.set(1, { info: pullRequest({ number: 1, base: "main" }), standing: {} });
			// `request` is the branch read alone: the rulesets and the runs go through `paginate`.
			const silentBranch = Layer.effect(
				GitHubClient,
				Effect.map(GitHubClient, (client) => ({ ...client, request: () => Effect.never })),
			).pipe(
				Layer.provide(
					GitHubClient.layerFixture({
						paginate: { [RULES]: [required("Validate")], [RUNS]: [run("Validate", "failure")] },
						request: {},
					}),
				),
			);
			const fiber = yield* Effect.forkChild(
				Effect.flatMap(SubmitGitHub, (access) => access.headChecks(1, "a".repeat(40))).pipe(
					Effect.provide(SubmitGitHub.layer),
					Effect.provide(pulls.layer),
					Effect.provide(silentBranch),
					Repo.provide(RepoRef.make({ owner: "o", repo: "kb" })),
				),
			);
			yield* TestClock.adjust("3 seconds");
			// Well inside the ten seconds the whole read has, so the runs still have time to answer.
			assert.isDefined(fiber.pollUnsafe());
			assert.deepStrictEqual(yield* Fiber.join(fiber), { failedRequired: ["Validate"] });
		}),
	);

	it.effect("a branch answer with no protection in it requires nothing", () =>
		Effect.gen(function* () {
			const checks = yield* read({ [RULES]: [], [RUNS]: [run("Classic", "failure")] }, undefined, {
				[BRANCH]: { name: "main", protected: false },
			});
			assert.deepStrictEqual(checks, { failedRequired: [] });
		}),
	);

	it.effect("no required checks reads no runs", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* read({ [RULES]: [], [RUNS]: [run("Validate", "failure")] }), {
				failedRequired: [],
			});
		}),
	);

	it.effect("a typed read failure is no failed checks", () =>
		Effect.gen(function* () {
			const boom = GitHubFixtures.failure({ status: 500, body: { message: "boom" } });
			assert.deepStrictEqual(yield* read({ [RULES]: [required("Validate")], [RUNS]: boom }), { failedRequired: [] });
		}),
	);

	it.effect("a read that never answers is no failed checks after ten seconds", () =>
		Effect.gen(function* () {
			const silent = PullRequest.layerTest({ get: () => Effect.never });
			const fiber = yield* Effect.forkChild(read({}, silent));
			yield* TestClock.adjust("10 seconds");
			assert.deepStrictEqual(yield* Fiber.join(fiber), { failedRequired: [] });
		}),
	);

	it.effect("a defect is not swallowed", () =>
		Effect.gen(function* () {
			// No RUNS route: the fixture dies naming it.
			const exit = yield* Effect.exit(read({ [RULES]: [required("Validate")] }));
			assert.isTrue(Exit.isFailure(exit) && Cause.hasDies(exit.cause), JSON.stringify(exit));
		}),
	);
});

const SENTINEL = "ghp_SENTINEL0123456789abcdefSENTINEL";

const withEnv = (env: Record<string, string>) => ConfigProvider.layer(ConfigProvider.fromUnknown(env));

describe("resolveToken", () => {
	it.effect("an injected token wins and nothing else is asked", () => {
		const gh = fakeSpawner({ stdout: "from-gh\n", code: 0 });
		return Effect.gen(function* () {
			const token = yield* resolveToken(Option.some(Redacted.make("injected")));
			assert.strictEqual(Redacted.value(token), "injected");
			assert.deepStrictEqual(gh.commands, []);
		}).pipe(Effect.provide(gh.layer), Effect.provide(withEnv({ GH_TOKEN: "env", GITHUB_TOKEN: "env2" })));
	});

	it.effect("GH_TOKEN comes before GITHUB_TOKEN", () => {
		const gh = fakeSpawner({ stdout: "from-gh\n", code: 0 });
		return Effect.gen(function* () {
			assert.strictEqual(Redacted.value(yield* resolveToken(Option.none())), "gh-env");
			assert.deepStrictEqual(gh.commands, []);
		}).pipe(Effect.provide(gh.layer), Effect.provide(withEnv({ GH_TOKEN: "gh-env", GITHUB_TOKEN: "github-env" })));
	});

	it.effect("an empty GH_TOKEN counts as unset: GITHUB_TOKEN answers", () => {
		const gh = fakeSpawner({ stdout: "from-gh\n", code: 0 });
		return Effect.gen(function* () {
			assert.strictEqual(Redacted.value(yield* resolveToken(Option.some(Redacted.make("  ")))), "github-env");
		}).pipe(Effect.provide(gh.layer), Effect.provide(withEnv({ GH_TOKEN: "", GITHUB_TOKEN: "github-env" })));
	});

	it.effect("with no variable set, `gh auth token` answers, trimmed", () => {
		const gh = fakeSpawner({ stdout: "from-gh\n", code: 0 });
		return Effect.gen(function* () {
			assert.strictEqual(Redacted.value(yield* resolveToken(Option.none())), "from-gh");
			assert.deepStrictEqual(gh.commands, [["gh", "auth", "token"]]);
		}).pipe(Effect.provide(gh.layer), Effect.provide(withEnv({})));
	});

	it.effect("gh exiting non-zero is no-token, even when it printed something", () => {
		const gh = fakeSpawner({ stdout: "not a token\n", code: 1 });
		return Effect.gen(function* () {
			const error = yield* Effect.flip(resolveToken(Option.none()));
			assert.strictEqual(error.code, "no-token");
			assert.strictEqual(error.checkout, "");
		}).pipe(Effect.provide(gh.layer), Effect.provide(withEnv({})));
	});

	it.effect("the token never appears in the value's string or JSON forms", () => {
		const gh = fakeSpawner({ stdout: `${SENTINEL}\n`, code: 0 });
		return Effect.gen(function* () {
			const token = yield* resolveToken(Option.none());
			assert.strictEqual(Redacted.value(token), SENTINEL, "control: the sentinel is the token");
			assert.notInclude(String(token), SENTINEL);
			assert.notInclude(JSON.stringify({ token }), SENTINEL);
		}).pipe(Effect.provide(gh.layer), Effect.provide(withEnv({})));
	});
});

describe("isPublicRepository", () => {
	/** What the read answers for `repo` when GitHub answers `body`; a defect would fail the exit check. */
	const ask = (repo: string, body: unknown) =>
		Effect.gen(function* () {
			const exit = yield* Effect.exit(
				isPublicRepository(repo).pipe(
					Effect.provide(GitHubClient.layerFixture({ request: { "GET /repos/{owner}/{repo}": body } })),
				),
			);
			if (!Exit.isSuccess(exit)) return assert.fail(`isPublicRepository did not succeed: ${String(exit.cause)}`);
			return exit.value;
		});

	it.effect("only a repository whose visibility and private fields both say public is public", () =>
		Effect.gen(function* () {
			assert.isTrue(yield* ask("github.com/o/app", { private: false, visibility: "public" }), "control");
			assert.isFalse(yield* ask("github.com/o/app", { private: false }), "no visibility field is not public");
			assert.isFalse(yield* ask("github.com/o/app", { private: true, visibility: "private" }));
			assert.isFalse(yield* ask("github.com/o/app", { private: false, visibility: "internal" }));
			assert.isFalse(yield* ask("github.com/o/app", { private: "false", visibility: "public" }));
			assert.isFalse(yield* ask("github.com/o/app", { visibility: "public" }));
			assert.isFalse(yield* ask("gitlab.com/o/app", { private: false, visibility: "public" }));
			assert.isFalse(
				yield* ask("github.com/o/app", GitHubFixtures.failure({ status: 500, body: { message: "boom" } })),
			);
		}),
	);

	it.effect("a 200 whose body is not an object is not public, and never a defect", () =>
		Effect.gen(function* () {
			for (const body of [null, "public", 1, ["private", false]]) {
				assert.isFalse(yield* ask("github.com/o/app", body), JSON.stringify(body));
			}
		}),
	);
});
