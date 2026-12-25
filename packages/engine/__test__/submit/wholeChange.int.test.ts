/**
 * @module-tag int
 */

// An update must never take part of a change out of its pull request (#762). Each sequence leaves the checkout without
// some of the change of an entry okfit has no local commit of, then submits what is left. Whatever submit answers, the
// pull request must still hold what nobody said to remove.
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Effect } from "effect";
import type { SubmitOutcome } from "../../src/submit/index.js";
import { submitCheckouts } from "../../src/submit/index.js";
import {
	STOPPED_MOVE,
	amendAll,
	git,
	headAt,
	only,
	pushedHolds,
	remoteGit,
	throughSettle,
	withSwitchFailing,
} from "../utils/resolveWorld.js";
import { assertKilled, killAfterSubmitMove, killAfterSwitch } from "../utils/settleCrash.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import { pullOf, readIn, readRecord, settleIn, submittedEntry, switchFlakyPlatform } from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, seedKnowledge, upstreamAdds } from "../utils/submitWorld.js";

const submitFixA = (world: SettleWorld) =>
	Effect.gen(function* () {
		return only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
	});

/** What the pull request was opened for, in two files. */
const WHOLE = [
	["alpha/idea.md", "More."],
	["beta/idea.md", "Beta."],
] as const;

/** fix-a changes both files and is resolved into the checkout: `alpha` holds markers, `beta` is a plain working edit. */
const twoFilesResolved = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
		yield* submittedEntry(world, github);
		yield* pushedHolds(world, WHOLE);
		yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
		pullOf(github).standing = { status: "DIRTY" };
		yield* settleIn(world, github, "foreground");
		const entry = (yield* readRecord(world)).entries[0];
		assert.deepStrictEqual([entry?.state, entry?.localCommit], ["needs-resolution", ""], "control: resolved");
		assert.match(readIn(world, "alpha/idea.md") ?? "", /^<{7}/m);
		assert.include(readIn(world, "beta/idea.md") ?? "", "Beta.");
	});

/** The user's resolution of `alpha`, and a followed branch that clashes with it again. */
const clashesAgain = (world: SettleWorld) =>
	Effect.gen(function* () {
		yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
		yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther again.") });
	});

/** The required check fails, and settle marks fix-a. */
const checkFails = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		yield* headAt(world, github, "okf/fix-a");
		pullOf(github).standing = {};
		github.failedChecks.set(1, ["ci / test"]);
		yield* settleIn(world, github, "foreground");
		const entry = (yield* readRecord(world)).entries[0];
		assert.deepStrictEqual([entry?.state, entry?.localCommit], ["needs-resolution", ""], "control: marked, no commit");
	});

/** The pull request still holds every one of `texts` after a submit that answered `outcome`. */
const stillHolds = (
	world: SettleWorld,
	outcome: SubmitOutcome,
	texts: ReadonlyArray<readonly [path: string, text: string]>,
) =>
	Effect.gen(function* () {
		const gone: Array<string> = [];
		for (const [path, text] of texts) {
			if (!(yield* remoteGit(world, ["show", `okf/fix-a:${path}`])).includes(text)) gone.push(`${path} lost ${text}`);
		}
		assert.deepStrictEqual(gone, [], `the submit answered ${outcome._tag}`);
	});

const patches = (world: SettleWorld): string => {
	const dir = join(world.checkout, ".git", "okfit-settle");
	if (!existsSync(dir)) return "";
	return readdirSync(dir)
		.map((name) => readFileSync(join(dir, name), "utf8"))
		.join("\n");
};

layer(switchFlakyPlatform)("submitCheckouts: an update holds the pull request's whole change", (it) => {
	it.effect("(a) a re-resolve killed between its switch and its reapply, one file edited again", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoFilesResolved(world, github);
			yield* clashesAgain(world);
			yield* assertKilled(submitFixA(world).pipe(killAfterSwitch));
			assert.strictEqual(yield* git(world, ["status", "--porcelain"]), "", "control: both edits left the tree");
			assert.include(patches(world), "Beta.", "control: the backup holds them");

			yield* world.write("alpha/idea.md", NOTE("\n\nOther again.\n\nMore."));
			yield* stillHolds(world, yield* submitFixA(world), WHOLE);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("(a) the same kill, both files edited again, one without the text the backup holds", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoFilesResolved(world, github);
			yield* clashesAgain(world);
			yield* assertKilled(submitFixA(world).pipe(killAfterSwitch));
			yield* world.write("alpha/idea.md", NOTE("\n\nOther again.\n\nA fix."));
			yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
			yield* stillHolds(world, yield* submitFixA(world), WHOLE);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("(b) submit left the checkout alone, the edits discarded, a check failed, the fix in another file", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "README.md": "Readme.\n" });
			// A tracked change submit does not carry keeps the checkout where it is.
			yield* world.write("README.md", "Mine.\n");
			yield* submittedEntry(world, github);
			assert.strictEqual((yield* readRecord(world)).entries[0]?.localCommit, "", "control: the checkout did not move");
			yield* git(world, ["restore", "alpha/idea.md"]);
			yield* checkFails(world, github);
			yield* world.write("beta/idea.md", NOTE("\n\nA fix."));
			yield* stillHolds(world, yield* submitFixA(world), [["alpha/idea.md", "More."]]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("(b) the same, the fix in the file whose edit was discarded", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "README.md": "Readme.\n" });
			yield* world.write("README.md", "Mine.\n");
			yield* submittedEntry(world, github);
			yield* git(world, ["restore", "alpha/idea.md"]);
			yield* checkFails(world, github);
			yield* world.write("alpha/idea.md", NOTE("").replace("title: Idea", "title: A better idea"));
			yield* stillHolds(world, yield* submitFixA(world), [["alpha/idea.md", "More."]]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("(b) the edits an update left in place discarded, a check failed, the fix in another file", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoFilesResolved(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			const updated = yield* withSwitchFailing(submitFixA(world));
			assert.isTrue(updated._tag === "Updated" && updated.editsStay, JSON.stringify(updated));
			yield* git(world, ["restore", "."]);
			yield* checkFails(world, github);
			yield* world.write("alpha/new.md", NOTE("\n\nA fix."));
			yield* stillHolds(world, yield* submitFixA(world), WHOLE);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("(b) one of two resolved files discarded", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoFilesResolved(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			yield* git(world, ["restore", "beta/idea.md"]);
			yield* stillHolds(world, yield* submitFixA(world), WHOLE);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("(c) an unrecorded local commit, amended, saved on a branch as printed; then a check fails", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
			yield* assertKilled(submitFixA(world).pipe(killAfterSubmitMove(world.checkout)));
			yield* pushedHolds(world, [["alpha/idea.md", "More."]]);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore.\n\nAmended."));
			yield* amendAll(world);
			yield* git(world, ["branch", "saved"]);
			yield* throughSettle(world, github);
			assert.notInclude(readIn(world, "alpha/idea.md") ?? "", "More.", "control: the change is only on that branch");
			yield* checkFails(world, github);
			yield* world.write("beta/idea.md", NOTE("\n\nA fix."));
			yield* stillHolds(world, yield* submitFixA(world), [["alpha/idea.md", "More."]]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("(d) a re-resolve whose switch fails in its last step, one file edited again", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoFilesResolved(world, github);
			yield* clashesAgain(world);
			// Git writes the files and the index, then cannot move the branch: another process holds its lock.
			const lock = join(world.checkout, ".git", "refs", "heads", "okf", "local.lock");
			writeFileSync(lock, "");
			const failed = yield* submitFixA(world);
			rmSync(lock);
			assert.notInclude(readIn(world, "beta/idea.md") ?? "", "Beta.", "control: the files had moved");
			assert.include(patches(world), "Beta.", "control: the backup holds them");
			assert.strictEqual(failed._tag === "Failed" ? failed.message : failed._tag, STOPPED_MOVE);

			// HEAD stayed where it was, so the files go back to what they were, the edit made since beside the one set aside;
			// then the followed branch clashes as it did before.
			const steps: Array<string> = [];
			for (let n = 0; n < 4 && steps.at(-1) !== "Updated"; n++) {
				yield* world.write("alpha/idea.md", NOTE("\n\nOther again.\n\nMore."));
				const next = yield* submitFixA(world);
				steps.push(next._tag === "Refused" ? next.code : next._tag);
				yield* stillHolds(world, next, WHOLE);
			}
			assert.strictEqual(steps.at(-1), "Updated", JSON.stringify(steps));
		}).pipe(Effect.provide(github.layer));
	});

	// Not reproductions: what a fix must keep possible.
	it.effect("control: a whole resolution goes out, reworded where it clashed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoFilesResolved(world, github);
			yield* world.write("alpha/idea.md", NOTE("\n\nBoth, in other words."));
			const outcome = yield* submitFixA(world);
			assert.strictEqual(outcome._tag, "Updated", JSON.stringify(outcome));
			yield* pushedHolds(world, [
				["alpha/idea.md", "Both, in other words."],
				["beta/idea.md", "Beta."],
			]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("control: an update after the re-resolve finished goes out whole", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* twoFilesResolved(world, github);
			yield* clashesAgain(world);
			assert.strictEqual((yield* submitFixA(world))._tag, "Conflict");
			yield* world.write("alpha/idea.md", NOTE("\n\nOther again.\n\nMore."));
			const outcome = yield* submitFixA(world);
			assert.strictEqual(outcome._tag, "Updated", JSON.stringify(outcome));
			yield* pushedHolds(world, WHOLE);
		}).pipe(Effect.provide(github.layer));
	});
});
