/**
 * @module-tag int
 */

// The force push is aimed only at a branch that is okfit's own by name (a namespaced pattern) and by shape (one commit on
// history the followed branch already holds). Grafts and replace refs of the checkout must not change either answer.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { PullRequestInfo } from "@effected/github";
import { Effect, Option } from "effect";
import { submitCheckouts } from "../../src/submit/index.js";
import type { SettleWorld } from "../utils/settleWorld.js";
import {
	POLICY,
	forgeCommitGraph,
	forgeLooseObject,
	jobFor,
	okfitMessage,
	plantReplacement,
	pushOnBranch,
	rebuild,
	submittedEntry,
} from "../utils/settleWorld.js";
import { NOTE, fakeGitHub, makeWorld, optionsFor, submitPlatform, upstreamAdds } from "../utils/submitWorld.js";

const MOVE = { "alpha/index.md": "# changed upstream\n" };

/**
 * Force-pushes to the remote `branch` a merge of two commits main already holds (its tip and the one before), so it is
 * exactly one commit beyond main by count alone, carrying an okfit trailer for `fix-a`: only the parent check refuses
 * it. Its sha.
 */
const mergeOnBranch = (world: SettleWorld, branch: string) =>
	Effect.gen(function* () {
		const other = join(world.dir, "merger");
		yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.path, other]);
		const tip = (yield* GitFixture.git(other, ["rev-parse", "origin/main"])).trim();
		const root = (yield* GitFixture.git(other, ["rev-parse", "origin/main~1"])).trim();
		const merge = (yield* GitFixture.git(other, [
			"commit-tree",
			`${tip}^{tree}`,
			"-p",
			tip,
			"-p",
			root,
			"-m",
			"merge",
			"-m",
			"Okfit-Topic: fix-a",
		])).trim();
		yield* GitFixture.git(other, ["push", "-q", "-f", "origin", `${merge}:refs/heads/${branch}`]);
		return merge;
	});

/** Points the entry, and the fake pull request, at `sha` as the pushed commit. */
const pointAt = (github: ReturnType<typeof fakeGitHub>, entry: Parameters<typeof rebuild>[2], sha: string) => {
	const pull = github.pulls.pulls.get(1);
	if (pull !== undefined) pull.info = PullRequestInfo.make({ ...pull.info, headSha: sha });
	return { ...entry, pushedCommit: Option.some(sha) };
};

layer(submitPlatform)("rebuildEntry, the branch's name and shape", (it) => {
	for (const [pattern, topic] of [
		["{topic}", "release"],
		["rel{topic}", "ease"],
	] as const) {
		it.effect(`pattern ${pattern} has no namespace: a record for \`release\` is refused, release untouched`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const entry = yield* submittedEntry(world, github);
				// `release` is one commit on main: it passes every other check of a lease push.
				const release = yield* world.remote.push({ "alpha/release.md": NOTE("\n\nRelease.") }, "release", {
					branch: "release",
				});
				const pull = github.pulls.pulls.get(1);
				if (pull !== undefined) pull.info = PullRequestInfo.make({ ...pull.info, head: "release", headSha: release });
				const hostile = { ...entry, topic, branch: "release", pushedCommit: Option.some(release) };
				yield* upstreamAdds(world, MOVE);
				const job = { ...(yield* jobFor(world)), policy: { ...POLICY, branchPattern: pattern } };
				const error = yield* Effect.flip(rebuild(github, job, hostile));
				assert.strictEqual(error._tag, "MountGitError");
				assert.include(error.message, "no namespace");
				assert.strictEqual(yield* world.remote.head("release"), release);
			}).pipe(Effect.provide(github.layer));
		});
	}

	it.effect("a namespaced branch holding two commits beyond the followed branch is Foreign, not pushed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* submittedEntry(world, github);
			const tip = yield* pushOnBranch(
				world,
				entry.branch,
				{ "alpha/theirs.md": NOTE("\n\nTheirs.") },
				okfitMessage("fix-a"),
			);
			const recorded = pointAt(github, entry, tip);
			yield* upstreamAdds(world, MOVE);
			const result = yield* rebuild(github, yield* jobFor(world), recorded);
			assert.deepStrictEqual(result, { _tag: "Foreign", head: tip });
			assert.strictEqual(yield* world.remote.head(entry.branch), tip);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a namespaced branch whose tip is a merge commit is Foreign, not pushed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* submittedEntry(world, github);
			yield* upstreamAdds(world, MOVE);
			const merge = yield* mergeOnBranch(world, entry.branch);
			const recorded = pointAt(github, entry, merge);
			const result = yield* rebuild(github, yield* jobFor(world), recorded);
			assert.deepStrictEqual(result, { _tag: "Foreign", head: merge });
			assert.strictEqual(yield* world.remote.head(entry.branch), merge);
		}).pipe(Effect.provide(github.layer));
	});

	it.effect(
		"a graft in the checkout cannot make a longer branch look like one commit (control: plain git believes it)",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const entry = yield* submittedEntry(world, github);
				const tip = yield* pushOnBranch(
					world,
					entry.branch,
					{ "alpha/theirs.md": NOTE("\n\nTheirs.") },
					okfitMessage("fix-a"),
				);
				const recorded = pointAt(github, entry, tip);
				yield* upstreamAdds(world, MOVE);
				const job = yield* jobFor(world);
				const main = (yield* GitFixture.git(world.checkout, ["rev-parse", "refs/remotes/origin/main"])).trim();
				yield* GitFixture.git(world.checkout, [
					"fetch",
					"-q",
					world.remote.path,
					`+refs/heads/${entry.branch}:refs/probe/tip`,
				]);
				writeFileSync(join(world.checkout, ".git", "info", "grafts"), `${tip} ${main}\n`);
				const believed = yield* GitFixture.git(world.checkout, ["rev-list", "--count", `${main}..${tip}`]);
				assert.strictEqual(believed.trim(), "1", "control: plain git reads the graft");
				const result = yield* rebuild(github, job, recorded);
				assert.deepStrictEqual(result, { _tag: "Foreign", head: tip });
				assert.strictEqual(yield* world.remote.head(entry.branch), tip);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect(
		"a replace ref in the checkout cannot make a longer branch look like one commit (control: plain git believes it)",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const entry = yield* submittedEntry(world, github);
				const tip = yield* pushOnBranch(
					world,
					entry.branch,
					{ "alpha/theirs.md": NOTE("\n\nTheirs.") },
					okfitMessage("fix-a"),
				);
				const recorded = pointAt(github, entry, tip);
				yield* upstreamAdds(world, MOVE);
				const job = yield* jobFor(world);
				const main = (yield* GitFixture.git(world.checkout, ["rev-parse", "refs/remotes/origin/main"])).trim();
				yield* GitFixture.git(world.checkout, [
					"fetch",
					"-q",
					world.remote.path,
					`+refs/heads/${entry.branch}:refs/probe/tip`,
				]);
				// `refs/replace/<tip>` names a copy of the commit whose one parent is the base: every reader that honours
				// replace refs sees one commit beyond it.
				yield* GitFixture.git(world.checkout, ["replace", "--graft", tip, main]);
				const believed = yield* GitFixture.git(world.checkout, ["rev-list", "--count", `${main}..${tip}`]);
				assert.strictEqual(believed.trim(), "1", "control: plain git reads the replace ref");
				const result = yield* rebuild(github, job, recorded);
				assert.deepStrictEqual(result, { _tag: "Foreign", head: tip });
				assert.strictEqual(yield* world.remote.head(entry.branch), tip);
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a forged commit-graph cannot hide a merge tip's second parent (control: plain git believes it)", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* submittedEntry(world, github);
			yield* upstreamAdds(world, MOVE);
			const merge = yield* mergeOnBranch(world, entry.branch);
			const recorded = pointAt(github, entry, merge);
			const job = yield* jobFor(world);
			yield* GitFixture.git(world.checkout, [
				"fetch",
				"-q",
				world.remote.path,
				`+refs/heads/${entry.branch}:refs/probe/merge`,
			]);
			yield* forgeCommitGraph(world, merge);
			const hidden = yield* Effect.exit(GitFixture.git(world.checkout, ["rev-parse", "--verify", `${merge}^2`]));
			assert.isTrue(hidden._tag === "Failure", "control: plain git reads the forged graph and finds no second parent");
			const result = yield* rebuild(github, job, recorded);
			assert.deepStrictEqual(result, { _tag: "Foreign", head: merge });
			assert.strictEqual(yield* world.remote.head(entry.branch), merge);
		}).pipe(Effect.provide(github.layer));
	});

	for (const [label, paragraphs, expected] of [
		["carries the trailer (control)", ["Edit for fix-a", "Okfit-Topic: fix-a"], "Pushed"],
		["has no Okfit-Topic trailer", ["Edit for fix-a"], "Foreign"],
		["names another topic in its trailer", ["Edit for fix-a", "Okfit-Topic: other"], "Foreign"],
		[
			"has the text only in its body, not the trailer block",
			["Edit for fix-a", "Okfit-Topic: fix-a", "More body."],
			"Foreign",
		],
		["has the text inside a longer trailer line", ["Edit for fix-a", "Okfit-Topic: fix-a-2"], "Foreign"],
	] as const) {
		it.effect(`a namespaced single-commit branch whose commit ${label}: ${expected}`, () => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const entry = yield* submittedEntry(world, github);
				const other = join(world.dir, "rewriter");
				yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.path, other]);
				const original = entry.pushedCommit._tag === "Some" ? entry.pushedCommit.value : "";
				const message = paragraphs.flatMap((paragraph) => ["-m", paragraph]);
				const sha = (yield* GitFixture.git(other, [
					"commit-tree",
					`${original}^{tree}`,
					"-p",
					`${original}^`,
					...message,
				])).trim();
				yield* GitFixture.git(other, ["push", "-q", "-f", "origin", `${sha}:refs/heads/${entry.branch}`]);
				const recorded = pointAt(github, entry, sha);
				yield* upstreamAdds(world, MOVE);
				const result = yield* rebuild(github, yield* jobFor(world), recorded);
				assert.strictEqual(result._tag, expected, JSON.stringify(result));
				if (expected === "Foreign") assert.strictEqual(yield* world.remote.head(entry.branch), sha, "not pushed");
			}).pipe(Effect.provide(github.layer));
		});
	}

	it.effect("a replace ref for the followed branch's tip adds nothing to a rebuilt tree (control: git does)", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* submittedEntry(world, github);
			yield* upstreamAdds(world, MOVE);
			const job = yield* jobFor(world);
			yield* plantReplacement(world, job.base);
			const control = join(world.dir, "control-tree");
			yield* GitFixture.git(world.checkout, ["worktree", "add", "-q", "--detach", control, job.base]);
			assert.include(yield* GitFixture.git(control, ["ls-files"]), "NOTES.txt", "control: git applied the replace ref");
			yield* GitFixture.git(world.checkout, ["worktree", "remove", "--force", control]);
			const result = yield* rebuild(github, job, entry);
			assert.strictEqual(result._tag, "Pushed", JSON.stringify(result));
			const files = yield* GitFixture.git(world.remote.path, ["ls-tree", "-r", "--name-only", entry.branch]);
			assert.notInclude(files, "NOTES.txt", "the rebuilt tree holds the planted file");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("a replace ref for the followed branch's tip adds nothing to a submitted tree (control: git does)", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const main = yield* world.remote.head("main");
			yield* plantReplacement(world, main);
			const control = join(world.dir, "control-tree");
			yield* GitFixture.git(world.checkout, ["worktree", "add", "-q", "--detach", control, main]);
			assert.include(yield* GitFixture.git(control, ["ls-files"]), "NOTES.txt", "control: git applied the replace ref");
			yield* GitFixture.git(world.checkout, ["worktree", "remove", "--force", control]);
			yield* world.write("alpha/idea.md", NOTE("\n\nMore."));
			const outcomes = yield* submitCheckouts(yield* world.set, optionsFor("fix-b"));
			assert.strictEqual(outcomes[0]?._tag, "Submitted", JSON.stringify(outcomes));
			const submitted = yield* GitFixture.git(world.remote.path, ["ls-tree", "-r", "--name-only", "okf/fix-b"]);
			assert.notInclude(submitted, "NOTES.txt", "the submitted tree holds the planted file");
		}).pipe(Effect.provide(github.layer));
	});
	it.effect(
		"a forged loose object under the branch's commit cannot pass for okfit's (control: git log reads the forgery)",
		() => {
			const github = fakeGitHub();
			return Effect.gen(function* () {
				const world = yield* makeWorld();
				const entry = yield* submittedEntry(world, github);
				const original = entry.pushedCommit._tag === "Some" ? entry.pushedCommit.value : "";
				const other = join(world.dir, "forger");
				yield* GitFixture.git(world.dir, ["clone", "-q", world.remote.path, other]);
				// What the remote really holds: okfit's shape (one commit on main), but a person's message, no trailer.
				const real = (yield* GitFixture.git(other, [
					"commit-tree",
					`${original}^{tree}`,
					"-p",
					`${original}^`,
					"-m",
					"a person's rewrite",
				])).trim();
				yield* GitFixture.git(other, ["push", "-q", "-f", "origin", `${real}:refs/heads/${entry.branch}`]);
				// What the checkout claims it is: the same tree and parent, with okfit's own message and trailer.
				const forged = (yield* GitFixture.git(other, [
					"commit-tree",
					`${original}^{tree}`,
					"-p",
					`${original}^`,
					...["-m", "Edit for fix-a", "-m", "Okfit-Topic: fix-a"],
				])).trim();
				const recorded = pointAt(github, entry, real);
				yield* upstreamAdds(world, MOVE);
				const job = yield* jobFor(world);
				yield* forgeLooseObject(world, other, forged, real);
				const believed = yield* GitFixture.git(world.checkout, ["log", "-1", "--format=%B", real]);
				assert.include(believed, "Okfit-Topic: fix-a", "control: git log reads the forged bytes under the name");
				const error = yield* Effect.flip(rebuild(github, job, recorded));
				assert.strictEqual(error._tag, "MountGitError", JSON.stringify(error));
				if (error._tag === "MountGitError") assert.strictEqual(error.operation, "lease-shape");
				assert.strictEqual(yield* world.remote.head(entry.branch), real, "not pushed");
			}).pipe(Effect.provide(github.layer));
		},
	);

	it.effect("a commit read that fails is a typed error, and nothing is pushed", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* submittedEntry(world, github);
			const pushed = entry.pushedCommit._tag === "Some" ? entry.pushedCommit.value : "";
			yield* upstreamAdds(world, MOVE);
			const job = yield* jobFor(world);
			let asked = 0;
			const error = yield* Effect.flip(
				rebuild(github, job, entry).pipe(
					Effect.updateService(Git, (git) => ({
						...git,
						readObject: (cwd, oid) =>
							oid === pushed
								? Effect.suspend(() => {
										asked++;
										return Effect.fail(
											GitCommandError.make({
												kind: "failed",
												args: ["cat-file", "--batch"],
												cwd,
												exitCode: 128,
												stderr: "fatal: unable to read tree object\n",
											}),
										);
									})
								: git.readObject(cwd, oid),
					})),
				),
			);
			assert.isAbove(asked, 0, "the commit read ran");
			assert.strictEqual(error._tag, "MountGitError");
			if (error._tag === "MountGitError") assert.strictEqual(error.operation, "lease-shape");
			assert.strictEqual(yield* world.remote.head(entry.branch), pushed, "not pushed");
		}).pipe(Effect.provide(github.layer));
	});

	it.effect("the push carries an explicit lease on the branch at the commit okfit pushed, and no fetch mapping", () => {
		const github = fakeGitHub();
		return Effect.gen(function* () {
			const world = yield* makeWorld();
			const entry = yield* submittedEntry(world, github);
			const pushed = entry.pushedCommit._tag === "Some" ? entry.pushedCommit.value : "";
			yield* upstreamAdds(world, MOVE);
			const job = yield* jobFor(world);
			const asked: Array<
				| {
						readonly expect?: { readonly ref: string; readonly sha?: string };
						readonly forceWithLease?: boolean;
						readonly force?: boolean;
				  }
				| undefined
			> = [];
			const seen: Array<unknown> = [];
			const result = yield* rebuild(github, job, entry).pipe(
				Effect.updateService(Git, (git) => ({
					...git,
					push: (cwd, options) => {
						asked.push(options);
						return git.push(cwd, options).pipe(Effect.tap(() => Effect.sync(() => seen.push(true))));
					},
				})),
			);
			assert.strictEqual(result._tag, "Pushed", JSON.stringify(result));
			assert.strictEqual(asked.length, 1);
			assert.deepStrictEqual(asked[0]?.expect, { ref: `refs/heads/${entry.branch}`, sha: pushed });
			assert.isUndefined(asked[0]?.forceWithLease);
			assert.isUndefined(asked[0]?.force);
		}).pipe(Effect.provide(github.layer));
	});
});
