/**
 * @module-tag int
 */

// Two stops leave a commit okfit made in the checkout and unrecorded: a submit killed between its checkout move and its
// record write, and an update killed after its switch. The next run records it before anything else, so no move drops it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { PullRequestInfo } from "@effected/github";
import type { Layer, Scope } from "effect";
import { Effect, Option } from "effect";
import { submitCheckouts } from "../../src/submit/index.js";
import { STOPS, assertKilled, killAfterSubmitMove, killAfterSwitch, killAfterWrite } from "../utils/settleCrash.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import {
	addPull,
	assertChangesHeld,
	localEntry,
	mergePull,
	onlyOutcome,
	pullOf,
	readIn,
	readRecord,
	recordText,
	settleIn,
	settledOf,
	workingEntry,
	writeRecord,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, submitPlatform, upstreamAdds } from "../utils/submitWorld.js";

const REVIEW = { review: "REVIEW_REQUIRED" } as const;

const submitTopic = (world: SettleWorld, topic: string) =>
	Effect.gen(function* () {
		return (yield* submitCheckouts(yield* world.set, optionsFor(topic)))[0];
	});
const git = (world: SettleWorld, ...args: ReadonlyArray<string>) =>
	GitFixture.git(world.checkout, [...args]).pipe(Effect.map((out) => out.trim()));

/** fix-b in flight beside fix-a: pull request 1, a local commit in the checkout. */
const beside = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
		assert.strictEqual((yield* submitTopic(world, "fix-b"))?._tag, "Submitted");
		pullOf(github, 1).standing = REVIEW;
	});

/** fix-a's submit killed between its checkout move and its record write; answers its pull request. */
const newSubmit = (withB: boolean) => (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		if (withB) yield* beside(world, github);
		yield* world.write("alpha/idea.md", NOTE("\n\nMine."));
		yield* assertKilled(submitTopic(world, "fix-a").pipe(killAfterSubmitMove(world.checkout)));
		const pr = withB ? 2 : 1;
		pullOf(github, pr).standing = REVIEW;
		return pr;
	});

/** fix-a (pull request 2) resolved into the checkout beside fix-b: marked, its file holding markers. */
const resolvedBeside = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		yield* beside(world, github);
		yield* world.write("alpha/idea.md", NOTE("\n\nMine."));
		assert.strictEqual((yield* submitTopic(world, "fix-a"))?._tag, "Submitted");
		const pull = pullOf(github, 2);
		pull.info = PullRequestInfo.make({ ...pull.info, headSha: yield* world.remote.head("okf/fix-a") });
		pull.standing = { status: "DIRTY" };
		yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
		yield* settleIn(world, github, "foreground");
		const entry = (yield* readRecord(world)).entries.find(({ topic }) => topic === "fix-a");
		assert.deepStrictEqual([entry?.state, entry?.localCommit], ["needs-resolution", ""]);
	});

/** fix-a's resolution submitted and pushed, the run killed at `stop` inside the update's checkout move. */
const update = (stop: "switch" | "local" | "built") => (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		yield* resolvedBeside(world, github);
		yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMine."));
		pullOf(github, 2).standing = REVIEW;
		const run = submitTopic(world, "fix-a");
		yield* assertKilled(stop === "switch" ? run.pipe(killAfterSwitch) : run.pipe(killAfterWrite(STOPS[stop])));
		return 2;
	});

type Start = (
	world: SettleWorld,
	github: SettleGitHub,
) => Effect.Effect<
	unknown,
	unknown,
	Layer.Success<typeof submitPlatform> | Layer.Success<SettleGitHub["layer"]> | Scope.Scope
>;

const KILLED: ReadonlyArray<readonly [name: string, withB: boolean, start: Start]> = [
	["a first submit killed before its record write", false, newSubmit(false)],
	["a second submit killed before its record write", true, newSubmit(true)],
	["an update killed after its switch", true, update("switch")],
	["an update killed after local", true, update("local")],
	["an update killed after built", true, update("built")],
];

/** fix-a's entry names a commit `HEAD` holds, and its edit is in the checkout. */
const assertKept = (world: SettleWorld) =>
	Effect.gen(function* () {
		const entry = (yield* readRecord(world)).entries.find(({ topic }) => topic === "fix-a");
		assert.notStrictEqual(entry?.localCommit ?? "", "", "fix-a's commit was not recorded");
		yield* assertChangesHeld(world);
		assert.include(readIn(world, "alpha/idea.md") ?? "", "Mine.");
	});

layer(submitPlatform)("settleCheckouts: a commit okfit made and did not record", (it) => {
	for (const [name, withB, start] of KILLED) {
		it.effect(`${name}: a plain settle records it`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* start(world, github);
				const outcomes = settledOf(yield* settleIn(world, github, "foreground")).outcomes;
				assert.isTrue(
					outcomes.every(({ _tag }) => _tag === "Waiting"),
					JSON.stringify(outcomes),
				);
				yield* assertKept(world);
			}).pipe(Effect.provide(github.layer));
		});

		it.effect(`${name}: a landing keeps it`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* start(world, github);
				mergePull(github, 1);
				yield* upstreamAdds(
					world,
					withB ? { "beta/idea.md": NOTE("\n\nBeta.") } : { "alpha/idea.md": NOTE("\n\nMine.") },
				);
				const outcomes = settledOf(yield* settleIn(world, github, "foreground")).outcomes;
				assert.deepInclude(outcomes, { _tag: "Landed", topic: withB ? "fix-b" : "fix-a", pr: 1 });
				if (withB) yield* assertKept(world);
				assert.include(readIn(world, "alpha/idea.md") ?? "", "Mine.");
			}).pipe(Effect.provide(github.layer));
		});

		it.effect(`${name}: --drop saves it and takes it out of the checkout`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* start(world, github);
				const { outcomes } = settledOf(
					yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] }),
				);
				const dropped = outcomes.find(({ topic }) => topic === "fix-a");
				if (dropped?._tag !== "Dropped") return assert.fail(JSON.stringify(outcomes));
				const patch = readFileSync(join(world.checkout, ".git", Option.getOrThrow(dropped.patch)), "utf8");
				assert.include(patch, "Mine.");
				assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "Mine.");
				const file = yield* readRecord(world);
				assert.deepStrictEqual(
					file.entries.map(({ topic }) => topic),
					withB ? ["fix-b"] : [],
				);
				yield* assertChangesHeld(world);
			}).pipe(Effect.provide(github.layer));
		});
	}

	it.effect("HEAD on the followed branch, the commit only on okf/local: adopted; a check run writes nothing", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit, REVIEW);
			yield* writeRecord(world, [{ ...a, localCommit: "" }]);
			yield* git(world, "checkout", "-q", "main");
			const before = recordText(world);
			yield* settleIn(world, github, "check");
			assert.strictEqual(recordText(world), before);
			yield* settleIn(world, github, "foreground");
			assert.strictEqual((yield* readRecord(world)).entries[0]?.localCommit, a.localCommit);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("never adopted: an entry a Resolve carried back, even beside a commit with its trailers", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* resolvedBeside(world, github);
			const [text, edited] = [recordText(world), readIn(world, "alpha/idea.md")];
			yield* settleIn(world, github, "foreground");
			assert.strictEqual(recordText(world), text);
			yield* git(world, "commit", "-q", "--allow-empty", "-m", "x\n\nOkfit-Topic: fix-a\nOkfit-Branch: okf/fix-a");
			yield* settleIn(world, github, "foreground");
			assert.strictEqual(recordText(world), text);
			assert.strictEqual(readIn(world, "alpha/idea.md"), edited);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("never adopted: an open entry whose edits are working changes, beside another entry's commit", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta.") }, 2);
			const a = yield* workingEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") }, 1);
			addPull(github, 1, "fix-a", Option.getOrThrow(a.pushedCommit), REVIEW);
			addPull(github, 2, "fix-b", b.localCommit, REVIEW);
			yield* writeRecord(world, [a, b]);
			const text = recordText(world);
			yield* settleIn(world, github, "foreground");
			assert.strictEqual(recordText(world), text);
			assert.include(readIn(world, "alpha/idea.md") ?? "", "Mine.");
		}).pipe(Effect.provide(github.layer));
	});

	for (const how of [["--no-edit"], ["--no-edit", "--reset-author"]]) {
		it.effect(
			`never adopted: a commit the user amended (${how.join(" ")}); it stays a stray and the Land is refused`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") }, 1);
					addPull(github, 1, "fix-a", a.localCommit);
					mergePull(github, 1);
					yield* writeRecord(world, [{ ...a, localCommit: "" }]);
					yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMine.") });
					yield* world.write("alpha/idea.md", NOTE("\n\nMine.\n\nNever submitted."));
					yield* git(world, "commit", "-q", "-a", "--amend", ...how);
					const [text, mine] = [recordText(world), yield* git(world, "rev-parse", "HEAD")];
					assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Failed");
					assert.strictEqual(recordText(world), text);
					assert.strictEqual(yield* git(world, "rev-parse", "HEAD"), mine);
				}).pipe(Effect.provide(github.layer));
			},
		);
	}

	for (const drop of [[], ["fix-a"]]) {
		it.effect(`two commits okfit made for one entry${drop.length > 0 ? ", --drop" : ""}: refused, naming both`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const one = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") }, 1);
				// Undone and made again, so both commits make the pushed change.
				yield* localEntry(world, "fix-z", { "alpha/idea.md": NOTE("") }, 9);
				const two = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") }, 1);
				addPull(github, 1, "fix-a", one.localCommit);
				mergePull(github, 1);
				yield* writeRecord(world, [{ ...two, localCommit: "" }]);
				const text = recordText(world);
				const outcome = onlyOutcome(yield* settleIn(world, github, "foreground", { names: ["kb"], drop }));
				if (outcome._tag !== "Failed") return assert.fail(JSON.stringify(outcome));
				assert.deepStrictEqual([outcome.topic, outcome.operation], ["fix-a", "adopt"]);
				for (const { localCommit } of [one, two]) assert.include(outcome.message, localCommit.slice(0, 12));
				assert.strictEqual(recordText(world), text);
				assert.strictEqual(yield* git(world, "rev-parse", "HEAD"), two.localCommit);
			}).pipe(Effect.provide(github.layer));
		});
	}

	it.effect("a candidate that cannot be read fails the run: nothing recorded, nothing moved", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit);
			mergePull(github, 1);
			yield* writeRecord(world, [{ ...a, localCommit: "" }]);
			const text = recordText(world);
			const reports = yield* settleIn(world, github, "foreground").pipe(
				Effect.updateService(Git, (real) => ({ ...real, readObject: () => Effect.succeedNone })),
			);
			const outcome = onlyOutcome(reports);
			assert.deepStrictEqual(outcome._tag === "Failed" ? outcome.operation : outcome._tag, "adopt");
			assert.strictEqual(recordText(world), text);
			assert.strictEqual(yield* git(world, "rev-parse", "HEAD"), a.localCommit);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("an update adopts another entry's commit when its settle step could not run", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* resolvedBeside(world, github);
			const file = yield* readRecord(world);
			yield* writeRecord(
				world,
				file.entries.map((entry) => ({ ...entry, localCommit: "" })),
			);
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMine."));
			pullOf(github, 2).standing = REVIEW;
			let fetches = 0;
			const outcome = yield* submitTopic(world, "fix-a").pipe(
				Effect.updateService(Git, (real) => ({
					...real,
					// The settle step's own fetch, the run's first, fails; the update's fetches work.
					fetch: (cwd, options) =>
						fetches++ === 0
							? Effect.fail(GitCommandError.make({ kind: "failed", args: ["fetch"], cwd, exitCode: 1, stderr: "x" }))
							: real.fetch(cwd, options),
				})),
			);
			assert.strictEqual(outcome?._tag, "Updated", JSON.stringify(outcome));
			assert.isTrue((yield* readRecord(world)).entries.every(({ localCommit }) => localCommit !== ""));
			yield* assertChangesHeld(world);
			assert.include(readIn(world, "beta/idea.md") ?? "", "Beta.");
		}).pipe(Effect.provide(github.layer));
	});
});
