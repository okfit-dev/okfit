/**
 * @module-tag int
 */

// A foreground settle killed right after its switch, or after any one record write of a move, is finished by the next
// run, and every edit is still in the checkout or in a patch under `okfit-settle/`.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { Layer, Scope } from "effect";
import { Effect, Option } from "effect";
import type { InFlightEntry } from "../../src/submit/index.js";
import { submitCheckouts } from "../../src/submit/index.js";
import { MARKER_READ_CAP } from "../../src/submit/markers.js";
import { STOPS, assertKilled, killAfterSwitch, killAfterWrite, killAtMarkers } from "../utils/settleCrash.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import {
	CONFLICT_EXAMPLE,
	addPull,
	assertChangesHeld,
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

type Stop = "switch" | "marked" | "reset" | keyof typeof STOPS;

interface Scenario {
	readonly name: string;
	readonly stops: ReadonlyArray<Stop>;
	readonly arrange: (
		world: SettleWorld,
		github: SettleGitHub,
	) => Effect.Effect<unknown, unknown, Layer.Success<typeof submitPlatform> | Scope.Scope>;
	/** What the record holds once the next run is done. */
	readonly topics: ReadonlyArray<string>;
	/** A file settle writes markers into: listed after the next run, unless the stop left the edit only in its patch. */
	readonly gate?: string;
	/** Text that must survive: in the named file, or in a patch under `okfit-settle/`. */
	readonly keeps: ReadonlyArray<readonly [file: string, text: string]>;
}

/** The entry's local commit on the remote under its branch, as submit's push leaves it. */
const pushAs = (world: SettleWorld, entry: InFlightEntry) =>
	GitFixture.git(world.checkout, ["push", "-q", world.remote.path, `${entry.localCommit}:refs/heads/${entry.branch}`]);

/** Every patch settle saved, as one text. */
const patches = (world: SettleWorld): string => {
	const dir = join(world.checkout, ".git", "okfit-settle");
	if (!existsSync(dir)) return "";
	return readdirSync(dir)
		.map((name) => readFileSync(join(dir, name), "utf8"))
		.join("\n");
};

const A = NOTE("\n\nMore.");
const B = NOTE("\n\nMine.");
const REVIEW = { review: "REVIEW_REQUIRED" } as const;

/** fix-a merged (PR 1); with `kept`, fix-b open (PR 2). */
const land = (kept: boolean) => (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": A }, 1);
		addPull(github, 1, "fix-a", a.localCommit);
		mergePull(github, 1);
		const entries = [a];
		if (kept) {
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": B }, 2);
			addPull(github, 2, "fix-b", b.localCommit, REVIEW);
			entries.push(b);
		}
		yield* writeRecord(world, entries);
		yield* upstreamAdds(world, { "alpha/idea.md": A });
	});

/** fix-a conflicts for real with the moved base (PR 1); with `kept`, fix-b open (PR 2). */
const resolve = (kept: boolean) => (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": A }, 1);
		yield* pushAs(world, a);
		addPull(github, 1, "fix-a", a.localCommit, { status: "DIRTY" });
		const entries = [a];
		if (kept) {
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": B }, 2);
			addPull(github, 2, "fix-b", b.localCommit, REVIEW);
			entries.push(b);
		}
		yield* writeRecord(world, entries);
		yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
	});

/** fix-a's update pushed and its checkout move never ran; `clash`: the base moved so it no longer applies. */
const finish = (kept: boolean, clash: boolean) => (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		const made = yield* localEntry(world, "fix-a", { "alpha/idea.md": A }, 1);
		// Made at another time than the rebuild's commit, as in life: the fixture pins every date, and with the same one the
		// rebuild on an unmoved base would give the retired commit's own id again.
		yield* GitFixture.git(world.checkout, ["commit", "-q", "--amend", "--no-edit", "--date=2000-01-01T00:00:00Z"]);
		const commit = (yield* GitFixture.git(world.checkout, ["rev-parse", "HEAD"])).trim();
		const old: InFlightEntry = { ...made, localCommit: commit, pushedCommit: Option.some(commit) };
		addPull(github, 1, "fix-a", old.localCommit, REVIEW);
		const a: InFlightEntry = { ...old, localCommit: "", pushedCommit: Option.some(old.localCommit) };
		const entries = [a];
		if (kept) {
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": B }, 2);
			addPull(github, 2, "fix-b", b.localCommit, REVIEW);
			entries.push(b);
		}
		yield* writeRecord(world, entries, [], [{ topic: "fix-a", commit: old.localCommit }]);
		if (clash) yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
	});

/** A single Land while an unsubmitted edit clashes with what the base brings. */
const landOverAnEdit = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": A }, 1);
		addPull(github, 1, "fix-a", a.localCommit);
		mergePull(github, 1);
		yield* writeRecord(world, [a]);
		yield* upstreamAdds(world, { "alpha/idea.md": A, "beta/idea.md": NOTE("\n\nTheirs.") });
		yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
	});

const ALIAS = "alpha/alias.md";
const BIG = "alpha/big.md";
const big = (text: string) => `${text}\n${"x".repeat(MARKER_READ_CAP)}\n`;

const relink = (root: string, target: string) => {
	rmSync(join(root, ALIAS), { force: true });
	symlinkSync(target, join(root, ALIAS));
};

/**
 * fix-a merged (PR 1) while a tracked link and a tracked file over the marker read cap hold unsubmitted edits.
 * `clash`: the base relinks the same link, so git conflicts it and writes the markers into its target.
 */
const landOverUnreadable = (world: SettleWorld, github: SettleGitHub, clash = false) =>
	Effect.gen(function* () {
		const seed = join(world.dir, "links");
		yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.path, seed]);
		const push = (message: string) =>
			Effect.gen(function* () {
				yield* GitFixture.git(seed, ["add", "-A"]);
				yield* GitFixture.git(seed, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message]);
				yield* GitFixture.git(seed, ["push", "-q", "origin", "HEAD:main"]);
			});
		yield* Effect.sync(() => {
			relink(seed, "idea.md");
			writeFileSync(join(seed, BIG), big("old"));
		});
		yield* push("Add a link and a big file");
		yield* GitFixture.git(world.checkout, [
			"fetch",
			"-q",
			world.remote.path,
			"+refs/heads/main:refs/remotes/origin/main",
		]);
		yield* GitFixture.git(world.checkout, ["reset", "-q", "--hard", "origin/main"]);
		const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": A }, 1);
		addPull(github, 1, "fix-a", a.localCommit);
		mergePull(github, 1);
		yield* writeRecord(world, [a]);
		yield* upstreamAdds(world, { "alpha/idea.md": A });
		if (clash) {
			yield* GitFixture.git(seed, ["pull", "-q", "--ff-only"]);
			yield* Effect.sync(() => relink(seed, "theirs.md"));
			yield* push("Relink");
		}
		yield* Effect.sync(() => {
			relink(world.checkout, "mine.md");
			writeFileSync(join(world.checkout, BIG), big("new"));
		});
	});

const SCENARIOS: ReadonlyArray<Scenario> = [
	{
		name: "Land, one entry",
		stops: ["switch", "own"],
		arrange: land(false),
		topics: [],
		keeps: [["alpha/idea.md", "More."]],
	},
	{
		name: "Land, another entry kept",
		stops: ["switch", "local", "built", "own"],
		arrange: land(true),
		topics: ["fix-b"],
		keeps: [
			["alpha/idea.md", "More."],
			["beta/idea.md", "Mine."],
		],
	},
	{
		name: "Land over a clashing unsubmitted edit",
		stops: ["listed", "switch", "marked", "reset", "own"],
		arrange: landOverAnEdit,
		topics: [],
		gate: "beta/idea.md",
		keeps: [["beta/idea.md", "Unsubmitted."]],
	},
	{
		name: "Resolve, one entry",
		stops: ["listed", "switch", "marked", "reset", "own"],
		arrange: resolve(false),
		topics: ["fix-a"],
		gate: "alpha/idea.md",
		keeps: [["alpha/idea.md", "More."]],
	},
	{
		name: "Resolve, another entry kept",
		stops: ["listed", "switch", "marked", "reset", "local", "built", "own"],
		arrange: resolve(true),
		topics: ["fix-a", "fix-b"],
		gate: "alpha/idea.md",
		keeps: [
			["alpha/idea.md", "More."],
			["beta/idea.md", "Mine."],
		],
	},
	{
		name: "finishing an update, one entry",
		stops: ["switch", "local", "built", "retired"],
		arrange: finish(false, false),
		topics: ["fix-a"],
		keeps: [["alpha/idea.md", "More."]],
	},
	{
		name: "finishing an update, another entry kept",
		stops: ["switch", "local", "built", "retired"],
		arrange: finish(true, false),
		topics: ["fix-a", "fix-b"],
		keeps: [
			["alpha/idea.md", "More."],
			["beta/idea.md", "Mine."],
		],
	},
	{
		name: "finishing an update that ends in a Resolve",
		stops: ["listed", "switch", "marked", "reset", "own", "retired"],
		arrange: finish(false, true),
		topics: ["fix-a"],
		gate: "alpha/idea.md",
		keeps: [["alpha/idea.md", "More."]],
	},
];

layer(submitPlatform)("settleCheckouts: killed inside a move", (it) => {
	for (const scenario of SCENARIOS) {
		for (const stop of scenario.stops) {
			it.effect(`${scenario.name}, killed after ${stop}: the next run finishes`, () => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					yield* scenario.arrange(world, github);
					const run = settleIn(world, github, "foreground");
					yield* assertKilled(
						stop === "switch"
							? run.pipe(killAfterSwitch)
							: stop === "marked" || stop === "reset"
								? run.pipe(killAtMarkers(world.checkout, stop))
								: run.pipe(killAfterWrite(STOPS[stop])),
					);

					const reports = yield* settleIn(world, github, "foreground");
					// No report at all is a checkout with nothing left in flight.
					const outcomes = reports.length === 0 ? [] : settledOf(reports).outcomes;
					assert.deepStrictEqual(
						outcomes.filter((outcome) => outcome._tag === "Failed"),
						[],
					);
					const file = yield* readRecord(world);
					assert.deepStrictEqual(
						file.entries.map((entry) => entry.topic),
						scenario.topics,
					);
					assert.deepStrictEqual(file.retired, []);
					const inHead = (yield* GitFixture.git(world.checkout, ["rev-list", "HEAD"])).split("\n");
					assert.deepStrictEqual(
						file.built.filter((commit) => !inHead.includes(commit)),
						[],
						"built names a lost commit",
					);
					yield* assertChangesHeld(world);
					if (scenario.gate !== undefined && stop !== "switch") {
						assert.include(
							file.conflicted.map((item) => item.path),
							scenario.gate,
							"a file holding markers is listed",
						);
					}
					for (const [rel, text] of scenario.keeps) {
						assert.include(`${readIn(world, rel) ?? ""}\n${patches(world)}`, text, `${rel} lost an edit`);
					}
				}).pipe(Effect.provide(github.layer));
			});
		}
	}

	it.effect(
		"an unmerged path the record does not list is the user's own: the index stays and the move is refused",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* land(false)(world, github);
				const entries = (yield* readRecord(world)).entries;
				yield* writeRecord(world, entries, ["alpha/idea.md"]);
				// What a conflicted `git stash pop` leaves: stages 1 to 3 of the path, no operation in progress.
				const blob = (yield* GitFixture.git(world.checkout, ["rev-parse", "HEAD:beta/idea.md"])).trim();
				const stages = [1, 2, 3].map((stage) => `100644 ${blob} ${stage}\tbeta/idea.md\n`).join("");
				execFileSync("git", ["-C", world.checkout, "update-index", "--index-info"], {
					input: `0 ${"0".repeat(40)}\tbeta/idea.md\n${stages}`,
				});
				const unmerged = GitFixture.git(world.checkout, ["ls-files", "--unmerged"]);
				const before = yield* unmerged;
				assert.include(before, "beta/idea.md");
				assert.strictEqual(onlyOutcome(yield* settleIn(world, github, "foreground"))._tag, "Failed");
				assert.strictEqual(yield* unmerged, before);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("the listing before the switch: a conflict shown as an example is in the baseline", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* landOverAnEdit(world, github);
			yield* world.write("beta/idea.md", NOTE(`\n\n${CONFLICT_EXAMPLE}`));
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterWrite(STOPS.listed)));
			assert.deepStrictEqual((yield* readRecord(world)).conflicted, [{ path: "beta/idea.md", baseline: 2 }]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a move refused at its switch takes the listing back", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* landOverAnEdit(world, github);
			const before = recordText(world);
			let listed = 0;
			const reports = yield* settleIn(world, github, "foreground").pipe(
				Effect.updateService(Git, (real) => ({
					...real,
					checkoutExpecting: (cwd) =>
						Effect.gen(function* () {
							listed = JSON.parse(recordText(world) ?? "{}").conflicted.length;
							return yield* GitCommandError.make({ kind: "failed", args: ["checkout"], cwd, exitCode: 1, stderr: "x" });
						}),
				})),
			);
			assert.strictEqual(onlyOutcome(reports)._tag, "Failed");
			assert.strictEqual(listed, 1, "listed before the switch");
			assert.strictEqual(recordText(world), before);
		}).pipe(Effect.provide(github.layer));
	});

	/** Submits an edit to another file, with `check` or for real. */
	const submitOther = (world: SettleWorld, check = false) =>
		Effect.gen(function* () {
			yield* world.write("beta/idea.md", B);
			return yield* submitCheckouts(yield* world.set, optionsFor("fix-b", { check }));
		});

	const STOPPED = {
		"killed after its listing": killAfterWrite(STOPS.listed),
		"killed after its switch": killAfterSwitch,
	};
	for (const [stop, kill] of Object.entries(STOPPED)) {
		it.effect(`a move ${stop} over a link and a file past the read cap: the next submit is not refused`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* landOverUnreadable(world, github);
				yield* assertKilled(kill(settleIn(world, github, "foreground")));
				assert.deepStrictEqual(
					(yield* readRecord(world)).conflicted.map((item) => item.path),
					[ALIAS, BIG],
				);
				// The user's edits are still set aside, which only a run that may write puts back.
				const checked = (yield* submitOther(world, true))[0];
				assert.strictEqual(checked?._tag === "Refused" ? checked.code : checked?._tag, "unsettled");
				assert.deepStrictEqual(
					(yield* submitOther(world)).map((outcome) => outcome._tag),
					["Submitted"],
				);
				assert.deepStrictEqual((yield* readRecord(world)).conflicted, []);
			}).pipe(Effect.provide(github.layer));
		});
	}

	it.effect("an index reset that fails after the switch: the listing it leaves does not refuse the next submit", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* landOverUnreadable(world, github);
			const reports = yield* settleIn(world, github, "foreground").pipe(
				Effect.updateService(Git, (real) => ({
					...real,
					reset: (cwd, options) =>
						cwd === world.checkout && options?.mode === "mixed"
							? Effect.fail(GitCommandError.make({ kind: "failed", args: ["reset"], cwd, exitCode: 1, stderr: "x" }))
							: real.reset(cwd, options),
				})),
			);
			assert.strictEqual(onlyOutcome(reports)._tag, "Failed");
			assert.strictEqual((yield* readRecord(world)).conflicted.length, 2);
			assert.deepStrictEqual(
				(yield* submitOther(world)).map((outcome) => outcome._tag),
				["Submitted"],
			);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a link git conflicted, killed before the index reset: finished, and submit waits for a new target", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* landOverUnreadable(world, github, true);
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAtMarkers(world.checkout, "marked")));
			// A background run leaves the listing alone: the foreground one needs it to clear the unmerged index.
			yield* settleIn(world, github, "remote-only");
			assert.include(
				(yield* readRecord(world)).conflicted.map((item) => item.path),
				ALIAS,
			);
			const refused = (yield* submitOther(world))[0];
			assert.strictEqual(refused?._tag, "Refused");
			assert.deepStrictEqual(
				(yield* readRecord(world)).conflicted.map((item) => item.path),
				[ALIAS],
			);
			assert.strictEqual(yield* GitFixture.git(world.checkout, ["ls-files", "--unmerged"]), "");
			yield* Effect.sync(() => relink(world.checkout, "chosen.md"));
			assert.deepStrictEqual(
				(yield* submitOther(world)).map((outcome) => outcome._tag),
				["Submitted"],
			);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a git failure while reading what is held fails the run and prunes nothing", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": A }, 1);
			addPull(github, 1, "fix-a", a.localCommit, REVIEW);
			yield* writeRecord(world, [a], [], [{ topic: "gone", commit: "d".repeat(40) }]);
			const before = recordText(world);
			const reports = yield* settleIn(world, github, "foreground").pipe(
				Effect.updateService(Git, (real) => ({
					...real,
					objectInfo: (cwd) =>
						Effect.fail(GitCommandError.make({ kind: "failed", args: ["cat-file"], cwd, exitCode: 128, stderr: "x" })),
				})),
			);
			assert.strictEqual(onlyOutcome(reports)._tag, "Failed");
			assert.strictEqual(recordText(world), before);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a second move over settle's own markers does not raise the baseline: submit still refuses them", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") }, 1);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta.") }, 2);
			addPull(github, 1, "fix-a", a.localCommit, { status: "DIRTY" });
			addPull(github, 2, "fix-b", b.localCommit, { review: "REVIEW_REQUIRED" });
			for (const entry of [a, b])
				yield* GitFixture.git(world.checkout, [
					"push",
					"-q",
					world.remote.path,
					`${entry.localCommit}:refs/heads/${entry.branch}`,
				]);
			yield* writeRecord(world, [a, b]);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nTheirs.") });
			yield* settleIn(world, github, "foreground");
			const listed = [{ path: "alpha/idea.md", baseline: 0 }];
			assert.deepStrictEqual((yield* readRecord(world)).conflicted, listed);
			// fix-b lands while the markers stand, and the base clashes with the marked file again.
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nTheirs again."), "beta/idea.md": NOTE("\n\nBeta.") });
			mergePull(github, 2);
			yield* settleIn(world, github, "foreground");
			assert.lengthOf((yield* readRecord(world)).entries, 1, "control: fix-b landed");
			assert.deepStrictEqual((yield* readRecord(world)).conflicted, listed);
			const outcome = (yield* submitCheckouts(yield* world.set, optionsFor("fix-a")))[0];
			assert.strictEqual(outcome?._tag === "Refused" ? outcome.code : outcome?._tag, "unresolved-conflict");
		}).pipe(Effect.provide(github.layer));
	});
});
