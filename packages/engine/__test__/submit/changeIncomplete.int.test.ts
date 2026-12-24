/**
 * @module-tag int
 */

// An update whose checkout lacks part of what its pull request changes is refused (`change-incomplete`), names the
// files, and goes out only once they are put back (`settle --restore`) or the user let them go (`--confirm-removed`).
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Effect, Option } from "effect";
import { shellWord } from "../../src/submit/edits.js";
import { submitCheckouts } from "../../src/submit/index.js";
import { git, headAt, only, remoteGit } from "../utils/resolveWorld.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import {
	closePull,
	pullOf,
	readIn,
	readRecord,
	settleIn,
	settledOf,
	submittedEntry,
	switchFlakyPlatform,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, upstreamAdds } from "../utils/submitWorld.js";

const submitFixA = (world: SettleWorld, confirmRemoved = false, title = "Edit for fix-a") =>
	Effect.gen(function* () {
		return only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a", { confirmRemoved, title })));
	});

/** What the pull request's branch holds at `path`; `undefined` for nothing. */
const pushed = (world: SettleWorld, path: string) =>
	remoteGit(world, ["show", `okf/fix-a:${path}`]).pipe(Effect.orElseSucceed(() => undefined));

/** fix-a adds `beta/idea.md` and whatever `more` does, and is resolved into the checkout: `alpha/idea.md` clashes. */
const marked = (world: SettleWorld, github: SettleGitHub, more: Effect.Effect<unknown, unknown> = Effect.void) =>
	Effect.gen(function* () {
		yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
		yield* more;
		yield* submittedEntry(world, github);
		yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
		pullOf(github).standing = { status: "DIRTY" };
		yield* settleIn(world, github, "foreground");
		const entry = (yield* readRecord(world)).entries[0];
		assert.deepStrictEqual([entry?.state, entry?.localCommit], ["needs-resolution", ""], "control: resolved");
		yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
	});

const refusedOver = (outcome: { readonly _tag: string }, paths: string): string => {
	const { _tag, code, message } = outcome as { _tag: string; code?: string; message?: string };
	assert.deepStrictEqual([_tag, code], ["Refused", "change-incomplete"], JSON.stringify(outcome));
	assert.include(message ?? "", `the pull request's change to ${paths} is not in the checkout`);
	return message ?? "";
};

const restore = (world: SettleWorld, github: SettleGitHub, topic = "fix-a") =>
	Effect.gen(function* () {
		const report = (yield* settleIn(world, github, "foreground", { names: ["kb"], restore: topic }))[0];
		if (report?._tag !== "Settled") throw new Error(JSON.stringify(report));
		return { report, outcome: report.outcomes[0] };
	});

const patchText = (world: SettleWorld, names: ReadonlyArray<string>): string =>
	names.map((name) => readFileSync(join(world.checkout, ".git", name), "utf8")).join("\n");

layer(switchFlakyPlatform)("submitCheckouts: a change that is not whole", (it) => {
	it.effect("is refused with the files and both ways on, and nothing changes", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* marked(world, github);
			yield* git(world, ["restore", "beta/idea.md"]);
			const before = yield* remoteGit(world, ["rev-parse", "okf/fix-a"]);
			const record = yield* readRecord(world);
			const message = refusedOver(yield* submitFixA(world, false, "It's a $(fix)"), "beta/idea.md");
			assert.include(
				message,
				"Either the edits were lost, or the followed branch's version, or an earlier one of this change, was kept",
			);
			assert.include(message, "check the list with the user first");
			assert.include(message, "okfit bundles settle kb --restore fix-a,");
			assert.include(message, `okfit bundles submit kb --topic fix-a --title 'It'\\''s a $(fix)' --confirm-removed`);
			assert.strictEqual(yield* remoteGit(world, ["rev-parse", "okf/fix-a"]), before);
			assert.deepStrictEqual((yield* readRecord(world)).entries, record.entries);
			assert.include(readIn(world, "alpha/idea.md") ?? "", "More.");
			assert.notInclude(readIn(world, "beta/idea.md") ?? "", "Beta.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("goes out when the user lets it, says every file, and is measured from there on", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* marked(world, github);
			yield* git(world, ["restore", "beta/idea.md"]);
			// Lost after the refusal was read: the flag lets it go too, so the outcome has to name it.
			refusedOver(yield* submitFixA(world), "beta/idea.md");
			yield* world.write("alpha/new.md", NOTE("\n\nNew."));
			yield* git(world, ["restore", "alpha/idea.md"]);
			const outcome = yield* submitFixA(world, true);
			assert.strictEqual(outcome._tag, "Updated", JSON.stringify(outcome));
			assert.deepStrictEqual(outcome._tag === "Updated" ? outcome.removed : [], ["alpha/idea.md", "beta/idea.md"]);
			assert.notInclude((yield* pushed(world, "beta/idea.md")) ?? "", "Beta.");

			// The new commit is the reference: the files let go are not asked about again.
			yield* headAt(world, github, "okf/fix-a");
			pullOf(github).standing = {};
			github.failedChecks.set(1, ["ci / test"]);
			yield* settleIn(world, github, "foreground");
			yield* world.write("alpha/new.md", NOTE("\n\nNew.\n\nFixed."));
			const next = yield* submitFixA(world);
			assert.strictEqual(next._tag, "Updated", JSON.stringify(next));
			assert.isUndefined(next._tag === "Updated" ? next.removed : []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the flag on a whole change names nothing", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* marked(world, github);
			const outcome = yield* submitFixA(world, true);
			assert.strictEqual(outcome._tag, "Updated", JSON.stringify(outcome));
			assert.isUndefined(outcome._tag === "Updated" ? outcome.removed : []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the followed branch's version kept on purpose is asked about once", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* marked(world, github);
			yield* git(world, ["restore", "alpha/idea.md"]);
			refusedOver(yield* submitFixA(world), "alpha/idea.md");
			const outcome = yield* submitFixA(world, true);
			assert.deepStrictEqual(outcome._tag === "Updated" ? outcome.removed : outcome, ["alpha/idea.md"]);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a pushed commit that renames a file and deletes one: each half is asked for and restored", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* upstreamAdds(world, {
				"alpha/old name.md": NOTE("\n\nRenamed."),
				"alpha/gone.md": NOTE("\n\nGone."),
			});
			yield* git(world, ["fetch", "-q", world.remote.path, "+refs/heads/main:refs/remotes/origin/main"]);
			yield* git(world, ["reset", "-q", "--hard", "refs/remotes/origin/main"]);
			const at = (path: string) => join(world.checkout, path);
			yield* marked(
				world,
				github,
				Effect.gen(function* () {
					rmSync(at("alpha/old name.md"));
					rmSync(at("alpha/gone.md"));
					yield* world.write("alpha/it's new.md", NOTE("\n\nRenamed."));
				}),
			);
			assert.isFalse(existsSync(at("alpha/old name.md")), "control: carried as deletions");
			assert.isFalse(existsSync(at("alpha/gone.md")));

			// The rename undone, the deletion undone: both halves are missing, by name.
			rmSync(at("alpha/it's new.md"));
			yield* git(world, ["restore", "alpha/old name.md", "alpha/gone.md"]);
			refusedOver(yield* submitFixA(world), "alpha/gone.md, alpha/it's new.md, alpha/old name.md");
			const { outcome } = yield* restore(world, github);
			assert.deepStrictEqual(outcome, {
				_tag: "Restored",
				topic: "fix-a",
				pr: 1,
				paths: ["alpha/gone.md", "alpha/it's new.md", "alpha/old name.md"],
				conflicted: [],
			});
			assert.isFalse(existsSync(at("alpha/old name.md")));
			assert.isFalse(existsSync(at("alpha/gone.md")));
			const updated = yield* submitFixA(world);
			assert.strictEqual(updated._tag, "Updated", JSON.stringify(updated));
			assert.include((yield* pushed(world, "alpha/it's new.md")) ?? "", "Renamed.");
			assert.isUndefined(yield* pushed(world, "alpha/old name.md"));
			assert.isUndefined(yield* pushed(world, "alpha/gone.md"));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a pull request somebody else pushed to is never replaced, flag or not", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* marked(world, github);
			yield* git(world, ["restore", "beta/idea.md"]);
			const other = join(world.dir, "theirs");
			yield* git(world, ["clone", "-q", "-b", "okf/fix-a", world.remote.path, other]);
			const theirs = ["-C", other, "-c", "user.name=t", "-c", "user.email=t@t"];
			yield* git(world, [...theirs, "commit", "-q", "--allow-empty", "-m", "theirs"]);
			yield* git(world, ["-C", other, "push", "-q", "origin", "okf/fix-a"]);
			yield* headAt(world, github, "okf/fix-a");
			const tip = yield* remoteGit(world, ["rev-parse", "okf/fix-a"]);
			for (const confirmed of [false, true]) {
				const outcome = yield* submitFixA(world, confirmed);
				assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
				assert.strictEqual(yield* remoteGit(world, ["rev-parse", "okf/fix-a"]), tip);
			}
		}).pipe(Effect.provide(github.layer));
	});
});

layer(switchFlakyPlatform)("settleCheckouts: restore", (it) => {
	it.effect("puts back what is missing beside the edits made since, which it saves first", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* marked(world, github);
			const mine = NOTE("").replace("title: Idea", "title: A better idea");
			yield* world.write("beta/idea.md", mine);
			refusedOver(yield* submitFixA(world), "beta/idea.md");
			const { report, outcome } = yield* restore(world, github);
			assert.deepStrictEqual(outcome?._tag === "Restored" ? outcome.paths : outcome, ["beta/idea.md"]);
			const text = readIn(world, "beta/idea.md") ?? "";
			assert.include(text, "Beta.");
			assert.include(text, "title: A better idea");
			assert.include(readIn(world, "alpha/idea.md") ?? "", "More.", "the file that lacked nothing is as it was");
			assert.lengthOf(report.saved, 1);
			assert.include(patchText(world, report.saved), "+title: A better idea");
			assert.strictEqual((yield* submitFixA(world))._tag, "Updated");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a second one finds nothing to restore and changes nothing", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* marked(world, github);
			yield* git(world, ["restore", "beta/idea.md"]);
			assert.lengthOf((yield* restore(world, github)).report.saved, 0, "a file that held no edit needs no backup");
			const before = [yield* git(world, ["status", "--porcelain"]), readIn(world, "beta/idea.md")];
			const { report, outcome } = yield* restore(world, github);
			assert.deepStrictEqual(outcome?._tag === "Restored" ? outcome.paths : outcome, []);
			assert.lengthOf(report.saved, 0);
			assert.deepStrictEqual([yield* git(world, ["status", "--porcelain"]), readIn(world, "beta/idea.md")], before);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("fetches the pushed commit when the checkout no longer has it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* marked(world, github);
			yield* git(world, ["restore", "beta/idea.md"]);
			const commit = yield* remoteGit(world, ["rev-parse", "okf/fix-a"]);
			yield* git(world, ["reflog", "expire", "--expire=now", "--all"]);
			yield* git(world, ["-c", "gc.pruneExpire=now", "gc", "-q", "--prune=now"]);
			const gone = yield* git(world, ["cat-file", "-e", commit]).pipe(
				Effect.as(false),
				Effect.orElseSucceed(() => true),
			);
			assert.isTrue(gone, "control: the commit was pruned");
			const { outcome } = yield* restore(world, github);
			assert.deepStrictEqual(outcome?._tag === "Restored" ? outcome.paths : outcome, ["beta/idea.md"]);
			assert.include(readIn(world, "beta/idea.md") ?? "", "Beta.");
		}).pipe(Effect.provide(github.layer));
	});

	/** Marked, its `beta/idea.md` lost, and git no longer holding the pushed commit. */
	const forgottenCommit = (world: SettleWorld, github: SettleGitHub) =>
		Effect.gen(function* () {
			yield* marked(world, github);
			yield* git(world, ["restore", "beta/idea.md"]);
			yield* git(world, ["reflog", "expire", "--expire=now", "--all"]);
			yield* git(world, ["-c", "gc.pruneExpire=now", "gc", "-q", "--prune=now"]);
		});

	/** The drop a message prints, run: the entry goes, the files stay, and the next submit opens a new pull request. */
	const dropAsPrinted = (world: SettleWorld, github: SettleGitHub, message: string | undefined) =>
		Effect.gen(function* () {
			assert.include(message ?? "", "okfit bundles settle kb --drop fix-a");
			const text = readIn(world, "alpha/idea.md");
			const { outcomes } = settledOf(yield* settleIn(world, github, "foreground", { names: ["kb"], drop: ["fix-a"] }));
			assert.deepStrictEqual(outcomes, [{ _tag: "Dropped", topic: "fix-a", patch: Option.none() }]);
			assert.strictEqual(readIn(world, "alpha/idea.md"), text);
			const outcome = yield* submitFixA(world);
			assert.deepStrictEqual(outcome._tag === "Submitted" ? outcome.paths : outcome, ["alpha/idea.md"]);
		});

	it.effect(
		"the pushed commit neither in the checkout nor on the remote: nothing is pushed, and the drop works",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* forgottenCommit(world, github);
				yield* remoteGit(world, ["update-ref", "-d", "refs/heads/okf/fix-a"]);
				const refs = yield* remoteGit(world, ["for-each-ref"]);
				const record = yield* readRecord(world);
				const text = readIn(world, "alpha/idea.md");
				for (const confirmed of [false, true]) {
					const outcome = yield* submitFixA(world, confirmed);
					const failed = outcome._tag === "Failed" ? outcome : undefined;
					assert.strictEqual(failed?.operation, "pushed-commit-gone", JSON.stringify(outcome));
					assert.include(failed?.message ?? "", "it pushed nothing and left the working files as they are");
				}
				const { outcome } = yield* restore(world, github);
				assert.include(outcome?._tag === "Failed" ? outcome.message : "", "git no longer has the commit okfit pushed");
				assert.strictEqual(yield* remoteGit(world, ["for-each-ref"]), refs);
				assert.deepStrictEqual((yield* readRecord(world)).entries, record.entries);
				assert.strictEqual(readIn(world, "alpha/idea.md"), text);

				// GitHub closes a pull request whose branch is deleted: the withdraw cannot read the change either, and says so.
				closePull(github);
				const withdrawn = settledOf(yield* settleIn(world, github, "foreground")).outcomes[0];
				yield* dropAsPrinted(world, github, withdrawn?._tag === "Failed" ? withdrawn.message : undefined);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("closed with the pushed commit gone from the checkout only: the withdraw fetches it and saves it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* forgottenCommit(world, github);
			closePull(github);
			const report = settledOf(yield* settleIn(world, github, "foreground"));
			assert.strictEqual(report.outcomes[0]?._tag, "Withdrawn", JSON.stringify(report));
			assert.include(patchText(world, report.saved), "+Beta.");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the pushed commit gone and its branch moved on: nothing is pushed, and the printed drop works", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* forgottenCommit(world, github);
			yield* remoteGit(world, ["update-ref", "refs/heads/okf/fix-a", "main"]);
			const refs = yield* remoteGit(world, ["for-each-ref"]);
			const outcome = yield* submitFixA(world, true);
			assert.strictEqual(outcome._tag === "Refused" ? outcome.code : outcome._tag, "foreign-commit");
			assert.strictEqual(yield* remoteGit(world, ["for-each-ref"]), refs);
			yield* dropAsPrinted(world, github, outcome._tag === "Refused" ? outcome.message : undefined);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"the pushed commit gone and the remote out of reach: nothing is pushed, and it goes on once it is back",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* forgottenCommit(world, github);
				const away = `${world.remote.path}-away`;
				renameSync(world.remote.path, away);
				const outcome = yield* submitFixA(world, true);
				assert.strictEqual(outcome._tag, "Failed", JSON.stringify(outcome));
				assert.notInclude(
					outcome._tag === "Failed" ? outcome.message : "",
					"--drop",
					"a lost connection forgets nothing",
				);
				renameSync(away, world.remote.path);
				refusedOver(yield* submitFixA(world), "beta/idea.md");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a change that clashes with the followed branch comes back as listed markers", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* marked(world, github);
			yield* git(world, ["restore", "alpha/idea.md"]);
			const { report, outcome } = yield* restore(world, github);
			assert.deepStrictEqual(outcome?._tag === "Restored" ? outcome.conflicted : outcome, ["alpha/idea.md"]);
			assert.deepStrictEqual(report.conflicted, ["alpha/idea.md"]);
			const text = readIn(world, "alpha/idea.md") ?? "";
			assert.match(text, /^<{7}/m);
			assert.include(text, "Other.");
			assert.include(text, "More.");
			const outcomeOf = yield* submitFixA(world);
			assert.strictEqual(outcomeOf._tag === "Refused" ? outcomeOf.code : outcomeOf._tag, "unresolved-conflict");
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			assert.strictEqual((yield* submitFixA(world))._tag, "Updated");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("binary and executable files come back byte for byte, with their mode", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const script = join(world.checkout, "alpha", "run.sh");
			yield* marked(
				world,
				github,
				Effect.gen(function* () {
					yield* world.write("alpha/data.bin", "\u0000\u0001data\u0000");
					yield* world.write("alpha/run.sh", "#!/bin/sh\nexit 0\n");
					chmodSync(script, 0o755);
				}),
			);
			rmSync(script);
			rmSync(join(world.checkout, "alpha", "data.bin"));
			refusedOver(yield* submitFixA(world), "alpha/data.bin, alpha/run.sh");
			yield* restore(world, github);
			assert.strictEqual(readIn(world, "alpha/data.bin"), "\u0000\u0001data\u0000");
			assert.notStrictEqual(statSync(script).mode & 0o111, 0);
			assert.strictEqual((yield* submitFixA(world))._tag, "Updated");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("only for a marked entry with no commit; a topic that names none is a miss", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* submittedEntry(world, github);
			const open = yield* restore(world, github);
			assert.strictEqual(open.outcome?._tag === "Failed" ? open.outcome.operation : open.outcome?._tag, "restore");
			const missed = yield* restore(world, github, "fix-z");
			assert.isTrue(
				missed.report.outcomes.some((row) => row._tag === "Failed" && row.operation === "restore" && row.topic === ""),
				JSON.stringify(missed.report),
			);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("is refused without one named checkout, and outside a foreground run", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const codeOf = (mode: "foreground" | "remote-only" | "check", names: ReadonlyArray<string>) =>
				settleIn(world, github, mode, { names, restore: "fix-a" }).pipe(
					Effect.map(([report]) => (report?._tag === "Refused" ? report.code : report?._tag)),
				);
			assert.strictEqual(yield* codeOf("foreground", []), "restore-needs-one-checkout");
			assert.strictEqual(yield* codeOf("remote-only", ["kb"]), "restore-needs-foreground");
			assert.strictEqual(yield* codeOf("check", ["kb"]), "restore-needs-foreground");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("dropping the same topic in the run wins: the restore finds no entry", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* marked(world, github);
			yield* git(world, ["restore", "beta/idea.md"]);
			const [report] = yield* settleIn(world, github, "foreground", {
				names: ["kb"],
				drop: ["fix-a"],
				restore: "fix-a",
			});
			const tags = report?._tag === "Settled" ? report.outcomes.map(({ _tag }) => _tag) : [];
			assert.sameMembers(tags, ["Dropped", "Failed"]);
			assert.notInclude(readIn(world, "beta/idea.md") ?? "", "Beta.");
		}).pipe(Effect.provide(github.layer));
	});
});

layer(switchFlakyPlatform)("shellWord", (it) => {
	it.effect("a shell reads each word back as it was", () =>
		Effect.gen(function* () {
			const world = yield* makeWorld();
			for (const word of ["plain-1.md", "two words", "it's", '"$(x)`y`"', "-lead", "=x", "", "a\\b", "~", "#1", "*"]) {
				const out = yield* git(world, ["-c", `alias.say=!printf %s ${shellWord(word)} #`, "say"]);
				assert.strictEqual(out, word, shellWord(word));
			}
			assert.strictEqual(shellWord("plain-1.md"), "plain-1.md");
		}),
	);
});
