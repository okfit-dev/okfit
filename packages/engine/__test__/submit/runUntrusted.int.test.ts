/**
 * @module-tag int
 */

// Armed fixtures for submitCheckouts: the checkout is another repository's content. Its local config naming a gpg
// program or an fsmonitor refuses the submit before any git runs that could start them; its hooks (every name git
// documents) must not run anywhere a submit reaches: the replay worktree, the commit, the push, the move onto
// okf/local and the local commit, and the push flow's fast-forward. Every marker is written OUTSIDE the checkout, and
// each test's control first shows plain git in an identical clone DOES write it.
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, Option } from "effect";
import type { SubmitOutcome } from "../../src/submit/index.js";
import { submitCheckouts } from "../../src/submit/index.js";
import { readIn, settleIn, submittedEntry } from "../utils/settleWorld.js";
import {
	NOTE,
	armHooks,
	fakeGitHub,
	fakeGpg,
	makeWorld,
	markerScript,
	markersIn,
	optionsFor,
	repoState,
	submitPlatform,
	upstreamAdds,
} from "../utils/submitWorld.js";

const only = (outcomes: ReadonlyArray<SubmitOutcome>): SubmitOutcome => {
	assert.strictEqual(outcomes.length, 1, JSON.stringify(outcomes));
	return outcomes[0] as SubmitOutcome;
};

layer(submitPlatform)("submitCheckouts, armed", (it) => {
	it.effect(
		"a checkout whose local config names a gpg program is Refused(untrusted-config); the program never runs",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld("signed = true\n");
				const gpg = fakeGpg(join(world.dir, "gpg.sh"), join(world.dir, "gpg.marker"));
				const controlMarker = join(world.dir, "control-gpg.marker");
				// Control: an identical clone with the same local key signs through the program.
				const control = join(world.dir, "control");
				yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.url, control]);
				yield* GitFixture.git(control, [
					"config",
					"gpg.program",
					fakeGpg(join(world.dir, "control-gpg.sh"), controlMarker),
				]);
				yield* GitFixture.git(control, ["commit", "-q", "--allow-empty", "-S", "-m", "signed"]);
				assert.deepStrictEqual(
					markersIn(world.dir).filter((name) => name === "control-gpg.marker"),
					["control-gpg.marker"],
				);

				yield* GitFixture.git(world.checkout, ["config", "gpg.program", gpg]);
				yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
				const before = yield* repoState(world.checkout);
				const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
				assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
				if (outcome._tag === "Refused") {
					assert.strictEqual(outcome.code, "untrusted-config");
					assert.include(outcome.message, "gpg.program");
					assert.notInclude(outcome.message, gpg, "a value is never printed");
				}
				assert.notInclude(markersIn(world.dir), "gpg.marker", "the checkout's gpg program ran");
				assert.deepStrictEqual(yield* repoState(world.checkout), before);
				assert.strictEqual(github.counter.connects, 0);
				assert.deepStrictEqual(yield* world.remoteHeads, ["main"]);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a checkout whose local config names an fsmonitor is Refused(untrusted-config); it never runs", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const controlMarker = join(world.dir, "control-fsmonitor.marker");
			const control = join(world.dir, "control");
			yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.url, control]);
			yield* GitFixture.git(control, [
				"config",
				"core.fsmonitor",
				markerScript(join(world.dir, "c-fsm.sh"), controlMarker),
			]);
			yield* GitFixture.git(control, ["status", "--porcelain"]);
			assert.include(markersIn(world.dir), "control-fsmonitor.marker", "control: git runs the fsmonitor");

			const fsmonitor = markerScript(join(world.dir, "fsm.sh"), join(world.dir, "fsmonitor.marker"));
			yield* GitFixture.git(world.checkout, ["config", "core.fsmonitor", fsmonitor]);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
			if (outcome._tag === "Refused") assert.strictEqual(outcome.code, "untrusted-config");
			assert.notInclude(markersIn(world.dir), "fsmonitor.marker");
			assert.strictEqual(github.counter.connects, 0);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"a checkout carrying every hook submits twice (onto okf/local, then a local commit) and no hook runs",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				// Control: the same hooks in an identical clone fire on a plain commit and a branch switch.
				const control = join(world.dir, "control");
				const controlMarkers = join(world.dir, "control-markers");
				yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.url, control]);
				armHooks(control, controlMarkers);
				yield* GitFixture.git(control, ["commit", "-q", "--allow-empty", "-m", "control"]);
				yield* GitFixture.git(control, ["checkout", "-q", "-b", "control-branch"]);
				for (const hook of ["pre-commit", "commit-msg", "post-commit", "post-checkout"]) {
					assert.include(markersIn(controlMarkers), hook, `control: git must run ${hook}, or the test proves nothing`);
				}

				const markers = join(world.dir, "markers");
				armHooks(world.checkout, markers);
				yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
				const first = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
				assert.strictEqual(first._tag, "Submitted", JSON.stringify(first));
				const pull = github.pulls.pulls.get(1);
				if (pull !== undefined) pull.standing = { review: "REVIEW_REQUIRED" };
				yield* world.write("beta/idea.md", NOTE("\n\nBeta."));
				const second = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-b")));
				assert.strictEqual(second._tag, "Submitted", JSON.stringify(second));
				assert.strictEqual(yield* world.localCommits, 2, "both local commits were made");
				assert.deepStrictEqual(markersIn(markers), [], "a checkout hook ran during submit");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("with paths left outside the bundle roots, the move checks (and the move) run no hook", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			// Control: the same hooks in an identical clone fire on a plain commit and a branch switch.
			const control = join(world.dir, "control");
			const controlMarkers = join(world.dir, "control-markers");
			yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.url, control]);
			armHooks(control, controlMarkers);
			yield* GitFixture.git(control, ["commit", "-q", "--allow-empty", "-m", "control"]);
			yield* GitFixture.git(control, ["checkout", "-q", "-b", "control-branch"]);
			for (const hook of ["pre-commit", "post-commit", "post-checkout"]) {
				assert.include(markersIn(controlMarkers), hook, `control: git must run ${hook}, or the test proves nothing`);
			}

			const markers = join(world.dir, "markers");
			armHooks(world.checkout, markers);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
			yield* world.write("README.md", "# Knowledge\n");
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			if (outcome._tag === "Submitted") {
				assert.deepStrictEqual(outcome.notCarried, ["README.md"]);
				assert.isTrue(outcome.checkoutMoved, "the checks passed and the move ran");
			}
			assert.deepStrictEqual(markersIn(markers), [], "a checkout hook ran during submit");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a push-flow submit with every hook armed, fast-forward included, runs no hook", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld('flow = "push"\n');
			const markers = join(world.dir, "markers");
			armHooks(world.checkout, markers);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
			const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
			assert.strictEqual(outcome._tag, "Submitted", JSON.stringify(outcome));
			if (outcome._tag === "Submitted") assert.isTrue(outcome.checkoutMoved, "the fast-forward ran");
			assert.deepStrictEqual(markersIn(markers), []);
		}).pipe(Effect.provide(github.layer));
	});

	for (const [tag, upstream] of [
		["Updated", {}],
		["Conflict", { "alpha/idea.md": NOTE("\n\nOther.") }],
	] as const) {
		it.effect(`an update that ends ${tag}, with every hook armed, runs no hook`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const control = join(world.dir, "control");
				const controlMarkers = join(world.dir, "control-markers");
				yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.url, control]);
				armHooks(control, controlMarkers);
				yield* GitFixture.git(control, ["commit", "-q", "--allow-empty", "-m", "control"]);
				yield* GitFixture.git(control, ["checkout", "-q", "-b", "control-branch"]);
				for (const hook of ["pre-commit", "post-commit", "post-checkout"]) {
					assert.include(markersIn(controlMarkers), hook, `control: git must run ${hook}, or the test proves nothing`);
				}

				yield* submittedEntry(world, github);
				github.failedChecks.set(1, ["ci / test"]);
				yield* settleIn(world, github, "foreground");
				yield* world.write("beta/idea.md", NOTE("\n\nThe fix."));
				if (tag === "Conflict") yield* upstreamAdds(world, upstream);
				const markers = join(world.dir, "markers");
				armHooks(world.checkout, markers);
				const outcome = only(yield* submitCheckouts(yield* world.set, optionsFor("fix-a")));
				assert.strictEqual(outcome._tag, tag, JSON.stringify(outcome));
				if (outcome._tag === "Updated")
					assert.isTrue(outcome.checkoutMoved, "the move, where hooks would run, was made");
				assert.deepStrictEqual(markersIn(markers), [], "a checkout hook ran during the update");
			}).pipe(Effect.provide(github.layer));
		});
	}

	for (const [call, armed] of [
		[
			"fetchedBase",
			(method: string, arg: string) => method === "revParse" && arg === "refs/remotes/origin/main^{commit}",
		],
		// Only once fetchedBase has read: the submit's own check of the checkout reads HEAD before that, in a guarded scope.
		[
			"beyondBase (HEAD)",
			(method: string, arg: string, measured: boolean) => measured && method === "revParse" && arg === "HEAD",
		],
		["beyondBase (its commits)", (method: string) => method === "revList"],
	] as const) {
		it.effect(
			`an fsmonitor set just before the update's ${call}: that read itself refuses, nothing runs or is pushed`,
			() => {
				const github = fakeGitHub();
				return Effect.gen(function* () {
					const world = yield* makeWorld();
					const entry = yield* submittedEntry(world, github);
					github.failedChecks.set(1, ["ci / test"]);
					yield* settleIn(world, github, "foreground");
					yield* world.write("beta/idea.md", NOTE("\n\nThe fix."));
					const fsmonitor = markerScript(join(world.dir, "fsm.sh"), join(world.dir, "fsmonitor.marker"));
					const plant = GitFixture.git(world.checkout, ["config", "core.fsmonitor", fsmonitor]).pipe(Effect.orDie);
					const services = yield* Effect.context<Effect.Services<typeof plant>>();
					// The settle step reads the pull request's merge state once and the submit once more, right before the update.
					const from = github.pulls.calls.length;
					const inUpdate = () => github.pulls.calls.slice(from).filter((name) => name === "mergeState").length === 2;
					const answers: Array<string> = [];
					let measured = false;
					const guarded = <A, E, R>(method: string, arg: string, read: Effect.Effect<A, E, R>) =>
						Effect.suspend(() => {
							const hit = answers.length === 0 && inUpdate() && armed(method, arg, measured);
							if (inUpdate() && arg === "refs/remotes/origin/main^{commit}") measured = true;
							return !hit
								? read
								: plant.pipe(
										Effect.provide(services),
										Effect.andThen(read),
										Effect.tapCause(() => Effect.sync(() => answers.push("refused"))),
										Effect.tap(() => Effect.sync(() => answers.push("answered"))),
									);
						});
					const outcome = only(
						yield* submitCheckouts(yield* world.set, optionsFor("fix-a")).pipe(
							Effect.updateService(Git, (real) => ({
								...real,
								revParse: (cwd, ref, ...rest) => guarded("revParse", ref, real.revParse(cwd, ref, ...rest)),
								revList: (cwd, range, ...rest) => guarded("revList", "", real.revList(cwd, range, ...rest)),
							})),
						),
					);
					assert.deepStrictEqual(answers, ["refused"], "the armed read refused the config by itself");
					assert.strictEqual(outcome._tag, "Refused", JSON.stringify(outcome));
					if (outcome._tag === "Refused") assert.strictEqual(outcome.code, "untrusted-config");
					assert.notInclude(JSON.stringify(outcome), fsmonitor, "a value is never printed");
					assert.notInclude(markersIn(world.dir), "fsmonitor.marker");
					assert.strictEqual(yield* world.remote.head("okf/fix-a"), Option.getOrThrow(entry.pushedCommit));
					assert.include(readIn(world, "beta/idea.md") ?? "", "The fix.");
				}).pipe(Effect.provide(github.layer));
			},
		);
	}
});
