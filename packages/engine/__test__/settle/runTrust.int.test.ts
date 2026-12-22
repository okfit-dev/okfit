/**
 * @module-tag int
 */

// Settle acts on a recorded local commit only when the checkout holds it or its trailers say okfit made it for that
// topic and branch: any other is reported, never pushed or rebuilt, and while it is recorded no other entry moves.
import { assert, layer } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, Option } from "effect";
import type { SettleOutcome } from "../../src/settle/index.js";
import { REASONS, settleNext } from "../../src/settle/index.js";
import type { SettleWorld } from "../utils/settleWorld.js";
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

const needs = (topic: string, pr: number, reason: string): SettleOutcome => ({
	_tag: "NeedsResolution",
	topic,
	pr,
	reason,
	paths: [],
	check: Option.none(),
});

layer(submitPlatform)("a recorded local commit is trusted only when held or okfit's own", (it) => {
	for (const [label, commit] of [
		["names no object", () => Effect.succeed("a".repeat(40))],
		["is not okfit's", (world: SettleWorld) => looseCommit(world, "someone's work")],
		[
			"is okfit's for another topic",
			(world: SettleWorld) => looseCommit(world, "t\n\nOkfit-Topic: fix-z\nOkfit-Branch: okf/fix-z"),
		],
	] as const) {
		it.effect(`a local commit that ${label}: reported, never pushed or rebuilt, and it blocks other moves`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
				const sha = yield* commit(world);
				addPull(github, 1, "fix-a", sha, { status: "DIRTY" });
				addPull(github, 2, "fix-b", b.localCommit);
				mergePull(github, 2);
				yield* writeRecord(world, [entryOf("fix-a", sha, ["alpha/idea.md"], 1), b]);
				yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nMine.") });
				const text = recordText(world);
				const heads = yield* world.remoteHeads;
				const outcomes = settledOf(yield* settleIn(world, github, "foreground")).outcomes;
				assert.deepStrictEqual(outcomes, [
					needs("fix-a", 1, REASONS.untrustedCommit),
					{ _tag: "Failed", topic: "fix-b", operation: "blocked", message: REASONS.blocked },
				]);
				assert.strictEqual(settleNext(outcomes[0] as SettleOutcome), "drop");
				assert.strictEqual(recordText(world), text);
				assert.deepStrictEqual(yield* world.remoteHeads, heads);
			}).pipe(Effect.provide(github.layer));
		});
	}

	it.effect("a local commit HEAD lost but okfit made is trusted: the entry lands", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			yield* GitFixture.git(world.checkout, ["reset", "-q", "--hard", "HEAD~1"]);
			addPull(github, 1, "fix-a", a.localCommit);
			mergePull(github, 1);
			yield* writeRecord(world, [a]);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			assert.deepStrictEqual(onlyOutcome(yield* settleIn(world, github, "foreground")), {
				_tag: "Landed",
				topic: "fix-a",
				pr: 1,
			});
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a git failure while reading a lost commit fails the run and writes nothing", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			yield* GitFixture.git(world.checkout, ["reset", "-q", "--hard", "HEAD~1"]);
			addPull(github, 1, "fix-a", a.localCommit);
			yield* writeRecord(world, [a]);
			const text = recordText(world);
			const outcome = onlyOutcome(
				yield* settleIn(world, github, "foreground").pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						readObject: (cwd) =>
							Effect.fail(
								GitCommandError.make({ kind: "failed", args: ["cat-file"], cwd, exitCode: 128, stderr: "x" }),
							),
					})),
				),
			);
			assert.strictEqual(outcome._tag === "Failed" ? outcome.operation : outcome._tag, "record-trust");
			assert.strictEqual(recordText(world), text);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("built: an id HEAD does not hold leaves the record; one it holds stays", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [a], [], [], ["e".repeat(40), a.localCommit]);
			yield* settleIn(world, github, "check");
			assert.lengthOf((yield* readRecord(world)).built, 2, "a check run writes nothing");
			yield* settleIn(world, github, "foreground");
			assert.deepStrictEqual((yield* readRecord(world)).built, [a.localCommit]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("built is left alone while the checkout is off okf/local", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [a], [], [], ["e".repeat(40)]);
			yield* GitFixture.git(world.checkout, ["checkout", "-q", "main"]);
			yield* settleIn(world, github, "foreground");
			assert.deepStrictEqual((yield* readRecord(world)).built, ["e".repeat(40)]);
		}).pipe(Effect.provide(github.layer));
	});
});
