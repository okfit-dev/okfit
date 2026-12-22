/**
 * @module-tag int
 */

// A commit okfit recorded and whose in-flight entry is gone holds every move back while the checkout holds it: it is
// reported, and only --drop takes it out, its change saved first. One the checkout no longer holds leaves the record.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, Option } from "effect";
import type { SettleOutcome } from "../../src/settle/index.js";
import { REASONS } from "../../src/settle/index.js";
import { submitCheckouts } from "../../src/submit/index.js";
import { InFlightRecord, InFlightRecordError } from "../../src/submit/inflight.js";
import { ORPHAN_UNFETCHED } from "../../src/submit/run.js";
import { STOPS, assertKilled, killAfterSwitch, killAfterWrite } from "../utils/settleCrash.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import {
	addPull,
	assertChangesHeld,
	localEntry,
	onlyOutcome,
	readIn,
	readRecord,
	recordText,
	settleIn,
	settledOf,
	switchFails,
	switchFlakyPlatform,
	workingEntry,
	writeRecord,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, submitPlatform } from "../utils/submitWorld.js";

const needs = (topic: string, pr: number, reason: string): SettleOutcome => ({
	_tag: "NeedsResolution",
	topic,
	pr,
	reason,
	paths: [],
	check: Option.none(),
});
const dropping = (world: SettleWorld, github: SettleGitHub, ...drop: ReadonlyArray<string>) =>
	settleIn(world, github, "foreground", { names: ["kb"], drop });
const head = (world: SettleWorld) =>
	GitFixture.git(world.checkout, ["rev-parse", "HEAD"]).pipe(Effect.map((out) => out.trim()));
const patchText = (world: SettleWorld, name: string) => readFileSync(join(world.checkout, ".git", name), "utf8");

/** `HEAD` holds a retired commit of fix-a, and no entry of that topic is left. */
const orphaned = (world: SettleWorld, topic = "fix-a") =>
	Effect.gen(function* () {
		const old = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
		return { topic, commit: old.localCommit };
	});

layer(submitPlatform)("settleCheckouts: a retired commit whose entry is gone", (it) => {
	it.effect("held, with no entries: reported in each mode, nothing moved or written", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* writeRecord(world, [], [], [yield* orphaned(world)]);
			const [text, at] = [recordText(world), yield* head(world)];
			assert.deepStrictEqual(
				onlyOutcome(yield* settleIn(world, github, "foreground")),
				needs("fix-a", 0, REASONS.orphanCommit),
			);
			for (const mode of ["remote-only", "check"] as const) {
				assert.deepStrictEqual(onlyOutcome(yield* settleIn(world, github, mode)), {
					_tag: "NeedsForeground",
					topic: "fix-a",
					pr: 0,
					action: "finish",
				});
			}
			assert.strictEqual(recordText(world), text);
			assert.strictEqual(yield* head(world), at);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("not held, with no entries: removed, and nothing is in flight", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* writeRecord(world, [], [], [{ topic: "fix-a", commit: "a".repeat(40) }]);
			assert.deepStrictEqual(yield* settleIn(world, github, "foreground"), []);
			assert.deepStrictEqual((yield* readRecord(world)).retired, []);
			assert.strictEqual(github.counter.connects, 0, "removed before a token is asked for");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("--drop saves its patch, keeps other entries and unsubmitted edits, and moves the checkout off it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const orphan = yield* orphaned(world);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			addPull(github, 2, "fix-b", b.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [b], [], [orphan]);
			yield* world.write("alpha/new.md", NOTE("\n\nUnsubmitted."));
			const outcomes = settledOf(yield* dropping(world, github, "fix-a")).outcomes;
			assert.deepStrictEqual(outcomes, [
				{ _tag: "Waiting", topic: "fix-b", pr: 2, on: "approval" },
				{ _tag: "Dropped", topic: "fix-a", patch: Option.some("okfit-settle/fix-a.patch") },
			]);
			assert.include(patchText(world, "okfit-settle/fix-a.patch"), "More.");
			assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "More.");
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nMine."));
			assert.strictEqual(readIn(world, "alpha/new.md"), NOTE("\n\nUnsubmitted."));
			assert.deepStrictEqual((yield* readRecord(world)).retired, []);
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("--drop killed after its record write: the next run has nothing left, the patch is kept", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* writeRecord(world, [], [], [yield* orphaned(world)]);
			yield* assertKilled(dropping(world, github, "fix-a").pipe(killAfterWrite(STOPS.retired)));
			assert.deepStrictEqual(yield* settleIn(world, github, "foreground"), []);
			assert.include(patchText(world, "okfit-settle/fix-a.patch"), "More.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"--drop killed after its switch: okf/local still holds the commit, reported again; a second --drop finishes",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* writeRecord(world, [], [], [yield* orphaned(world)]);
				yield* assertKilled(dropping(world, github, "fix-a").pipe(killAfterSwitch));
				assert.deepStrictEqual(
					onlyOutcome(yield* settleIn(world, github, "foreground")),
					needs("fix-a", 0, REASONS.orphanCommit),
				);
				assert.strictEqual(onlyOutcome(yield* dropping(world, github, "fix-a"))._tag, "Dropped");
				assert.deepStrictEqual((yield* readRecord(world)).retired, []);
				assert.strictEqual((yield* world.branch).trim(), "main");
				const refs = yield* GitFixture.git(world.checkout, [
					"for-each-ref",
					"--format=%(refname)",
					"refs/heads/okf/local",
				]);
				assert.strictEqual(refs.trim(), "");
				assert.include(patchText(world, "okfit-settle/fix-a.patch"), "More.");
			}).pipe(Effect.provide(github.layer));
		},
	);

	/** The user's own commit on `HEAD`: its id. */
	const stray = (world: SettleWorld) =>
		GitFixture.git(world.checkout, [
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@t",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"mine",
		]).pipe(Effect.andThen(head(world)));

	for (const [label, live] of [
		["alone", false],
		["over a waiting entry", true],
	] as const) {
		it.effect(
			`a user commit on top of an orphan, ${label}: the way back keeps the orphan, and its patch is saved`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					const b = live ? [yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2)] : [];
					for (const entry of b) addPull(github, 2, "fix-b", entry.localCommit, { review: "REVIEW_REQUIRED" });
					const orphan = yield* orphaned(world);
					yield* writeRecord(world, b, [], [orphan]);
					yield* stray(world);
					const refused = settledOf(yield* dropping(world, github, "fix-a")).outcomes.at(-1);
					if (refused?._tag !== "Failed") return assert.fail(JSON.stringify(refused));
					assert.include(
						refused.message,
						`save them on a branch of your own first, then put okf/local back to ${orphan.commit.slice(0, 12)} and run settle again`,
					);
					yield* GitFixture.git(world.checkout, ["branch", "mine"]);
					yield* GitFixture.git(world.checkout, ["reset", "-q", "--keep", orphan.commit]);
					assert.deepStrictEqual(settledOf(yield* dropping(world, github, "fix-a")).outcomes.at(-1), {
						_tag: "Dropped",
						topic: "fix-a",
						patch: Option.some("okfit-settle/fix-a.patch"),
					});
					assert.include(patchText(world, "okfit-settle/fix-a.patch"), "More.");
					yield* assertChangesHeld(world);
				}).pipe(Effect.provide(github.layer));
			},
		);
	}

	it.effect("a user commit under an orphan: the orphan is named among the commits to save first", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* GitFixture.git(world.checkout, ["checkout", "-q", "-B", "okf/local"]);
			const mine = yield* stray(world);
			const orphan = yield* orphaned(world);
			yield* writeRecord(world, [], [], [orphan]);
			const refused = onlyOutcome(yield* dropping(world, github, "fix-a"));
			if (refused._tag !== "Failed") return assert.fail(JSON.stringify(refused));
			assert.include(
				refused.message,
				`(${mine.slice(0, 12)}), which moving the checkout would orphan; settle will not move it; save them, and okfit's own ${orphan.commit.slice(0, 12)}, whose change is saved nowhere else, on a branch of your own, switch to the followed branch, delete okf/local and run settle again, with no --drop for okfit's own`,
			);
			yield* GitFixture.git(world.checkout, ["branch", "mine", orphan.commit.slice(0, 12)]);
			yield* GitFixture.git(world.checkout, ["switch", "-q", "main"]);
			yield* GitFixture.git(world.checkout, ["branch", "-q", "-D", "okf/local"]);
			assert.deepStrictEqual(yield* settleIn(world, github, "foreground"), []);
			assert.deepStrictEqual((yield* readRecord(world)).retired, []);
			assert.include(yield* GitFixture.git(world.checkout, ["show", "mine:alpha/idea.md"]), "More.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("an orphan sharing its topic with a live entry has a name of its own: only it is dropped", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const orphan = yield* orphaned(world);
			const live = yield* localEntry(world, "fix-a", { "alpha/new.md": NOTE("\n\nLive.") }, 1);
			addPull(github, 1, "fix-a", live.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [live], [], [orphan]);
			const reported = settledOf(yield* settleIn(world, github, "foreground")).outcomes;
			assert.deepStrictEqual(reported.at(-1), needs("#2", 0, REASONS.orphanCommit));
			assert.deepStrictEqual(settledOf(yield* dropping(world, github, "#2")).outcomes, [
				{ _tag: "Waiting", topic: "fix-a", pr: 1, on: "approval" },
				{ _tag: "Dropped", topic: "#2", patch: Option.some("okfit-settle/fix-a.patch") },
			]);
			const file = yield* readRecord(world);
			assert.deepStrictEqual([file.entries.length, file.retired], [1, []]);
			assert.strictEqual(readIn(world, "alpha/new.md"), NOTE("\n\nLive."));
			assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "More.");
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a held built commit whose entry is gone is reported and dropped the same way", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const { commit } = yield* orphaned(world);
			yield* writeRecord(world, [], [], [], [commit]);
			assert.deepStrictEqual(
				onlyOutcome(yield* settleIn(world, github, "foreground")),
				needs("fix-a", 0, REASONS.orphanCommit),
			);
			assert.strictEqual(onlyOutcome(yield* dropping(world, github, "fix-a"))._tag, "Dropped");
			assert.deepStrictEqual((yield* readRecord(world)).built, []);
			assert.include(patchText(world, "okfit-settle/fix-a.patch"), "More.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("an orphan whose topic is not a topic is named and dropped by position", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const orphan = yield* orphaned(world, "Not A Topic");
			yield* writeRecord(world, [], [], [orphan]);
			assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground")).topic, "#1");
			assert.deepStrictEqual(onlyOutcome(yield* dropping(world, github, "#1")), {
				_tag: "Dropped",
				topic: "#1",
				patch: Option.some(`okfit-settle/_dropped-${orphan.commit}.patch`),
			});
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("an orphan and an invalid entry, both named in one run: both go", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const orphan = yield* orphaned(world);
			const b = { ...(yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2)), branch: "main" };
			yield* writeRecord(world, [b], [], [orphan]);
			const outcomes = settledOf(yield* dropping(world, github, "fix-a", "fix-b")).outcomes;
			assert.deepStrictEqual(
				outcomes.map((outcome) => outcome._tag),
				["Dropped", "Dropped"],
			);
			const file = yield* readRecord(world);
			assert.deepStrictEqual([file.entries, file.retired], [[], []]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("an orphan and an invalid entry the checkout holds: neither drop works alone", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const orphan = yield* orphaned(world);
			const b = { ...(yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2)), branch: "main" };
			yield* writeRecord(world, [b], [], [orphan]);
			const [text, at] = [recordText(world), yield* head(world)];
			for (const name of ["fix-a", "fix-b"]) {
				const outcomes = settledOf(yield* dropping(world, github, name)).outcomes;
				assert.notInclude(
					outcomes.map((outcome) => outcome._tag),
					"Dropped",
				);
				assert.deepStrictEqual([recordText(world), yield* head(world)], [text, at]);
			}
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("two invalid entries the checkout holds: neither drop works alone, and naming both takes both", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = { ...(yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1)), branch: "main" };
			const b = { ...(yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2)), branch: "main" };
			yield* writeRecord(world, [a, b]);
			const at = yield* head(world);
			for (const name of ["fix-a", "fix-b"]) {
				const outcomes = settledOf(yield* dropping(world, github, name)).outcomes;
				assert.notInclude(
					outcomes.map((outcome) => outcome._tag),
					"Dropped",
				);
				assert.deepStrictEqual([(yield* readRecord(world)).entries.length, yield* head(world)], [2, at]);
			}
			const patches = settledOf(yield* dropping(world, github, "fix-a", "fix-b")).outcomes.map((outcome) =>
				outcome._tag === "Dropped" ? Option.getOrElse(outcome.patch, () => "") : assert.fail(JSON.stringify(outcome)),
			);
			assert.include(patchText(world, patches[0] ?? ""), "More.");
			assert.include(patchText(world, patches[1] ?? ""), "Mine.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("two orphans, one named: no move is made, and naming both takes both", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* orphaned(world);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			yield* writeRecord(world, [], [], [a, { topic: "fix-b", commit: b.localCommit }]);
			const [text, at] = [recordText(world), yield* head(world)];
			assert.deepStrictEqual(settledOf(yield* dropping(world, github, "fix-a")).outcomes, [
				needs("fix-a", 0, REASONS.orphanCommit),
				needs("fix-b", 0, REASONS.orphanCommit),
			]);
			assert.deepStrictEqual([recordText(world), yield* head(world)], [text, at]);
			assert.deepStrictEqual(
				settledOf(yield* dropping(world, github, "fix-a", "fix-b")).outcomes.map((outcome) => outcome._tag),
				["Dropped", "Dropped"],
			);
			assert.include(patchText(world, "okfit-settle/fix-a.patch"), "More.");
			assert.include(patchText(world, "okfit-settle/fix-b.patch"), "Mine.");
			assert.deepStrictEqual((yield* readRecord(world)).retired, []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("an orphan beside an unfinished update: one run saves the first and finishes the second", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const orphan = yield* orphaned(world);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			addPull(github, 2, "fix-b", b.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(world, [{ ...b, localCommit: "" }], [], [orphan, { topic: "fix-b", commit: b.localCommit }]);
			assert.deepStrictEqual(settledOf(yield* settleIn(world, github, "foreground")).outcomes, [
				needs("fix-b", 2, REASONS.unfinished),
				needs("fix-a", 0, REASONS.orphanCommit),
			]);
			assert.deepStrictEqual(settledOf(yield* dropping(world, github, "fix-a")).outcomes, [
				{ _tag: "Waiting", topic: "fix-b", pr: 2, on: "approval" },
				{ _tag: "Dropped", topic: "fix-a", patch: Option.some("okfit-settle/fix-a.patch") },
			]);
			const file = yield* readRecord(world);
			assert.deepStrictEqual(file.retired, []);
			assert.notStrictEqual(file.entries[0]?.localCommit, "");
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nMine."));
			assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "More.");
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a commit the followed branch holds by now is removed, retired or built, with nothing to report", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const { commit } = yield* orphaned(world);
			yield* GitFixture.git(world.checkout, ["push", "-q", world.remote.path, `${commit}:refs/heads/main`]);
			for (const [retired, built] of [
				[[{ topic: "fix-a", commit }], []],
				[[], [commit]],
			] as const) {
				yield* writeRecord(world, [], [], retired, built);
				assert.deepStrictEqual(yield* settleIn(world, github, "foreground"), []);
				const file = yield* readRecord(world);
				assert.deepStrictEqual([file.retired, file.built], [[], []]);
			}
			assert.strictEqual(yield* head(world), commit);
		}).pipe(Effect.provide(github.layer));
	});

	/** A drop that left nothing behind: no marker in either file, no listed conflict, no unsubmitted edit. */
	const assertClean = (world: SettleWorld) =>
		Effect.gen(function* () {
			for (const rel of ["alpha/idea.md", "beta/idea.md"]) assert.notInclude(readIn(world, rel) ?? "", "<<<<<<<");
			assert.deepStrictEqual((yield* readRecord(world)).conflicted, []);
			assert.strictEqual(yield* GitFixture.git(world.checkout, ["status", "--porcelain", "--", "alpha", "beta"]), "");
		});
	const A_AND_B = [
		{ _tag: "Dropped", topic: "fix-b", patch: Option.some("okfit-settle/fix-b-2.patch") },
		{ _tag: "Dropped", topic: "fix-a", patch: Option.some("okfit-settle/fix-a.patch") },
	] satisfies ReadonlyArray<SettleOutcome>;

	it.effect(
		"an orphan and an entry that conflicts with the followed branch, both named: both patches, no markers",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const orphan = yield* orphaned(world);
				const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
				yield* writeRecord(world, [b], [], [orphan]);
				yield* world.remote.advance("main", { "beta/idea.md": NOTE("\n\nTheirs.") }, "theirs");
				const report = settledOf(yield* dropping(world, github, "fix-a", "fix-b"));
				assert.deepStrictEqual(report.outcomes, A_AND_B);
				assert.include(patchText(world, "okfit-settle/fix-a.patch"), "More.");
				assert.include(patchText(world, "okfit-settle/fix-b-2.patch"), "Mine.");
				assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nTheirs."));
				yield* assertClean(world);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("an orphan and an entry built on its lines, both named: both patches, no markers, a clean tree", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const orphan = yield* orphaned(world);
			const b = yield* localEntry(world, "fix-b", { "alpha/idea.md": NOTE("\n\nMore than B.") }, 2);
			yield* writeRecord(world, [b], [], [orphan]);
			const report = settledOf(yield* dropping(world, github, "fix-a", "fix-b"));
			assert.deepStrictEqual(report.outcomes, A_AND_B);
			assert.include(patchText(world, "okfit-settle/fix-b-2.patch"), "More than B.");
			assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "More");
			yield* assertClean(world);
			assert.deepStrictEqual((yield* readRecord(world)).entries, []);
		}).pipe(Effect.provide(github.layer));
	});

	/**
	 * An orphan (fix-a), an entry whose update is unfinished (fix-b) and a valid one (fix-c) built on the orphan's
	 * lines, in the order fix-b, fix-c, fix-a of a report.
	 */
	const threeWorld = Effect.fn(function* (github: SettleGitHub) {
		const world = yield* makeWorld();
		const orphan = yield* orphaned(world);
		const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
		const c = yield* localEntry(world, "fix-c", { "alpha/idea.md": NOTE("\n\nMore than C.") }, 3);
		addPull(github, 2, "fix-b", b.localCommit, { review: "REVIEW_REQUIRED" });
		yield* writeRecord(world, [{ ...b, localCommit: "" }, c], [], [orphan, { topic: "fix-b", commit: b.localCommit }]);
		return world;
	});

	it.effect(
		"beside an unfinished update, an orphan and an entry built on it: one move finishes it and drops both",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* threeWorld(github);
				assert.deepStrictEqual(settledOf(yield* dropping(world, github, "fix-a", "fix-c")).outcomes, [
					{ _tag: "Waiting", topic: "fix-b", pr: 2, on: "approval" },
					{ _tag: "Dropped", topic: "fix-c", patch: Option.some("okfit-settle/fix-c-3.patch") },
					{ _tag: "Dropped", topic: "fix-a", patch: Option.some("okfit-settle/fix-a.patch") },
				]);
				assert.include(patchText(world, "okfit-settle/fix-c-3.patch"), "More than C.");
				assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nMine."));
				yield* assertClean(world);
				yield* assertChangesHeld(world);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("the finish drops the named ones and then fails: their rows still say Dropped", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* threeWorld(github);
			// fix-b no longer carries, so it is resolved by a second switch, which fails.
			yield* world.remote.advance("main", { "beta/idea.md": NOTE("\n\nTheirs.") }, "theirs");
			let switches = 0;
			const outcomes = settledOf(
				yield* dropping(world, github, "fix-a", "fix-c").pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						checkoutExpecting: (cwd, ref, expected, options) =>
							real.checkoutExpecting(cwd, ++switches > 1 ? "refs/heads/none" : ref, expected, options),
					})),
				),
			).outcomes;
			assert.isAbove(switches, 1);
			assert.deepStrictEqual(outcomes[0], needs("fix-b", 2, REASONS.unfinished));
			assert.deepStrictEqual(
				outcomes.map((outcome) => outcome._tag),
				["NeedsResolution", "Dropped", "Dropped", "Failed"],
			);
			const file = yield* readRecord(world);
			assert.deepStrictEqual([file.entries.map(({ topic }) => topic), file.retired.length], [["fix-b"], 1]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a drop of an unfinished entry that conflicts with the followed branch saves it, with no markers", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			yield* writeRecord(world, [{ ...b, localCommit: "" }], [], [{ topic: "fix-b", commit: b.localCommit }]);
			yield* world.remote.advance("main", { "beta/idea.md": NOTE("\n\nTheirs.") }, "theirs");
			assert.deepStrictEqual(settledOf(yield* dropping(world, github, "fix-b")).outcomes, [A_AND_B[0]]);
			assert.include(patchText(world, "okfit-settle/fix-b-2.patch"), "Mine.");
			yield* assertClean(world);
			const file = yield* readRecord(world);
			assert.deepStrictEqual([file.entries, file.retired], [[], []]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a drop of an unfinished entry takes the edits its update pushed out of the working changes too", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const pushed = yield* workingEntry(world, "fix-b", {
				"beta/idea.md": NOTE("\n\nMine."),
				"beta/other.md": NOTE("\n\nThe fix."),
			});
			// The checkout has the change before that push as a commit, and the fix as an unsubmitted edit.
			const old = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			yield* writeRecord(world, [pushed], [], [{ topic: "fix-b", commit: old.localCommit }]);
			assert.strictEqual(onlyOutcome(yield* dropping(world, github, "fix-b"))._tag, "Dropped");
			assert.include(patchText(world, "okfit-settle/fix-b-1.patch"), "The fix.");
			assert.isUndefined(readIn(world, "beta/other.md"));
			yield* assertClean(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a record write that fails while an orphan and two entries leave: the retry takes what is left", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const orphan = yield* orphaned(world);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			const c = yield* localEntry(world, "fix-c", { "alpha/new.md": NOTE("\n\nNew.") }, 3);
			yield* writeRecord(world, [b, c], [], [orphan]);
			let failures = 1;
			const outcomes = settledOf(
				yield* dropping(world, github, "fix-a", "fix-b", "fix-c").pipe(
					Effect.updateService(InFlightRecord, (real) => ({
						...real,
						write: (gitDir, file) =>
							file.entries.length === 0 && failures-- > 0
								? Effect.fail(InFlightRecordError.make({ path: gitDir, message: "x" }))
								: real.write(gitDir, file),
					})),
				),
			).outcomes;
			assert.deepStrictEqual(
				outcomes.map((outcome) => outcome._tag),
				["Dropped", "Dropped", "Dropped"],
			);
			const file = yield* readRecord(world);
			assert.deepStrictEqual([file.entries, file.retired], [[], []]);
			for (const [name, text] of [
				["fix-a", "More."],
				["fix-b-2", "Mine."],
				["fix-c-3", "New."],
			] as const) {
				assert.include(patchText(world, `okfit-settle/${name}.patch`), text);
			}
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a stranded built commit beside an unfinished update: reported with nothing moved, then dropped", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const { commit } = yield* orphaned(world);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			addPull(github, 2, "fix-b", b.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(
				world,
				[{ ...b, localCommit: "", state: "needs-resolution" }],
				[],
				[{ topic: "fix-b", commit: b.localCommit }],
				[commit],
			);
			const at = yield* head(world);
			assert.deepStrictEqual(settledOf(yield* settleIn(world, github, "foreground")).outcomes, [
				needs("fix-b", 2, REASONS.unfinished),
				needs("fix-a", 0, REASONS.orphanCommit),
			]);
			assert.strictEqual(yield* head(world), at);
			assert.deepStrictEqual(settledOf(yield* dropping(world, github, "fix-a")).outcomes.at(-1), A_AND_B[1]);
			assert.include(patchText(world, "okfit-settle/fix-a.patch"), "More.");
			assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "More.");
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nMine."));
			const file = yield* readRecord(world);
			assert.deepStrictEqual([file.retired, file.built], [[], []]);
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the copy a killed finish made of an unfinished entry is no orphan: the next run finishes", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nMine.") }, 2);
			addPull(github, 2, "fix-b", b.localCommit, { review: "REVIEW_REQUIRED" });
			yield* writeRecord(
				world,
				[{ ...b, localCommit: "", state: "needs-resolution" }],
				[],
				[{ topic: "fix-b", commit: b.localCommit }],
			);
			yield* world.remote.advance("main", { "alpha/new.md": NOTE("\n\nTheirs.") }, "theirs");
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterSwitch));
			assert.deepStrictEqual((yield* readRecord(world)).built, [yield* head(world)]);
			assert.strictEqual(settledOf(yield* settleIn(world, github, "foreground")).outcomes.length, 1);
			const file = yield* readRecord(world);
			assert.deepStrictEqual([file.retired, file.built], [[], []]);
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("submit runs its settle step for a record with only a retired commit", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const submit = (over = {}) =>
				Effect.gen(function* () {
					return (yield* submitCheckouts(yield* world.set, optionsFor("fix-b", over)))[0];
				});
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			// Not held: neither a check nor a submit is held back, and the submit removes it.
			yield* writeRecord(world, [], [], [{ topic: "fix-a", commit: "a".repeat(40) }]);
			assert.strictEqual((yield* submit({ check: true }))?._tag, "Submitted");
			const outcome = yield* submit();
			assert.strictEqual(outcome?._tag, "Submitted", JSON.stringify(outcome));
			assert.deepStrictEqual((yield* readRecord(world)).retired, []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("submit with a held orphan is refused unsettled, with the reason", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* writeRecord(world, [], [], [yield* orphaned(world)]);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			for (const check of [true, false]) {
				const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-b", { check })))[0];
				assert.deepStrictEqual(outcome, {
					_tag: "Refused",
					checkout: "kb",
					code: "unsettled",
					message: check ? `${REASONS.orphanCommit}; ${ORPHAN_UNFETCHED}` : REASONS.orphanCommit,
				});
			}
		}).pipe(Effect.provide(github.layer));
	});
});

layer(switchFlakyPlatform)("settleCheckouts: a drop of an orphan whose switch fails", (it) => {
	it.effect("the orphan's row says why, a built one's too, and the record still names it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const { commit } = yield* orphaned(world);
			for (const [retired, built] of [
				[[{ topic: "fix-a", commit }], []],
				[[], [commit]],
			] as const) {
				yield* writeRecord(world, [], [], retired, built);
				switchFails.on = true;
				const outcome = onlyOutcome(
					yield* dropping(world, github, "fix-a").pipe(Effect.ensuring(Effect.sync(() => (switchFails.on = false)))),
				);
				assert.deepStrictEqual([outcome._tag, outcome.topic], ["Failed", "fix-a"]);
				const file = yield* readRecord(world);
				assert.deepStrictEqual([file.retired, file.built], [retired, built]);
				assert.strictEqual(yield* head(world), commit);
			}
		}).pipe(Effect.provide(github.layer));
	});
});
