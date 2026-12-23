/**
 * @module-tag int
 */

// settleCheckouts, the review's round-3 rulings: attempts that push nothing are bounded on their own (`rejections`,
// at most 10 in a row), a refused re-request counts, a push that failed after the remote moved is a push, the remedy
// for several invalid entries names them all in one run, and a give-back that cannot be written never hides why.
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Effect, Option } from "effect";
import type { SettleOutcome } from "../../src/settle/index.js";
import { REASONS } from "../../src/settle/outcome.js";
import {
	addPull,
	localEntry,
	onlyOutcome,
	pullOf,
	pushFlakyPlatform,
	pushReportsFailure,
	readRecord,
	recordedEntry,
	settleIn,
	settledOf,
	writeRecord,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, upstreamAdds } from "../utils/submitWorld.js";

const needs = (topic: string, pr: number, reason: string): SettleOutcome => ({
	_tag: "NeedsResolution",
	topic,
	pr,
	reason,
	paths: [],
	check: Option.none(),
});

/** A pre-receive hook on the bare remote that appends a line to `count` and rejects every push. */
const rejectingHook = (remote: string, count: string): string => {
	const hook = join(remote, "hooks", "pre-receive");
	writeFileSync(hook, `#!/bin/sh\necho attempt >> '${count}'\nexit 1\n`);
	chmodSync(hook, 0o755);
	return hook;
};

const attempts = (count: string): number => {
	try {
		return readFileSync(count, "utf8")
			.split("\n")
			.filter((line) => line !== "").length;
	} catch {
		return 0;
	}
};

layer(pushFlakyPlatform)("settleCheckouts: rejections", (it) => {
	// R3-1 (a).
	// Ten rebuilds over real git: about 15 seconds alone, several times that on a busy machine.
	it.effect(
		"ten rejected attempts in a row end in the rejection reason; no eleventh rebuild is made",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* recordedEntry(world, github);
				yield* upstreamAdds(world, { "alpha/index.md": "# changed upstream\n" });
				pullOf(github).standing = { status: "DIRTY" };
				const count = join(world.dir, "attempts");
				rejectingHook(world.remote.path, count);
				for (let run = 1; run <= 10; run++) {
					const outcome = onlyOutcome(yield* settleIn(world, github, "remote-only"));
					assert.strictEqual(outcome._tag, "Failed", `run ${run}: ${JSON.stringify(outcome)}`);
					const entry = (yield* readRecord(world)).entries[0];
					assert.strictEqual(entry?.rejections, run);
					assert.strictEqual(entry?.repairs, 0);
				}
				assert.strictEqual(attempts(count), 10);
				assert.deepStrictEqual(
					onlyOutcome(yield* settleIn(world, github, "remote-only")),
					needs("fix-a", 1, REASONS.rejectionCap),
				);
				assert.strictEqual(attempts(count), 10, "no eleventh attempt");
				assert.strictEqual((yield* readRecord(world)).entries[0]?.state, "open", "the cap is never written as a mark");
			}).pipe(Effect.provide(github.layer));
		},
		180_000,
	);

	it.effect("a push after four rejections sets rejections back to 0", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* recordedEntry(world, github);
			yield* writeRecord(world, [{ ...entry, rejections: 4 }]);
			yield* upstreamAdds(world, { "alpha/index.md": "# changed upstream\n" });
			pullOf(github).standing = { status: "DIRTY" };
			assert.deepStrictEqual(onlyOutcome(yield* settleIn(world, github, "remote-only")), {
				_tag: "Repaired",
				topic: "fix-a",
				pr: 1,
			});
			const after = (yield* readRecord(world)).entries[0];
			assert.strictEqual(after?.rejections, 0);
			assert.strictEqual(after?.repairs, 1);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a background run's conflict is no rejection: a foreground run still resolves it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* recordedEntry(world, github);
			yield* writeRecord(world, [{ ...entry, rejections: 9 }]);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
			pullOf(github).standing = { status: "DIRTY" };
			assert.deepStrictEqual(onlyOutcome(yield* settleIn(world, github, "remote-only")), {
				_tag: "NeedsForeground",
				topic: "fix-a",
				pr: 1,
				action: "resolve",
			});
			assert.strictEqual((yield* readRecord(world)).entries[0]?.rejections, 9);
			const resolved = onlyOutcome(yield* settleIn(world, github, "foreground"));
			assert.strictEqual(resolved._tag, "NeedsResolution");
			if (resolved._tag === "NeedsResolution") assert.strictEqual(resolved.reason, REASONS.conflict);
		}).pipe(Effect.provide(github.layer));
	});

	// R3-1 (b).
	it.effect(
		"a refused auto-merge request counts, and at 3 the re-request cap is reported with no further request",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* recordedEntry(world, github);
				pullOf(github).standing = { status: "CLEAN" };
				github.pulls.control.failAutoMerge = true;
				for (let run = 1; run <= 3; run++) {
					const outcome = onlyOutcome(yield* settleIn(world, github, "remote-only"));
					assert.strictEqual(outcome._tag, "Failed", JSON.stringify(outcome));
					assert.strictEqual((yield* readRecord(world)).entries[0]?.requeues, run);
				}
				const requested = github.pulls.calls.filter((call) => call === "setAutoMerge").length;
				assert.deepStrictEqual(
					onlyOutcome(yield* settleIn(world, github, "remote-only")),
					needs("fix-a", 1, REASONS.requeueCap),
				);
				assert.strictEqual(github.pulls.calls.filter((call) => call === "setAutoMerge").length, requested);
			}).pipe(Effect.provide(github.layer));
		},
	);

	// R3-1 (c).
	it.effect("a push that reports failure after the remote moved is recorded as pushed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* recordedEntry(world, github);
			yield* upstreamAdds(world, { "alpha/index.md": "# changed upstream\n" });
			pullOf(github).standing = { status: "DIRTY" };
			const requests = github.pulls.autoMerge.length;
			pushReportsFailure.on = true;
			const outcome = yield* settleIn(world, github, "remote-only").pipe(
				Effect.ensuring(Effect.sync(() => (pushReportsFailure.on = false))),
			);
			assert.deepStrictEqual(onlyOutcome(outcome), { _tag: "Repaired", topic: "fix-a", pr: 1 });
			const head = yield* world.remote.head(entry.branch);
			assert.isFalse(Option.contains(entry.pushedCommit, head), "the remote moved");
			const after = (yield* readRecord(world)).entries[0];
			assert.deepStrictEqual(after?.pushedCommit, Option.some(head));
			assert.strictEqual(after?.repairs, 1);
			assert.strictEqual(after?.rejections, 0);
			assert.strictEqual(github.pulls.autoMerge.length, requests + 1, "auto-merge requested again");
		}).pipe(Effect.provide(github.layer));
	});

	// R3-6.
	it.effect("a give-back that cannot be written leaves the push rejection as the reported failure", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* recordedEntry(world, github);
			yield* upstreamAdds(world, { "alpha/index.md": "# changed upstream\n" });
			pullOf(github).standing = { status: "DIRTY" };
			const gitDir = join(world.checkout, ".git");
			// The hook takes the git directory's write permission away while the push runs, then rejects it.
			const hook = join(world.remote.path, "hooks", "pre-receive");
			writeFileSync(hook, `#!/bin/sh\nchmod 0555 '${gitDir}'\nexit 1\n`);
			chmodSync(hook, 0o755);
			const reports = yield* settleIn(world, github, "remote-only").pipe(
				Effect.ensuring(Effect.sync(() => chmodSync(gitDir, 0o755))),
			);
			const outcome = onlyOutcome(reports);
			assert.strictEqual(outcome._tag, "Failed", JSON.stringify(outcome));
			if (outcome._tag === "Failed") assert.strictEqual(outcome.operation, "push");
		}).pipe(Effect.provide(github.layer));
	});

	// R3-5.
	it.effect("Nothing three times on an open pull request: its own reason at the cap, not 'repaired'", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* recordedEntry(world, github);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			pullOf(github).standing = { status: "DIRTY" };
			for (let run = 1; run <= 3; run++) {
				const outcome = onlyOutcome(yield* settleIn(world, github, "remote-only"));
				assert.strictEqual(outcome._tag, "Waiting", JSON.stringify(outcome));
			}
			assert.strictEqual((yield* readRecord(world)).entries[0]?.repairs, 3);
			assert.deepStrictEqual(
				onlyOutcome(yield* settleIn(world, github, "remote-only")),
				needs("fix-a", 1, REASONS.alreadyOnBase),
			);
		}).pipe(Effect.provide(github.layer));
	});

	// R3-2.
	it.effect("every entry invalid at once: one drop is blocked by the other; one run naming both drops both", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nA.") }, 1);
			const b = yield* localEntry(world, "fix-b", { "beta/idea.md": NOTE("\n\nB.") }, 2);
			addPull(github, 1, "fix-a", a.localCommit);
			addPull(github, 2, "fix-b", b.localCommit);
			yield* writeRecord(world, [a, b]);
			// The knowledge repository's pattern changed: every entry fails its check at once.
			yield* world.write(
				"okfit.toml",
				'[bundle_set]\ndiscover = ["*/okfit.toml"]\n[contribute]\nbranch = "okf-{topic}"\n',
			);
			const one = yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] });
			assert.deepStrictEqual(settledOf(one).outcomes, [
				{ _tag: "Failed", topic: "fix-a", operation: "blocked", message: REASONS.blocked },
				needs("fix-b", 2, REASONS.noNamespace),
			]);
			assert.strictEqual((yield* readRecord(world)).entries.length, 2);
			const both = yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a", "fix-b"] });
			assert.deepStrictEqual(settledOf(both).outcomes, [
				{ _tag: "Dropped", topic: "fix-a", patch: Option.some("okfit-settle/fix-a-1.patch") },
				{ _tag: "Dropped", topic: "fix-b", patch: Option.some("okfit-settle/fix-b-2.patch") },
			]);
			assert.deepStrictEqual((yield* readRecord(world)).entries, []);
		}).pipe(Effect.provide(github.layer));
	});

	// R3-4.
	it.effect("drop against a named checkout with nothing in flight reports each name as a miss", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const reports = yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a", "#1"] });
			assert.deepStrictEqual(settledOf(reports).outcomes, [
				{ _tag: "Failed", topic: "", operation: "drop", message: REASONS.dropMiss },
				{ _tag: "Failed", topic: "", operation: "drop", message: REASONS.dropMiss },
			]);
			assert.deepStrictEqual(github.pulls.calls, [], "nothing in flight: no network call");
		}).pipe(Effect.provide(github.layer));
	});
});

// R3-2, R3-3: the remedy, exactly, with `'#n'` quoted for the shell.
layer(pushFlakyPlatform)("settle remedy texts", (it) => {
	it.effect("the reasons that name a drop say to name every invalid entry in one run, '#n' quoted", () =>
		Effect.sync(() => {
			assert.strictEqual(
				REASONS.badEntry,
				"the in-flight entry does not name okfit's own branch for its topic, so okfit will not act on it; drop it with okfit bundles settle <checkout> --drop <topic or '#n'>, naming every invalid entry of the checkout in the same run (repeat --drop)",
			);
			assert.strictEqual(
				REASONS.noNamespace,
				"the knowledge repository's [contribute] branch pattern needs a prefix ending in `/` before {topic} (such as okf/{topic}) before okfit rewrites a branch; or drop the entry with okfit bundles settle <checkout> --drop <topic or '#n'>, naming every invalid entry of the checkout in the same run (repeat --drop)",
			);
			// The count rises on local failures too, so the text never says the remote rejected anything.
			assert.strictEqual(
				REASONS.rejectionCap,
				"okfit's repair of this pull request ended 10 times in a row without a push; fix the pull request by hand, or drop the entry with okfit bundles settle <checkout> --drop <topic>",
			);
			assert.strictEqual(
				REASONS.blocked,
				"another in-flight entry in this checkout is invalid, so settle will not move the checkout; drop every invalid entry in one run with okfit bundles settle <checkout> --drop <topic or '#n'> (repeat --drop for each), then run settle again",
			);
		}),
	);
});
