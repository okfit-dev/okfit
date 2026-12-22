/**
 * @module-tag int
 */

// A drop never depends on a commit that cannot be read: the patch comes from the first of the entry's commits that can,
// an entry the checkout does not hold leaves with no checkout move, and what could not be saved is said.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, Option } from "effect";
import { REASONS } from "../../src/settle/index.js";
import { InFlightRecord, InFlightRecordError } from "../../src/submit/inflight.js";
import { assertKilled, killAfterSwitch } from "../utils/settleCrash.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import {
	addPull,
	entryOf,
	localEntry,
	mergePull,
	onlyOutcome,
	readRecord,
	recordText,
	settleIn,
	settledOf,
	workingEntry,
	writeRecord,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, submitPlatform, upstreamAdds } from "../utils/submitWorld.js";

/** A commit in the checkout's object store, on no branch, with `message`. */
const looseCommit = (world: SettleWorld, message: string) =>
	GitFixture.git(world.checkout, [
		"-c",
		"user.name=t",
		"-c",
		"user.email=t@t",
		"commit-tree",
		"HEAD^{tree}",
		"-p",
		"HEAD",
		"-m",
		message,
	]).pipe(Effect.map((out) => out.trim()));

const dropping = (world: SettleWorld, github: SettleGitHub, ...drop: ReadonlyArray<string>) =>
	settleIn(world, github, "foreground", { names: ["kb"], drop });
const head = (world: SettleWorld) =>
	GitFixture.git(world.checkout, ["rev-parse", "HEAD"]).pipe(Effect.map((out) => out.trim()));
const patchText = (world: SettleWorld, name: string) => readFileSync(join(world.checkout, ".git", name), "utf8");

layer(submitPlatform)("settleCheckouts: dropping an entry whose commit is lost", (it) => {
	it.effect("no local commit object: the patch comes from the pushed commit, and HEAD does not move", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const pushed = yield* workingEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 1, "fix-a", Option.getOrThrow(pushed.pushedCommit));
			yield* writeRecord(world, [{ ...pushed, localCommit: "a".repeat(40) }]);
			const before = yield* head(world);
			const outcome = onlyOutcome(yield* dropping(world, github, "fix-a"));
			assert.deepStrictEqual(outcome, {
				_tag: "Dropped",
				topic: "fix-a",
				patch: Option.some("okfit-settle/fix-a-1.patch"),
			});
			assert.include(patchText(world, "okfit-settle/fix-a-1.patch"), "More.");
			assert.strictEqual(yield* head(world), before);
			assert.deepStrictEqual((yield* readRecord(world)).entries, []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("neither commit can be read: the entry leaves, and the outcome says nothing was saved", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			addPull(github, 1, "fix-a", "b".repeat(40));
			yield* writeRecord(world, [
				{ ...entryOf("fix-a", "a".repeat(40), ["alpha/idea.md"], 1), pushedCommit: Option.some("b".repeat(40)) },
			]);
			assert.deepStrictEqual(onlyOutcome(yield* dropping(world, github, "fix-a")), {
				_tag: "Dropped",
				topic: "fix-a",
				patch: Option.none(),
				unsaved: true,
			});
			assert.deepStrictEqual((yield* readRecord(world)).entries, []);
		}).pipe(Effect.provide(github.layer));
	});

	for (const [label, readable] of [
		["the pushed commit can be read", true],
		["it cannot", false],
	] as const) {
		it.effect(
			`the local commit is someone else's, and ${label}: the patch is the pushed one, else says where it is from`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					const pushed = yield* workingEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
					const theirs = yield* looseCommit(world, "someone's work");
					const pushedCommit = readable ? pushed.pushedCommit : Option.some("b".repeat(40));
					yield* writeRecord(world, [{ ...pushed, localCommit: theirs, pushedCommit }]);
					assert.deepStrictEqual(onlyOutcome(yield* dropping(world, github, "fix-a")), {
						_tag: "Dropped",
						topic: "fix-a",
						patch: Option.some("okfit-settle/fix-a-1.patch"),
						...(readable ? {} : { from: theirs }),
					});
					if (readable) assert.include(patchText(world, "okfit-settle/fix-a-1.patch"), "More.");
				}).pipe(Effect.provide(github.layer));
			},
		);
	}

	for (const on of ["okf/local", "main"] as const) {
		it.effect(`the record names the user's own commit on okf/local, HEAD on ${on}: the drop saves that commit`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const pushed = yield* workingEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
				addPull(github, 1, "fix-a", Option.getOrThrow(pushed.pushedCommit));
				yield* GitFixture.git(world.checkout, ["checkout", "-q", "-B", "okf/local"]);
				yield* world.write("beta/idea.md", NOTE("\n\nMine."));
				yield* GitFixture.git(world.checkout, ["add", "--", "beta/idea.md"]);
				yield* GitFixture.git(world.checkout, [
					"-c",
					"user.name=t",
					"-c",
					"user.email=t@t",
					"commit",
					"-q",
					"-m",
					"my own work",
				]);
				const mine = yield* head(world);
				if (on === "main") yield* GitFixture.git(world.checkout, ["checkout", "-q", "main"]);
				yield* writeRecord(world, [{ ...pushed, localCommit: mine }]);
				assert.deepStrictEqual(onlyOutcome(yield* dropping(world, github, "fix-a")), {
					_tag: "Dropped",
					topic: "fix-a",
					patch: Option.some("okfit-settle/fix-a-1.patch"),
					from: mine,
				});
				assert.include(patchText(world, "okfit-settle/fix-a-1.patch"), "Mine.");
				assert.notStrictEqual(yield* head(world), mine);
				assert.deepStrictEqual((yield* readRecord(world)).entries, []);
			}).pipe(Effect.provide(github.layer));
		});
	}

	it.effect(
		"the record names a commit of the followed branch: no move orphans it, so the patch is the pushed one",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const pushed = yield* workingEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
				addPull(github, 1, "fix-a", Option.getOrThrow(pushed.pushedCommit));
				yield* writeRecord(world, [{ ...pushed, localCommit: yield* head(world) }]);
				assert.deepStrictEqual(onlyOutcome(yield* dropping(world, github, "fix-a")), {
					_tag: "Dropped",
					topic: "fix-a",
					patch: Option.some("okfit-settle/fix-a-1.patch"),
				});
				assert.include(patchText(world, "okfit-settle/fix-a-1.patch"), "More.");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a stray commit in HEAD does not block the drop of an entry HEAD does not hold", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit);
			yield* writeRecord(world, [a]);
			yield* GitFixture.git(world.checkout, [
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@t",
				"commit",
				"-q",
				"--amend",
				"-m",
				"mine now",
			]);
			const mine = yield* head(world);
			assert.deepStrictEqual(onlyOutcome(yield* dropping(world, github, "fix-a")), {
				_tag: "Dropped",
				topic: "fix-a",
				patch: Option.some("okfit-settle/fix-a-1.patch"),
			});
			assert.strictEqual(yield* head(world), mine);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a patch that cannot be written keeps the entry", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* writeRecord(world, [
				entryOf("fix-a", yield* looseCommit(world, "x\n\nOkfit-Topic: fix-a\nOkfit-Branch: okf/fix-a"), [], 1),
			]);
			// A file where the patch directory goes: every save is refused.
			writeFileSync(join(world.checkout, ".git", "okfit-settle"), "in the way\n");
			assert.strictEqual(onlyOutcome(yield* dropping(world, github, "fix-a"))._tag, "Failed");
			assert.lengthOf((yield* readRecord(world)).entries, 1);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("HEAD holds the rebuilt copy of the entry's commit: the drop moves the checkout off it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			addPull(github, 1, "fix-a", a.localCommit);
			mergePull(github, 1);
			addPull(github, 2, "fix-b", b.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [a, b]);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterSwitch));
			yield* dropping(world, github, "fix-b");
			const file = yield* readRecord(world);
			assert.deepStrictEqual(file.entries, []);
			assert.deepStrictEqual(file.built, []);
			assert.strictEqual((yield* world.branch).trim(), "main");
			assert.include(patchText(world, "okfit-settle/fix-b-2.patch"), "Mine.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"no commit can be read at all, HEAD included: the entry stays, since nothing proves its commit is lost",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* writeRecord(world, [entryOf("fix-a", "a".repeat(40), ["alpha/idea.md"], 1)]);
				const text = recordText(world);
				const outcome = onlyOutcome(
					yield* dropping(world, github, "fix-a").pipe(
						Effect.updateService(Git, (real) => ({
							...real,
							worktreeAdd: (cwd) =>
								Effect.fail(
									GitCommandError.make({ kind: "failed", args: ["worktree"], cwd, exitCode: 128, stderr: "disk full" }),
								),
						})),
					),
				);
				assert.strictEqual(outcome._tag, "Failed");
				assert.strictEqual(recordText(world), text);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a record write that fails keeps its entry, and a later drop's write does not remove it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* writeRecord(world, [
				entryOf("fix-a", "a".repeat(40), ["alpha/idea.md"], 1),
				entryOf("fix-b", "b".repeat(40), ["beta/idea.md"], 2),
			]);
			let failures = 1;
			const reports = yield* dropping(world, github, "fix-a", "fix-b").pipe(
				Effect.updateService(InFlightRecord, (real) => ({
					...real,
					write: (gitDir, file) =>
						failures-- > 0
							? Effect.fail(InFlightRecordError.make({ path: gitDir, message: "x" }))
							: real.write(gitDir, file),
				})),
			);
			assert.deepStrictEqual(
				settledOf(reports).outcomes.map((outcome) => outcome._tag),
				["Failed", "Dropped"],
			);
			assert.deepStrictEqual(
				(yield* readRecord(world)).entries.map((entry) => entry.topic),
				["fix-a"],
			);
		}).pipe(Effect.provide(github.layer));
	});

	/** fix-a's commit is lost; fix-b's update was pushed, its move is unfinished, and its pushed commit is lost. */
	const unfinishedWorld = Effect.gen(function* () {
		const world = yield* makeWorld();
		const old = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
		yield* writeRecord(
			world,
			[
				entryOf("fix-a", "a".repeat(40), ["alpha/idea.md"], 1),
				{ ...old, localCommit: "", pushedCommit: Option.some("b".repeat(40)) },
			],
			[],
			[{ topic: "fix-b", commit: old.localCommit }],
		);
		return world;
	});

	it.effect("an unfinished move that keeps failing does not hold back the drop of a lost entry", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* unfinishedWorld;
			const before = yield* head(world);
			const outcomes = settledOf(yield* dropping(world, github, "fix-a")).outcomes;
			assert.deepStrictEqual(outcomes[0], { _tag: "Dropped", topic: "fix-a", patch: Option.none(), unsaved: true });
			assert.strictEqual(outcomes[1]?._tag === "NeedsResolution" ? outcomes[1].reason : "", REASONS.unfinished);
			assert.deepStrictEqual(
				outcomes.slice(2).map((outcome) => outcome._tag),
				["Failed"],
				"the finish's own failure, once",
			);
			const file = yield* readRecord(world);
			assert.deepStrictEqual([file.entries.map((entry) => entry.topic), file.retired.length], [["fix-b"], 1]);
			assert.strictEqual(yield* head(world), before);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("an unfinished entry whose pushed commit is lost is saved from its retired commit", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* unfinishedWorld;
			const outcomes = settledOf(yield* dropping(world, github, "fix-a", "fix-b")).outcomes;
			assert.deepStrictEqual(outcomes.slice(0, 2), [
				{ _tag: "Dropped", topic: "fix-a", patch: Option.none(), unsaved: true },
				{ _tag: "Dropped", topic: "fix-b", patch: Option.some("okfit-settle/fix-b-2.patch") },
			]);
			assert.include(patchText(world, "okfit-settle/fix-b-2.patch"), "Mine.");
			const file = yield* readRecord(world);
			assert.deepStrictEqual([file.entries, file.retired], [[], []]);
			assert.strictEqual((yield* world.branch).trim(), "main");
		}).pipe(Effect.provide(github.layer));
	});

	// Each entry beside the unfinished one also keeps the checkout where it is, so neither goes without the other.
	for (const [what, beside] of [
		["a commit left behind with no entry", "orphan"],
		["an invalid entry the checkout holds", "invalid"],
	] as const) {
		it.effect(`an unfinished move that keeps failing beside ${what}: only naming both drops them`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
				const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
				const unfinished = { ...b, localCommit: "", pushedCommit: Option.some("b".repeat(40)) };
				const retired = { topic: "fix-b", commit: b.localCommit };
				yield* beside === "orphan"
					? writeRecord(world, [unfinished], [], [{ topic: "fix-a", commit: a.localCommit }, retired])
					: writeRecord(world, [{ ...a, branch: "main" }, unfinished], [], [retired]);
				const [text, at] = [recordText(world), yield* head(world)];
				const reasons = settledOf(yield* settleIn(world, github, "foreground")).outcomes.flatMap((outcome) =>
					outcome._tag === "NeedsResolution" ? [[outcome.topic, outcome.reason]] : [],
				);
				assert.deepStrictEqual(Object.fromEntries(reasons), {
					"fix-a": beside === "orphan" ? REASONS.orphanCommit : REASONS.badEntry,
					"fix-b": REASONS.unfinished,
				});
				for (const alone of ["fix-a", "fix-b"]) {
					const outcomes = settledOf(yield* dropping(world, github, alone)).outcomes;
					assert.notInclude(
						outcomes.map((outcome) => outcome._tag),
						"Dropped",
					);
					assert.deepStrictEqual([recordText(world), yield* head(world)], [text, at], alone);
				}
				const patches = settledOf(yield* dropping(world, github, "fix-a", "fix-b")).outcomes.flatMap((outcome) =>
					outcome._tag === "Dropped" ? [patchText(world, Option.getOrThrow(outcome.patch))] : [],
				);
				assert.strictEqual(patches.length, 2);
				for (const change of ["More.", "Mine."]) assert.include(patches.join("\n"), change);
				const file = yield* readRecord(world);
				assert.deepStrictEqual([file.entries, file.retired, file.built], [[], [], []]);
			}).pipe(Effect.provide(github.layer));
		});
	}

	it("the unfinished reason says what has to be named with the entry", () => {
		assert.include(
			REASONS.unfinished,
			"naming in the same run every invalid or untrusted entry and every commit left behind (repeat --drop)",
		);
	});
});
