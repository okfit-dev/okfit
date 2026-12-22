/**
 * @module-tag int
 */

// A pull-request submit settles its checkout first, under the checkout's lock: a merged pull request is landed before
// the new change goes out, a merged or closed entry settle could not move refuses the submit (nothing is pruned
// silently any more), conflict markers settle wrote refuse every topic until they are resolved, and a submit under
// another topic waits behind an entry settle marked needs-resolution.
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Effect, Option } from "effect";
import { REASONS, settleNext } from "../../src/settle/outcome.js";
import type { SubmitOutcome } from "../../src/submit/index.js";
import { submitCheckouts } from "../../src/submit/index.js";
import {
	CONFLICT_EXAMPLE,
	LONG,
	closePull,
	mergePull,
	pullOf,
	pushBytes,
	readIn,
	readRecord,
	recordedEntry,
	settleIn,
	submittedEntry,
	switchFails,
	switchFlakyPlatform,
	writeRecord,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, seedKnowledge, upstreamAdds } from "../utils/submitWorld.js";

const only = (outcomes: ReadonlyArray<SubmitOutcome>): SubmitOutcome => {
	assert.strictEqual(outcomes.length, 1, JSON.stringify(outcomes));
	return outcomes[0] as SubmitOutcome;
};

/** A conflicted file as settle leaves one: both sides between marker lines. */
const MARKED = NOTE("\n\n<<<<<<< ours\nMine.\n=======\nTheirs.\n>>>>>>> theirs");

layer(switchFlakyPlatform)("submitCheckouts: the settle step", (it) => {
	it.effect("an earlier pull request that merged is landed first, then the new change is Submitted", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			mergePull(github);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			if (outcome._tag === "Submitted") {
				assert.strictEqual(outcome.branch, "okf/fix-b");
				assert.deepStrictEqual(outcome.paths, ["beta/idea.md"]);
				assert.isTrue(outcome.checkoutMoved);
			}
			const record = yield* readRecord(world);
			assert.deepStrictEqual(
				record.entries.map((entry) => entry.topic),
				["fix-b"],
				"the landed entry is gone, the new one recorded",
			);
			// The checkout holds the new change alone, as one local commit on the followed branch's tip.
			assert.strictEqual(yield* world.branch, "okf/local");
			assert.strictEqual(yield* world.localCommits, 1);
			assert.strictEqual(readIn(world, "alpha/idea.md"), NOTE("\n\nMore."));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a generated file the settle step's move replaced is named in what the submit reports", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			mergePull(github);
			yield* world.write("alpha/index.md", "# Edited by hand\n");
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			assert.strictEqual(outcome.settled?.landed.length, 1, "control: the settle step landed the merged one");
			assert.deepStrictEqual(outcome.settled?.overwrittenGenerated, ["alpha/index.md"]);
			assert.notInclude(readIn(world, "alpha/index.md") ?? "", "Edited by hand");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a submit and its settle step share one GitHub session", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			mergePull(github);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const before = github.counter.connects;
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			if (outcome._tag === "Submitted") {
				assert.strictEqual(outcome.settled?.landed.length, 1, "control: the settle step ran");
			}
			assert.strictEqual(github.counter.connects - before, 1);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a merged entry settle could not land stays in the record and refuses: unsettled, nothing pushed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			mergePull(github);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const before = yield* readRecord(world);
			switchFails.on = true;
			const outcome = yield* submitCheckouts(yield* world.set, optionsFor("fix-b")).pipe(
				Effect.map(only),
				Effect.ensuring(Effect.sync(() => (switchFails.on = false))),
			);
			assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
			if (outcome._tag === "Refused") {
				assert.strictEqual(outcome.code, "unsettled");
				assert.include(outcome.message, "#1");
				assert.include(outcome.message, "fix-a");
				assert.include(outcome.message, "merged");
				assert.include(outcome.message, "okfit bundles settle kb");
			}
			assert.deepStrictEqual((yield* readRecord(world)).entries, before.entries, "the merged entry is kept");
			assert.deepStrictEqual(yield* world.remoteHeads, ["main", "okf/fix-a"], "nothing pushed");
			assert.strictEqual(github.pulls.calls.filter((call) => call === "upsert").length, 1);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a new Submitted entry records the commit it pushed: the remote branch's head", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
			assert.strictEqual(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")))._tag, "Submitted");
			const entry = (yield* readRecord(world)).entries[0];
			assert.deepStrictEqual(entry?.pushedCommit, Option.some(yield* world.remote.head("okf/fix-a")));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the lock held by another run: Refused busy, nothing read, pushed or written", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
			writeFileSync(join(world.checkout, ".git", "okfit-settle.lock"), JSON.stringify({ pid: 1, at: 0, token: "t" }));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.deepStrictEqual(outcome, {
				_tag: "Refused",
				checkout: "kb",
				code: "busy",
				message: "another okfit run holds this checkout; run okfit bundles submit again once it is done",
			});
			assert.deepStrictEqual(yield* world.remoteHeads, ["main"]);
			assert.deepStrictEqual(github.pulls.calls, []);
			assert.deepStrictEqual((yield* readRecord(world)).entries, []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"conflict markers settle wrote refuse every topic, naming the path; once resolved the path is cleared",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* world.write("alpha/idea.md", MARKED);
				yield* writeRecord(world, [], [{ path: "alpha/idea.md", baseline: 0 }]);
				for (const topic of ["fix-a", "other-topic"]) {
					const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor(topic)));
					assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
					if (outcome._tag === "Refused") {
						assert.strictEqual(outcome.code, "unresolved-conflict");
						assert.include(outcome.message, "alpha/idea.md");
					}
				}
				assert.deepStrictEqual(yield* world.remoteHeads, ["main"], "nothing pushed");
				assert.deepStrictEqual((yield* readRecord(world)).conflicted, [{ path: "alpha/idea.md", baseline: 0 }]);

				yield* world.write("alpha/idea.md", NOTE("\n\nMine and theirs."));
				const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
				assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
				assert.deepStrictEqual((yield* readRecord(world)).conflicted, [], "the resolved path left the list");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a --check run refuses on unresolved markers too, and writes nothing", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* world.write("alpha/idea.md", MARKED);
			yield* world.write("beta/idea.md", NOTE("\n\nResolved."));
			yield* writeRecord(
				world,
				[],
				[
					{ path: "alpha/idea.md", baseline: 0 },
					{ path: "beta/idea.md", baseline: 0 },
				],
			);
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a", { check: true })));
			assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
			if (outcome._tag === "Refused") {
				assert.strictEqual(outcome.code, "unresolved-conflict");
				assert.include(outcome.message, "alpha/idea.md");
				assert.notInclude(outcome.message, "beta/idea.md", "only the unresolved path is named");
			}
			assert.strictEqual((yield* readRecord(world)).conflicted.length, 2, "a check run writes nothing");
			assert.strictEqual(github.counter.connects, 0);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the baseline: a file holding no more marker lines than it had before settle is clear", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE }) });
			yield* world.write("alpha/long.md", LONG({ 1: CONFLICT_EXAMPLE, 11: "<<<<<<< ours\nMine.\n>>>>>>> theirs" }));
			yield* writeRecord(world, [], [{ path: "alpha/long.md", baseline: 2 }]);
			const refused = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(refused._tag, "Refused", JSON.stringify(refused));
			if (refused._tag === "Refused") assert.strictEqual(refused.code, "unresolved-conflict");

			// Resolved: the example's two lines are still there, and they were there before settle wrote.
			yield* world.write("alpha/long.md", LONG({ 1: CONFLICT_EXAMPLE, 11: "Both." }));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			assert.deepStrictEqual((yield* readRecord(world)).conflicted, []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a listed path with a backslash in its name is read like any other: its markers refuse", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* world.write("alpha/a\\b.md", MARKED);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
			yield* writeRecord(world, [], [{ path: "alpha/a\\b.md", baseline: 0 }]);
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
			if (outcome._tag === "Refused") {
				assert.strictEqual(outcome.code, "unresolved-conflict");
				assert.include(outcome.message, "alpha/a\\b.md");
			}
			assert.deepStrictEqual((yield* readRecord(world)).conflicted, [{ path: "alpha/a\\b.md", baseline: 0 }]);
			assert.deepStrictEqual(yield* world.remoteHeads, ["main"]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a lock dated a year ahead is taken over: the submit runs", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
			writeFileSync(
				join(world.checkout, ".git", "okfit-settle.lock"),
				JSON.stringify({ pid: 0, at: 365 * 24 * 60 * 60 * 1000, token: "t" }),
			);
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a listed path that is gone is clear; one the record names outside the checkout is dropped", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
			yield* writeRecord(
				world,
				[],
				[
					{ path: "alpha/gone.md", baseline: 0 },
					{ path: "../../outside.md", baseline: 0 },
					{ path: "/etc/passwd", baseline: 0 },
				],
			);
			writeFileSync(join(world.dir, "outside.md"), "<<<<<<< ours\n>>>>>>> theirs\n");
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			assert.deepStrictEqual((yield* readRecord(world)).conflicted, []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a listed conflict path that leads out of the checkout no longer refuses the submit, and is named", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			mkdirSync(join(world.dir, "out"));
			writeFileSync(join(world.dir, "out", "x.md"), MARKED);
			symlinkSync(join(world.dir, "out"), join(world.checkout, "escape"));
			yield* writeRecord(world, [], ["escape/x.md"]);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			// A check run writes nothing, and says nothing about the path.
			const checked = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b", { check: true })));
			assert.strictEqual(checked._tag, "Submitted", JSON.stringify(checked));
			assert.notProperty(checked, "settled");
			assert.deepStrictEqual((yield* readRecord(world)).conflicted, [{ path: "escape/x.md", baseline: 0 }]);

			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			assert.deepStrictEqual(outcome.settled, {
				landed: [],
				withdrawn: [],
				saved: [],
				unapplied: [],
				leftover: [],
				conflicted: [],
				overwrittenGenerated: [],
				outside: ["escape/x.md"],
			});
			assert.deepStrictEqual((yield* readRecord(world)).conflicted, []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"a tracked conflict path moved out behind a link is not forgotten: its markers never reach the remote",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* submittedEntry(world, github);
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
				pullOf(github).standing = { status: "DIRTY" };
				yield* settleIn(world, github, "foreground");
				assert.match(readIn(world, "alpha/idea.md") ?? "", /^<{7}/m);
				const pushed = yield* world.remote.head("okf/fix-a");
				const { conflicted } = yield* readRecord(world);
				const alpha = join(world.checkout, "alpha");
				const refusedWith = (check: boolean) =>
					Effect.gen(function* () {
						const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a", { check })));
						assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
						assert.notProperty(outcome.settled ?? {}, "outside");
						assert.deepStrictEqual((yield* readRecord(world)).conflicted, conflicted, "still listed");
						assert.strictEqual(yield* world.remote.head("okf/fix-a"), pushed, "nothing pushed");
						if (outcome._tag !== "Refused") return "";
						assert.strictEqual(outcome.code, "unresolved-conflict");
						assert.include(outcome.message, "alpha/idea.md");
						return outcome.message;
					});

				// Another edit, so there is something to submit while the directory is away.
				yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
				renameSync(alpha, join(world.dir, "out"));
				symlinkSync(join(world.dir, "out"), alpha);
				for (const check of [true, false]) assert.include(yield* refusedWith(check), "put the directory back");

				// The directory comes back as it was, its markers still in the file.
				rmSync(alpha);
				renameSync(join(world.dir, "out"), alpha);
				assert.notInclude(yield* refusedWith(false), "put the directory back");
				assert.strictEqual((yield* readRecord(world)).entries[0]?.state, "needs-resolution");

				// Resolved, the same topic goes out.
				yield* world.write("alpha/idea.md", NOTE("\n\nMore and other."));
				const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
				assert.strictEqual(outcome._tag, "Updated", JSON.stringify(outcome));
				assert.deepStrictEqual((yield* readRecord(world)).conflicted, []);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("an untracked path outside stays listed while an entry waits for its resolution", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			const entry = (yield* readRecord(world)).entries[0];
			assert.isDefined(entry);
			if (entry === undefined) return;
			// The failed check keeps settle from clearing the mark.
			github.failedChecks.set(1, ["ci / test"]);
			mkdirSync(join(world.dir, "out"));
			// The entry holds its paths as printable text, the list holds them raw.
			const file = "x\u0007.md";
			writeFileSync(join(world.dir, "out", file), MARKED);
			symlinkSync(join(world.dir, "out"), join(world.checkout, "escape"));
			yield* writeRecord(
				world,
				[
					{
						...entry,
						state: "needs-resolution",
						reason: Option.some(REASONS.checkFailed),
						conflictPaths: ["escape/x?.md"],
					},
				],
				[`escape/${file}`],
			);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b", { check: true })));
			assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
			if (outcome._tag === "Refused") assert.strictEqual(outcome.code, "unresolved-conflict");
			const real = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.strictEqual(real._tag, "Refused", JSON.stringify(real));
			assert.lengthOf((yield* readRecord(world)).conflicted, 1);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"a landed Resolve entry leaves its marker edits listed: the next submit refuses until they are resolved",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* submittedEntry(world, github);
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
				pullOf(github).standing = { status: "DIRTY" };
				// Resolve: the change comes back as working edits with markers, the entry marked.
				yield* settleIn(world, github, "foreground");
				assert.match(readIn(world, "alpha/idea.md") ?? "", /^<{7}/m);
				// A person merged the pull request by hand meanwhile.
				mergePull(github);
				yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
				const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
				assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
				if (outcome._tag === "Refused") {
					assert.strictEqual(outcome.code, "unresolved-conflict");
					assert.include(outcome.message, "alpha/idea.md");
				}
				const record = yield* readRecord(world);
				assert.deepStrictEqual(record.entries, [], "settle landed the entry");
				assert.deepStrictEqual(
					record.conflicted.map((item) => item.path),
					["alpha/idea.md"],
				);
				assert.deepStrictEqual(yield* world.remoteHeads, ["main", "okf/fix-a"], "nothing pushed");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a submit under another topic is Held behind an entry settle marked, naming its topic", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			// Waiting on a review, which alone would let a disjoint change go out beside it; but a required check failed.
			pullOf(github).standing = { review: "REVIEW_REQUIRED" };
			github.failedChecks.set(1, ["ci / test"]);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.deepStrictEqual(outcome, { _tag: "Held", checkout: "kb", behind: 1, resolveTopic: "fix-a" });
			const entry = (yield* readRecord(world)).entries[0];
			assert.strictEqual(entry?.state, "needs-resolution");
			assert.deepStrictEqual(entry?.reason, Option.some(REASONS.checkFailed));
			assert.deepStrictEqual(yield* world.remoteHeads, ["main", "okf/fix-a"]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("control: the same disjoint change beside an approval-waiting pull request with no mark goes out", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			pullOf(github).standing = { review: "REVIEW_REQUIRED" };
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("after a drop, a same-topic submit with an identical change reuses the open pull request's branch", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			const pushed = yield* world.remote.head("okf/fix-a");
			yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] });
			assert.deepStrictEqual((yield* readRecord(world)).entries, [], "nothing in the record tracks the pull request");
			// The drop saved the change and took its local commit out; the agent writes the same change again.
			yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
			const same = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(same._tag, "Submitted", JSON.stringify(same));
			if (same._tag === "Submitted") {
				assert.strictEqual(same.branch, "okf/fix-a");
				assert.deepStrictEqual(same.pr, Option.some({ number: 1, url: "https://github.com/o/kb/pull/1" }));
			}
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), pushed, "the open branch was not pushed to");

			// A different change under the same topic takes the next free branch name.
			assert.lengthOf((yield* readRecord(world)).entries, 1);
			yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] });
			yield* world.write("alpha/idea.md", NOTE("\n\nDifferent."));
			const other = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(other._tag, "Submitted", JSON.stringify(other));
			if (other._tag === "Submitted") assert.strictEqual(other.branch, "okf/fix-a-2");
			assert.deepStrictEqual(yield* world.remoteHeads, ["main", "okf/fix-a", "okf/fix-a-2"]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("what the step did rides on the outcome: a merged earlier pull request it landed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			mergePull(github);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			assert.deepStrictEqual(outcome.settled?.landed, [{ topic: "fix-a", pr: 1 }]);
			assert.deepStrictEqual(outcome.settled?.withdrawn, []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a closed one it withdrew names the patch its change went to, on the outcome", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			closePull(github);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			assert.deepStrictEqual(outcome.settled?.withdrawn, [
				{ topic: "fix-a", pr: 1, patch: "okfit-settle/fix-a-1.patch" },
			]);
			assert.include(outcome.settled?.saved ?? [], "okfit-settle/fix-a-1.patch");
			assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "More.", "the withdrawn change left the checkout");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("an edit the landing could not confirm is unapplied on the outcome: saved, to be checked", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* pushBytes(world, { "beta/idea.md": LONG() }, { pull: true });
			yield* submittedEntry(world, github);
			// Upstream lands fix-a and changes another paragraph of the file the agent is editing.
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore."), "beta/idea.md": LONG({ 12: "Theirs." }) });
			mergePull(github);
			yield* world.write("beta/idea.md", LONG({ 1: "Mine." }));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.deepStrictEqual(outcome.settled?.landed, [{ topic: "fix-a", pr: 1 }], JSON.stringify(outcome));
			assert.deepStrictEqual(outcome.settled?.unapplied, ["beta/idea.md"]);
			assert.lengthOf(outcome.settled?.saved ?? [], 1, "the backup holding the edit stays saved");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a submit whose step did nothing carries no settled notes", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			pullOf(github).standing = { review: "REVIEW_REQUIRED" };
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.notProperty(outcome, "settled", JSON.stringify(outcome));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a drop-class reason means it: a submit of the capped topic is held, and only the drop frees it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* recordedEntry(world, github, { repairs: 3 });
			yield* upstreamAdds(world, { "alpha/index.md": "# changed upstream\n" });
			pullOf(github).standing = { status: "DIRTY" };
			const reports = yield* settleIn(world, github, "foreground");
			const outcome = reports[0]?._tag === "Settled" ? reports[0].outcomes[0] : undefined;
			assert.strictEqual(outcome?._tag, "NeedsResolution", JSON.stringify(reports));
			if (outcome?._tag === "NeedsResolution") assert.strictEqual(outcome.reason, REASONS.repairCap);
			assert.strictEqual(settleNext(outcome as NonNullable<typeof outcome>), "drop");
			// What a submit line would have promised does not happen: the change is held, no update.
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nA fix."));
			const held = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(held._tag, "Held", JSON.stringify(held));
			// The drop the line names forgets the entry.
			const dropped = yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] });
			assert.strictEqual(dropped[0]?._tag === "Settled" ? dropped[0].outcomes[0]?._tag : undefined, "Dropped");
			assert.deepStrictEqual((yield* readRecord(world)).entries, []);
		}).pipe(Effect.provide(github.layer));
	});
});
