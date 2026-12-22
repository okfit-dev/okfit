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
import { submitCheckouts } from "../../src/submit/index.js";
import type { SettleWorld } from "../utils/settleWorld.js";
import {
	addPull,
	assertChangesHeld,
	entryOf,
	localEntry,
	mergePull,
	onlyOutcome,
	readIn,
	readRecord,
	recordText,
	settleIn,
	settledOf,
	writeRecord,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, submitPlatform, upstreamAdds } from "../utils/submitWorld.js";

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

/** The user's own commit on `HEAD`, adding `rel`: its id. */
const ownCommit = (world: SettleWorld, rel: string) =>
	Effect.gen(function* () {
		yield* world.write(rel, NOTE("\n\nMy own."));
		yield* GitFixture.git(world.checkout, ["add", rel]);
		yield* GitFixture.git(world.checkout, [
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@t",
			"commit",
			"-q",
			"-m",
			"my own",
		]);
		return (yield* GitFixture.git(world.checkout, ["rev-parse", "HEAD"])).trim();
	});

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

	it.effect("an invalid entry beside an untrusted commit: its drop fails alone, and naming both takes both", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = { ...(yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1)), branch: "main" };
			yield* writeRecord(world, [
				a,
				entryOf("fix-b", yield* looseCommit(world, "someone's work"), ["beta/idea.md"], 2),
			]);
			const dropping = (...drop: ReadonlyArray<string>) =>
				settleIn(world, github, "foreground", { names: ["kb"], drop }).pipe(
					Effect.map((reports) => settledOf(reports).outcomes.map((outcome) => outcome._tag)),
				);
			assert.notInclude(yield* dropping("fix-a"), "Dropped");
			assert.strictEqual((yield* readRecord(world)).entries.length, 2);
			assert.deepStrictEqual(yield* dropping("fix-a", "fix-b"), ["Dropped", "Dropped"]);
		}).pipe(Effect.provide(github.layer));
	});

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

	it.effect("okf/local amended by the user: the Land is refused, naming the commit and the way back", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit);
			mergePull(github, 1);
			yield* writeRecord(world, [a]);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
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
			const mine = (yield* GitFixture.git(world.checkout, ["rev-parse", "HEAD"])).trim();
			const outcome = onlyOutcome(yield* settleIn(world, github, "foreground"));
			assert.strictEqual(outcome._tag, "Failed", JSON.stringify(outcome));
			if (outcome._tag === "Failed") {
				assert.include(
					outcome.message,
					`HEAD holds commits okfit did not record (${mine.slice(0, 12)}), which moving the checkout would orphan; settle will not move it; save them on a branch of your own first, then put okf/local back to ${a.localCommit.slice(0, 12)} and run settle again`,
				);
			}
			assert.strictEqual((yield* GitFixture.git(world.checkout, ["rev-parse", "HEAD"])).trim(), mine);
			yield* GitFixture.git(world.checkout, ["branch", "mine"]);
			yield* GitFixture.git(world.checkout, ["reset", "-q", "--hard", a.localCommit]);
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Landed");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a stray and no recorded commit: it says how to go on without one", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit);
			mergePull(github, 1);
			yield* GitFixture.git(world.checkout, ["commit", "-q", "--amend", "-m", "amended, no trailers"]);
			yield* writeRecord(world, [{ ...a, localCommit: "" }]);
			const mine = (yield* GitFixture.git(world.checkout, ["rev-parse", "HEAD"])).trim();
			const outcome = onlyOutcome(yield* settleIn(world, github, "foreground"));
			if (outcome._tag !== "Failed") return assert.fail(JSON.stringify(outcome));
			assert.include(outcome.message, mine.slice(0, 12));
			assert.include(
				outcome.message,
				"save them on a branch of your own, switch to the followed branch, delete okf/local and run settle again",
			);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a commit of the user's under okfit's: the way out printed works", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const git = (...args: ReadonlyArray<string>) => GitFixture.git(world.checkout, [...args]);
			yield* git("checkout", "-q", "-B", "okf/local");
			yield* world.write("alpha/own.md", NOTE("\n\nMy own."));
			yield* git("add", "alpha/own.md");
			yield* git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "my own");
			const own = (yield* git("rev-parse", "HEAD")).trim();
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			addPull(github, 2, "fix-b", b.localCommit);
			mergePull(github, 2);
			yield* writeRecord(world, [b]);
			yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nMine.") });
			const refused = onlyOutcome(yield* settleIn(world, github, "foreground"));
			if (refused._tag !== "Failed") return assert.fail(JSON.stringify(refused));
			assert.include(refused.message, own.slice(0, 12));
			assert.include(refused.message, "switch to the followed branch, delete okf/local and run settle again");
			yield* git("branch", "mine");
			yield* git("switch", "-q", "main");
			yield* git("branch", "-q", "-D", "okf/local");
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Landed");
			assert.strictEqual((yield* git("rev-parse", "mine^")).trim(), own);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("submit does not build on a commit the record does not name", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit);
			yield* writeRecord(world, [a]);
			yield* GitFixture.git(world.checkout, ["commit", "-q", "--amend", "-m", "mine now"]);
			const mine = (yield* GitFixture.git(world.checkout, ["rev-parse", "HEAD"])).trim();
			yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] });
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const heads = yield* world.remoteHeads;
			const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))[0];
			if (outcome?._tag !== "Refused") return assert.fail(JSON.stringify(outcome));
			assert.strictEqual(outcome.code, "checkout-moved");
			assert.include(outcome.message, mine.slice(0, 12));
			assert.deepStrictEqual(yield* world.remoteHeads, heads, "nothing pushed");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("strays off okf/local: each way out printed works, and a long list is cut", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const git = (...args: ReadonlyArray<string>) => GitFixture.git(world.checkout, [...args]);
			const own = (message: string) =>
				git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", message);
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit);
			mergePull(github, 1);
			yield* writeRecord(world, [a]);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			for (let n = 1; n <= 7; n++) yield* own(`mine ${n}`);
			const strays = (yield* git("rev-list", "-7", "HEAD")).trim().split("\n");
			const listed = `${strays
				.slice(0, 5)
				.map((id) => id.slice(0, 12))
				.join(", ")}, and 2 more`;
			yield* git("switch", "-q", "main");
			yield* own("on main");
			const onMain = (yield* git("rev-parse", "HEAD")).trim();

			const first = onlyOutcome(yield* settleIn(world, github, "foreground"));
			if (first._tag !== "Failed") return assert.fail(JSON.stringify(first));
			assert.include(
				first.message,
				`HEAD holds commits okfit did not record (${onMain.slice(0, 12)}), which moving the checkout would orphan; settle will not move it; save them on a branch of your own, put the followed branch back to its origin and run settle again`,
			);
			yield* git("branch", "mine-main");
			yield* git("reset", "-q", "--hard", "origin/main");

			const second = onlyOutcome(yield* settleIn(world, github, "foreground"));
			if (second._tag !== "Failed") return assert.fail(JSON.stringify(second));
			assert.include(
				second.message,
				`okf/local holds commits okfit did not record (${listed}), which moving the checkout would orphan; settle will not move it; save them on a branch of your own, delete okf/local and run settle again`,
			);
			yield* git("branch", "mine-local", "okf/local");
			yield* git("branch", "-q", "-D", "okf/local");
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Landed");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("submit beside a waiting entry: the way out printed keeps that entry's commit, and works", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const git = (...args: ReadonlyArray<string>) => GitFixture.git(world.checkout, [...args]);
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [a]);
			yield* git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "mine");
			const mine = (yield* git("rev-parse", "HEAD")).trim();
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const refused = (yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))[0];
			if (refused?._tag !== "Refused") return assert.fail(JSON.stringify(refused));
			assert.strictEqual(refused.code, "checkout-moved");
			assert.include(refused.message, mine.slice(0, 12));
			yield* git("branch", "mine");
			const wayOut = /git -C \S+ (reset --keep [0-9a-f]{12}), then submit again$/.exec(refused.message);
			if (wayOut?.[1] === undefined) {
				yield* git("switch", "-q", "main");
				yield* git("branch", "-q", "-D", "okf/local");
				yield* settleIn(world, github, "foreground");
			} else {
				yield* git(...wayOut[1].split(" "));
			}
			const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))[0];
			assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
		}).pipe(Effect.provide(github.layer));
	});

	/** `HEAD`: a commit of the user's on the followed branch, then okfit's in-flight ones on top of it. */
	const ownUnder = (world: SettleWorld) =>
		Effect.gen(function* () {
			yield* GitFixture.git(world.checkout, ["checkout", "-q", "-B", "okf/local"]);
			return yield* ownCommit(world, "alpha/own.md");
		});
	/** The message of a submit of `fix-b` that must be refused `checkout-moved`. */
	const refusedSubmit = (world: SettleWorld) =>
		Effect.gen(function* () {
			const refused = (yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))[0];
			if (refused?._tag !== "Refused") return assert.fail(JSON.stringify(refused));
			assert.strictEqual(refused.code, "checkout-moved");
			return refused.message;
		});
	const deleteLocal = (world: SettleWorld) =>
		GitFixture.git(world.checkout, ["switch", "-q", "main"]).pipe(
			Effect.andThen(GitFixture.git(world.checkout, ["branch", "-q", "-D", "okf/local"])),
		);

	it.effect("a recorded commit reset away on okf/local: submit names the settle, and that settle puts it back", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [a]);
			yield* GitFixture.git(world.checkout, ["reset", "-q", "--hard", "HEAD~1"]);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const found = `HEAD no longer holds the local commit of okf/fix-a (${a.localCommit.slice(0, 12)}), still in flight`;
			const back = "run okfit bundles settle kb, which puts back what the checkout lost, then submit again";
			assert.strictEqual(yield* refusedSubmit(world), `${found}; ${back}`);

			// With a commit of the user's on top the settle would move nothing, so the way out says to save it first.
			const own = yield* ownCommit(world, "alpha/own.md");
			assert.strictEqual(
				yield* refusedSubmit(world),
				`${found}; save the commits HEAD holds beyond origin/main on a branch of your own, switch to the followed branch, delete okf/local, ${back}`,
			);
			yield* GitFixture.git(world.checkout, ["branch", "mine"]);
			yield* deleteLocal(world);
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Waiting");
			yield* assertChangesHeld(world);
			assert.strictEqual((yield* GitFixture.git(world.checkout, ["rev-parse", "mine"])).trim(), own);
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nBeta."), "the edit is still there");
			const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))[0];
			assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("on okf/local beside a held commit without okfit's trailers: no drop of it, and the way out works", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const held = yield* ownUnder(world);
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 3, "fix-x", held, { review: "REVIEW_REQUIRED" });
			addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [entryOf("fix-x", held, ["alpha/own.md"], 3), a]);
			yield* GitFixture.git(world.checkout, ["reset", "-q", "--hard", "HEAD~1"]);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			assert.strictEqual(
				yield* refusedSubmit(world),
				`HEAD no longer holds the local commit of okf/fix-a (${a.localCommit.slice(0, 12)}), still in flight; run okfit bundles settle kb, which puts back what the checkout lost, then submit again`,
			);
			yield* settleIn(world, github, "foreground");
			assert.lengthOf((yield* readRecord(world)).entries, 2, "neither pull request left the record");
			const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))[0];
			assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("on okf/local, no lost commit okfit's own: the way out drops it, promises nothing back, and works", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const foreign = yield* ownUnder(world);
			addPull(github, 3, "fix-x", foreign, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [entryOf("fix-x", foreign, ["alpha/own.md"], 3)]);
			yield* GitFixture.git(world.checkout, ["reset", "-q", "--hard", "HEAD~1"]);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			assert.strictEqual(
				yield* refusedSubmit(world),
				`HEAD no longer holds the local commit of okf/fix-x (${foreign.slice(0, 12)}), still in flight; drop what no settle puts back with okfit bundles settle kb --drop fix-x, run okfit bundles settle kb, then submit again`,
			);
			const dropped = settledOf(yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-x"] }));
			assert.strictEqual(dropped.outcomes[0]?._tag, "Dropped", JSON.stringify(dropped.outcomes));
			yield* settleIn(world, github, "foreground");
			const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))[0];
			assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"a lost commit while the commits beyond the followed branch cannot be read: it says that, no settle",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
				addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
				yield* writeRecord(world, [a]);
				yield* GitFixture.git(world.checkout, ["reset", "-q", "--hard", "HEAD~1"]);
				yield* ownCommit(world, "alpha/own.md");
				yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
				const message = yield* refusedSubmit(world).pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						revList: (cwd, range, ...rest) =>
							range === "refs/remotes/origin/main..HEAD"
								? Effect.fail(
										GitCommandError.make({ kind: "failed", args: ["rev-list"], cwd, exitCode: 128, stderr: "x" }),
									)
								: real.revList(cwd, range, ...rest),
					})),
				);
				assert.strictEqual(
					message,
					`HEAD no longer holds the local commit of okf/fix-a (${a.localCommit.slice(0, 12)}), still in flight; could not tell whether HEAD holds commits beyond origin/main, so the checkout is not moved; fetch origin, then submit again`,
				);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("submit over a user commit under a waiting entry: the way out needs no wait and no drop", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const own = yield* ownUnder(world);
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [a]);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const short = a.localCommit.slice(0, 12);
			assert.strictEqual(
				yield* refusedSubmit(world),
				`HEAD holds commits okfit did not record (${own.slice(0, 12)}), and a submit would build on them; save them on a branch of your own, switch to the followed branch, delete okf/local, run okfit bundles settle kb, which puts back the local commit of fix-a (${short}), still in flight, then submit again`,
			);
			yield* GitFixture.git(world.checkout, ["branch", "mine"]);
			yield* deleteLocal(world);
			// A submit before that settle names it, not the branch that is gone.
			assert.strictEqual(
				yield* refusedSubmit(world),
				`HEAD no longer holds the local commit of okf/fix-a (${short}), still in flight; run okfit bundles settle kb, which puts back what the checkout lost, then submit again`,
			);
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Waiting");
			yield* assertChangesHeld(world);
			const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))[0];
			assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
		}).pipe(Effect.provide(github.layer));
	});

	for (const own of [true, false]) {
		it.effect(`okf/local deleted, HEAD ${own ? "on main with a commit of the user's" : "on another branch"}`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const git = (...args: ReadonlyArray<string>) => GitFixture.git(world.checkout, [...args]);
				const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
				addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
				yield* writeRecord(world, [a]);
				yield* deleteLocal(world);
				if (own) yield* ownCommit(world, "alpha/own.md");
				else yield* git("switch", "-q", "-c", "elsewhere");
				yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
				assert.include(
					yield* refusedSubmit(world),
					own
						? "still in flight; save the commits HEAD holds beyond origin/main on a branch of your own, put the followed branch back to its origin, run okfit bundles settle kb, which"
						: "still in flight; switch to the followed branch, run okfit bundles settle kb, which",
				);
				if (own) {
					yield* git("branch", "mine");
					yield* git("reset", "-q", "--keep", "origin/main");
				} else yield* git("switch", "-q", "main");
				yield* settleIn(world, github, "foreground");
				const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))[0];
				assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
			}).pipe(Effect.provide(github.layer));
		});
	}

	for (const [kind, dropName] of [
		["whose commit is not okfit's own", "fix-x"],
		["that is invalid", "#1"],
	] as const) {
		it.effect(`submit beside an entry ${kind}: the way out drops it, since no settle puts anything back`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* ownUnder(world);
				const foreign = yield* ownCommit(world, "alpha/x.md");
				const x =
					dropName === "#1"
						? { ...entryOf("fix-x", "", ["alpha/x.md"], 3), topic: "Not A Topic" }
						: entryOf("fix-x", foreign, ["alpha/x.md"], 3);
				const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
				addPull(github, 3, "fix-x", foreign, { review: "REVIEW_REQUIRED" });
				addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
				yield* writeRecord(world, [x, a]);
				yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
				const shown = dropName === "#1" ? "'#1'" : "fix-x";
				assert.include(
					yield* refusedSubmit(world),
					`switch to the followed branch, delete okf/local, drop what no settle puts back with okfit bundles settle kb --drop ${shown}, run okfit bundles settle kb, which puts back the local commit of fix-a (${a.localCommit.slice(0, 12)}), still in flight, then submit again`,
				);
				yield* GitFixture.git(world.checkout, ["branch", "mine"]);
				yield* deleteLocal(world);
				assert.include(yield* refusedSubmit(world), `settle kb --drop ${shown}, run okfit bundles settle kb, which`);
				const dropped = settledOf(yield* settleIn(world, github, "foreground", { names: ["kb"], drop: [dropName] }));
				assert.strictEqual(dropped.outcomes[0]?._tag, "Dropped", JSON.stringify(dropped.outcomes));
				assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Waiting");
				const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))[0];
				assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
			}).pipe(Effect.provide(github.layer));
		});
	}

	it.effect(
		"okf/local deleted, no lost commit okfit's own: the way out promises to put nothing back, and works",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const foreign = yield* ownUnder(world);
				addPull(github, 3, "fix-x", foreign, { review: "REVIEW_REQUIRED" });
				yield* writeRecord(world, [entryOf("fix-x", foreign, ["alpha/own.md"], 3)]);
				yield* GitFixture.git(world.checkout, ["branch", "mine"]);
				yield* deleteLocal(world);
				yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
				assert.strictEqual(
					yield* refusedSubmit(world),
					`HEAD no longer holds the local commit of okf/fix-x (${foreign.slice(0, 12)}), still in flight; drop what no settle puts back with okfit bundles settle kb --drop fix-x, run okfit bundles settle kb, then submit again`,
				);
				const dropped = settledOf(yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-x"] }));
				assert.strictEqual(dropped.outcomes[0]?._tag, "Dropped", JSON.stringify(dropped.outcomes));
				yield* settleIn(world, github, "foreground");
				const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))[0];
				assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
			}).pipe(Effect.provide(github.layer));
		},
	);

	/** `effect` with every read of `commit` failing: a git failure, which says nothing about whose commit it is. */
	const unreadable = <A, E, R>(commit: string, effect: Effect.Effect<A, E, R>) =>
		effect.pipe(
			Effect.updateService(Git, (real) => ({
				...real,
				readObject: (cwd, oid) =>
					oid === commit
						? Effect.fail(GitCommandError.make({ kind: "failed", args: ["cat-file"], cwd, exitCode: 128, stderr: "x" }))
						: real.readObject(cwd, oid),
			})),
		);

	it.effect("submit when a lost commit cannot be read: a failure, never the advice to drop its entry", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [a]);
			yield* deleteLocal(world);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const [text, heads] = [recordText(world), yield* world.remoteHeads];
			const outcome = (yield* unreadable(a.localCommit, submitCheckouts(yield* world.set, optionsFor("fix-b"))))[0];
			assert.strictEqual(outcome?._tag, "Failed", JSON.stringify(outcome));
			assert.notInclude(JSON.stringify(outcome), "--drop");
			assert.deepStrictEqual([recordText(world), yield* world.remoteHeads], [text, heads]);
			// The failure gone, the refusal names the settle that puts the commit back.
			assert.include(
				yield* refusedSubmit(world),
				"run okfit bundles settle kb, which puts back what the checkout lost",
			);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a drop refused while a waiting entry's commit cannot be read: no advice to drop that one too", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* ownUnder(world);
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
			addPull(github, 2, "fix-b", b.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [a, b]);
			const at = yield* GitFixture.git(world.checkout, ["rev-parse", "HEAD"]);
			const outcomes = settledOf(
				yield* unreadable(a.localCommit, settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-b"] })),
			).outcomes;
			assert.strictEqual(outcomes[1]?._tag, "Failed", JSON.stringify(outcomes));
			assert.notInclude(JSON.stringify(outcomes), "with --drop too");
			assert.strictEqual(yield* GitFixture.git(world.checkout, ["rev-parse", "HEAD"]), at);
			assert.lengthOf((yield* readRecord(world)).entries, 2);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a drop beside an entry whose commit is not okfit's own: it says to drop that one too, and works", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* ownUnder(world);
			const foreign = yield* ownCommit(world, "alpha/x.md");
			const x = entryOf("fix-x", foreign, ["alpha/x.md"], 1);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			addPull(github, 1, "fix-x", foreign, { review: "REVIEW_REQUIRED" });
			addPull(github, 2, "fix-b", b.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [x, b]);
			const refused = settledOf(yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-b"] }))
				.outcomes[1];
			if (refused?._tag !== "Failed") return assert.fail(JSON.stringify(refused));
			assert.include(
				refused.message,
				`; okf/local also holds the local commit of fix-x (${foreign.slice(0, 12)}), still in flight, which no settle would put back: name it with --drop too, switch to the followed branch, delete okf/local and run settle again`,
			);
			yield* GitFixture.git(world.checkout, ["branch", "mine"]);
			yield* deleteLocal(world);
			assert.deepStrictEqual(
				settledOf(
					yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-b", "fix-x"] }),
				).outcomes.map(({ _tag }) => _tag),
				["Dropped", "Dropped"],
			);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a drop over a user commit under a waiting entry: the way out brings that entry back", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const own = yield* ownUnder(world);
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
			addPull(github, 2, "fix-b", b.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [a, b]);
			const dropB = settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-b"] });
			const refused = settledOf(yield* dropB).outcomes[1];
			if (refused?._tag !== "Failed") return assert.fail(JSON.stringify(refused));
			assert.include(
				refused.message,
				`(${own.slice(0, 12)}), which moving the checkout would orphan; settle will not move it; save them on a branch of your own, switch to the followed branch, delete okf/local and run settle again; a settle without --drop then puts back the local commit of fix-a (${a.localCommit.slice(0, 12)}), still in flight`,
			);
			yield* GitFixture.git(world.checkout, ["branch", "mine"]);
			yield* deleteLocal(world);
			assert.deepStrictEqual(
				settledOf(yield* dropB).outcomes.map(({ _tag }) => _tag),
				["Waiting", "Dropped"],
			);
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Waiting");
			yield* assertChangesHeld(world);
			yield* world.write("alpha/new.md", NOTE("\n\nNew."));
			const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-c")))[0];
			assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a drop with a user commit between okfit's: it goes back to the entry that stays, which is kept", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			yield* ownCommit(world, "alpha/own.md");
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
			addPull(github, 2, "fix-b", b.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [a, b]);
			// The same when the checkout stands on the followed branch: deleting okf/local would lose fix-a too.
			for (const branch of ["main", "okf/local"]) {
				yield* GitFixture.git(world.checkout, ["switch", "-q", branch]);
				const refused = settledOf(yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-b"] }))
					.outcomes[1];
				if (refused?._tag !== "Failed") return assert.fail(JSON.stringify(refused));
				assert.include(refused.message, `first, then put okf/local back to ${a.localCommit.slice(0, 12)} and run`);
			}
			yield* GitFixture.git(world.checkout, ["branch", "mine"]);
			yield* GitFixture.git(world.checkout, ["reset", "-q", "--keep", a.localCommit]);
			const outcomes = settledOf(
				yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-b"] }),
			).outcomes;
			assert.deepStrictEqual(
				outcomes.map(({ _tag }) => _tag),
				["Waiting", "Dropped"],
			);
			yield* assertChangesHeld(world);
			yield* world.write("alpha/new.md", NOTE("\n\nNew."));
			const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-c")))[0];
			assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a Land over a user commit under a waiting entry: deleting okf/local brings that entry back", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* ownUnder(world);
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			addPull(github, 1, "fix-a", a.localCommit, { review: "REVIEW_REQUIRED" });
			addPull(github, 2, "fix-b", b.localCommit);
			mergePull(github, 2);
			yield* writeRecord(world, [a, b]);
			yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nMine.") });
			const refused = settledOf(yield* settleIn(world, github, "foreground")).outcomes[1];
			if (refused?._tag !== "Failed") return assert.fail(JSON.stringify(refused));
			assert.include(
				refused.message,
				"save them on a branch of your own, switch to the followed branch, delete okf/local and run settle again",
			);
			yield* GitFixture.git(world.checkout, ["branch", "mine"]);
			yield* deleteLocal(world);
			assert.deepStrictEqual(
				settledOf(yield* settleIn(world, github, "foreground")).outcomes.map(({ _tag }) => _tag),
				["Waiting", "Landed"],
			);
			assert.strictEqual((yield* world.branch).trim(), "okf/local");
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});
});
