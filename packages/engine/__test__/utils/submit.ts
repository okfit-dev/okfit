import { ScriptedSpawner } from "@effected/commands";
import type { PullRequestShape, PullRequestWithMergeState } from "@effected/github";
import {
	AutoMergeRequest,
	GitHubError,
	GitHubGraphQLError,
	MergeQueueEntry,
	PullRequest,
	PullRequestHeadRepo,
	PullRequestInfo,
	PullRequestMergeState,
} from "@effected/github";
import { DateTime, Effect, Layer, Option } from "effect";
import { ChildProcessSpawner } from "effect/process";

/**
 * A `ChildProcessSpawner` whose every command prints `stdout` and exits `code`: the kit's `ScriptedSpawner`.
 * `commands` reads each spawned argv, live.
 */
export const fakeSpawner = (answer: { readonly stdout: string; readonly code: number }) => {
	const spawner = ScriptedSpawner.make(() => ({ stdout: answer.stdout, exit: answer.code }));
	return {
		get commands(): ReadonlyArray<ReadonlyArray<string>> {
			return spawner.spawns.map((spawn) => [spawn.command, ...spawn.args.map(String)]);
		},
		layer: spawner.layer,
	};
};

/** A pull request as GitHub would project it. */
export const pullRequest = (over: Partial<ConstructorParameters<typeof PullRequestInfo>[0]> = {}): PullRequestInfo =>
	PullRequestInfo.make({
		number: 1,
		nodeId: "PR_1",
		url: "https://github.com/o/kb/pull/1",
		title: "t",
		state: "open",
		head: "okf/x",
		headSha: "0".repeat(40),
		base: "main",
		baseSha: "0".repeat(40),
		draft: false,
		merged: false,
		mergedAt: Option.none(),
		// A same-repository pull request: a double that leaves this out reads as one whose head repository is gone.
		headRepo: Option.some(PullRequestHeadRepo.make({ owner: "o", name: "kb", fork: false })),
		...over,
	});

/** Where a pull request stands, as `PullRequest.mergeState` would answer. */
export const mergeState = (
	number: number,
	over: {
		readonly review?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED";
		readonly queue?: "AWAITING_CHECKS" | "LOCKED" | "MERGEABLE" | "QUEUED" | "UNMERGEABLE";
		readonly status?: PullRequestMergeState["mergeStateStatus"];
		readonly autoMerge?: boolean;
	} = {},
): PullRequestMergeState =>
	PullRequestMergeState.make({
		number,
		reviewDecision: Option.fromNullishOr(over.review),
		mergeStateStatus: over.status ?? "BLOCKED",
		autoMergeRequest:
			over.autoMerge === true
				? Option.some(AutoMergeRequest.make({ mergeMethod: "squash", enabledAt: Option.none() }))
				: Option.none(),
		mergeQueueEntry:
			over.queue === undefined
				? Option.none()
				: Option.some(MergeQueueEntry.make({ state: over.queue, position: 0, enqueuedAt: DateTime.makeUnsafe(0) })),
	});

/** One pull request a {@link fakePulls} double holds, and where it stands. */
export interface FakePull {
	info: PullRequestInfo;
	standing: NonNullable<Parameters<typeof mergeState>[1]>;
}

/**
 * An in-memory `PullRequest` over a mutable table: `upsert` opens or updates by head, `get`, `mergeState` and
 * `listMergeStates` read it, `list` filters it by head and state, `setAutoMerge` records. `calls` lists every member
 * called; `failUpsert` makes the next upserts fail typed; `onUpsert` runs inside each upsert (an agent writing while
 * the submit waits on GitHub). `update` sets the title and adds its number and whole patch to `updates`. Every other member dies, naming itself.
 */
export const fakePulls = () => {
	const pulls = new Map<number, FakePull>();
	const calls: Array<string> = [];
	const autoMerge: Array<{ readonly number: number; readonly method: string }> = [];
	const updates: Array<{ readonly number: number; readonly patch: Parameters<PullRequestShape["update"]>[1] }> = [];
	const control: {
		failUpsert: number;
		next: number;
		onUpsert: Effect.Effect<void> | undefined;
		/** Pull request numbers whose `get` fails typed, with text GitHub controls. */
		failGet: Set<number>;
		/** Standings `mergeState` answers in turn for a number before its table entry: a pull request that moves. */
		mergeStates: Map<number, Array<NonNullable<Parameters<typeof mergeState>[1]>>>;
		/** `setAutoMerge` fails typed while set. */
		failAutoMerge: boolean;
		/** Runs inside each `setAutoMerge`, before it records. */
		onAutoMerge: Effect.Effect<void> | undefined;
		/** The `get` call, counted from 1, that dies (a process that stops mid-run); 0 for none. */
		dieOnGet: number;
		gets: number;
		/** `list` fails typed while set. */
		failList: boolean;
		/** `update` fails typed while set, with text GitHub controls. */
		failUpdate: boolean;
		/** Runs inside each `update`, before it answers. */
		onUpdate: Effect.Effect<void> | undefined;
	} = {
		failUpsert: 0,
		next: 1,
		onUpsert: undefined,
		failGet: new Set(),
		mergeStates: new Map(),
		failAutoMerge: false,
		onAutoMerge: undefined,
		dieOnGet: 0,
		gets: 0,
		failList: false,
		failUpdate: false,
		onUpdate: undefined,
	};
	const record = (name: string) => Effect.sync(() => calls.push(name));
	const missing = (number: number) => Effect.die(`no pull request #${number} in the fake`);
	const shape: Partial<PullRequestShape> = {
		upsert: (input) =>
			Effect.gen(function* () {
				yield* record("upsert");
				if (control.onUpsert !== undefined) yield* control.onUpsert;
				if (control.failUpsert > 0) {
					control.failUpsert--;
					return yield* Effect.fail(GitHubError.rejected("PullRequest.upsert", 502, "simulated upsert failure"));
				}
				for (const pull of pulls.values()) {
					if (pull.info.head === input.head && pull.info.state === "open") {
						pull.info = PullRequestInfo.make({ ...pull.info, title: input.title });
						return { pullRequest: pull.info, created: false };
					}
				}
				const number = control.next++;
				const info = pullRequest({
					number,
					nodeId: `PR_${number}`,
					url: `https://github.com/o/kb/pull/${number}`,
					title: input.title,
					head: input.head,
					base: input.base,
					...(input.body === undefined ? {} : { body: input.body }),
				});
				pulls.set(number, { info, standing: {} });
				return { pullRequest: info, created: true };
			}),
		setAutoMerge: (pr, method) =>
			Effect.gen(function* () {
				if (control.onAutoMerge !== undefined) yield* control.onAutoMerge;
				yield* record("setAutoMerge");
				if (control.failAutoMerge) {
					return yield* Effect.fail(GitHubGraphQLError.decode("PullRequest.setAutoMerge", "simulated"));
				}
				yield* Effect.sync(() => autoMerge.push({ number: pr.number, method }));
			}),
		get: (number) =>
			record("get").pipe(
				Effect.andThen(
					Effect.suspend(() => {
						control.gets++;
						if (control.dieOnGet > 0 && control.gets === control.dieOnGet) {
							return Effect.die("the process stopped here");
						}
						if (control.failGet.has(number)) {
							return Effect.fail(GitHubError.rejected("PullRequest.get", 502, "GITHUB-CONTROLLED TEXT"));
						}
						const pull = pulls.get(number);
						return pull === undefined ? missing(number) : Effect.succeed(pull.info);
					}),
				),
			),
		update: (number, patch) =>
			record("update").pipe(
				Effect.andThen(Effect.suspend(() => control.onUpdate ?? Effect.void)),
				Effect.andThen(
					Effect.suspend(() => {
						if (control.failUpdate) {
							return Effect.fail(GitHubError.rejected("PullRequest.update", 502, "GITHUB-CONTROLLED TEXT"));
						}
						const pull = pulls.get(number);
						if (pull === undefined) return missing(number);
						updates.push({ number, patch });
						if (patch.title !== undefined) pull.info = PullRequestInfo.make({ ...pull.info, title: patch.title });
						return Effect.succeed(pull.info);
					}),
				),
			),
		list: (options) =>
			record("list").pipe(
				Effect.andThen(
					Effect.suspend(() =>
						control.failList
							? Effect.fail(GitHubError.rejected("PullRequest.list", 502, "simulated list failure"))
							: Effect.succeed(
									[...pulls.values()]
										.map((pull) => pull.info)
										.filter((info) => options?.head === undefined || info.head === options.head)
										.filter(
											(info) => (options?.state ?? "open") === "all" || info.state === (options?.state ?? "open"),
										),
								),
					),
				),
			),
		mergeState: (number) =>
			record("mergeState").pipe(
				Effect.andThen(
					Effect.suspend(() => {
						const pull = pulls.get(number);
						const next = control.mergeStates.get(number)?.shift();
						if (next !== undefined) return Effect.succeed(mergeState(number, next));
						return pull === undefined ? missing(number) : Effect.succeed(mergeState(number, pull.standing));
					}),
				),
			),
		listMergeStates: (options) =>
			record("listMergeStates").pipe(
				Effect.andThen(
					Effect.sync(() =>
						[...pulls.values()]
							.filter((pull) => pull.info.head === options.head && pull.info.state === "open")
							.map(
								(pull): PullRequestWithMergeState => ({
									pullRequest: pull.info,
									mergeState: mergeState(pull.info.number, pull.standing),
								}),
							),
					),
				),
			),
	};
	return { pulls, calls, autoMerge, updates, control, layer: PullRequest.layerTest(shape) };
};

/**
 * The ambient `ChildProcessSpawner` with `gh` answered by `answer` (see {@link fakeSpawner}) and every other command run
 * for real, so git still works while no test asks the machine's own `gh` for a token.
 */
export const withFakeGh = (answer: { readonly stdout: string; readonly code: number }) =>
	Layer.effect(
		ChildProcessSpawner.ChildProcessSpawner,
		Effect.gen(function* () {
			const real = yield* ChildProcessSpawner.ChildProcessSpawner;
			const fake = yield* Effect.service(ChildProcessSpawner.ChildProcessSpawner).pipe(
				Effect.provide(fakeSpawner(answer).layer),
			);
			return ChildProcessSpawner.make((command) =>
				command._tag === "StandardCommand" && command.command === "gh" ? fake.spawn(command) : real.spawn(command),
			);
		}),
	);
