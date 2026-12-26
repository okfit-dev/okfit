/**
 * @module-tag int
 */

// rebuildCheckout builds a checkout's new state to the side (the fetched base, the remaining entries as local
// commits) and switches the checkout to it in one step, then carries the marked entry and the unsubmitted edits back
// as working changes. Everything before the switch touches only the side tree and the git directory.
import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, join, relative } from "node:path";
import { assert, layer } from "@effect/vitest";
import { ApplyConflictError, Git, GitCommandError, PatchDoesNotApplyError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, FileSystem, Option } from "effect";
import type { CheckoutPlan } from "../../src/settle/checkout.js";
import { patchPathFor, rebuildCheckout, saveDropped } from "../../src/settle/checkout.js";
import type { InFlightEntry } from "../../src/submit/index.js";
import { InFlightRecordError } from "../../src/submit/inflight.js";
import { REWRITE_CONFIG } from "../utils/network.js";
import type { SettleWorld } from "../utils/settleWorld.js";
import {
	CONFLICT_EXAMPLE,
	LONG,
	checkoutState,
	entryOf,
	jobFor,
	localEntry,
	pushBytes,
	readIn,
	recordedOf,
	settleLeftovers,
	subcommandOf,
	workingEntry,
} from "../utils/settleWorld.js";
import { NOTE, makeWorld, seedKnowledge, submitPlatform, upstreamAdds } from "../utils/submitWorld.js";

/** A plan for `world`, its recorded local commits every one {@link localEntry} made there. */
const plan = (world: SettleWorld, over: Partial<CheckoutPlan> = {}): CheckoutPlan => ({
	keep: [],
	marked: Option.none(),
	withdraw: Option.none(),
	recorded: recordedOf(world),
	...over,
});

const git = (world: SettleWorld, args: ReadonlyArray<string>) =>
	GitFixture.git(world.checkout, [...args]).pipe(Effect.map((out) => out.trim()));

const branchOf = (world: SettleWorld) => git(world, ["rev-parse", "--abbrev-ref", "HEAD"]);
const headOf = (world: SettleWorld) => git(world, ["rev-parse", "HEAD"]);
const hasLocal = (world: SettleWorld) =>
	git(world, ["for-each-ref", "--format=%(refname)", "refs/heads/okf/local"]).pipe(Effect.map((out) => out !== ""));
/** What the index holds beyond `HEAD`: nothing staged once the rebuild is done. */
const staged = (world: SettleWorld) => git(world, ["diff", "--cached", "--name-only"]);

const clean = (world: SettleWorld) =>
	Effect.gen(function* () {
		assert.deepStrictEqual(yield* settleLeftovers(world), { extraWorktrees: 0, refs: "" });
	});

/** A world with one submitted entry (`alpha/idea.md`) whose pull request merged upstream: the base holds it. */
const landed = Effect.gen(function* () {
	const world = yield* makeWorld();
	const merged = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
	yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
	return { world, merged };
});

layer(submitPlatform)("rebuildCheckout", (it) => {
	it.effect("Land, nothing left: on the followed branch at the base, okf/local deleted", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			assert.deepStrictEqual(result, {
				localCommits: [],
				conflicted: [],
				baselines: [],
				notCarried: [],
				overwrittenGenerated: [],
				onFollowed: true,
				saved: [],
				unapplied: [],
				leftover: [],
				withdrawn: Option.none(),
				dropped: [],
			});
			assert.strictEqual(yield* branchOf(world), "main");
			assert.strictEqual(yield* headOf(world), job.base);
			assert.isFalse(yield* hasLocal(world));
			assert.strictEqual(yield* git(world, ["status", "--porcelain"]), "");
			yield* clean(world);
		}),
	);

	it.effect("Land with unsubmitted edits that apply cleanly: carried byte for byte, nothing staged", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			yield* world.write("alpha/new.md", NOTE("\n\nNew."));
			yield* world.write("README.md", "outside every bundle\n");
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			assert.deepStrictEqual(result.conflicted, []);
			assert.deepStrictEqual(result.unapplied, []);
			// No entry is left and no local commit: the followed branch, with the edits as working changes.
			assert.isTrue(result.onFollowed);
			assert.strictEqual(yield* branchOf(world), "main");
			assert.strictEqual(yield* headOf(world), job.base);
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nBeta mine."));
			assert.strictEqual(readIn(world, "alpha/new.md"), NOTE("\n\nNew."));
			assert.strictEqual(readIn(world, "README.md"), "outside every bundle\n");
			assert.strictEqual(readIn(world, "alpha/idea.md"), NOTE("\n\nMore."));
			assert.strictEqual(yield* staged(world), "");
			yield* clean(world);
		}),
	);

	it.effect("Land with one keep entry: okf/local is the base plus one unsigned local commit holding it", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			const keep = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta.") }, 2);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world, { keep: [keep] }));
			assert.isFalse(result.onFollowed);
			assert.deepStrictEqual(result.notCarried, []);
			assert.strictEqual(result.localCommits.length, 1);
			const commit = result.localCommits[0]?.commit ?? "";
			assert.deepStrictEqual(result.localCommits, [{ topic: "fix-b", commit }]);
			assert.strictEqual(yield* branchOf(world), "okf/local");
			assert.strictEqual(yield* headOf(world), commit);
			assert.strictEqual(yield* git(world, ["rev-parse", `${commit}^1`]), job.base);
			assert.include(yield* git(world, ["show", `${commit}:beta/idea.md`]), "Beta.");
			assert.notInclude(yield* git(world, ["cat-file", "commit", commit]), "gpgsig", "unsigned");
			assert.include(yield* git(world, ["log", "-1", "--format=%B", commit]), "Okfit-Topic: fix-b");
			assert.strictEqual(yield* git(world, ["status", "--porcelain"]), "");
			yield* clean(world);
		}),
	);

	it.effect("Land where an unsubmitted edit clashes with the new base: markers there, the other edits intact", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta upstream.") });
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			yield* world.write("alpha/new.md", NOTE("\n\nNew."));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			assert.strictEqual(yield* headOf(world), job.base, "the checkout moved");
			assert.deepStrictEqual(result.conflicted, ["beta/idea.md"]);
			assert.deepStrictEqual(result.unapplied, [], "the untracked file the switch left is not applied again");
			const beta = readIn(world, "beta/idea.md") ?? "";
			assert.match(beta, /^<<<<<<< /m);
			assert.include(beta, "Beta mine.");
			assert.include(beta, "Beta upstream.");
			assert.strictEqual(readIn(world, "alpha/new.md"), NOTE("\n\nNew."));
			assert.strictEqual(yield* staged(world), "", "the index holds HEAD again, no unmerged entry");
			yield* clean(world);
		}),
	);

	it.effect("an untracked file the new tree also tracks: both sides kept as markers", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* upstreamAdds(world, { "alpha/new.md": NOTE("\n\nTheirs.") });
			yield* world.write("alpha/new.md", NOTE("\n\nMine."));
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world));
			assert.deepStrictEqual(result.conflicted, ["alpha/new.md"]);
			const text = readIn(world, "alpha/new.md") ?? "";
			assert.match(text, /^<<<<<<< /m);
			assert.include(text, "Mine.");
			assert.include(text, "Theirs.");
		}),
	);

	it.effect("an unsubmitted edit to a generated index.md is not carried and is named", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/index.md": "# alpha\n" });
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore."), "alpha/index.md": "# alpha upstream\n" });
			yield* world.write("alpha/index.md", "# alpha by hand\n");
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world));
			assert.deepStrictEqual(result.overwrittenGenerated, ["alpha/index.md"]);
			assert.deepStrictEqual(result.conflicted, []);
			assert.strictEqual(readIn(world, "alpha/index.md"), "# alpha upstream\n");
		}),
	);

	it.effect("Resolve: the marked entry's edits are working changes, the clash holds markers, no local commit", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const marked = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") });
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nTheirs.") });
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world, { marked: Option.some(marked) }));
			assert.deepStrictEqual(result.localCommits, []);
			assert.deepStrictEqual(result.conflicted, ["alpha/idea.md"]);
			assert.deepStrictEqual(result.baselines, [{ path: "alpha/idea.md", baseline: 0 }]);
			// The entry stays in flight, so the checkout stays on okf/local, now at the base.
			assert.isFalse(result.onFollowed);
			assert.strictEqual(yield* branchOf(world), "okf/local");
			assert.strictEqual(yield* headOf(world), job.base);
			const text = readIn(world, "alpha/idea.md") ?? "";
			assert.match(text, /^<<<<<<< /m);
			assert.include(text, "Mine.");
			assert.include(text, "Theirs.");
			assert.strictEqual(yield* staged(world), "");
			yield* clean(world);
		}),
	);

	it.effect("Resolve: a file whose base version shows a conflict example has that many marker lines as baseline", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE }) });
			const marked = yield* localEntry(world, "fix-a", {
				"alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE, 11: "Mine eleven." }),
			});
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE, 11: "Theirs eleven." }) });
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world, { marked: Option.some(marked) }));
			assert.deepStrictEqual(result.conflicted, ["alpha/long.md"]);
			// The two example lines were there before settle's apply; the conflict added its own.
			assert.deepStrictEqual(result.baselines, [{ path: "alpha/long.md", baseline: 2 }]);
			const text = readIn(world, "alpha/long.md") ?? "";
			assert.strictEqual(text.match(/^(?:<{7}|>{7})(?: |$)/gm)?.length, 4);
		}),
	);

	it.effect("Resolve: a conflict example the entry itself adds counts in the baseline", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG() });
			const marked = yield* localEntry(world, "fix-a", {
				"alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE, 11: "Mine eleven." }),
			});
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 11: "Theirs eleven." }) });
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world, { marked: Option.some(marked) }));
			assert.deepStrictEqual(result.conflicted, ["alpha/long.md"]);
			assert.deepStrictEqual(result.baselines, [{ path: "alpha/long.md", baseline: 2 }]);
			const text = readIn(world, "alpha/long.md") ?? "";
			assert.strictEqual(text.match(/^(?:<{7}|>{7})(?: |$)/gm)?.length, 4, "the example's two and settle's two");
		}),
	);

	it.effect("Resolve: a conflict example the followed version removed does not count, though the entry held it", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE }) });
			const marked = yield* localEntry(world, "fix-a", {
				"alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE, 11: "Mine eleven." }),
			});
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 11: "Theirs eleven." }) });
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world, { marked: Option.some(marked) }));
			const text = readIn(world, "alpha/long.md") ?? "";
			assert.strictEqual(text.match(/^(?:<{7}|>{7})(?: |$)/gm)?.length, 2, "settle's two only");
			// A baseline of 2 would read settle's own markers as resolved, and a submit would push them.
			assert.deepStrictEqual(result.baselines, [{ path: "alpha/long.md", baseline: 0 }]);
		}),
	);

	it.effect("Resolve: a conflict example only in an unsubmitted edit that did not land does not count", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG() });
			const marked = yield* localEntry(world, "fix-a", { "alpha/long.md": LONG({ 11: "Mine eleven." }) });
			yield* world.write("alpha/long.md", LONG({ 1: CONFLICT_EXAMPLE, 11: "Mine eleven." }));
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 11: "Theirs eleven." }) });
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world, { marked: Option.some(marked) }));
			// git does not apply the later patch to a file the marked one left conflicted: only the backup has the example.
			const text = readIn(world, "alpha/long.md") ?? "";
			assert.strictEqual(text.match(/^(?:<{7}|>{7})(?: |$)/gm)?.length, 2, "settle's two only");
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result));
			assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "+<<<<<<< ours");
			assert.deepStrictEqual(result.baselines, [{ path: "alpha/long.md", baseline: 0 }]);
		}),
	);

	it.effect("Resolve: a conflict example in the unsubmitted edit that conflicts itself counts in the baseline", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG() });
			const marked = yield* localEntry(world, "fix-a", { "alpha/long.md": LONG({ 6: "Mine six." }) });
			yield* world.write("alpha/long.md", LONG({ 1: CONFLICT_EXAMPLE, 6: "Mine six.", 11: "Later eleven." }));
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 11: "Theirs eleven." }) });
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world, { marked: Option.some(marked) }));
			const text = readIn(world, "alpha/long.md") ?? "";
			assert.include(text, "Mine six.", "control: the marked change landed");
			assert.strictEqual(text.match(/^(?:<{7}|>{7})(?: |$)/gm)?.length, 4, "the example's two and settle's two");
			assert.deepStrictEqual(result.baselines, [{ path: "alpha/long.md", baseline: 2 }]);
		}),
	);

	it.effect("Resolve: an example both sides added counts once, though the followed version removed another", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE }) });
			const marked = yield* localEntry(world, "fix-a", {
				"alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE, 6: CONFLICT_EXAMPLE, 11: "Mine eleven." }),
			});
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 6: CONFLICT_EXAMPLE, 11: "Theirs eleven." }) });
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world, { marked: Option.some(marked) }));
			const text = readIn(world, "alpha/long.md") ?? "";
			assert.strictEqual(text.match(/^(?:<{7}|>{7})(?: |$)/gm)?.length, 4, "one example's two and settle's two");
			// A baseline of 4 would read settle's own markers as resolved, and a submit would push them.
			assert.deepStrictEqual(result.baselines, [{ path: "alpha/long.md", baseline: 2 }]);
		}),
	);

	it.effect("Resolve: a conflict example the entry itself removes does not count, though upstream still has it", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE }) });
			const marked = yield* localEntry(world, "fix-a", { "alpha/long.md": LONG({ 11: "Mine eleven." }) });
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 1: CONFLICT_EXAMPLE, 11: "Theirs eleven." }) });
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world, { marked: Option.some(marked) }));
			const text = readIn(world, "alpha/long.md") ?? "";
			assert.strictEqual(text.match(/^(?:<{7}|>{7})(?: |$)/gm)?.length, 2, "settle's two only");
			assert.deepStrictEqual(result.baselines, [{ path: "alpha/long.md", baseline: 0 }]);
		}),
	);

	it.effect("Resolve: a later unsubmitted edit to the marked entry's file is applied on top of it", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG() });
			const marked = yield* localEntry(world, "fix-a", { "alpha/long.md": LONG({ 2: "Mine two." }) });
			yield* world.write("alpha/long.md", LONG({ 2: "Mine two.", 11: "Later eleven." }));
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 6: "Theirs six." }) });
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world, { marked: Option.some(marked) }));
			assert.deepStrictEqual(result.conflicted, []);
			assert.strictEqual(
				readIn(world, "alpha/long.md"),
				LONG({ 2: "Mine two.", 6: "Theirs six.", 11: "Later eleven." }),
			);
		}),
	);

	it.effect("Resolve: a later edit to a file still conflicted is saved under okfit-settle and listed", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG() });
			const marked = yield* localEntry(world, "fix-a", { "alpha/long.md": LONG({ 2: "Mine two." }) });
			yield* world.write("alpha/long.md", LONG({ 2: "Mine two.", 11: "Later eleven." }));
			yield* upstreamAdds(world, { "alpha/long.md": LONG({ 2: "Theirs two." }) });
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world, { marked: Option.some(marked) }));
			assert.deepStrictEqual(result.conflicted, ["alpha/long.md"]);
			assert.deepStrictEqual(result.unapplied, [], "a conflicted path is listed once, as conflicted");
			const text = readIn(world, "alpha/long.md") ?? "";
			assert.match(text, /^<<<<<<< /m);
			const dir = join(job.gitDir, "okfit-settle");
			const saved = execFileSync("ls", [dir], { encoding: "utf8" })
				.split("\n")
				.filter((name) => name !== "");
			assert.strictEqual(saved.length, 1, JSON.stringify(saved));
			assert.include(readFileSync(join(dir, saved[0] ?? ""), "utf8"), "Later eleven.");
			assert.strictEqual(yield* staged(world), "");
		}),
	);

	it.effect("Resolve of an entry with no local commit: its edits are working changes already, applied once", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const marked = yield* workingEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") });
			yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta upstream.") });
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world, { marked: Option.some(marked) }));
			assert.deepStrictEqual(result.conflicted, []);
			assert.strictEqual(readIn(world, "alpha/idea.md"), NOTE("\n\nMine."));
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nBeta upstream."));
		}),
	);

	it.effect(
		"Resolve of a conflicting entry with no local commit: markers from its working edits, applied once, saved",
		() =>
			Effect.gen(function* () {
				const world = yield* makeWorld();
				const marked = yield* workingEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") });
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nTheirs.") });
				const job = yield* jobFor(world);
				const result = yield* rebuildCheckout(job, plan(world, { marked: Option.some(marked) }));
				assert.deepStrictEqual(result.conflicted, ["alpha/idea.md"]);
				const text = readIn(world, "alpha/idea.md") ?? "";
				assert.match(text, /^<<<<<<< /m);
				assert.include(text, "Mine.");
				// Its change was applied once, from the working edits: one carried patch, kept because it conflicted.
				assert.strictEqual((text.match(/^<<<<<<< /gm) ?? []).length, 1, "one conflict, not two");
				assert.strictEqual(result.saved.length, 1, JSON.stringify(result));
				assert.match(result.saved[0] ?? "", /^okfit-settle\/unsubmitted-fix-a-[0-9a-f]{40}\.patch$/);
				assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "Mine.");
			}),
	);

	it.effect("a base that names a tag, not a commit, is refused before anything moves", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			const job = yield* jobFor(world);
			yield* GitFixture.git(world.checkout, ["tag", "-a", "-m", "a tag", "planted", job.base]);
			const tag = yield* git(world, ["rev-parse", "refs/tags/planted"]);
			assert.notStrictEqual(tag, job.base, "control: the tag is an object of its own");
			const before = yield* checkoutState(world);
			const error = yield* Effect.flip(rebuildCheckout({ ...job, base: tag }, plan(world)));
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.deepStrictEqual(yield* checkoutState(world), before);
			yield* clean(world);
		}),
	);

	it.effect("Withdraw: the patch is written and reproduces the change; the checkout drops it, keeps the rest", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const closed = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nWithdrawn.") });
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			const patchPath = patchPathFor(job.gitDir, closed);
			const result = yield* rebuildCheckout(job, plan(world, { withdraw: Option.some({ entry: closed, patchPath }) }));
			assert.isTrue(result.onFollowed);
			assert.deepStrictEqual(result.conflicted, []);
			assert.strictEqual(readIn(world, "alpha/idea.md"), NOTE(""), "the withdrawn change is gone");
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nBeta mine."));
			// The saved patch applies onto the base and gives back the entry's edit.
			const probe = join(world.dir, "probe");
			yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.path, probe]);
			yield* GitFixture.git(probe, ["checkout", "-q", "--detach", job.base]);
			yield* GitFixture.git(probe, ["apply", patchPath]);
			assert.strictEqual(readFileSync(join(probe, "alpha/idea.md"), "utf8"), NOTE("\n\nWithdrawn."));
			yield* clean(world);
		}),
	);

	it.effect("Withdraw: a later unsubmitted edit on the withdrawn file is applied three-way onto the new state", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG() });
			const closed = yield* localEntry(world, "fix-a", { "alpha/long.md": LONG({ 2: "Withdrawn two." }) });
			yield* world.write("alpha/long.md", LONG({ 2: "Withdrawn two.", 11: "Later eleven." }));
			const job = yield* jobFor(world);
			const patchPath = patchPathFor(job.gitDir, closed);
			const result = yield* rebuildCheckout(job, plan(world, { withdraw: Option.some({ entry: closed, patchPath }) }));
			assert.deepStrictEqual(result.conflicted, []);
			assert.strictEqual(readIn(world, "alpha/long.md"), LONG({ 11: "Later eleven." }));
		}),
	);

	it.effect(
		"Withdraw refused again and again: the one patch it saved is found by its content, and nothing piles up",
		() =>
			Effect.gen(function* () {
				const world = yield* makeWorld();
				const closed = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nWithdrawn.") }, 1);
				const keep = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta.") }, 2);
				const job = yield* jobFor(world);
				const patchPath = patchPathFor(job.gitDir, closed);
				const withdraw = Option.some({ entry: closed, patchPath });
				const refusedRun = Effect.flip(
					rebuildCheckout(
						job,
						plan(world, {
							withdraw,
							keep: [keep],
							// The patch is saved by then, and the move is refused.
							recordBuilt: () => Effect.fail(new InFlightRecordError({ path: "in-flight.json", message: "full disk" })),
						}),
					),
				);
				const dir = join(job.gitDir, "okfit-settle");
				// The user's own file has the first name.
				mkdirSync(dir);
				writeFileSync(patchPath, "the user's own patch\n");
				assert.strictEqual((yield* refusedRun)._tag, "CheckoutNotBuilt");
				const second = `${basename(patchPath, ".patch")}-2.patch`;
				const saved = readFileSync(join(dir, second));
				assert.include(saved.toString("utf8"), "Withdrawn.");
				for (let run = 0; run < 3; run++) assert.strictEqual((yield* refusedRun)._tag, "CheckoutNotBuilt");
				assert.deepStrictEqual([...savedIn(job.gitDir)].sort(), [basename(patchPath), second].sort());
				assert.strictEqual(readFileSync(patchPath, "utf8"), "the user's own patch\n");
				assert.deepStrictEqual(readFileSync(join(dir, second)), saved);
				// The run that is not refused names the patch that is there.
				const result = yield* rebuildCheckout(job, plan(world, { withdraw, keep: [keep] }));
				assert.deepStrictEqual(result.withdrawn, Option.some(`okfit-settle/${second}`));
				assert.deepStrictEqual([...savedIn(job.gitDir)].sort(), [basename(patchPath), second].sort());
			}),
	);

	it.effect("Withdraw where the name is a link to a file with the same bytes: the link is passed over", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const closed = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nWithdrawn.") });
			const job = yield* jobFor(world);
			const patchPath = patchPathFor(job.gitDir, closed);
			const drop = { entry: closed, patchPath, sources: [closed.localCommit] };
			assert.strictEqual(Option.getOrThrow(yield* saveDropped(job, drop)).name, `okfit-settle/${basename(patchPath)}`);
			const elsewhere = join(world.dir, "elsewhere.patch");
			renameSync(patchPath, elsewhere);
			symlinkSync(elsewhere, patchPath);
			const again = `okfit-settle/${basename(patchPath, ".patch")}-2.patch`;
			assert.strictEqual(Option.getOrThrow(yield* saveDropped(job, drop)).name, again);
			// and the copy is found the next time, for a drop as for a withdraw
			assert.strictEqual(Option.getOrThrow(yield* saveDropped(job, drop)).name, again);
			assert.lengthOf(savedIn(job.gitDir), 2);
		}),
	);

	it.effect("Withdraw when okfit-settle cannot be made (a file is there): CheckoutNotBuilt, checkout identical", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const closed = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nWithdrawn.") });
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			writeFileSync(join(job.gitDir, "okfit-settle"), "in the way\n");
			const before = yield* checkoutState(world);
			const patchPath = patchPathFor(job.gitDir, closed);
			const error = yield* Effect.flip(
				rebuildCheckout(job, plan(world, { withdraw: Option.some({ entry: closed, patchPath }) })),
			);
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.notInclude(error.message, world.checkout, "no absolute checkout path");
			// `isConfinementRefusal` is false for a file where the directory goes: the plain wording, not the link one.
			assert.strictEqual(
				error.message,
				"the withdrawn change could not be saved under the git directory's okfit-settle",
			);
			assert.deepStrictEqual(yield* checkoutState(world), before);
			yield* clean(world);
		}),
	);

	it.effect("Withdraw when okfit-settle is a link: CheckoutNotBuilt, nothing written behind it", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const closed = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nWithdrawn.") });
			const job = yield* jobFor(world);
			const outside = join(world.dir, "outside");
			mkdirSync(outside);
			symlinkSync(outside, join(job.gitDir, "okfit-settle"));
			const before = yield* checkoutState(world);
			const patchPath = patchPathFor(job.gitDir, closed);
			const error = yield* Effect.flip(
				rebuildCheckout(job, plan(world, { withdraw: Option.some({ entry: closed, patchPath }) })),
			);
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			// The confinement's refusal of the link is worded as one.
			assert.strictEqual(
				error.message,
				"the withdrawn change could not be saved: the git directory's okfit-settle, or an entry in it, is a symbolic link or not a directory",
			);
			assert.deepStrictEqual(execFileSync("ls", [outside], { encoding: "utf8" }), "");
			assert.deepStrictEqual(yield* checkoutState(world), before);
		}),
	);

	it.effect(
		"Withdraw of an entry with no local commit: the patch is the pushed commit's, the work tree unchanged",
		() =>
			Effect.gen(function* () {
				const world = yield* makeWorld();
				const closed = yield* workingEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nWorking.") });
				yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
				const job = yield* jobFor(world);
				const patchPath = patchPathFor(job.gitDir, closed);
				const result = yield* rebuildCheckout(
					job,
					plan(world, { withdraw: Option.some({ entry: closed, patchPath }) }),
				);
				assert.deepStrictEqual(result.conflicted, []);
				assert.include(readFileSync(patchPath, "utf8"), "Working.");
				assert.strictEqual(readIn(world, "alpha/idea.md"), NOTE("\n\nWorking."));
				assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nBeta mine."));
			}),
	);

	it.effect("a keep entry that does not apply is notCarried and not committed; the move still completes", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			const keep = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta mine.") }, 2);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore."), "beta/idea.md": NOTE("\n\nBeta theirs.") });
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world, { keep: [keep] }));
			assert.deepStrictEqual(result.notCarried, ["fix-b"]);
			assert.deepStrictEqual(result.localCommits, []);
			assert.strictEqual(yield* headOf(world), job.base);
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nBeta theirs."));
			yield* clean(world);
		}),
	);

	it.effect("a fault on the switch: CheckoutNotBuilt, the checkout byte-identical, no stray ref or worktree", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			const keep = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta.") }, 2);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* world.write("alpha/new.md", NOTE("\n\nNew."));
			const job = yield* jobFor(world);
			const before = yield* checkoutState(world);
			let asked = 0;
			const error = yield* Effect.flip(
				rebuildCheckout(job, plan(world, { keep: [keep] })).pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						checkoutExpecting: (cwd, ref) =>
							Effect.suspend(() => {
								asked++;
								return Effect.fail(
									GitCommandError.make({
										kind: "failed",
										args: ["checkout", ref],
										cwd,
										exitCode: 1,
										stderr: "fault\n",
									}),
								);
							}),
					})),
				),
			);
			assert.strictEqual(asked, 1, "the switch was reached");
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.deepStrictEqual(yield* checkoutState(world), before);
			yield* clean(world);
		}),
	);

	it.effect("a run that stops right after the switch still has every unsubmitted edit saved", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			const exit = yield* Effect.exit(
				rebuildCheckout(job, plan(world)).pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						apply: (cwd, patch, options) => (cwd === job.dir ? Effect.die("stopped") : real.apply(cwd, patch, options)),
					})),
				),
			);
			assert.strictEqual(exit._tag, "Failure");
			assert.strictEqual(yield* headOf(world), job.base, "the switch happened");
			assert.notInclude(readIn(world, "beta/idea.md") ?? "", "Beta mine.", "the switch reset the edit");
			const dir = join(job.gitDir, "okfit-settle");
			const saved = execFileSync("ls", [dir], { encoding: "utf8" })
				.split("\n")
				.filter((name) => name !== "");
			assert.strictEqual(saved.length, 1, JSON.stringify(saved));
			// The backup applies onto the new state and gives the edit back.
			yield* GitFixture.git(world.checkout, ["apply", "--3way", join(dir, saved[0] ?? "")]);
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nBeta mine."));
		}),
	);

	it.effect("an edit made while the side tree is built stops the switch: CheckoutNotBuilt, the edit kept", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			const keep = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta.") }, 2);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* world.write("alpha/new.md", NOTE("\n\nNew."));
			const job = yield* jobFor(world);
			const head = yield* headOf(world);
			const error = yield* Effect.flip(
				rebuildCheckout(job, plan(world, { keep: [keep] })).pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						commit: (cwd, message, options) =>
							real
								.commit(cwd, message, options)
								.pipe(Effect.tap(() => world.write("alpha/new.md", NOTE("\n\nNewer.")))),
					})),
				),
			);
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.strictEqual(yield* headOf(world), head);
			assert.strictEqual(readIn(world, "alpha/new.md"), NOTE("\n\nNewer."));
			yield* clean(world);
		}),
	);

	it.effect("an ignored file where the new tree puts a file: CheckoutNotBuilt, nothing moved", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { ".gitignore": "alpha/secret.md\n" });
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore."), "alpha/secret.md": "tracked upstream\n" });
			yield* world.write("alpha/secret.md", "mine, ignored\n");
			const job = yield* jobFor(world);
			const before = yield* checkoutState(world);
			const error = yield* Effect.flip(rebuildCheckout(job, plan(world)));
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.include(error.message, "alpha/secret.md");
			assert.deepStrictEqual(yield* checkoutState(world), before);
			assert.strictEqual(readIn(world, "alpha/secret.md"), "mine, ignored\n");
		}),
	);

	it.effect("a local followed branch holding commits beyond the base is never reset: CheckoutNotBuilt", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			// okf/local holds only recorded commits; main gains a commit of the person's own, then HEAD goes back.
			yield* GitFixture.git(world.checkout, ["checkout", "-q", "main"]);
			yield* GitFixture.git(world.checkout, [
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@t",
				"commit",
				"-q",
				"--allow-empty",
				"-m",
				"a commit of the person's own on main",
			]);
			const own = yield* headOf(world);
			yield* GitFixture.git(world.checkout, ["checkout", "-q", "okf/local"]);
			const job = yield* jobFor(world);
			const before = yield* checkoutState(world);
			const error = yield* Effect.flip(rebuildCheckout(job, plan(world)));
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.include(error.message, "settle will not reset it");
			assert.deepStrictEqual(yield* checkoutState(world), before);
			assert.strictEqual(yield* git(world, ["rev-parse", "refs/heads/main"]), own);
		}),
	);

	it.effect("rebuildCheckout makes no network call", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			const keep = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta.") }, 2);
			const closed = yield* workingEntry(world, "fix-c", { "alpha/c.md": NOTE("\n\nC.") }, 3);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			const job = yield* jobFor(world);
			const patchPath = patchPathFor(job.gitDir, closed);
			const [, spawns] = yield* GitFixture.recordSpawns(
				rebuildCheckout(job, plan(world, { keep: [keep], withdraw: Option.some({ entry: closed, patchPath }) })),
			);
			const network = new Set(["fetch", "ls-remote", "push", "pull", "clone"]);
			const own = spawns.filter((spawn) => !spawn.child);
			assert.isAbove(own.length, 0, "control: the recorder saw the rebuild's spawns");
			assert.deepStrictEqual(
				own.map((spawn) => subcommandOf(spawn.argv)).filter((name) => name !== undefined && network.has(name)),
				[],
			);
		}),
	);

	it.effect("a hostile entry is refused before anything runs", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const good = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
			const job = yield* jobFor(world);
			const before = yield* checkoutState(world);
			const hostile: ReadonlyArray<InFlightEntry> = [
				{ ...good, localCommit: "HEAD~1" },
				{ ...good, topic: "../../escape" },
				{ ...good, branch: "main" },
			];
			for (const entry of hostile) {
				const error = yield* Effect.flip(rebuildCheckout(job, plan(world, { keep: [entry] })));
				assert.strictEqual(error._tag, "MountGitError", JSON.stringify(entry));
			}
			const mismatched = yield* Effect.flip(
				rebuildCheckout(
					job,
					plan(world, { withdraw: Option.some({ entry: good, patchPath: join(world.dir, "elsewhere.patch") }) }),
				),
			);
			assert.strictEqual(mismatched._tag, "MountGitError");
			assert.isFalse(existsSync(join(world.dir, "elsewhere.patch")));
			assert.deepStrictEqual(yield* checkoutState(world), before);
		}),
	);
});

layer(submitPlatform)("patchPathFor", (it) => {
	it.effect("stays inside the git directory for a 60-character topic", () =>
		Effect.sync(() => {
			const topic = "a".repeat(60);
			const gitDir = "/work/kb/.git";
			const file = patchPathFor(gitDir, entryOf(topic, "", [], 7));
			assert.strictEqual(file, `/work/kb/.git/okfit-settle/${topic}-7.patch`);
			assert.isFalse(relative(gitDir, file).startsWith(".."));
		}),
	);

	it.effect("a name that is not a topic never reaches the path", () =>
		Effect.sync(() => {
			const file = patchPathFor("/work/kb/.git", entryOf("../../x", "", [], 7));
			assert.isFalse(relative("/work/kb/.git/okfit-settle", file).startsWith(".."));
			assert.notInclude(file, "..");
		}),
	);
});

/** The files under the git directory's `okfit-settle/`, none when it is absent. */
const savedIn = (gitDir: string): ReadonlyArray<string> => {
	const dir = join(gitDir, "okfit-settle");
	return existsSync(dir)
		? execFileSync("ls", [dir], { encoding: "utf8" })
				.split("\n")
				.filter((name) => name !== "")
		: [];
};

const BYTES = (fill: number): Uint8Array => Uint8Array.from({ length: 64 }, (_, i) => (i % 7 === 0 ? 0 : fill));

layer(submitPlatform)("rebuildCheckout, what the switch must not lose", (it) => {
	it.effect("a staged new file is carried over the switch", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("alpha/staged.md", NOTE("\n\nStaged."));
			yield* GitFixture.git(world.checkout, ["add", "alpha/staged.md"]);
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world));
			assert.deepStrictEqual(result.unapplied, []);
			assert.strictEqual(readIn(world, "alpha/staged.md"), NOTE("\n\nStaged."));
			assert.strictEqual(yield* staged(world), "");
		}),
	);

	it.effect("a git mv rename is carried: the new name holds the file, the old one is gone", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* GitFixture.git(world.checkout, ["mv", "beta/idea.md", "beta/moved.md"]);
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world));
			assert.deepStrictEqual(result.unapplied, []);
			assert.strictEqual(readIn(world, "beta/moved.md"), NOTE(""));
			assert.isUndefined(readIn(world, "beta/idea.md"));
		}),
	);

	it.effect("a staged file whose work tree differs is carried as the work-tree version", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("alpha/both.md", NOTE("\n\nStaged version."));
			yield* GitFixture.git(world.checkout, ["add", "alpha/both.md"]);
			yield* world.write("alpha/both.md", NOTE("\n\nWork-tree version."));
			yield* rebuildCheckout(yield* jobFor(world), plan(world));
			assert.strictEqual(readIn(world, "alpha/both.md"), NOTE("\n\nWork-tree version."));
		}),
	);

	it.effect("a binary clash writes no markers: the path is unapplied and the local bytes stay in a saved patch", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const seed = join(world.dir, "binary-seed");
			yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.path, seed]);
			writeFileSync(join(seed, "alpha/pic.bin"), BYTES(1));
			yield* GitFixture.git(seed, ["add", "alpha/pic.bin"]);
			yield* GitFixture.git(seed, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "binary"]);
			yield* GitFixture.git(seed, ["push", "-q", "origin", "HEAD:main"]);
			yield* GitFixture.git(world.checkout, [
				"fetch",
				"-q",
				world.remote.path,
				"+refs/heads/main:refs/remotes/origin/main",
			]);
			yield* GitFixture.git(world.checkout, ["reset", "-q", "--hard", "refs/remotes/origin/main"]);
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
			const oldHead = yield* headOf(world);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			// Upstream and the agent both change the binary file.
			const other = join(world.dir, "binary-up");
			yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.path, other]);
			writeFileSync(join(other, "alpha/pic.bin"), BYTES(2));
			yield* GitFixture.git(other, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "up"]);
			yield* GitFixture.git(other, ["push", "-q", "origin", "HEAD:main"]);
			writeFileSync(join(world.checkout, "alpha/pic.bin"), BYTES(3));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			assert.deepStrictEqual(result.unapplied, ["alpha/pic.bin"]);
			assert.deepStrictEqual(result.conflicted, [], "no marker lines were written");
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result.saved));
			const saved = join(job.gitDir, result.saved[0] ?? "");
			assert.isTrue(existsSync(saved));
			// The saved patch gives the agent's bytes back onto the commit the edit was made on.
			const probe = join(world.dir, "binary-probe");
			yield* GitFixture.git(world.checkout, ["worktree", "add", "-q", "--detach", probe, oldHead]);
			yield* GitFixture.git(probe, ["apply", saved]);
			assert.deepStrictEqual(new Uint8Array(readFileSync(join(probe, "alpha/pic.bin"))), BYTES(3));
			yield* GitFixture.git(world.checkout, ["worktree", "remove", "--force", probe]);
		}),
	);

	it.effect(
		"a later edit that will not apply onto a conflicted path is saved; the path is listed as conflicted only",
		() =>
			Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* seedKnowledge(world, { "alpha/long.md": LONG() });
				const marked = yield* localEntry(world, "fix-a", { "alpha/long.md": LONG({ 2: "Mine two." }) });
				yield* world.write("alpha/long.md", LONG({ 2: "Mine two.", 11: "Later eleven." }));
				yield* upstreamAdds(world, { "alpha/long.md": LONG({ 2: "Theirs two." }) });
				const job = yield* jobFor(world);
				const result = yield* rebuildCheckout(job, plan(world, { marked: Option.some(marked) }));
				assert.deepStrictEqual(result.conflicted, ["alpha/long.md"], "the marked patch's markers");
				assert.deepStrictEqual(result.unapplied, [], "the path is conflicted, so it is not also unapplied");
				assert.strictEqual(result.saved.length, 1);
				assert.match(result.saved[0] ?? "", /^okfit-settle\/unsubmitted-fix-a-[0-9a-f]+\.patch$/);
				assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "Later eleven.");
			}),
	);

	it.effect("a backup left by a run that died after its switch is reported and kept", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			const job = yield* jobFor(world);
			mkdirSync(join(job.gitDir, "okfit-settle"));
			const leftover = join(job.gitDir, "okfit-settle", `unsubmitted-${"a".repeat(40)}.patch`);
			const named = join(job.gitDir, "okfit-settle", `unsubmitted-fix-a-${"b".repeat(40)}.patch`);
			writeFileSync(leftover, "an earlier run's edits\n");
			writeFileSync(named, "a resolve's edits\n");
			const result = yield* rebuildCheckout(job, plan(world));
			assert.deepStrictEqual(result.leftover, [
				`okfit-settle/unsubmitted-${"a".repeat(40)}.patch`,
				`okfit-settle/unsubmitted-fix-a-${"b".repeat(40)}.patch`,
			]);
			assert.deepStrictEqual(result.saved, []);
			assert.strictEqual(readFileSync(leftover, "utf8"), "an earlier run's edits\n");
			assert.strictEqual(readFileSync(named, "utf8"), "a resolve's edits\n");
		}),
	);

	it.effect("a link planted at the backup's name is passed over, never written through", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			const outside = join(world.dir, "outside.patch");
			mkdirSync(join(job.gitDir, "okfit-settle"));
			symlinkSync(outside, join(job.gitDir, "okfit-settle", `unsubmitted-${job.base}.patch`));
			const result = yield* rebuildCheckout(job, plan(world));
			assert.deepStrictEqual(result.unapplied, []);
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nBeta mine."));
			assert.isFalse(existsSync(outside), "nothing was written through the link");
		}),
	);

	it.effect("a run that leaves nothing saved removes the empty okfit-settle directory", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			assert.deepStrictEqual(result.saved, []);
			assert.isFalse(existsSync(join(job.gitDir, "okfit-settle")));
		}),
	);

	it.effect("a commit of a person's own on okf/local beyond the recorded ones refuses: nothing moved", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("alpha/own.md", NOTE("\n\nOwn."));
			yield* GitFixture.git(world.checkout, ["add", "alpha/own.md"]);
			yield* GitFixture.git(world.checkout, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "own"]);
			const job = yield* jobFor(world);
			const before = yield* checkoutState(world);
			const error = yield* Effect.flip(rebuildCheckout(job, plan(world)));
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.deepStrictEqual(yield* checkoutState(world), before);
			assert.deepStrictEqual(savedIn(job.gitDir), []);
		}),
	);

	it.effect("a detached HEAD holding commits refuses: nothing moved", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* GitFixture.git(world.checkout, ["checkout", "-q", "--detach"]);
			yield* GitFixture.git(world.checkout, [
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@t",
				"commit",
				"-q",
				"--allow-empty",
				"-m",
				"detached work",
			]);
			const job = yield* jobFor(world);
			const before = yield* checkoutState(world);
			const error = yield* Effect.flip(rebuildCheckout(job, plan(world)));
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.deepStrictEqual(yield* checkoutState(world), before);
		}),
	);

	it.effect("a detached HEAD refuses even with every commit recorded: nothing moved", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* GitFixture.git(world.checkout, ["checkout", "-q", "--detach"]);
			const job = yield* jobFor(world);
			const before = yield* checkoutState(world);
			const error = yield* Effect.flip(rebuildCheckout(job, plan(world)));
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.include(error.message, "neither okf/local nor the followed branch");
			assert.deepStrictEqual(yield* checkoutState(world), before);
		}),
	);

	it.effect("okf/local holding an unrecorded commit while HEAD sits on the followed branch refuses", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* GitFixture.git(world.checkout, [
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@t",
				"commit",
				"-q",
				"--allow-empty",
				"-m",
				"own on okf/local",
			]);
			yield* GitFixture.git(world.checkout, ["checkout", "-q", "main"]);
			const job = yield* jobFor(world);
			const before = yield* checkoutState(world);
			const error = yield* Effect.flip(rebuildCheckout(job, plan(world)));
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.deepStrictEqual(yield* checkoutState(world), before);
		}),
	);

	it.effect("control: the same checkout with every commit recorded moves", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* GitFixture.git(world.checkout, ["checkout", "-q", "main"]);
			const result = yield* rebuildCheckout(yield* jobFor(world), plan(world));
			assert.isTrue(result.onFollowed);
		}),
	);
});

/** Binary bytes (NUL every 7th) that also hold a line that looks like a conflict marker. */
const MARKED_BYTES = (fill: number): Uint8Array =>
	new Uint8Array([
		...BYTES(fill),
		...new TextEncoder().encode("\n<<<<<<< not a conflict\n=======\n>>>>>>> nor this\n"),
	]);

layer(submitPlatform)("rebuildCheckout, what counts as a conflict", (it) => {
	it.effect("a binary clash whose upstream bytes hold a marker-like line is unapplied, its edit saved", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* pushBytes(world, { "alpha/pic.bin": BYTES(1) }, { pull: true });
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* pushBytes(world, { "alpha/pic.bin": MARKED_BYTES(2) });
			writeFileSync(join(world.checkout, "alpha/pic.bin"), BYTES(3));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			assert.deepStrictEqual(result.conflicted, []);
			assert.deepStrictEqual(result.unapplied, ["alpha/pic.bin"]);
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result.saved));
		}),
	);

	it.effect("a -merge text file whose upstream shows a conflict example is unapplied, its edit saved", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const fenced = (extra: string) =>
				NOTE(
					`\n\nHow a conflict looks:\n\n\`\`\`text\n<<<<<<< ours\nmine\n=======\ntheirs\n>>>>>>> theirs\n\`\`\`${extra}`,
				);
			yield* seedKnowledge(world, {
				".gitattributes": "alpha/fence.md -merge\n",
				"alpha/fence.md": NOTE("\n\nPlain."),
			});
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore."), "alpha/fence.md": fenced("") });
			yield* world.write("alpha/fence.md", NOTE("\n\nPlain, edited."));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			assert.deepStrictEqual(result.conflicted, []);
			assert.deepStrictEqual(result.unapplied, ["alpha/fence.md"]);
			assert.strictEqual(result.saved.length, 1);
			assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "Plain, edited.");
		}),
	);

	it.effect("an eol=crlf path where git kept theirs, marker-like lines and all, is unapplied, its edit saved", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const example = NOTE("\n\nAn example:\n\n<<<<<<< ours\nmine\n=======\ntheirs\n>>>>>>> theirs");
			yield* seedKnowledge(world, {
				".gitattributes": "alpha/crlf.md -merge eol=crlf\n",
				"alpha/crlf.md": NOTE("\n\nPlain."),
			});
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore."), "alpha/crlf.md": example });
			yield* world.write("alpha/crlf.md", NOTE("\n\nPlain, edited.").replace(/\n/g, "\r\n"));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			// Control: the work tree holds the new tree's version converted, so its bytes are not the blob's.
			assert.include(readIn(world, "alpha/crlf.md") ?? "", "\r\n<<<<<<< ours", "control: git checked it out as CRLF");
			assert.deepStrictEqual(result.conflicted, []);
			assert.deepStrictEqual(result.unapplied, ["alpha/crlf.md"]);
			assert.strictEqual(result.saved.length, 1);
			assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "Plain, edited.");
		}),
	);

	it.effect("a conflict that changed a file but left no marker line is unapplied, its edit saved", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			// git reports a conflict, yet the file it wrote holds no marker line: nothing says where the clash is.
			const result = yield* rebuildCheckout(job, plan(world)).pipe(
				Effect.updateService(Git, (git) => ({
					...git,
					apply: (cwd, patch, options) =>
						cwd === job.dir
							? Effect.sync(() => writeFileSync(join(world.checkout, "beta/idea.md"), "half of a merge\n")).pipe(
									Effect.andThen(Effect.fail(ApplyConflictError.make({ cwd, paths: ["beta/idea.md"] }))),
								)
							: git.apply(cwd, patch, options),
				})),
			);
			assert.deepStrictEqual(result.conflicted, []);
			assert.deepStrictEqual(result.unapplied, ["beta/idea.md"]);
			assert.strictEqual(result.saved.length, 1);
			assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "Beta mine.");
		}),
	);

	it.effect("a path staged while the side tree is built refuses the switch; the file is still there", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") }, 1);
			const keep = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nBeta.") }, 2);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* world.write("alpha/new.md", NOTE("\n\nNew."));
			const job = yield* jobFor(world);
			const error = yield* Effect.flip(
				rebuildCheckout(job, plan(world, { keep: [keep] })).pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						commit: (cwd, message, options) =>
							real.commit(cwd, message, options).pipe(Effect.tap(() => real.add(world.checkout, ["alpha/new.md"]))),
					})),
				),
			);
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.strictEqual(readIn(world, "alpha/new.md"), NOTE("\n\nNew."));
		}),
	);

	it.effect("a run that dies right after the switch leaves a backup with a diff for every carried path", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("alpha/staged.md", NOTE("\n\nStaged."));
			yield* GitFixture.git(world.checkout, ["add", "alpha/staged.md"]);
			yield* world.write("alpha/untracked.md", NOTE("\n\nUntracked."));
			yield* world.write("beta/idea.md", NOTE("\n\nTracked edit."));
			const job = yield* jobFor(world);
			const exit = yield* Effect.exit(
				rebuildCheckout(job, plan(world)).pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						apply: (cwd, patch, options) => (cwd === job.dir ? Effect.die("stopped") : real.apply(cwd, patch, options)),
					})),
				),
			);
			assert.strictEqual(exit._tag, "Failure");
			assert.strictEqual(yield* headOf(world), job.base, "the switch happened");
			const saved = savedIn(job.gitDir);
			assert.strictEqual(saved.length, 1, JSON.stringify(saved));
			const backup = readFileSync(join(job.gitDir, "okfit-settle", saved[0] ?? ""), "utf8");
			for (const rel of ["alpha/staged.md", "alpha/untracked.md", "beta/idea.md"]) {
				assert.include(backup, `diff --git a/${rel} b/${rel}`, rel);
			}
		}),
	);

	it.effect("a failed patch with no path to name keeps its backup", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			const real = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") });
			// The record names a path git tracks on neither side: the marked patch is reported under no path.
			const marked = { ...real, paths: ["not/tracked.md"] };
			yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nUp.") });
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world, { marked: Option.some(marked) })).pipe(
				Effect.updateService(Git, (git) => ({
					...git,
					apply: (cwd, patch, options) =>
						cwd === job.dir
							? Effect.fail(PatchDoesNotApplyError.make({ cwd, paths: [] }))
							: git.apply(cwd, patch, options),
				})),
			);
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result));
			assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "Mine.");
		}),
	);

	it.effect("a backup an earlier run left is never taken for the run's own, even with the same bytes: it stays", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("alpha/new.md", NOTE("\n\nNew."));
			const job = yield* jobFor(world);
			// The last read before the switch fails, so the run stops and keeps the backup it wrote.
			yield* Effect.flip(
				rebuildCheckout(job, plan(world)).pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						workingChanges: (cwd, options) =>
							Effect.suspend(() =>
								cwd === job.dir && backupsIn(job.gitDir).length > 0
									? Effect.fail(
											GitCommandError.make({ kind: "failed", args: ["status"], cwd, exitCode: 1, stderr: "no" }),
										)
									: real.workingChanges(cwd, options),
							),
					})),
				),
			);
			const [left, ...others] = savedIn(job.gitDir);
			assert.isDefined(left);
			assert.deepStrictEqual(others, []);
			const bytes = readFileSync(join(job.gitDir, "okfit-settle", left ?? ""));
			// The same edits onto the same commit: this run writes a backup of the same bytes, and removes its own.
			const result = yield* rebuildCheckout(job, plan(world));
			assert.deepStrictEqual(result.leftover, [`okfit-settle/${left}`]);
			assert.deepStrictEqual(savedIn(job.gitDir), [left]);
			assert.deepStrictEqual(readFileSync(join(job.gitDir, "okfit-settle", left ?? "")), bytes);
		}),
	);

	it.effect("an okfit-settle that cannot be read is a refusal, never an empty list", () =>
		Effect.acquireUseRelease(
			Effect.gen(function* () {
				const { world } = yield* landed;
				const job = yield* jobFor(world);
				const dir = join(job.gitDir, "okfit-settle");
				mkdirSync(dir);
				writeFileSync(join(dir, `unsubmitted-${"d".repeat(40)}.patch`), "an earlier run's edits\n");
				chmodSync(dir, 0o000);
				return { world, job, dir };
			}),
			({ world, job }) =>
				Effect.gen(function* () {
					const before = yield* checkoutState(world);
					const error = yield* Effect.flip(rebuildCheckout(job, plan(world)));
					assert.strictEqual(error._tag, "CheckoutNotBuilt");
					assert.deepStrictEqual(yield* checkoutState(world), before);
				}),
			({ dir }) => Effect.sync(() => chmodSync(dir, 0o755)),
		),
	);

	it.effect("only a regular file with a name the backup mints is a leftover", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			const job = yield* jobFor(world);
			const dir = join(job.gitDir, "okfit-settle");
			mkdirSync(join(dir, `unsubmitted-${"a".repeat(40)}.patch`), { recursive: true });
			symlinkSync(join(world.dir, "nowhere"), join(dir, `unsubmitted-${"b".repeat(40)}.patch`));
			writeFileSync(join(dir, "unsubmitted-x.patch"), "a withdraw patch for the topic unsubmitted-x\n");
			writeFileSync(join(dir, "unsubmitted-\u001b[31m.patch"), "a control character\n");
			writeFileSync(join(dir, `unsubmitted-${"c".repeat(40)}-2.patch`), "a real backup\n");
			const result = yield* rebuildCheckout(job, plan(world));
			assert.deepStrictEqual(result.leftover, [`okfit-settle/unsubmitted-${"c".repeat(40)}-2.patch`]);
		}),
	);
});

/** The user's global config for a test: the harness's rewrite, plus a merge driver that keeps "ours" (Pro Git's recipe). */
const keepOursConfig = (world: SettleWorld): string => {
	const file = join(world.dir, "global-keepmine.gitconfig");
	writeFileSync(file, `[include]\n\tpath = ${REWRITE_CONFIG}\n[merge "keepmine"]\n\tdriver = true\n`);
	return file;
};

const withGlobal = (file: string) => Effect.provide(GitFixture.layerIsolatedWith({ globalConfig: file }));

layer(submitPlatform)("rebuildCheckout, bytes over git's word", (it) => {
	it.effect(
		"an edit made after the backup is written is still caught by the comparison's own read: nothing moves",
		() =>
			Effect.gen(function* () {
				const { world } = yield* landed;
				yield* world.write("alpha/new.md", NOTE("\n\nNew."));
				const job = yield* jobFor(world);
				const head = yield* headOf(world);
				let edited = false;
				const error = yield* Effect.flip(
					rebuildCheckout(job, plan(world)).pipe(
						Effect.updateService(Git, (real) => ({
							...real,
							// The comparison's own read, the one that runs once the backup is written: the agent saves an
							// edit right before it.
							workingChanges: (cwd, options) =>
								Effect.suspend(() => {
									if (cwd === job.dir && !edited && backupsIn(job.gitDir).length > 0) {
										edited = true;
										writeFileSync(join(world.checkout, "beta/idea.md"), NOTE("\n\nSaved late."));
									}
									return real.workingChanges(cwd, options);
								}),
						})),
					),
				);
				assert.isTrue(edited, "control: the edit was made after the backup was written");
				assert.strictEqual(error._tag, "CheckoutNotBuilt");
				assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nSaved late."));
				assert.strictEqual(yield* headOf(world), head, "nothing moved");
				assert.deepStrictEqual(savedIn(job.gitDir), [], "the backup written for the move is removed");
			}),
	);

	it.effect("a conflict git reports with no path keeps its patch saved", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world)).pipe(
				Effect.updateService(Git, (git) => ({
					...git,
					apply: (cwd, patch, options) =>
						cwd === job.dir
							? Effect.sync(() => writeFileSync(join(world.checkout, "beta/idea.md"), "something else\n")).pipe(
									Effect.andThen(Effect.fail(ApplyConflictError.make({ cwd, paths: [] }))),
								)
							: git.apply(cwd, patch, options),
				})),
			);
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result));
			assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "Beta mine.");
		}),
	);

	it.effect("a merge driver that keeps ours reports a clean apply: the path is unapplied, its edit saved", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { ".gitattributes": "alpha/u.md merge=keepmine\n", "alpha/u.md": LONG() });
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore."), "alpha/u.md": LONG({ 2: "Theirs two." }) });
			yield* world.write("alpha/u.md", LONG({ 2: "Mine two." }));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world)).pipe(withGlobal(keepOursConfig(world)));
			// Control: the driver ran and kept upstream's text, so the agent's edit is not in the tree.
			assert.strictEqual(readIn(world, "alpha/u.md"), LONG({ 2: "Theirs two." }), "control: the driver kept ours");
			assert.deepStrictEqual(result.conflicted, []);
			assert.deepStrictEqual(result.unapplied, ["alpha/u.md"]);
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result.saved));
			assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "Mine two.");
		}),
	);

	it.effect("one patch with a marker clash and a path the driver silently kept: each reported, the patch saved", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { ".gitattributes": "alpha/u.md merge=keepmine\n", "alpha/u.md": LONG() });
			const marked = yield* localEntry(world, "fix-a", {
				"alpha/idea.md": NOTE("\n\nMine."),
				"alpha/u.md": LONG({ 2: "Mine two." }),
			});
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nTheirs."), "alpha/u.md": LONG({ 2: "Theirs two." }) });
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world, { marked: Option.some(marked) })).pipe(
				withGlobal(keepOursConfig(world)),
			);
			assert.deepStrictEqual(result.conflicted, ["alpha/idea.md"]);
			assert.deepStrictEqual(result.unapplied, ["alpha/u.md"]);
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result.saved));
			assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "Mine two.");
		}),
	);

	it.effect("the marked patch's paths come from its commit, not the record: a silent keep is caught either way", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { ".gitattributes": "alpha/u.md merge=keepmine\n", "alpha/u.md": LONG() });
			const real = yield* localEntry(world, "fix-a", { "alpha/u.md": LONG({ 2: "Mine two." }) });
			// The record names no path at all: only git knows what the commit touches.
			const marked = { ...real, paths: [] };
			yield* upstreamAdds(world, { "alpha/u.md": LONG({ 2: "Theirs two." }) });
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world, { marked: Option.some(marked) })).pipe(
				withGlobal(keepOursConfig(world)),
			);
			assert.deepStrictEqual(result.unapplied, ["alpha/u.md"]);
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result.saved));
		}),
	);
});

/** The user's global config for a test: the harness's rewrite, plus a merge driver named `name` running `driver`. */
const driverConfig = (world: SettleWorld, name: string, driver: string): string => {
	const file = join(world.dir, `global-${name}.gitconfig`);
	writeFileSync(file, `[include]\n\tpath = ${REWRITE_CONFIG}\n[merge "${name}"]\n\tdriver = ${driver}\n`);
	return file;
};

/** The `unsubmitted-*` backups under the git directory's `okfit-settle/`. */
const backupsIn = (gitDir: string): ReadonlyArray<string> =>
	savedIn(gitDir).filter((name) => name.startsWith("unsubmitted-"));

layer(submitPlatform)("rebuildCheckout, the one rule for deleting a backup", (it) => {
	it.effect("a driver that settles a clash for one side: the edit that did not land is saved, the path unapplied", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { ".gitattributes": "alpha/u.md merge=keepmine\n", "alpha/u.md": LONG() });
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore."), "alpha/u.md": LONG({ 2: "Theirs two." }) });
			yield* world.write("alpha/u.md", LONG({ 2: "Mine two.", 11: "Mine eleven." }));
			const job = yield* jobFor(world);
			const config = driverConfig(world, "keepmine", "git merge-file --ours %A %O %B");
			const result = yield* rebuildCheckout(job, plan(world)).pipe(withGlobal(config));
			// Control: the driver merged one hunk and settled the clashing one for upstream.
			assert.strictEqual(readIn(world, "alpha/u.md"), LONG({ 2: "Theirs two.", 11: "Mine eleven." }), "control");
			assert.deepStrictEqual(result.conflicted, []);
			assert.deepStrictEqual(result.unapplied, ["alpha/u.md"]);
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result));
			assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "Mine two.");
		}),
	);

	it.effect("a text conflict with markers keeps its patch saved and the path conflicted", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta upstream.") });
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			assert.deepStrictEqual(result.conflicted, ["beta/idea.md"]);
			assert.deepStrictEqual(result.unapplied, []);
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result));
			// No entry is carried back, so the edits belong to no topic okfit knows.
			assert.match(result.saved[0] ?? "", /^okfit-settle\/unsubmitted-[0-9a-f]{40}\.patch$/);
			assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "Beta mine.");
		}),
	);

	it.effect("a clean apply onto a file upstream did not touch: the bytes are the agent's, the patch is deleted", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nBeta mine."));
			assert.deepStrictEqual(result.saved, []);
			assert.deepStrictEqual(result.unapplied, []);
			assert.deepStrictEqual(backupsIn(job.gitDir), []);
		}),
	);

	it.effect("a clean merge onto a file upstream changed elsewhere keeps its patch, the path unapplied", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG() });
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore."), "alpha/long.md": LONG({ 2: "Theirs two." }) });
			yield* world.write("alpha/long.md", LONG({ 11: "Mine eleven." }));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			// Control: git merged both sides cleanly; the file is not the agent's version, so nothing proves the edit.
			assert.strictEqual(readIn(world, "alpha/long.md"), LONG({ 2: "Theirs two.", 11: "Mine eleven." }), "control");
			assert.deepStrictEqual(result.conflicted, []);
			assert.deepStrictEqual(result.unapplied, ["alpha/long.md"]);
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result));
			assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "Mine eleven.");
		}),
	);

	it.effect("a backup an earlier run left is in leftover, not in saved", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			mkdirSync(join(job.gitDir, "okfit-settle"));
			const name = `unsubmitted-${"e".repeat(40)}.patch`;
			writeFileSync(join(job.gitDir, "okfit-settle", name), "an earlier run's edits\n");
			const result = yield* rebuildCheckout(job, plan(world));
			assert.deepStrictEqual(result.leftover, [`okfit-settle/${name}`]);
			assert.deepStrictEqual(result.saved, []);
			assert.strictEqual(readFileSync(join(job.gitDir, "okfit-settle", name), "utf8"), "an earlier run's edits\n");
		}),
	);

	it.effect("an eol=crlf file upstream did not touch reads back as the snapshot's bytes: the patch is deleted", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, {
				".gitattributes": "alpha/crlf.md eol=crlf\n",
				"alpha/crlf.md": NOTE("\n\nPlain."),
			});
			yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			const mine = NOTE("\n\nPlain, edited.").replace(/\n/g, "\r\n");
			yield* world.write("alpha/crlf.md", mine);
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			assert.strictEqual(readIn(world, "alpha/crlf.md"), mine, "control: the work tree holds CRLF after the apply");
			assert.deepStrictEqual(result.unapplied, []);
			assert.deepStrictEqual(result.saved, []);
		}),
	);

	it.effect("a deletion that did not land (upstream changed the file) keeps its patch, the path unapplied", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* upstreamAdds(world, { "beta/idea.md": NOTE("\n\nBeta upstream.") });
			rmSync(join(world.checkout, "beta/idea.md"));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			assert.isDefined(readIn(world, "beta/idea.md"), "control: the file is still there");
			assert.deepStrictEqual(result.unapplied, ["beta/idea.md"]);
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result));
			assert.include(readFileSync(join(job.gitDir, result.saved[0] ?? ""), "utf8"), "deleted file mode");
		}),
	);

	it.effect("a deletion that landed: the path is absent as the snapshot recorded, the patch is deleted", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			rmSync(join(world.checkout, "beta/idea.md"));
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world));
			assert.isUndefined(readIn(world, "beta/idea.md"));
			assert.deepStrictEqual(result.unapplied, []);
			assert.deepStrictEqual(result.saved, []);
		}),
	);

	it.effect("an executable bit the apply did not set keeps the patch, though the bytes match", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			chmodSync(join(world.checkout, "beta/idea.md"), 0o755);
			const job = yield* jobFor(world);
			// The apply in the checkout does nothing: the bytes are upstream's, which are the agent's, the mode is not.
			const result = yield* rebuildCheckout(job, plan(world)).pipe(
				Effect.updateService(Git, (git) => ({
					...git,
					apply: (cwd, patch, options) => (cwd === job.dir ? Effect.void : git.apply(cwd, patch, options)),
				})),
			);
			assert.deepStrictEqual(result.unapplied, ["beta/idea.md"]);
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result));
		}),
	);

	it.effect(
		"the last read before the switch is one spawn from it: its ls-files runs right before the conditional checkout",
		() =>
			Effect.gen(function* () {
				const { world } = yield* landed;
				yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
				const job = yield* jobFor(world);
				const [, spawns] = yield* GitFixture.recordSpawns(rebuildCheckout(job, plan(world)));
				const own = spawns.filter((spawn) => !spawn.child);
				// The switch is the kit's conditional checkout: its own `read-tree` is the first spawn that can write the work tree.
				// Between the comparison's last read and it there is only git's own discovery (`rev-parse`, `config`, `cat-file`).
				const subs = own.map((spawn) => subcommandOf(spawn.argv));
				// The member reads the expected tree into a private index first (its first `read-tree`), then switches (its last).
				const at = subs.lastIndexOf("read-tree", subs.lastIndexOf("read-tree") - 1);
				assert.isAbove(at, 0, "control: the switch was recorded");
				assert.isAbove(subs.lastIndexOf("read-tree"), at, "the member's switch follows its first read");
				assert.isTrue(subs.slice(at).includes("checkout"), "the switch ends in the plain checkout that moves HEAD");
				let before = at - 1;
				while (before >= 0 && ["rev-parse", "config", "cat-file"].includes(subs[before] ?? "")) before--;
				assert.strictEqual(subs[before], "ls-files", "the comparison's last read, then the switch");
			}),
	);

	it.effect("a failed last read keeps the backup and says so, with no path", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			const head = yield* headOf(world);
			let failed = false;
			const error = yield* Effect.flip(
				rebuildCheckout(job, plan(world)).pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						// The comparison's own read: the one that runs once the backup is written.
						workingChanges: (cwd, options) =>
							cwd === job.dir && backupsIn(job.gitDir).length > 0
								? Effect.suspend(() => {
										failed = true;
										return Effect.fail(
											GitCommandError.make({ kind: "failed", args: ["status"], cwd, exitCode: 1, stderr: "fault\n" }),
										);
									})
								: real.workingChanges(cwd, options),
					})),
				),
			);
			assert.isTrue(failed, "control: the comparison's read was faulted");
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.include(error.message, "a backup of its edits remains under the git directory's okfit-settle");
			assert.notInclude(error.message, world.checkout);
			assert.strictEqual(backupsIn(job.gitDir).length, 1);
			assert.strictEqual(yield* headOf(world), head, "nothing moved");
		}),
	);
});

layer(submitPlatform)("rebuildCheckout, the snapshot's order of reads", (it) => {
	it.effect("an edit saved while the patches are read is refused, never lost: the bytes are read first", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			const head = yield* headOf(world);
			let late = false;
			const error = yield* Effect.flip(
				rebuildCheckout(job, plan(world)).pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						// The agent saves right after the snapshot's patch for the path is read.
						workTreePatch: (cwd, ref, options) =>
							real.workTreePatch(cwd, ref, options).pipe(
								Effect.tap(() =>
									Effect.sync(() => {
										if (cwd !== job.dir || late) return;
										late = true;
										writeFileSync(join(world.checkout, "beta/idea.md"), NOTE("\n\nLate."));
									}),
								),
							),
					})),
				),
			);
			assert.isTrue(late, "control: the edit was saved after the patch was read");
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nLate."));
			assert.strictEqual(yield* headOf(world), head, "nothing moved");
		}),
	);

	it.effect("an edit saved after the last comparison and before the switch is refused by the switch, never lost", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			const head = yield* headOf(world);
			let late = false;
			const error = yield* Effect.flip(
				rebuildCheckout(job, plan(world)).pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						// The comparison has passed: the agent saves just before the kit's conditional checkout runs.
						checkoutExpecting: (cwd, ref, expected, options) =>
							Effect.suspend(() => {
								if (cwd === job.dir && !late) {
									late = true;
									writeFileSync(join(world.checkout, "beta/idea.md"), NOTE("\n\nLate."));
								}
								return real.checkoutExpecting(cwd, ref, expected, options);
							}),
					})),
				),
			);
			assert.isTrue(late, "control: the edit was saved between the last comparison and the switch");
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.include(error.message, "the checkout changed while settle built its new state");
			assert.notInclude(error.message, "a backup of its edits remains");
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nLate."));
			assert.strictEqual(yield* headOf(world), head, "nothing moved");
			assert.strictEqual(backupsIn(job.gitDir).length, 0, "the backup of a refused move is removed");
		}),
	);

	it.effect(
		"an edit saved before a patch is read and reverted before the last read is refused: the holdings are read twice",
		() =>
			Effect.gen(function* () {
				const { world } = yield* landed;
				const mine = NOTE("\n\nBeta mine.");
				yield* world.write("beta/idea.md", mine);
				const job = yield* jobFor(world);
				const head = yield* headOf(world);
				let between = false;
				let reverted = false;
				const error = yield* Effect.flip(
					rebuildCheckout(job, plan(world)).pipe(
						Effect.updateService(Git, (real) => ({
							...real,
							// The agent saves a version right before the patch is read, so the patch holds it ...
							workTreePatch: (cwd, ref, options) =>
								Effect.suspend(() => {
									if (cwd === job.dir && !between) {
										between = true;
										writeFileSync(join(world.checkout, "beta/idea.md"), NOTE("\n\nBetween."));
									}
									return real.workTreePatch(cwd, ref, options);
								}),
							// ... and goes back to the snapshot's version before the comparison's own read.
							workingChanges: (cwd, options) =>
								Effect.suspend(() => {
									if (cwd === job.dir && between && !reverted && backupsIn(job.gitDir).length > 0) {
										reverted = true;
										writeFileSync(join(world.checkout, "beta/idea.md"), mine);
									}
									return real.workingChanges(cwd, options);
								}),
						})),
					),
				);
				assert.isTrue(between, "control: a version was saved before the patch was read");
				assert.strictEqual(error._tag, "CheckoutNotBuilt");
				assert.strictEqual(yield* headOf(world), head, "nothing moved");
			}),
	);

	it.effect("an executable bit set after the snapshot refuses the switch: the mode is part of the last read", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			yield* world.write("beta/idea.md", NOTE("\n\nBeta mine."));
			const job = yield* jobFor(world);
			const head = yield* headOf(world);
			let changed = false;
			const error = yield* Effect.flip(
				rebuildCheckout(job, plan(world)).pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						// The comparison's own read, once the backup is written: the agent makes the file executable.
						workingChanges: (cwd, options) =>
							Effect.suspend(() => {
								if (cwd === job.dir && !changed && backupsIn(job.gitDir).length > 0) {
									changed = true;
									chmodSync(join(world.checkout, "beta/idea.md"), 0o755);
								}
								return real.workingChanges(cwd, options);
							}),
					})),
				),
			);
			assert.isTrue(changed, "control: the mode changed after the backup was written");
			assert.strictEqual(error._tag, "CheckoutNotBuilt");
			assert.strictEqual(yield* headOf(world), head, "nothing moved");
		}),
	);

	it.effect("a conflicted marked path and a later edit elsewhere: each listed once, under its own label", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seedKnowledge(world, { "alpha/long.md": LONG() });
			const marked = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") });
			yield* world.write("alpha/long.md", LONG({ 11: "Mine eleven." }));
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nTheirs."), "alpha/long.md": LONG({ 2: "Theirs two." }) });
			const job = yield* jobFor(world);
			const result = yield* rebuildCheckout(job, plan(world, { marked: Option.some(marked) }));
			assert.deepStrictEqual(result.conflicted, ["alpha/idea.md"]);
			assert.deepStrictEqual(result.unapplied, ["alpha/long.md"]);
		}),
	);

	it.effect("a file swapped for a link while it is read is not taken as the agent's: its patch is kept", () =>
		Effect.gen(function* () {
			const { world } = yield* landed;
			const mine = NOTE("\n\nBeta mine.");
			yield* world.write("beta/idea.md", mine);
			const job = yield* jobFor(world);
			const outside = join(world.dir, "outside-copy.md");
			writeFileSync(outside, mine);
			const target = join(world.checkout, "beta/idea.md");
			let applied = false;
			let reads = 0;
			let swapped = false;
			const result = yield* rebuildCheckout(job, plan(world)).pipe(
				Effect.updateService(Git, (real) => ({
					...real,
					apply: (cwd, patch, options) =>
						real.apply(cwd, patch, options).pipe(Effect.tap(() => Effect.sync(() => (applied ||= cwd === job.dir)))),
				})),
				Effect.updateService(FileSystem.FileSystem, (fs) => ({
					...fs,
					// The second read of the path after its apply is the final one: the file becomes a link, between
					// its lstat and its read, to an outside copy of the agent's bytes.
					readFile: (path) =>
						Effect.suspend(() => {
							if (applied && path === target && ++reads === 2) {
								swapped = true;
								rmSync(target);
								symlinkSync(outside, target);
							}
							return fs.readFile(path);
						}),
				})),
			);
			assert.isTrue(swapped, "control: the path was swapped during the final read");
			assert.deepStrictEqual(result.unapplied, ["beta/idea.md"]);
			assert.strictEqual(result.saved.length, 1, JSON.stringify(result));
		}),
	);
});
