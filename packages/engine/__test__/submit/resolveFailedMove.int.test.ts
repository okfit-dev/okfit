/**
 * @module-tag int
 */

import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
// Updates of a marked entry whose checkout move fails or is unfinished: what the next update and settle do with it, the
// re-resolve that stops part way, and the drop that stays open.
import { assert, layer } from "@effect/vitest";
import { Effect, Option } from "effect";
import type { SettleOutcome } from "../../src/settle/index.js";
import { REASONS, settleNext } from "../../src/settle/outcome.js";
import type { InFlightEntry } from "../../src/submit/index.js";
import { submitCheckouts } from "../../src/submit/index.js";
import {
	FAULTS,
	STOPPED_MOVE,
	checkFailed,
	failedMove,
	git,
	headAt,
	oneCommitOnMain,
	only,
	pushedCommit,
	remoteGit,
	resolved,
	strayRefusal,
	twoInFlightFailedMove,
	updatedOf,
	wholeChange,
	withSwitchFailing,
	withSwitchFault,
} from "../utils/resolveWorld.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import {
	assertChangesHeld,
	closePull,
	fetchMain,
	mergePull,
	pullOf,
	readIn,
	readRecord,
	recordText,
	settleIn,
	submittedEntry,
	switchFlakyPlatform,
	writeRecord,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, upstreamAdds } from "../utils/submitWorld.js";

layer(switchFlakyPlatform)("submitCheckouts: updating a marked entry", (it) => {
	it.effect(
		"probe A: a failed move after the push, then a second fix: the push still holds the original change",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* failedMove(world, github);
				yield* headAt(world, github, "okf/fix-a");
				// The check fails again on the pushed commit; the agent adds a second fix. The submit's settle step first
				// finishes the move the first update could not make, then the update goes out from the local commit it made.
				yield* world.write("alpha/third.md", NOTE("\n\nFix two."));
				const outcome = updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				assert.isTrue(outcome.checkoutMoved);
				yield* oneCommitOnMain(world, "okf/fix-a");
				const idea = yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]);
				assert.include(idea, "More.", "the change the pull request was opened for");
				assert.include(idea, "Fix one.");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/third.md"]), "Fix two.");
				const file = yield* readRecord(world);
				assert.deepStrictEqual(file.retired, [], "the rebuilt HEAD no longer holds the retired commit");
				yield* assertChangesHeld(world);
				assert.strictEqual(file.entries[0]?.localCommit, yield* git(world, ["rev-parse", "HEAD"]));
				assert.strictEqual(yield* world.localCommits, 1);
				assert.strictEqual(yield* git(world, ["status", "--porcelain"]), "");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("probe B: a record that says the change is in the working tree while HEAD holds a commit refuses", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* checkFailed(world, github);
			const marked = (yield* readRecord(world)).entries[0] as InFlightEntry;
			yield* writeRecord(world, [{ ...marked, localCommit: "" }]);
			const before = yield* world.remote.head("okf/fix-a");
			yield* world.write("alpha/other.md", NOTE("\n\nA fix."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.deepStrictEqual(outcome, {
				_tag: "Refused",
				checkout: "kb",
				code: "checkout-moved",
				message: strayRefusal(
					yield* git(world, ["rev-parse", "HEAD"]),
					yield* git(world, ["merge-base", "HEAD", "refs/remotes/origin/main"]),
					wholeChange(yield* pushedCommit(world)),
				),
			});
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), before, "nothing pushed");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("--check with an unfinished update move is refused as unsettled, and writes nothing", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* failedMove(world, github);
			assert.lengthOf((yield* readRecord(world)).retired, 1);
			const before = recordText(world);
			const head = yield* git(world, ["rev-parse", "HEAD"]);
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("", { check: true, title: "" })));
			assert.deepStrictEqual(outcome, {
				_tag: "Refused",
				checkout: "kb",
				code: "unsettled",
				message: REASONS.unfinished,
			});
			assert.strictEqual(recordText(world), before, "a --check run writes no record");
			assert.strictEqual(yield* git(world, ["rev-parse", "HEAD"]), head);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a failed move after the push, then the pull request merges: a submit of another topic goes out", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* failedMove(world, github);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.\n\nFix one.") });
			mergePull(github);
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			const file = yield* readRecord(world);
			assert.deepStrictEqual(
				file.entries.map((entry) => entry.topic),
				["fix-b"],
			);
			assert.deepStrictEqual(file.retired, [], "the Land left the retired commit behind");
			assert.strictEqual(yield* world.localCommits, 1);
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("another entry that no longer carries in the update's rebuild is resolved in the same run", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const first = yield* submittedEntry(world, github);
			pullOf(github).standing = { review: "REVIEW_REQUIRED" };
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			assert.strictEqual(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")))._tag, "Submitted");
			yield* headAt(world, github, "okf/fix-b", 2);
			github.failedChecks.set(1, ["ci / test"]);
			yield* settleIn(world, github, "foreground");
			assert.strictEqual((yield* readRecord(world)).entries[0]?.state, "needs-resolution");
			// The followed branch moves after the push, clashing with fix-b's change: the rebuild finds it on the new base.
			const step = upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta upstream.") }).pipe(
				Effect.andThen(fetchMain(world)),
				Effect.asVoid,
			);
			const services = yield* Effect.context<Effect.Services<typeof step>>();
			github.pulls.control.onAutoMerge = step.pipe(Effect.provide(services), Effect.orDie);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nFixed."));
			const outcome = updatedOf(
				only(
					yield* submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(
						Effect.ensuring(Effect.sync(() => (github.pulls.control.onAutoMerge = undefined))),
					),
				),
			);
			assert.isTrue(outcome.checkoutMoved);
			const file = yield* readRecord(world);
			const [a, b] = file.entries;
			assert.strictEqual(a?.state, "open");
			assert.strictEqual(a?.localCommit, yield* git(world, ["rev-parse", "HEAD"]));
			assert.notStrictEqual(a?.localCommit, first.localCommit);
			assert.strictEqual(b?.state, "needs-resolution");
			assert.deepStrictEqual(b?.reason, Option.some(REASONS.notCarried));
			assert.strictEqual(b?.localCommit, "", "its change is a working change again");
			const beta = readIn(world, "beta/idea.md") ?? "";
			assert.match(beta, /^<{7}/m, "carried back with markers");
			assert.include(beta, "Beta mine.");
			assert.deepStrictEqual(
				file.conflicted.map((item) => item.path),
				["beta/idea.md"],
			);
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"the base moved again and the re-resolve cannot move the checkout: Failed, nothing pushed or marked",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* resolved(world, github);
				const before = yield* world.remote.head("okf/fix-a");
				const resolution = NOTE("\n\nOther.\n\nMore.");
				yield* world.write("alpha/idea.md", resolution);
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther again.") });
				const outcome = only(yield* withSwitchFailing(submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				const failed = outcome._tag === "Failed" ? outcome : undefined;
				assert.strictEqual(failed?.operation, "checkout", JSON.stringify(outcome));
				assert.match(
					failed?.message ?? "",
					/^the change still conflicts with the followed branch, and okfit could not move the checkout onto it to show where: switch: .+\. Nothing was pushed and the checkout was left as it is; put that right, then submit again$/s,
				);
				assert.strictEqual(yield* world.remote.head("okf/fix-a"), before, "nothing pushed");
				assert.strictEqual(readIn(world, "alpha/idea.md"), resolution, "no markers written");
				const file = yield* readRecord(world);
				assert.strictEqual(file.entries[0]?.state, "needs-resolution");
				assert.deepStrictEqual(file.conflicted, [], "no path listed that holds no markers");
			}).pipe(Effect.provide(github.layer));
		},
	);

	/** The change is resolved, and the followed branch has moved over it again: the next update has to show where. */
	const clashingAgain = (world: SettleWorld, github: SettleGitHub) =>
		Effect.gen(function* () {
			yield* resolved(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther again."), "beta/idea.md": NOTE("\n\nMoved.") });
		});
	const updateAgain = (world: SettleWorld) =>
		Effect.gen(function* () {
			return only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
		});

	it.effect("on a branch of the user's own the message prints the switch back, and it works as printed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* clashingAgain(world, github);
			yield* git(world, ["switch", "-q", "-c", "mine"]);
			const outcome = yield* updateAgain(world);
			const message = outcome._tag === "Failed" ? outcome.message : JSON.stringify(outcome);
			assert.include(message, "HEAD is on neither okf/local nor the followed branch");
			const printed = /run git -C kb (switch \S+), then submit again$/.exec(message)?.[1] ?? "";
			yield* git(world, printed.split(" "));
			assert.strictEqual((yield* updateAgain(world))._tag, "Conflict");
			assert.include(readIn(world, "alpha/idea.md") ?? "", "More.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a directory in the place of a file the followed branch changed is named, and moving it away works", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* clashingAgain(world, github);
			const at = (path: string) => join(world.checkout, path);
			rmSync(at("beta/idea.md"));
			yield* world.write("beta/idea.md/inner.txt", "Mine.\n");
			const outcome = yield* updateAgain(world);
			assert.include(
				outcome._tag === "Failed" ? outcome.message : JSON.stringify(outcome),
				"moving the checkout would overwrite beta/idea.md, which settle cannot carry; move or remove it",
			);
			assert.strictEqual(readIn(world, "beta/idea.md/inner.txt"), "Mine.\n");
			renameSync(at("beta/idea.md"), at("beta/mine"));
			assert.strictEqual((yield* updateAgain(world))._tag, "Conflict");
			assert.strictEqual(readIn(world, "beta/mine/inner.txt"), "Mine.\n");
		}).pipe(Effect.provide(github.layer));
	});

	// R2-C1, probe F: another entry lands (or is withdrawn) after an update whose checkout move failed. The foreground
	// settle finishes that move first, so the checkout and the next update keep the change PR #1 was opened for.
	const otherMovesAfterFailedUpdate = (move: "land" | "withdraw") => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoInFlightFailedMove(world, github);

			if (move === "land") {
				yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta.") });
				mergePull(github, 2);
			} else closePull(github, 2);
			const reports = yield* settleIn(world, github, "foreground");
			const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
			assert.deepStrictEqual(
				outcomes.map((outcome) => outcome._tag),
				["NeedsResolution", move === "land" ? "Landed" : "Withdrawn"],
				JSON.stringify(reports),
			);
			// The checkout still holds fix-a's change, now as its own local commit, and the retired commit can go.
			assert.include(readIn(world, "alpha/idea.md") ?? "", "More.", "the change PR #1 was opened for");
			const file = yield* readRecord(world);
			assert.deepStrictEqual(
				file.entries.map((entry) => entry.topic),
				["fix-a"],
			);
			assert.strictEqual(file.entries[0]?.localCommit, yield* git(world, ["rev-parse", "HEAD"]));
			assert.deepStrictEqual(file.retired, []);
			yield* assertChangesHeld(world);

			// The check fails again; the agent adds a second fix; the update still carries the original change.
			yield* world.write("alpha/third.md", NOTE("\n\nFix two."));
			const second = updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
			assert.isTrue(second.checkoutMoved);
			yield* oneCommitOnMain(world, "okf/fix-a");
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "More.");
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/other.md"]), "Fix one.");
			assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/third.md"]), "Fix two.");
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	};

	for (const [label, fault] of FAULTS) {
		it.effect(
			`the re-resolve stops after its switch (${label}): submit says so, and the settle puts the resolution back`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					yield* resolved(world, github);
					const before = yield* world.remote.head("okf/fix-a");
					yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore, resolved."));
					yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther again.") });
					const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(fault));
					assert.deepStrictEqual(outcome, {
						_tag: "Failed",
						checkout: "kb",
						operation: "checkout",
						message: STOPPED_MOVE,
					});
					assert.strictEqual(yield* world.remote.head("okf/fix-a"), before, "nothing pushed");
					const reports = yield* settleIn(world, github, "foreground");
					const report = reports[0]?._tag === "Settled" ? reports[0] : undefined;
					// Written back, or already there when only the index was left: then the settle names the backup beside it.
					const named = [...(report?.putBack ?? []), ...(report?.unapplied ?? [])];
					assert.deepStrictEqual(named, ["alpha/idea.md"], JSON.stringify(reports));
					// Both sides changed the same line since, so it comes back between listed markers.
					assert.deepStrictEqual(report?.conflicted, ["alpha/idea.md"]);
					const text = readIn(world, "alpha/idea.md") ?? "";
					assert.include(text, "More, resolved.");
					assert.include(text, "Other again.");
				}).pipe(Effect.provide(github.layer));
			},
		);
	}

	it.effect(
		"the re-resolve stops after its switch with the fix in a new file, which stays in place: submit still says so",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const entry = yield* checkFailed(world, github);
				yield* world.write("alpha/other.md", NOTE("\n\nA fix."));
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nTheirs.") });
				const outcome = only(
					yield* submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(withSwitchFault(1, "after")),
				);
				assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "More.", "control: the checkout moved");
				assert.deepStrictEqual(outcome, {
					_tag: "Failed",
					checkout: "kb",
					operation: "checkout",
					message: STOPPED_MOVE,
				});
				// The settle the message names puts the entry's change back beside the fix.
				yield* settleIn(world, github, "foreground");
				assert.include(readIn(world, "alpha/idea.md") ?? "", "More.");
				assert.strictEqual(readIn(world, "alpha/other.md"), NOTE("\n\nA fix."));
				assert.strictEqual(
					yield* world.remote.head("okf/fix-a"),
					Option.getOrThrow(entry.pushedCommit),
					"nothing pushed",
				);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("the followed branch holds the entry's own commit: refused with the drop, nothing pushed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* checkFailed(world, github);
			yield* git(world, ["push", "-q", world.remote.path, `${entry.localCommit}:refs/heads/main`]);
			const before = yield* world.remote.head("okf/fix-a");
			yield* world.write("beta/idea.md", NOTE("\n\nA fix."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
			if (outcome._tag === "Refused") {
				assert.strictEqual(outcome.code, "checkout-moved");
				assert.strictEqual(
					outcome.message,
					"the followed branch already holds the local commit okfit recorded for this change, so okfit has nothing to update the pull request with; dropping the entry is the user's call: okfit bundles settle kb --drop fix-a, then submit your edits under a new topic",
				);
			}
			assert.strictEqual(yield* world.remote.head("okf/fix-a"), before);
			assert.include(readIn(world, "beta/idea.md") ?? "", "A fix.");
			// The way out, followed as printed: the entry goes, the edits stay and go out under a new topic.
			yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] });
			assert.deepStrictEqual((yield* readRecord(world)).entries, []);
			const next = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
			assert.strictEqual(next._tag, "Submitted", JSON.stringify(next));
			assert.include(yield* remoteGit(world, ["show", "okf/fix-b:beta/idea.md"]), "A fix.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"the finishing rebuild works and the Resolve it queues fails: the way out submit prints brings it all back",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* twoInFlightFailedMove(world, github);
				// The base clashes with fix-b, so the finishing rebuild cannot carry it and queues its Resolve: the second switch.
				yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta upstream.") });
				yield* world.write("alpha/third.md", NOTE("\n\nFix two."));
				const heads = yield* Effect.forEach(["okf/fix-a", "okf/fix-b"], (name) => world.remote.head(name));
				const lost = (yield* readRecord(world)).entries[1]?.localCommit ?? "";
				const outcome = only(
					yield* submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(withSwitchFault(2, "before")),
				);
				assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
				if (outcome._tag === "Refused") {
					assert.strictEqual(outcome.code, "checkout-moved");
					assert.include(outcome.message, lost.slice(0, 12));
					assert.include(outcome.message, "run okfit bundles settle kb, which puts back what the checkout lost");
				}
				assert.deepStrictEqual(
					yield* Effect.forEach(["okf/fix-a", "okf/fix-b"], (name) => world.remote.head(name)),
					heads,
				);

				yield* settleIn(world, github, "foreground");
				const b = (yield* readRecord(world)).entries[1];
				assert.strictEqual(b?.state, "needs-resolution");
				assert.deepStrictEqual(b?.reason, Option.some(REASONS.notCarried));
				const beta = readIn(world, "beta/idea.md") ?? "";
				assert.match(beta, /^<{7}/m);
				assert.include(beta, "Beta.");
				assert.strictEqual(
					readIn(world, "alpha/third.md"),
					NOTE("\n\nFix two."),
					"the working edit survived both runs",
				);
				yield* assertChangesHeld(world);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("probe F: another entry lands after a failed update move; the change stays, the next update holds it", () =>
		otherMovesAfterFailedUpdate("land"),
	);

	it.effect("probe F, withdraw: another entry is withdrawn after a failed update move; the change stays", () =>
		otherMovesAfterFailedUpdate("withdraw"),
	);

	// R3-C1, probe NC: the landing upstream clashes with fix-a's change, so the finishing rebuild cannot carry it: the
	// entry is resolved from the commit the checkout held before the push, markers where it clashes.
	it.effect(
		"probe NC: the finishing move cannot carry fix-a: resolved with markers, the next update holds the change",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* twoInFlightFailedMove(world, github);
				yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta."), "alpha/idea.md": NOTE("\n\nTheirs.") });
				mergePull(github, 2);
				const reports = yield* settleIn(world, github, "foreground");
				const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
				assert.deepStrictEqual(
					outcomes.map((outcome) => outcome._tag),
					["NeedsResolution", "Landed"],
					JSON.stringify(reports),
				);
				const idea = readIn(world, "alpha/idea.md") ?? "";
				assert.match(idea, /^<{7}/m, "the markers the outcome names are there");
				assert.include(idea, "More.");
				assert.include(idea, "Theirs.");
				const file = yield* readRecord(world);
				assert.deepStrictEqual(file.retired, []);
				assert.deepStrictEqual(
					file.conflicted.map((item) => item.path),
					["alpha/idea.md"],
				);
				assert.strictEqual(file.entries[0]?.state, "needs-resolution");
				yield* assertChangesHeld(world);

				yield* world.write("alpha/idea.md", NOTE("\n\nTheirs.\n\nMore."));
				const outcome = updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				assert.isTrue(outcome.checkoutMoved);
				yield* oneCommitOnMain(world, "okf/fix-a");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "More.");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/other.md"]), "Fix one.");
				yield* assertChangesHeld(world);
			}).pipe(Effect.provide(github.layer));
		},
	);

	// R3-C2, probe CB: the followed branch moves under fix-a's change after the failed move; the submit's settle step
	// finishes the move as a Resolve from the commit the checkout held, so the markers are there before any update.
	it.effect(
		"probe CB: the base moved after a failed move: the settle step resolves it; the update holds the change",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const entry = yield* checkFailed(world, github);
				yield* world.write("alpha/other.md", NOTE("\n\nFix one."));
				const first = updatedOf(only(yield* withSwitchFailing(submitCheckouts(yield* world.set, optionsFor("fix-a")))));
				assert.isFalse(first.checkoutMoved);
				assert.deepStrictEqual((yield* readRecord(world)).retired, [{ topic: "fix-a", commit: entry.localCommit }]);
				yield* headAt(world, github, "okf/fix-a");
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nTheirs.") });
				yield* world.write("alpha/third.md", NOTE("\n\nFix two."));
				const refused = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
				assert.strictEqual(refused._tag, "Refused", JSON.stringify(refused));
				if (refused._tag === "Refused") assert.strictEqual(refused.code, "unresolved-conflict");
				const idea = readIn(world, "alpha/idea.md") ?? "";
				assert.match(idea, /^<{7}/m);
				assert.include(idea, "More.");
				assert.deepStrictEqual((yield* readRecord(world)).retired, []);
				yield* assertChangesHeld(world);

				yield* world.write("alpha/idea.md", NOTE("\n\nTheirs.\n\nMore."));
				const outcome = updatedOf(only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a"))));
				assert.isTrue(outcome.checkoutMoved);
				yield* oneCommitOnMain(world, "okf/fix-a");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/idea.md"]), "More.");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/other.md"]), "Fix one.");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:alpha/third.md"]), "Fix two.");
				yield* assertChangesHeld(world);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect(
		"the finishing move fails: the real cause reported, fix-a needs a drop, nothing else ran, every submit is unsettled",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* twoInFlightFailedMove(world, github);
				yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta.") });
				mergePull(github, 2);
				const text = recordText(world);
				const heads = yield* world.remoteHeads;
				const tips = yield* Effect.forEach(heads, (head) => world.remote.head(head));
				const merges = github.pulls.autoMerge.length;
				const reports = yield* withSwitchFailing(settleIn(world, github, "foreground"));
				const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
				// The switch's own failure, with its real operation; its message is diagnostic text (stderr only).
				const cause = outcomes[2];
				assert.strictEqual(cause?._tag, "Failed", JSON.stringify(outcomes));
				if (cause?._tag === "Failed") {
					assert.strictEqual(cause.topic, "");
					assert.strictEqual(cause.operation, "checkout");
					assert.include(cause.message, "the switch was made to fail");
				}
				assert.deepStrictEqual(reports, [
					{
						_tag: "Settled",
						checkout: "kb",
						outcomes: [
							{
								_tag: "NeedsResolution",
								topic: "fix-a",
								pr: 1,
								reason: REASONS.unfinished,
								paths: [],
								check: Option.none(),
							},
							{
								_tag: "Failed",
								topic: "fix-b",
								operation: "finish",
								message: "settle did nothing for this entry while an earlier update's checkout move is unfinished",
							},
							cause as SettleOutcome,
						],
						// fix-b merged upstream and was not landed.
						behind: 1,
						pinDrift: false,
						onFollowed: false,
						conflicted: [],
						saved: [],
						unapplied: [],
						leftover: [],
						overwrittenGenerated: [],
					},
				]);
				assert.strictEqual(settleNext(outcomes[0] as SettleOutcome), "drop", "the way out a submit cannot give");
				assert.strictEqual(recordText(world), text, "the record is byte-identical: fix-b is not landed");
				assert.deepStrictEqual(yield* Effect.forEach(heads, (head) => world.remote.head(head)), tips, "nothing pushed");
				assert.strictEqual(github.pulls.autoMerge.length, merges, "no re-request");
				yield* assertChangesHeld(world);

				yield* world.write("beta/other.md", NOTE("\n\nAnother topic."));
				const outcome = only(yield* withSwitchFailing(submitCheckouts(yield* world.set, optionsFor("fix-c"))));
				assert.deepStrictEqual(outcome, {
					_tag: "Refused",
					checkout: "kb",
					code: "unsettled",
					message: REASONS.unfinished,
				});
				assert.strictEqual(recordText(world), text);
				assert.deepStrictEqual(yield* world.remoteHeads, heads);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect(
		"--drop of the unfinished entry runs though the finish fails: saved from the pushed commit, both records gone, PR open",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* twoInFlightFailedMove(world, github);
				const heads = yield* world.remoteHeads;
				const tips = yield* Effect.forEach(heads, (head) => world.remote.head(head));
				// The finishing move's switch fails; the drop's own switch, the next one, works.
				const reports = yield* withSwitchFailing(
					settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] }),
					1,
				);
				const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
				assert.deepStrictEqual(
					outcomes.slice(0, 2),
					[
						{ _tag: "Dropped", topic: "fix-a", patch: Option.some("okfit-settle/fix-a-1.patch") },
						{
							_tag: "Failed",
							topic: "fix-b",
							operation: "finish",
							message: "settle did nothing for this entry while an earlier update's checkout move is unfinished",
						},
					],
					JSON.stringify(outcomes),
				);
				assert.strictEqual(outcomes[2]?._tag, "Failed", "the finishing move's own failure follows");
				// The pushed commit holds the whole change the pull request has: the first change and the fix.
				const patch = readFileSync(join(world.checkout, ".git", "okfit-settle", "fix-a-1.patch"), "utf8");
				assert.include(patch, "More.");
				assert.include(patch, "Fix one.");
				const file = yield* readRecord(world);
				assert.deepStrictEqual(
					file.entries.map((entry) => entry.topic),
					["fix-b"],
				);
				assert.deepStrictEqual(file.retired, []);
				assert.deepStrictEqual(file.built, []);
				assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "More.", "the dropped change left the checkout");
				assert.strictEqual(pullOf(github, 1).info.state, "open", "the pull request is left open");
				assert.deepStrictEqual(yield* Effect.forEach(heads, (head) => world.remote.head(head)), tips, "nothing pushed");
				yield* assertChangesHeld(world);

				// Nothing is left to finish: a submit is no longer refused unsettled.
				yield* world.write("beta/other.md", NOTE("\n\nAnother topic."));
				const next = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-c")));
				assert.notStrictEqual(next._tag === "Refused" ? next.code : next._tag, "unsettled", JSON.stringify(next));
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("--drop of another entry waits while the finish fails: nothing dropped, the record unchanged", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoInFlightFailedMove(world, github);
			const text = recordText(world);
			// Only the finishing move's switch fails: a drop that ran would switch, and show.
			const reports = yield* withSwitchFailing(
				settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-b"] }),
				1,
			);
			const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
			assert.deepStrictEqual(
				outcomes.slice(0, 2).map((outcome) => outcome._tag),
				["NeedsResolution", "Failed"],
				JSON.stringify(outcomes),
			);
			assert.strictEqual(recordText(world), text);
			assert.isTrue(existsSync(join(world.checkout, ".git", "okfit-submit.json")));
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("--drop naming the unfinished entry and another, the finish failing: both go in one move", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoInFlightFailedMove(world, github);
			const reports = yield* withSwitchFailing(
				settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a", "fix-b"] }),
				1,
			);
			const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
			assert.deepStrictEqual(
				outcomes.slice(0, 2).map((outcome) => outcome._tag),
				["Dropped", "Dropped"],
				JSON.stringify(outcomes),
			);
			const file = yield* readRecord(world);
			assert.deepStrictEqual(file.entries, []);
			assert.deepStrictEqual(file.retired, []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("remote-only with an unfinished move: needs a foreground run, no GitHub read, push or record write", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoInFlightFailedMove(world, github);
			pullOf(github, 2).standing = { status: "DIRTY" };
			const text = recordText(world);
			const tip = yield* world.remote.head("okf/fix-b");
			const calls = github.pulls.calls.length;
			for (const mode of ["remote-only", "check"] as const) {
				const reports = yield* settleIn(world, github, mode);
				const outcomes = reports[0]?._tag === "Settled" ? reports[0].outcomes : [];
				assert.deepStrictEqual(
					outcomes,
					[
						{ _tag: "NeedsForeground", topic: "fix-a", pr: 1, action: "finish" },
						{ _tag: "NeedsForeground", topic: "fix-b", pr: 2, action: "finish" },
					],
					mode,
				);
			}
			assert.strictEqual(recordText(world), text);
			assert.strictEqual(yield* world.remote.head("okf/fix-b"), tip, "no repair push");
			assert.strictEqual(github.pulls.calls.length, calls, "nothing read from GitHub");
			yield* assertChangesHeld(world);
		}).pipe(Effect.provide(github.layer));
	});
});
