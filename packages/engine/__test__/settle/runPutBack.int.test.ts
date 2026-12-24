/**
 * @module-tag int
 */

// A move that carries working edits sets them aside as a commit of okfit's own first. A run stopped at any step after
// that is finished by the next foreground settle: every edit is in its file again, and one more settle changes nothing.
import { chmodSync, lstatSync, readFileSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect } from "effect";
import { CARRIED_REF } from "../../src/settle/carried.js";
import { submitCheckouts } from "../../src/submit/index.js";
import type { InFlightFile } from "../../src/submit/inflight.js";
import { InFlightRecord } from "../../src/submit/inflight.js";
import { git, only, remoteGit, resolved } from "../utils/resolveWorld.js";
import { KILLED, assertKilled, killAfterSwitch, killAfterWrite } from "../utils/settleCrash.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import {
	LONG,
	addPull,
	carriedRef,
	localEntry,
	mergePull,
	pushBytes,
	readIn,
	readRecord,
	settleIn,
	settledOf,
	writeRecord,
} from "../utils/settleWorld.js";
import {
	NOTE,
	armHooks,
	fakeGitHub,
	makeWorld,
	markersIn,
	optionsFor,
	repoState,
	submitPlatform,
	upstreamAdds,
} from "../utils/submitWorld.js";

type Run = <A, E, R>(run: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R | Git | InFlightRecord>;

/** Stops the run around the first `git <args>` plumbing command `picks`: `when` git has run it, or instead of it. */
const killAtRaw =
	(picks: (args: ReadonlyArray<string>) => boolean, when: "before" | "after"): Run =>
	(run) =>
		run.pipe(
			Effect.updateService(Git, (real) => ({
				...real,
				raw: (cwd, args, options) =>
					!picks(args)
						? real.raw(cwd, args, options)
						: when === "before"
							? Effect.die(KILLED)
							: real.raw(cwd, args, options).pipe(Effect.andThen(Effect.die(KILLED))),
			})),
		);

/** Stops the run once `nth` patches were applied in the checkout itself. */
const killAfterApply =
	(world: SettleWorld, nth: number): Run =>
	(run) =>
		Effect.suspend(() => {
			let count = 0;
			return run.pipe(
				Effect.updateService(Git, (real) => ({
					...real,
					apply: (cwd, patch, options) =>
						real
							.apply(cwd, patch, options)
							.pipe(Effect.tap(() => (cwd === world.checkout && ++count === nth ? Effect.die(KILLED) : Effect.void))),
				})),
			);
		});

/** Stops the run at the record write that would let go of the set-aside edits. */
const killBeforeForgetting: Run = (run) =>
	run.pipe(
		Effect.updateService(InFlightRecord, (real) => ({
			...real,
			write: (gitDir, file) =>
				Effect.gen(function* () {
					const before = yield* real.read(gitDir);
					if (before.carried !== undefined && file.carried === undefined) return yield* Effect.die(KILLED);
					yield* real.write(gitDir, file);
				}),
		})),
	);

const setAsideWritten = (now: InFlightFile, before: InFlightFile) =>
	now.carried !== undefined && before.carried === undefined;

/** Every step after which a run can stop, in order. */
const STEPS: ReadonlyArray<readonly [name: string, kill: (world: SettleWorld) => Run]> = [
	["the commit is made", () => killAtRaw((args) => args[0] === "commit-tree", "after")],
	["its ref is written", () => killAtRaw((args) => args[0] === "update-ref" && !args.includes("-d"), "after")],
	["the record names it", () => killAfterWrite(setAsideWritten)],
	["the switch", () => killAfterSwitch],
	["half of the edits are applied again", (world) => killAfterApply(world, 3)],
	["every other record write", () => killBeforeForgetting],
	["the record let go of it, before its ref went", () => killAtRaw((args) => args.includes("-d"), "before")],
];

const BYTES = (last: number) => Uint8Array.from([0, 255, 1, 254, 0, last]);
/** A file as `ls` and `cat` show it: link target, or mode and content. */
const shown = (world: SettleWorld, rel: string): string => {
	const file = join(world.checkout, rel);
	const info = lstatSync(file, { throwIfNoEntry: false });
	if (info === undefined) return "absent";
	if (info.isSymbolicLink()) return `link ${readlinkSync(file)}`;
	return `${(info.mode & 0o111) !== 0 ? "x" : "-"} ${readFileSync(file).toString("base64")}`;
};

const EVERY_KIND = [
	"beta/idea.md",
	"beta/gone.md",
	"beta/pic.png",
	"beta/run.sh",
	"beta/alias.md",
	"beta/new.md",
	"beta/new pic's.png",
	"beta/new-alias.md",
	"beta/staged.md",
	"outside.txt",
	"beta/kept.ignored",
];

/** A move reapplies a link but does not count it as confirmed, so it says so and keeps its backup: not of this change. */
const LINKS = ["beta/alias.md", "beta/new-alias.md"];

/** fix-a merged, the next settle a Land, over a working edit of every kind of file. */
const everyKind = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		yield* pushBytes(
			world,
			{
				".gitignore": "*.ignored\n",
				"outside.txt": "Outside.\n",
				"beta/gone.md": NOTE("\n\nGone."),
				"beta/pic.png": BYTES(1),
				"beta/run.sh": "#!/bin/sh\n",
			},
			{ pull: true },
		);
		symlinkSync("idea.md", join(world.checkout, "beta/alias.md"));
		yield* git(world, ["add", "beta/alias.md"]);
		yield* git(world, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "alias"]);
		yield* git(world, ["push", "-q", world.remote.path, "HEAD:main"]);
		const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") }, 1);
		addPull(github, 1, "fix-a", a.localCommit);
		mergePull(github, 1);
		yield* writeRecord(world, [a]);
		yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMine.") });

		const at = (rel: string) => join(world.checkout, rel);
		yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
		rmSync(at("beta/gone.md"));
		yield* writeBytes(world, "beta/pic.png", BYTES(2));
		chmodSync(at("beta/run.sh"), 0o755);
		rmSync(at("beta/alias.md"));
		symlinkSync("new.md", at("beta/alias.md"));
		yield* world.write("beta/new.md", NOTE("\n\nUntracked."));
		yield* writeBytes(world, "beta/new pic's.png", BYTES(3));
		symlinkSync("idea.md", at("beta/new-alias.md"));
		yield* world.write("beta/staged.md", NOTE("\n\nStaged."));
		yield* git(world, ["add", "beta/staged.md"]);
		yield* world.write("outside.txt", "Outside, edited.\n");
		yield* world.write("beta/kept.ignored", "Ignored.\n");
	});

const writeBytes = (world: SettleWorld, rel: string, bytes: Uint8Array) =>
	Effect.promise(async () => (await import("node:fs/promises")).writeFile(join(world.checkout, rel), bytes));

const submitFixA = (world: SettleWorld) =>
	Effect.gen(function* () {
		return only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
	});

/** Nothing of a stopped move is left: no commit named, no ref. */
const allForgotten = (world: SettleWorld) =>
	Effect.gen(function* () {
		assert.notProperty(yield* readRecord(world), "carried");
		assert.strictEqual(yield* carriedRef(world), "");
	});

layer(submitPlatform)("settleCheckouts: a move stopped after it set the working edits aside", (it) => {
	for (const [name, kill] of STEPS) {
		it.effect(
			`stopped after ${name}: the next settle has every kind of edit back, the one after changes nothing`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					yield* everyKind(world, github);
					const before = EVERY_KIND.map((rel) => [rel, shown(world, rel)]);
					yield* assertKilled(settleIn(world, github, "foreground").pipe(kill(world)));

					const reports = yield* settleIn(world, github, "foreground");
					assert.deepStrictEqual(
						EVERY_KIND.map((rel) => [rel, shown(world, rel)]),
						before,
					);
					for (const report of reports) {
						const { conflicted, unapplied, leftover } = settledOf([report]);
						assert.deepStrictEqual([conflicted, leftover], [[], []], JSON.stringify(report));
						assert.isTrue(
							unapplied.every((rel) => LINKS.includes(rel)),
							JSON.stringify(report),
						);
					}
					assert.deepStrictEqual((yield* readRecord(world)).entries, [], "fix-a landed");
					assert.strictEqual((yield* world.branch).trim(), "main");
					yield* allForgotten(world);

					const state = yield* repoState(world.checkout);
					assert.deepStrictEqual(yield* settleIn(world, github, "foreground"), []);
					assert.deepStrictEqual(yield* repoState(world.checkout), state);
				}).pipe(Effect.provide(github.layer));
			},
		);
	}

	it.effect("a run that finished leaves neither the commit's name nor its ref", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* everyKind(world, github);
			const before = EVERY_KIND.map((rel) => [rel, shown(world, rel)]);
			let pinned = "";
			const reports = yield* settleIn(world, github, "foreground").pipe(
				Effect.updateService(Git, (real) => ({
					...real,
					raw: (cwd, args, options) => {
						if (args[0] === "update-ref" && !args.includes("-d")) pinned = args.at(-1) ?? "";
						return real.raw(cwd, args, options);
					},
				})),
			);
			assert.deepStrictEqual(settledOf(reports).unapplied, LINKS, "control: a move never confirms a link");
			assert.match(pinned, /^[0-9a-f]{40}$/, "control: they were set aside");
			assert.deepStrictEqual(
				EVERY_KIND.map((rel) => [rel, shown(world, rel)]),
				before,
			);
			yield* allForgotten(world);
			assert.notInclude(
				yield* git(world, ["ls-tree", "-r", "--name-only", pinned]),
				"kept.ignored",
				"an ignored file is not in it: no move touches one",
			);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("setting aside runs no hook, signs nothing and changes no file, index, stash or branch", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* everyKind(world, github);
			yield* git(world, ["-c", "user.name=t", "-c", "user.email=t@t", "stash", "push", "-q", "--", "outside.txt"]);
			const state = yield* repoState(world.checkout);
			const status = yield* git(world, ["status", "--porcelain"]);
			const fired = join(world.dir, "fired");
			armHooks(world.checkout, fired);
			const [, kill] = STEPS[2] as (typeof STEPS)[number];
			yield* assertKilled(settleIn(world, github, "foreground").pipe(kill(world)));
			assert.deepStrictEqual(markersIn(fired), [], "read first: git status runs a hook of its own");

			const commit = yield* carriedRef(world);
			assert.strictEqual((yield* readRecord(world)).carried?.commit, commit);
			assert.notInclude(yield* git(world, ["cat-file", "commit", commit]), "gpgsig");
			assert.strictEqual(yield* git(world, ["branch", "--contains", commit]), "", "no branch shows it");
			const now = yield* repoState(world.checkout);
			assert.deepStrictEqual([now.files, now.index, now.head], [state.files, state.index, state.head]);
			assert.strictEqual(
				now.refs
					.split("\n")
					.filter((line) => !line.startsWith(CARRIED_REF) && !line.startsWith("refs/remotes/"))
					.join("\n"),
				state.refs
					.split("\n")
					.filter((line) => !line.startsWith("refs/remotes/"))
					.join("\n"),
				"the stash included",
			);
			assert.strictEqual(yield* git(world, ["status", "--porcelain"]), status);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the settle that puts them back stopped too, before its record write: the next one finishes", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* everyKind(world, github);
			const before = EVERY_KIND.map((rel) => [rel, shown(world, rel)]);
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterSwitch));
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killBeforeForgetting));
			yield* settleIn(world, github, "foreground");
			assert.deepStrictEqual(
				EVERY_KIND.map((rel) => [rel, shown(world, rel)]),
				before,
			);
			yield* allForgotten(world);
		}).pipe(Effect.provide(github.layer));
	});

	/** fix-a merged, and an unsubmitted edit to one paragraph of a long file. */
	const landing = (world: SettleWorld, github: SettleGitHub) =>
		Effect.gen(function* () {
			yield* pushBytes(world, { "beta/long.md": LONG() }, { pull: true });
			const a = yield* localEntry(world, "fix-a", { "alpha/idea.md": NOTE("\n\nMine.") }, 1);
			addPull(github, 1, "fix-a", a.localCommit);
			mergePull(github, 1);
			yield* writeRecord(world, [a]);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMine."), "beta/long.md": LONG({ 1: "Theirs." }) });
			yield* world.write("beta/long.md", LONG({ 12: "Unsubmitted." }));
		});

	it.effect("an edit made since the stop stays, with the one that was set aside beside it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* landing(world, github);
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterSwitch));
			assert.strictEqual(readIn(world, "beta/long.md"), LONG({ 1: "Theirs." }), "control: the edit left");
			yield* world.write("beta/long.md", LONG({ 1: "Theirs.", 6: "Since." }));
			const report = settledOf(yield* settleIn(world, github, "foreground"));
			assert.strictEqual(readIn(world, "beta/long.md"), LONG({ 1: "Theirs.", 6: "Since.", 12: "Unsubmitted." }));
			assert.deepStrictEqual([report.putBack, report.conflicted], [["beta/long.md"], []]);
			assert.lengthOf(report.saved, 1, "the file is not exactly what was set aside, so its backup stays");
			assert.deepStrictEqual(yield* settleIn(world, github, "foreground"), []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("stopped before the switch and edited on in the same lines: the file is left alone, no markers", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* landing(world, github);
			const [, kill] = STEPS[2] as (typeof STEPS)[number];
			yield* assertKilled(settleIn(world, github, "foreground").pipe(kill(world)));
			yield* world.write("beta/long.md", LONG({ 12: "Unsubmitted, edited on." }));
			const report = settledOf(yield* settleIn(world, github, "foreground"));
			assert.strictEqual(readIn(world, "beta/long.md"), LONG({ 1: "Theirs.", 12: "Unsubmitted, edited on." }));
			assert.notProperty(report, "putBack");
			assert.deepStrictEqual(report.conflicted, []);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("git killed between two files: the one it had rewritten gets its edit back", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* landing(world, github);
			yield* world.write("beta/idea.md", NOTE("\n\nUnsubmitted."));
			const [, kill] = STEPS[2] as (typeof STEPS)[number];
			yield* assertKilled(settleIn(world, github, "foreground").pipe(kill(world)));
			yield* world.write("beta/long.md", LONG({ 1: "Theirs." }));
			yield* settleIn(world, github, "foreground");
			assert.strictEqual(readIn(world, "beta/long.md"), LONG({ 1: "Theirs.", 12: "Unsubmitted." }));
			assert.strictEqual(readIn(world, "beta/idea.md"), NOTE("\n\nUnsubmitted."));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a background run and a check say a foreground run must finish, and change nothing", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* landing(world, github);
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterSwitch));
			const state = yield* repoState(world.checkout);
			const record = JSON.stringify(yield* readRecord(world));
			for (const mode of ["remote-only", "check"] as const) {
				assert.deepStrictEqual(
					settledOf(yield* settleIn(world, github, mode)).outcomes,
					[{ _tag: "NeedsForeground", topic: "fix-a", pr: 1, action: "finish" }],
					mode,
				);
			}
			const checked = only(yield* submitCheckouts(yield* world.set, { ...optionsFor("fix-b"), check: true }));
			assert.strictEqual(checked._tag === "Refused" ? checked.code : checked._tag, "unsettled");
			assert.deepStrictEqual(yield* repoState(world.checkout), state);
			assert.strictEqual(JSON.stringify(yield* readRecord(world)), record);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"the set-aside commit gone: a submit is refused, the settle names the backup, then a submit goes on",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* landing(world, github);
				yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterSwitch));
				yield* GitFixture.git(world.checkout, ["update-ref", "-d", CARRIED_REF]);
				yield* world.write("beta/new.md", NOTE("\n\nOther work."));
				const submit = Effect.gen(function* () {
					return only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
				});
				const refused = yield* submit;
				assert.strictEqual(refused._tag === "Refused" ? refused.code : refused._tag, "unsettled");
				const { leftover } = settledOf(yield* settleIn(world, github, "foreground"));
				assert.lengthOf(leftover, 1);
				assert.include(readFileSync(join(world.checkout, ".git", leftover[0] ?? ""), "utf8"), "Unsubmitted.");
				yield* allForgotten(world);
				assert.strictEqual((yield* submit)._tag, "Submitted");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a record naming some other commit has nothing of it written", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* landing(world, github);
			const planted = yield* git(world, ["rev-parse", "HEAD"]);
			yield* git(world, ["update-ref", CARRIED_REF, planted]);
			const record = yield* InFlightRecord;
			const file = yield* readRecord(world);
			yield* record.write(join(world.checkout, ".git"), { ...file, carried: { commit: planted, switched: true } });
			const report = settledOf(yield* settleIn(world, github, "foreground"));
			assert.notProperty(report, "putBack");
			assert.strictEqual(report.outcomes[0]?._tag, "Landed");
			yield* allForgotten(world);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("no push names it: every push has its refspec, and the remote never gets the commit", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const refspecs: Array<string | undefined> = [];
			const watched: Run = (run) =>
				run.pipe(
					Effect.updateService(Git, (real) => ({
						...real,
						push: (cwd, options) => {
							assert.isNotTrue(options?.tags);
							refspecs.push(options?.refspec);
							return real.push(cwd, options);
						},
						raw: (cwd, args, options) => {
							assert.notStrictEqual(args[0], "push");
							return real.raw(cwd, args, options);
						},
					})),
				);
			yield* resolved(world, github).pipe(watched);
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			yield* world.write("beta/idea.md", NOTE("\n\nA secret, not yet."));
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther again.") });
			yield* assertKilled(submitFixA(world).pipe(killAfterSwitch, watched));
			const commit = yield* carriedRef(world);
			assert.notStrictEqual(commit, "", "control: edits are set aside");
			yield* submitFixA(world).pipe(watched);
			yield* world.write("alpha/idea.md", NOTE("\n\nOther again.\n\nMore."));
			const outcome = yield* submitFixA(world).pipe(watched);
			assert.strictEqual(outcome._tag, "Updated", JSON.stringify(outcome));
			assert.isAtLeast(refspecs.length, 2, "control: it pushed");
			for (const refspec of refspecs) assert.match(refspec ?? "", /^HEAD:refs\/heads\/okf\/fix-a$/);
			assert.notInclude(yield* remoteGit(world, ["for-each-ref", "--format=%(refname)"]), "worktree");
			const held = yield* remoteGit(world, ["cat-file", "-e", commit]).pipe(Effect.option);
			assert.strictEqual(held._tag, "None", "the remote has no such object");
		}).pipe(Effect.provide(github.layer));
	});
});
