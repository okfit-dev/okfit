/**
 * @module-tag int
 */

// Where a stopped move is not the plain case: `HEAD` elsewhere since, a sparse checkout, a move onto the same commit, an
// index the user staged into, a second move in the same run. Whatever the state, every edit is in the tree or in a file
// the run names, and a pushed fix is not taken back out.
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Git } from "@effected/git";
import { Effect } from "effect";
import { submitCheckouts } from "../../src/submit/index.js";
import { failedMove, git, gitFailure, headAt, only, remoteGit, withSwitchFault } from "../utils/resolveWorld.js";
import { assertKilled, killAfterSwitch, killAfterWrite } from "../utils/settleCrash.js";
import type { SettleGitHub, SettleWorld } from "../utils/settleWorld.js";
import {
	LONG,
	carriedRef,
	closePull,
	mergePull,
	pullOf,
	pushBytes,
	readIn,
	readRecord,
	settleIn,
	settledOf,
	submittedEntry,
	switchFlakyPlatform,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, upstreamAdds } from "../utils/submitWorld.js";

const seeded = (world: SettleWorld, files: Record<string, string>) =>
	Effect.gen(function* () {
		yield* upstreamAdds(world, files);
		yield* git(world, ["fetch", "-q", world.remote.path, "+refs/heads/main:refs/remotes/origin/main"]);
		yield* git(world, ["reset", "-q", "--hard", "refs/remotes/origin/main"]);
	});
const submitIn = (world: SettleWorld, github: SettleGitHub) =>
	Effect.gen(function* () {
		return yield* submitCheckouts(yield* world.set, optionsFor("fix-a"));
	}).pipe(Effect.provide(github.layer));
const holdsOrNames = (world: SettleWorld, rel: string, text: string, report: unknown) => {
	if ((readIn(world, rel) ?? "").includes(text)) return "tree";
	const dir = join(world.checkout, ".git", "okfit-settle");
	const found = (existsSync(dir) ? readdirSync(dir) : []).filter((name) =>
		readFileSync(join(dir, name), "latin1").includes(text),
	);
	if (found.length === 0) return "nowhere";
	return found.some((name) => JSON.stringify(report).includes(name)) ? "named backup" : "backup no report names";
};

layer(switchFlakyPlatform)("settleCheckouts: a stopped move that is not the plain case", (it) => {
	it.effect(
		"a fix pushed and the run killed after its switch, then a clash elsewhere: the fix stays in the files and the pull request",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* seeded(world, { "beta/long.md": LONG() });
				yield* world.write("beta/long.md", LONG({ 5: "FIRST." }));
				yield* submittedEntry(world, github);
				github.failedChecks.set(1, ["ci / test"]);
				yield* settleIn(world, github, "foreground");
				yield* world.write("beta/long.md", LONG({ 5: "FIXED." }));
				yield* assertKilled(submitIn(world, github).pipe(killAfterSwitch));
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:beta/long.md"]), "FIXED.");
				yield* headAt(world, github, "okf/fix-a");
				github.failedChecks.delete(1);
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
				pullOf(github).standing = { status: "DIRTY" };
				const report = yield* settleIn(world, github, "foreground");
				assert.include(["tree", "named backup"], holdsOrNames(world, "beta/long.md", "FIXED.", report));
				yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
				yield* submitIn(world, github);
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:beta/long.md"]), "FIXED.");
			}).pipe(Effect.provide(github.layer));
		},
	);
	it.effect("the user goes back to the old commit after the switch: the edit is put back, or named", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seeded(world, { "beta/long.md": LONG() });
			yield* submittedEntry(world, github);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
			pullOf(github).standing = { status: "DIRTY" };
			yield* settleIn(world, github, "foreground");
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			yield* world.write("beta/long.md", LONG({ 11: "PRECIOUS." }));
			yield* upstreamAdds(world, {
				"alpha/idea.md": NOTE("\n\nOther again."),
				"beta/long.md": LONG({ 2: "Upstream." }),
			});
			yield* assertKilled(submitIn(world, github).pipe(killAfterSwitch));
			yield* git(world, ["reset", "--keep", "HEAD@{2}"]);
			const report = yield* settleIn(world, github, "foreground");
			assert.include(["tree", "named backup"], holdsOrNames(world, "beta/long.md", "PRECIOUS.", report));
			assert.strictEqual(yield* carriedRef(world), "", "let go only then");
		}).pipe(Effect.provide(github.layer));
	});
	it.effect("a move onto the same commit, and an edit made since: the one set aside is merged beside it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seeded(world, { "beta/long.md": LONG() });
			yield* submittedEntry(world, github);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nOther.") });
			pullOf(github).standing = { status: "DIRTY" };
			yield* settleIn(world, github, "foreground");
			yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
			yield* world.write("beta/long.md", LONG({ 11: "PRECIOUS." }));
			closePull(github);
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterSwitch));
			yield* world.write("beta/long.md", LONG({ 2: "Later." }));
			const report = yield* settleIn(world, github, "foreground");
			assert.strictEqual(holdsOrNames(world, "beta/long.md", "PRECIOUS.", report), "tree");
		}).pipe(Effect.provide(github.layer));
	});
	it.effect("a binary edit whose backup was deleted: a new backup holds it", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* pushBytes(world, { "beta/pic.png": Uint8Array.from([0, 1, 2, 255]) }, { pull: true });
			yield* submittedEntry(world, github);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
			yield* pushBytes(world, { "beta/pic.png": Uint8Array.from([0, 1, 9, 255]) });
			mergePull(github);
			yield* world.write("beta/pic.png", "\u0000PRECIOUS");
			yield* assertKilled(settleIn(world, github, "foreground").pipe(killAfterSwitch));
			rmSync(join(world.checkout, ".git", "okfit-settle"), { recursive: true });
			yield* settleIn(world, github, "foreground");
			const dir = join(world.checkout, ".git", "okfit-settle");
			assert.isAbove(existsSync(dir) ? readdirSync(dir).length : 0, 0);
		}).pipe(Effect.provide(github.layer));
	});
	it.effect(
		"a sparse checkout, stopped before the switch: the paths left out are not taken for a half-made switch",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* seeded(world, { "beta/long.md": LONG() });
				yield* submittedEntry(world, github);
				yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore.") });
				mergePull(github);
				yield* git(world, ["sparse-checkout", "set", "--cone", "beta"]);
				yield* world.write("beta/long.md", LONG({ 11: "PRECIOUS." }));
				yield* assertKilled(
					settleIn(world, github, "foreground").pipe(
						killAfterWrite((now, was) => now.carried !== undefined && was.carried === undefined),
					),
				);
				yield* settleIn(world, github, "foreground");
				assert.notInclude(JSON.stringify(yield* settleIn(world, github, "foreground")), "put-back");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("what the user staged after the stop stays staged, and what the stopped run staged does not", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			yield* seeded(world, { "beta/long.md": LONG() });
			yield* submittedEntry(world, github);
			yield* upstreamAdds(world, { "alpha/idea.md": NOTE("\n\nMore."), "beta/long.md": LONG({ 1: "Theirs." }) });
			mergePull(github);
			yield* world.write("beta/long.md", LONG({ 11: "PRECIOUS." }));
			yield* assertKilled(
				settleIn(world, github, "foreground").pipe(
					// Killed after the edit was applied again, and so staged, before the index went back.
					Effect.updateService(Git, (real) => ({
						...real,
						reset: (cwd, options) =>
							cwd === world.checkout ? Effect.die("okfit-test: the run was killed here") : real.reset(cwd, options),
					})),
				),
			);
			assert.include(yield* git(world, ["diff", "--cached", "--name-only"]), "beta/long.md", "control");
			yield* world.write("beta/idea.md", NOTE("\n\nStaged."));
			yield* git(world, ["add", "beta/idea.md"]);
			yield* world.write("beta/idea.md", NOTE("\n\nStaged.\n\nNot staged."));
			// The landing is tried again and fails before git moves anything: a move that is made keeps no staged version.
			yield* settleIn(world, github, "foreground").pipe(withSwitchFault(1, "before"));
			assert.strictEqual(yield* carriedRef(world), "", "control: the edits were put back");
			assert.strictEqual(yield* git(world, ["diff", "--cached", "--name-only"]), "beta/idea.md");
			assert.notInclude(yield* git(world, ["show", ":beta/idea.md"]), "Not staged.");
			assert.strictEqual(readIn(world, "beta/long.md"), LONG({ 1: "Theirs.", 11: "PRECIOUS." }));
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"a second move in a run whose first one stopped after its switch is not made: the edits stay set aside",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* failedMove(world, github);
				yield* headAt(world, github, "okf/fix-a");
				yield* world.write("beta/idea.md", NOTE("\n\nPRECIOUS."));
				let failed = 0;
				const drop = { names: ["kb"], drop: ["fix-a"] };
				const first = settledOf(
					yield* settleIn(world, github, "foreground", drop).pipe(
						Effect.updateService(Git, (real) => ({
							...real,
							reset: (cwd, options) =>
								cwd === world.checkout && options?.mode === "mixed" && failed++ === 0
									? Effect.fail(gitFailure(cwd, "reset"))
									: real.reset(cwd, options),
						})),
					),
				);
				assert.strictEqual(failed, 1, "control: one move was made, and its last step failed");
				assert.strictEqual(first.outcomes[0]?._tag, "Failed", JSON.stringify(first));
				const { carried } = yield* readRecord(world);
				assert.strictEqual(yield* carriedRef(world), carried?.commit);
				assert.include(yield* git(world, ["show", `${carried?.commit}:beta/idea.md`]), "PRECIOUS.");
				const second = settledOf(yield* settleIn(world, github, "foreground", drop));
				assert.strictEqual(second.outcomes[0]?._tag, "Dropped", JSON.stringify(second));
				assert.include(readIn(world, "beta/idea.md") ?? "", "PRECIOUS.");
				assert.strictEqual(yield* carriedRef(world), "");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect(
		"a file as it was before a pushed fix is no resolution: the update names it, and the restore brings the fix",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				yield* seeded(world, { "beta/long.md": LONG() });
				yield* world.write("beta/long.md", LONG({ 5: "FIRST." }));
				yield* submittedEntry(world, github);
				github.failedChecks.set(1, ["ci / test"]);
				yield* settleIn(world, github, "foreground");
				yield* world.write("beta/long.md", LONG({ 5: "FIXED." }));
				assert.strictEqual(only(yield* submitIn(world, github))._tag, "Updated");
				yield* headAt(world, github, "okf/fix-a");
				github.failedChecks.delete(1);
				// The followed branch changes another line of the file too, so the old text is no longer the old file.
				yield* upstreamAdds(world, {
					"alpha/idea.md": NOTE("\n\nOther."),
					"beta/long.md": LONG({ 12: "Upstream." }),
				});
				pullOf(github).standing = { status: "DIRTY" };
				yield* settleIn(world, github, "foreground");
				yield* world.write("alpha/idea.md", NOTE("\n\nOther.\n\nMore."));
				yield* world.write("beta/long.md", LONG({ 5: "FIRST.", 12: "Upstream." }));
				const refused = only(yield* submitIn(world, github));
				assert.strictEqual(refused._tag === "Refused" ? refused.code : refused._tag, "change-incomplete");
				assert.include(refused._tag === "Refused" ? refused.message : "", "change to beta/long.md is not in");
				const { saved } = settledOf(yield* settleIn(world, github, "foreground", { names: ["kb"], restore: "fix-a" }));
				assert.lengthOf(saved, 1);
				assert.strictEqual(readIn(world, "beta/long.md"), LONG({ 5: "FIXED.", 12: "Upstream." }));
				// Typed over again, it is the user's.
				yield* world.write("beta/long.md", LONG({ 5: "THIRD.", 12: "Upstream." }));
				assert.strictEqual(only(yield* submitIn(world, github))._tag, "Updated");
				assert.include(yield* remoteGit(world, ["show", "okf/fix-a:beta/long.md"]), "THIRD.");
			}).pipe(Effect.provide(github.layer));
		},
	);
});
