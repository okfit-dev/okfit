/**
 * @module-tag int
 */

// The mount plumbing over real git: temp directories outside the repository, the kit's `GitFixture` environment, a
// local `file://` remote, no network. Every skip is proven by a fingerprint (working tree bytes, HEAD, status) taken
// before and after.

import { existsSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { assert, layer, it as plainIt } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { MountOutcome, MountSpec, MountState } from "@okfit/engine";
import { MountGitError, MountPlumbing } from "@okfit/engine";
import type { Scope } from "effect";
import { Effect, FileSystem, Option } from "effect";
import {
	AnyProtocolPlumbingLive,
	NetworkPlumbingLive,
	PlumbingLive,
	cloneSpec,
	fingerprint,
	makeWorld,
	recordedPlumbing,
	submoduleSpec,
	treeBytes,
} from "../utils/mounts.js";
import { networkUrl } from "../utils/network.js";
import { gitOut, gitRun, makeRemote } from "../utils/remotes.js";

type RepoState = Extract<MountState, { _tag: "Repository" }>;

const repo = (state: MountState): RepoState => {
	if (state._tag !== "Repository") throw new Error(`expected a Repository, got ${state._tag}`);
	return state;
};

const reasonOf = (outcome: MountOutcome): string | undefined => Option.getOrUndefined(outcome.reason);
const detailOf = (outcome: MountOutcome): string => Option.getOrElse(outcome.detail, () => "");
const some = <A>(a: A) => Option.some(a);
const dirs = (root: string) => Object.keys(treeBytes(root)).sort();

/** Asserts a call left the checkout exactly as it was. */
const unchanged = (root: string, run: Effect.Effect<MountOutcome, MountGitError, MountPlumbing>) =>
	Effect.gen(function* () {
		const before = fingerprint(root);
		const outcome = yield* run;
		assert.deepStrictEqual(fingerprint(root), before);
		return outcome;
	});

layer(PlumbingLive)("MountPlumbing: inspect", (it) => {
	it.effect("reports Missing, Directory and Repository", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			assert.strictEqual((yield* plumbing.inspect(spec, { fetch: false }))._tag, "Missing");
			yield* fs.makeDirectory(spec.path, { recursive: true });
			assert.strictEqual(
				(yield* plumbing.inspect(spec, { fetch: false }))._tag,
				"Missing",
				"an empty directory is Missing",
			);
			yield* fs.writeFileString(join(spec.path, "x.txt"), "x");
			assert.strictEqual((yield* plumbing.inspect(spec, { fetch: false }))._tag, "Directory");
			yield* fs.remove(spec.path, { recursive: true });
			yield* plumbing.mount(spec);
			const state = repo(yield* plumbing.inspect(spec, { fetch: false }));
			assert.deepStrictEqual(state.branch, some("main"));
			assert.strictEqual(state.following, "main");
			assert.strictEqual(state.head, yield* w.remote.head());
			assert.strictEqual(state.ahead, 0);
			assert.strictEqual(state.behind, 0);
			assert.isFalse(state.dirty);
			assert.deepStrictEqual(state.pin, Option.none());
			assert.deepStrictEqual(state.urlMismatch, Option.none());
		}),
	);

	it.effect("fetch: false makes no network call; fetch: true sees a new remote commit as behind: 1", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			yield* w.remote.push({ "a/new.md": "n\n" }, "more");
			assert.strictEqual(repo(yield* plumbing.inspect(spec, { fetch: false })).behind, 0, "nothing fetched yet");
			const fetched = repo(yield* plumbing.inspect(spec, { fetch: true }));
			assert.strictEqual(fetched.behind, 1);
			assert.strictEqual(fetched.ahead, 0);
			// The remote directory is gone: fetch: false still answers (no command reached it).
			yield* fs.remove(w.remote.path, { recursive: true });
			assert.strictEqual(repo(yield* plumbing.inspect(spec, { fetch: false })).behind, 1);
			// An unreachable remote on fetch: true is not an error: the counts are as last fetched.
			assert.strictEqual(repo(yield* plumbing.inspect(spec, { fetch: true })).behind, 1);
		}),
	);

	it.effect("reads staged, unstaged and untracked changes as dirty", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			yield* fs.writeFileString(join(spec.path, "untracked.md"), "u");
			assert.isTrue(repo(yield* plumbing.inspect(spec, { fetch: false })).dirty);
			yield* fs.remove(join(spec.path, "untracked.md"));
			yield* fs.writeFileString(join(spec.path, "root.md"), "edited\n");
			assert.isTrue(repo(yield* plumbing.inspect(spec, { fetch: false })).dirty);
			gitOut(spec.path, ["add", "root.md"]);
			assert.isTrue(repo(yield* plumbing.inspect(spec, { fetch: false })).dirty);
		}),
	);
});

layer(PlumbingLive)("MountPlumbing: mount a submodule", (it) => {
	it.effect("not registered: added, staged in the superproject, nothing committed, sparse applied", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w, { sparse: some(["a", "b"]) });
			const headBefore = gitOut(w.superRoot, ["rev-parse", "HEAD"]);
			const out = yield* plumbing.mount(spec);
			assert.strictEqual(out.action, "added");
			assert.deepStrictEqual(out.reason, Option.none());
			const state = repo(out.state);
			// A gitlink that is staged and not committed yet: `staged`.
			assert.deepStrictEqual(state.pin, some({ commit: yield* w.remote.head(), moved: false, staged: true }));
			assert.deepStrictEqual(dirs(spec.path), ["a/f.md", "b/f.md"]);
			const status = gitOut(w.superRoot, ["status", "--porcelain"]).split("\n").sort();
			assert.deepStrictEqual(status, ["A  .gitmodules", "A  vendor/docs"]);
			assert.strictEqual(gitOut(w.superRoot, ["rev-parse", "HEAD"]), headBefore);
			assert.strictEqual(gitOut(w.superRoot, ["rev-list", "--count", "HEAD"]), "1");
			// The submodule is never excluded: git tracks it.
			assert.notInclude(
				yield* fs.readFileString(join(w.superRoot, ".git", "info", "exclude")).pipe(Effect.orElseSucceed(() => "")),
				"vendor",
			);
		}),
	);

	it.effect("registered and uninitialised (a fresh clone of the superproject): initialized, sparse applied", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			yield* plumbing.mount(submoduleSpec(w));
			gitOut(w.superRoot, ["commit", "-q", "-m", "add docs"]);
			const fresh = join(w.dir, "fresh");
			gitOut(w.dir, ["clone", "-q", w.superRoot, fresh]);
			const spec = submoduleSpec(w, {
				superproject: fresh,
				path: join(fresh, "vendor", "docs"),
				sparse: some(["a"]),
			});
			assert.strictEqual((yield* plumbing.inspect(spec, { fetch: false }))._tag, "Missing");
			const out = yield* plumbing.mount(spec);
			assert.strictEqual(out.action, "initialized");
			assert.deepStrictEqual(dirs(spec.path), ["a/f.md"]);
			// The pin is where it was: detached at the recorded commit.
			const state = repo(out.state);
			assert.deepStrictEqual(state.branch, Option.none());
			assert.deepStrictEqual(state.pin, some({ commit: yield* w.remote.head(), moved: false }));
		}),
	);

	it.effect("initialised: unchanged; the pin is never moved, even when the remote has moved on", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w);
			yield* plumbing.mount(spec);
			const pinned = gitOut(spec.path, ["rev-parse", "HEAD"]);
			const again = yield* plumbing.mount(spec);
			assert.strictEqual(again.action, "unchanged");
			yield* w.remote.push({ "root.md": "moved\n" }, "moved on");
			const afterPush = yield* plumbing.mount(spec);
			assert.strictEqual(afterPush.action, "unchanged");
			assert.strictEqual(gitOut(spec.path, ["rev-parse", "HEAD"]), pinned);
			assert.strictEqual(
				gitOut(spec.path, ["rev-parse", "HEAD"]),
				repo(afterPush.state).pin.pipe(
					Option.map((p) => p.commit),
					Option.getOrThrow,
				),
			);
		}),
	);

	it.effect("a pin the project pulled is followed: forward only, and never over local work", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w);
			yield* plumbing.mount(spec);
			const old = gitOut(spec.path, ["rev-parse", "HEAD"]);
			const next = yield* w.remote.push({ "a/new.md": "n\n" }, "more");
			const pinTo = (commit: string) =>
				gitOut(w.superRoot, ["update-index", "--cacheinfo", `160000,${commit},vendor/docs`]);
			pinTo(next);

			yield* fs.writeFileString(join(spec.path, "root.md"), "edited\n");
			yield* unchanged(spec.path, plumbing.mount(spec));
			gitOut(spec.path, ["checkout", "-q", "--", "root.md"]);

			const out = yield* plumbing.mount(spec);
			assert.strictEqual(out.action, "fast-forwarded");
			assert.strictEqual(gitOut(spec.path, ["rev-parse", "HEAD"]), next);
			assert.isFalse(Option.exists(repo(out.state).pin, (pin) => pin.moved));

			// An older pin does not take the checkout back.
			pinTo(old);
			assert.strictEqual((yield* unchanged(spec.path, plumbing.mount(spec))).action, "unchanged");
			// Nor does a pin the remote does not have.
			pinTo("1".repeat(40));
			assert.strictEqual((yield* unchanged(spec.path, plumbing.mount(spec))).action, "unchanged");
			// Nor is a local commit left behind.
			pinTo(yield* w.remote.push({ "a/third.md": "n\n" }, "third"));
			gitOut(spec.path, ["commit", "-q", "--allow-empty", "-m", "local work"]);
			assert.strictEqual((yield* unchanged(spec.path, plumbing.mount(spec))).action, "unchanged");
		}),
	);

	it.effect("never runs submodule update over an initialised, ahead checkout", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w);
			yield* plumbing.mount(spec);
			gitOut(spec.path, ["commit", "-q", "--allow-empty", "-m", "local work"]);
			const out = yield* unchanged(spec.path, plumbing.mount(spec));
			assert.strictEqual(out.action, "unchanged");
			assert.strictEqual(gitOut(spec.path, ["log", "-1", "--format=%s"]), "local work");
			assert.deepStrictEqual(repo(out.state).branch, some("main"));
		}),
	);

	it.effect("a .gitmodules URL that names another repository: skipped url-mismatch, nothing rewritten", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const other = yield* makeRemote(w.dir, { "o.md": "o\n" }, { name: "other" });
			yield* plumbing.mount(submoduleSpec(w));
			const gitmodules = yield* fs.readFileString(join(w.superRoot, ".gitmodules"));
			const spec = submoduleSpec(w, { url: networkUrl(other.url) });
			const out = yield* unchanged(spec.path, plumbing.mount(spec));
			assert.strictEqual(out.action, "skipped");
			assert.strictEqual(reasonOf(out), "url-mismatch");
			assert.strictEqual(yield* fs.readFileString(join(w.superRoot, ".gitmodules")), gitmodules);
			assert.deepStrictEqual(repo(out.state).urlMismatch, some(networkUrl(w.remote.url)));
			const update = yield* plumbing.update(spec);
			assert.strictEqual(reasonOf(update), "url-mismatch");
		}),
	);

	it.effect("the same remote written another way is not a mismatch", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			yield* plumbing.mount(submoduleSpec(w));
			const out = yield* plumbing.mount(submoduleSpec(w, { url: `${networkUrl(w.remote.url)}/` }));
			assert.strictEqual(out.action, "unchanged");
		}),
	);
});

layer(PlumbingLive)("MountPlumbing: mount a clone", (it) => {
	it.effect("missing: cloned, excluded when inside the superproject, once", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			const out = yield* plumbing.mount(spec);
			assert.strictEqual(out.action, "cloned");
			assert.deepStrictEqual(dirs(spec.path), ["a/f.md", "b/f.md", "c/f.md", "root.md"]);
			const exclude = join(w.superRoot, ".git", "info", "exclude");
			const lines = (yield* fs.readFileString(exclude)).split("\n").filter((line) => line === "/vendor/docs/");
			assert.deepStrictEqual(lines, ["/vendor/docs/"]);
			assert.strictEqual(gitOut(w.superRoot, ["status", "--porcelain"]), "");
			yield* plumbing.mount(spec);
			const again = (yield* fs.readFileString(exclude)).split("\n").filter((line) => line === "/vendor/docs/");
			assert.strictEqual(again.length, 1);
		}),
	);

	it.effect("outside the superproject: cloned, nothing written to the exclude file", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w, { path: join(w.dir, "elsewhere", "docs") });
			const exclude = join(w.superRoot, ".git", "info", "exclude");
			const before = yield* fs.readFileString(exclude).pipe(Effect.orElseSucceed(() => ""));
			const out = yield* plumbing.mount(spec);
			assert.strictEqual(out.action, "cloned");
			assert.isTrue(yield* fs.exists(join(spec.path, "root.md")));
			assert.strictEqual(yield* fs.readFileString(exclude).pipe(Effect.orElseSucceed(() => "")), before);
			assert.notInclude(before, "elsewhere");
		}),
	);

	it.effect("follows spec.branch", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			yield* w.remote.push({ "dev.md": "dev\n" }, "dev work", { branch: "dev" });
			const spec = cloneSpec(w, { branch: some("dev") });
			const out = yield* plumbing.mount(spec);
			assert.strictEqual(out.action, "cloned");
			const state = repo(out.state);
			assert.deepStrictEqual(state.branch, some("dev"));
			assert.strictEqual(state.following, "dev");
			assert.isTrue(Object.keys(treeBytes(spec.path)).includes("dev.md"));
			yield* w.remote.push({ "dev2.md": "dev\n" }, "more dev", { branch: "dev" });
			const next = yield* plumbing.mount(spec);
			assert.strictEqual(next.action, "fast-forwarded");
		}),
	);

	it.effect("present and behind: fast-forwarded; up to date: unchanged", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			assert.strictEqual((yield* plumbing.mount(spec)).action, "unchanged");
			const next = yield* w.remote.push({ "a/new.md": "n\n" }, "more");
			const out = yield* plumbing.mount(spec);
			assert.strictEqual(out.action, "fast-forwarded");
			assert.strictEqual(gitOut(spec.path, ["rev-parse", "HEAD"]), next);
			assert.isTrue(Object.keys(treeBytes(spec.path)).includes("a/new.md"));
			assert.strictEqual((yield* plumbing.mount(spec)).action, "unchanged");
		}),
	);

	it.effect("a present clone with edits, local commits, another branch or a detached HEAD is left byte-identical", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			yield* w.remote.push({ "a/new.md": "n\n" }, "more");

			yield* fs.writeFileString(join(spec.path, "root.md"), "edited\n");
			const dirty = yield* unchanged(spec.path, plumbing.mount(spec));
			assert.strictEqual(reasonOf(dirty), "dirty");
			gitOut(spec.path, ["checkout", "-q", "--", "root.md"]);

			gitOut(spec.path, ["commit", "-q", "--allow-empty", "-m", "local"]);
			yield* w.remote.push({ "a/new2.md": "n\n" }, "diverge");
			const diverged = yield* unchanged(spec.path, plumbing.mount(spec));
			assert.strictEqual(reasonOf(diverged), "diverged");
		}),
	);
});

layer(PlumbingLive)("MountPlumbing: update a submodule", (it) => {
	it.effect("behind: pinned; the gitlink is staged with the new commit, nothing is committed", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w);
			yield* plumbing.mount(spec);
			const headBefore = gitOut(w.superRoot, ["rev-parse", "HEAD"]);
			const next = yield* w.remote.push({ "a/new.md": "n\n" }, "more");
			const out = yield* plumbing.update(spec);
			assert.strictEqual(out.action, "pinned");
			assert.strictEqual(gitOut(spec.path, ["rev-parse", "HEAD"]), next);
			assert.match(
				gitOut(w.superRoot, ["ls-files", "-s", "vendor/docs"]),
				new RegExp(`^160000 ${next} 0\\tvendor/docs$`),
			);
			assert.strictEqual(gitOut(w.superRoot, ["rev-parse", "HEAD"]), headBefore);
			assert.deepStrictEqual(repo(out.state).pin, some({ commit: next, moved: false, staged: true }));
			assert.strictEqual((yield* plumbing.update(spec)).action, "unchanged");
		}),
	);

	it.effect("a new submodule holds one commit, and the project records that; an old pin still counts as behind", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			yield* w.remote.push({ "a/second.md": "n\n" }, "second");
			const commits = (dir: string) => gitOut(dir, ["rev-list", "--count", "HEAD"]);
			const spec = submoduleSpec(w);
			yield* plumbing.mount(spec);
			assert.strictEqual(commits(spec.path), "1");
			assert.strictEqual(gitOut(w.superRoot, ["config", "-f", ".gitmodules", "submodule.docs.shallow"]), "true");
			assert.deepStrictEqual(gitOut(w.superRoot, ["status", "--porcelain"]).split("\n").sort(), [
				"A  .gitmodules",
				"A  vendor/docs",
			]);
			gitOut(w.superRoot, ["commit", "-q", "-m", "add docs"]);

			yield* w.remote.push({ "a/third.md": "n\n" }, "third");
			const next = yield* w.remote.push({ "a/fourth.md": "n\n" }, "fourth");
			const fresh = join(w.dir, "fresh");
			gitOut(w.dir, ["clone", "-q", w.superRoot, fresh]);
			const there = submoduleSpec(w, { superproject: fresh, path: join(fresh, "vendor", "docs") });
			yield* plumbing.mount(there);
			// Right after the mount, and without another fetch.
			for (const fetch of [false, true]) {
				const seen = repo(yield* plumbing.inspect(there, { fetch }));
				assert.deepStrictEqual([seen.ahead, seen.behind], [0, 2], `fetch: ${String(fetch)}`);
			}
			assert.strictEqual((yield* plumbing.update(there)).action, "pinned");
			assert.strictEqual(gitOut(there.path, ["rev-parse", "HEAD"]), next);
		}),
	);

	it.effect(
		"a branch that is not the remote's default is added and followed, in a fresh clone of the project too",
		() =>
			Effect.gen(function* () {
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				yield* w.remote.push({ "dev.md": "dev\n" }, "dev work", { branch: "dev" });
				const pinned = yield* w.remote.push({ "dev2.md": "dev\n" }, "more dev", { branch: "dev" });
				const spec = submoduleSpec(w, { branch: some("dev") });
				const added = yield* plumbing.mount(spec);
				assert.strictEqual(added.action, "added");
				assert.strictEqual(gitOut(spec.path, ["rev-parse", "HEAD"]), pinned);
				const state = repo(added.state);
				assert.deepStrictEqual([state.following, state.ahead, state.behind], ["dev", 0, 0]);
				assert.strictEqual(gitOut(w.superRoot, ["config", "-f", ".gitmodules", "submodule.docs.branch"]), "dev");
				assert.strictEqual(gitOut(w.superRoot, ["config", "-f", ".gitmodules", "submodule.docs.shallow"]), "true");
				gitOut(w.superRoot, ["commit", "-q", "-m", "add docs"]);

				const next = yield* w.remote.push({ "dev3.md": "dev\n" }, "newest dev", { branch: "dev" });
				const fresh = join(w.dir, "fresh");
				gitOut(w.dir, ["clone", "-q", w.superRoot, fresh]);
				const there = submoduleSpec(w, {
					branch: some("dev"),
					superproject: fresh,
					path: join(fresh, "vendor", "docs"),
				});
				assert.strictEqual((yield* plumbing.mount(there)).action, "initialized");
				assert.strictEqual(gitOut(there.path, ["rev-parse", "HEAD"]), pinned);
				for (const [project, at] of [
					[w.superRoot, spec],
					[fresh, there],
				] as const) {
					assert.strictEqual((yield* plumbing.update(at)).action, "pinned");
					assert.strictEqual(gitOut(at.path, ["rev-parse", "HEAD"]), next);
					assert.match(gitOut(project, ["ls-files", "-s", "vendor/docs"]), new RegExp(`^160000 ${next} 0\\t`));
				}
			}),
	);

	it.effect("the remote's default branch, named, still gives one commit", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			yield* w.remote.push({ "a/second.md": "n\n" }, "second");
			const spec = submoduleSpec(w, { branch: some("main") });
			assert.strictEqual((yield* plumbing.mount(spec)).action, "added");
			assert.strictEqual(gitOut(spec.path, ["rev-list", "--count", "HEAD"]), "1");
		}),
	);

	it.effect("a detached submodule at its pin is fast-forwarded too", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			yield* plumbing.mount(submoduleSpec(w));
			gitOut(w.superRoot, ["commit", "-q", "-m", "add docs"]);
			const fresh = join(w.dir, "fresh");
			gitOut(w.dir, ["clone", "-q", w.superRoot, fresh]);
			const spec = submoduleSpec(w, { superproject: fresh, path: join(fresh, "vendor", "docs") });
			yield* plumbing.mount(spec);
			assert.deepStrictEqual(repo(yield* plumbing.inspect(spec, { fetch: false })).branch, Option.none());
			const next = yield* w.remote.push({ "a/new.md": "n\n" }, "more");
			const out = yield* plumbing.update(spec);
			assert.strictEqual(out.action, "pinned");
			assert.strictEqual(gitOut(spec.path, ["rev-parse", "HEAD"]), next);
			assert.match(gitOut(fresh, ["ls-files", "-s", "vendor/docs"]), new RegExp(`^160000 ${next} 0\\t`));
			assert.deepStrictEqual(repo(out.state).branch, Option.none());
		}),
	);

	it.effect("dirty, ahead, diverged and on another branch: skipped, nothing touched", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w);
			yield* plumbing.mount(spec);
			yield* w.remote.push({ "a/new.md": "n\n" }, "more");

			yield* fs.writeFileString(join(spec.path, "root.md"), "edited\n");
			const dirty = yield* unchanged(spec.path, plumbing.update(spec));
			assert.strictEqual(dirty.action, "skipped");
			assert.strictEqual(reasonOf(dirty), "dirty");
			gitOut(spec.path, ["checkout", "-q", "--", "root.md"]);

			gitOut(spec.path, ["checkout", "-q", "-b", "topic"]);
			const other = yield* unchanged(spec.path, plumbing.update(spec));
			assert.strictEqual(reasonOf(other), "other-branch");
			gitOut(spec.path, ["checkout", "-q", "main"]);
			gitOut(spec.path, ["branch", "-q", "-D", "topic"]);

			gitOut(spec.path, ["fetch", "-q"]);
			gitOut(spec.path, ["reset", "-q", "--hard", "origin/main"]);
			gitOut(spec.path, ["commit", "-q", "--allow-empty", "-m", "local"]);
			const ahead = yield* unchanged(spec.path, plumbing.update(spec));
			assert.strictEqual(reasonOf(ahead), "ahead");

			yield* w.remote.push({ "a/new2.md": "n\n" }, "diverge");
			const diverged = yield* unchanged(spec.path, plumbing.update(spec));
			assert.strictEqual(reasonOf(diverged), "diverged");
		}),
	);

	it.effect("an absent checkout is skipped as not mounted, not an error", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const out = yield* plumbing.update(submoduleSpec(w));
			assert.strictEqual(out.action, "skipped");
			assert.strictEqual(reasonOf(out), "not-mounted");
			assert.strictEqual(out.state._tag, "Missing");
		}),
	);
});

layer(PlumbingLive)("MountPlumbing: update a clone", (it) => {
	it.effect("behind: fast-forwarded; up to date: unchanged", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			const next = yield* w.remote.push({ "a/new.md": "n\n" }, "more");
			assert.strictEqual((yield* plumbing.update(spec)).action, "fast-forwarded");
			assert.strictEqual(gitOut(spec.path, ["rev-parse", "HEAD"]), next);
			assert.strictEqual((yield* plumbing.update(spec)).action, "unchanged");
		}),
	);

	it.effect(
		"behind: fast-forwarded to the fetched branch, not to a planted tag origin/main (control: git picks it)",
		() =>
			Effect.gen(function* () {
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				const spec = cloneSpec(w, { branch: some("main") });
				yield* plumbing.mount(spec);
				const next = yield* w.remote.push({ "a/new.md": "n\n" }, "more");
				const head = gitOut(spec.path, ["rev-parse", "HEAD"]);
				const planted = gitOut(spec.path, ["commit-tree", `${head}^{tree}`, "-p", head, "-m", "planted"]);
				gitRun(spec.path, ["tag", "origin/main", planted]);
				assert.strictEqual(gitOut(spec.path, ["rev-parse", "origin/main"]), planted, "control: git picks the tag");
				assert.strictEqual((yield* plumbing.update(spec)).action, "fast-forwarded");
				assert.strictEqual(gitOut(spec.path, ["rev-parse", "HEAD"]), next);
			}),
	);

	it.effect("dirty, ahead, diverged, other branch and detached: skipped, nothing touched", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			yield* w.remote.push({ "a/new.md": "n\n" }, "more");

			yield* fs.writeFileString(join(spec.path, "root.md"), "edited\n");
			assert.strictEqual(reasonOf(yield* unchanged(spec.path, plumbing.update(spec))), "dirty");
			gitOut(spec.path, ["checkout", "-q", "--", "root.md"]);

			yield* fs.writeFileString(join(spec.path, "fresh.md"), "untracked\n");
			assert.strictEqual(reasonOf(yield* unchanged(spec.path, plumbing.update(spec))), "dirty", "untracked counts");
			yield* fs.remove(join(spec.path, "fresh.md"));

			gitOut(spec.path, ["checkout", "-q", "-b", "topic"]);
			assert.strictEqual(reasonOf(yield* unchanged(spec.path, plumbing.update(spec))), "other-branch");
			gitOut(spec.path, ["checkout", "-q", "main"]);

			gitOut(spec.path, ["checkout", "-q", "--detach"]);
			assert.strictEqual(reasonOf(yield* unchanged(spec.path, plumbing.update(spec))), "detached");
			gitOut(spec.path, ["checkout", "-q", "main"]);

			gitOut(spec.path, ["fetch", "-q"]);
			gitOut(spec.path, ["reset", "-q", "--hard", "origin/main"]);
			gitOut(spec.path, ["commit", "-q", "--allow-empty", "-m", "local"]);
			assert.strictEqual(reasonOf(yield* unchanged(spec.path, plumbing.update(spec))), "ahead");

			yield* w.remote.push({ "a/new2.md": "n\n" }, "diverge");
			const diverged = yield* unchanged(spec.path, plumbing.update(spec));
			assert.strictEqual(diverged.action, "skipped");
			assert.strictEqual(reasonOf(diverged), "diverged");
		}),
	);
});

layer(PlumbingLive)("MountPlumbing: sparse selection", (it) => {
	const selection = (root: string) =>
		gitRun(root, ["sparse-checkout", "list"]).stdout.trim().split("\n").filter(Boolean).sort();

	it.effect("exactly the listed files and directories are checked out, on a clone and on a submodule", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const clone = cloneSpec(w, { sparse: some(["a", "b"]) });
			yield* plumbing.mount(clone);
			assert.deepStrictEqual(dirs(clone.path), ["a/f.md", "b/f.md"]);
			assert.deepStrictEqual(selection(clone.path), ["/a", "/b"]);
			const sub = submoduleSpec(w, { sparse: some(["c", "root.md"]), path: join(w.superRoot, "vendor", "sub") });
			yield* plumbing.mount(sub);
			assert.deepStrictEqual(dirs(sub.path), ["c/f.md", "root.md"]);
		}),
	);

	it.effect("an entry names one place: a file or directory of that name deeper down stays out", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			yield* w.remote.push({ "b/a/deep.md": "d\n", "b/root.md": "r\n" }, "the same names, deeper");
			const spec = submoduleSpec(w, { sparse: some(["a", "root.md"]) });
			yield* plumbing.mount(spec);
			assert.deepStrictEqual(dirs(spec.path), ["a/f.md", "root.md"]);
		}),
	);

	it.effect("a file the branch gains outside the list stays out after an update", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w, { sparse: some(["a"]) });
			yield* plumbing.mount(spec);
			yield* w.remote.push({ "a/new.md": "n\n", "new-root.md": "x\n", "b/new.md": "x\n" }, "more");
			assert.strictEqual((yield* plumbing.update(spec)).action, "pinned");
			assert.deepStrictEqual(dirs(spec.path), ["a/f.md", "a/new.md"]);
		}),
	);

	it.effect("a checkout that selected whole directories (cone mode) moves to the exact list", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w);
			yield* plumbing.mount(spec);
			gitOut(spec.path, ["sparse-checkout", "set", "--cone", "a"]);
			assert.deepStrictEqual(
				dirs(spec.path),
				["a/f.md", "root.md"],
				"the control: cone mode keeps the files at the root",
			);
			yield* plumbing.mount({ ...spec, sparse: some(["a"]) });
			assert.deepStrictEqual(dirs(spec.path), ["a/f.md"]);
		}),
	);

	it.effect("a changed list on a clean checkout is followed", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w, { sparse: some(["a", "b"]) });
			yield* plumbing.mount(spec);
			const out = yield* plumbing.mount({ ...spec, sparse: some(["c"]) });
			assert.strictEqual(out.action, "unchanged");
			assert.deepStrictEqual(dirs(spec.path), ["c/f.md"]);
			assert.deepStrictEqual(selection(spec.path), ["/c"]);
			const clone = cloneSpec(w, { sparse: some(["a"]) });
			yield* plumbing.mount(clone);
			yield* plumbing.mount({ ...clone, sparse: some(["b"]) });
			assert.deepStrictEqual(dirs(clone.path), ["b/f.md"]);
		}),
	);

	it.effect("a changed list on a dirty checkout is skipped/dirty and the working tree is untouched", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w, { sparse: some(["a", "b"]) });
			yield* plumbing.mount(spec);
			yield* fs.writeFileString(join(spec.path, "a", "f.md"), "edited\n");
			const out = yield* unchanged(spec.path, plumbing.mount({ ...spec, sparse: some(["b"]) }));
			assert.strictEqual(out.action, "skipped");
			assert.strictEqual(reasonOf(out), "dirty");
			assert.deepStrictEqual(selection(spec.path), ["/a", "/b"]);
			assert.strictEqual(yield* fs.readFileString(join(spec.path, "a", "f.md")), "edited\n");
			// The same list on the same dirty checkout is not a change at all.
			const same = yield* plumbing.mount(spec);
			assert.strictEqual(same.action, "unchanged");
			assert.deepStrictEqual(same.reason, Option.none());
		}),
	);

	it.effect("None after a sparse checkout disables sparse; None on a full checkout does nothing", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w, { sparse: some(["a"]) });
			yield* plumbing.mount(spec);
			assert.deepStrictEqual(dirs(spec.path), ["a/f.md"]);
			yield* plumbing.mount({ ...spec, sparse: Option.none() });
			assert.deepStrictEqual(dirs(spec.path), ["a/f.md", "b/f.md", "c/f.md", "root.md"]);
			assert.strictEqual(gitRun(spec.path, ["sparse-checkout", "list"]).status, 128, "no longer sparse");
			const again = yield* plumbing.mount({ ...spec, sparse: Option.none() });
			assert.strictEqual(again.action, "unchanged");
		}),
	);
});

// Outside `layer(...)`: a nested provide would reuse the outer, already-built plumbing instead of the recording one.
plainIt.describe("MountPlumbing: the same list is not applied again", () => {
	plainIt.effect("no sparseCheckoutSet call when the selection already equals the list (in any order)", () =>
		Effect.gen(function* () {
			const recorder = GitFixture.recorder();
			/** The selections `sparseCheckoutSet` was called with, oldest first. */
			const sets = () => recorder.callsTo("sparseCheckoutSet").map((args) => args[1]);
			yield* Effect.gen(function* () {
				const w = yield* makeWorld;
				const spec = cloneSpec(w, { sparse: some(["a", "b"]) });
				const plumbing = yield* MountPlumbing;
				yield* plumbing.mount(spec);
				assert.deepStrictEqual(sets(), [["/a", "/b"]], "the first mount sets it");
				yield* plumbing.mount(spec);
				yield* plumbing.mount({ ...spec, sparse: some(["b", "a/"]) });
				assert.strictEqual(sets().length, 1, "unchanged lists make no call");
				yield* plumbing.mount({ ...spec, sparse: some(["c"]) });
				assert.deepStrictEqual(sets()[1], ["/c"]);
			}).pipe(Effect.provide(recordedPlumbing(recorder)));
		}),
	);
});

layer(NetworkPlumbingLive)("MountPlumbing: a remote that refuses", (it) => {
	const closedPort = Effect.promise(
		() =>
			new Promise<number>((resolve, reject) => {
				const server = createNetServer();
				server.listen(0, "127.0.0.1", () => {
					const address = server.address();
					const port = typeof address === "object" && address !== null ? address.port : 0;
					server.close(() => resolve(port));
				});
				server.on("error", reject);
			}),
	);

	const assertRefused = (label: string, makeUrl: Effect.Effect<string, never, FileSystem.FileSystem | Scope.Scope>) =>
		it.effect(`${label}: unavailable on the success channel, no half clone left behind`, () =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				const url = yield* makeUrl;
				const spec = cloneSpec(w, { url });
				const out = yield* plumbing.mount(spec);
				assert.strictEqual(out.action, "unavailable");
				assert.isAbove(detailOf(out).length, 0);
				assert.notInclude(detailOf(out), "\n");
				assert.strictEqual(out.state._tag, "Missing");
				assert.isFalse(yield* fs.exists(spec.path));
				assert.strictEqual(gitOut(w.superRoot, ["status", "--porcelain"]), "");
				assert.notInclude(
					yield* fs.readFileString(join(w.superRoot, ".git", "info", "exclude")).pipe(Effect.orElseSucceed(() => "")),
					"vendor",
				);
				// The submodule form refuses the same way and leaves the superproject as it was.
				const sub = submoduleSpec(w, { url });
				const subOut = yield* plumbing.mount(sub);
				assert.strictEqual(subOut.action, "unavailable");
				assert.isFalse(yield* fs.exists(sub.path), "the path git submodule add left");
				assert.strictEqual(gitOut(w.superRoot, ["status", "--porcelain"]), "");
				assert.isFalse(yield* fs.exists(join(w.superRoot, ".gitmodules")));
				assert.isFalse(
					yield* fs.exists(join(w.superRoot, ".git", "modules", "docs")),
					"no half-registered module directory",
				);
			}),
		);

	// A network-looking address the user-scope rewrite maps to a missing local path: git refuses it after the pre-check.
	assertRefused("no such repository (file://)", Effect.succeed(networkUrl("/nonexistent/okfit-none.git")));
	assertRefused(
		"unreachable https",
		Effect.map(closedPort, (port) => `https://127.0.0.1:${port}/x/y.git`),
	);
	assertRefused(
		"unreachable ssh",
		Effect.map(closedPort, (port) => `ssh://git@127.0.0.1:${port}/x/y.git`),
	);
	/** A loopback HTTP server that answers every request with `status`, for the life of the scope. */
	const httpAnswering = (status: number) =>
		Effect.map(
			Effect.acquireRelease(
				Effect.promise(
					() =>
						new Promise<{ readonly close: () => void; readonly port: number }>((resolve) => {
							const server = createServer((_request, response) => {
								response.writeHead(status, status === 401 ? { "WWW-Authenticate": 'Basic realm="x"' } : {});
								response.end();
							});
							server.listen(0, "127.0.0.1", () => {
								const address = server.address();
								resolve({
									close: () => server.close(),
									port: typeof address === "object" && address !== null ? address.port : 0,
								});
							});
						}),
				),
				(server) => Effect.sync(() => server.close()),
			),
			(server) => `http://127.0.0.1:${server.port}/x/y.git`,
		);

	assertRefused("credentials demanded (HTTP 401)", httpAnswering(401));
	// The kit reads a 403 as an authentication refusal too (`access: "authentication"`): unavailable, not a failure.
	assertRefused("access forbidden (HTTP 403)", httpAnswering(403));

	it.effect("a refused fetch on update is unavailable too, and the checkout is untouched", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			yield* fs.remove(w.remote.path, { recursive: true });
			const out = yield* unchanged(spec.path, plumbing.update(spec));
			assert.strictEqual(out.action, "unavailable");
			assert.isAbove(detailOf(out).length, 0);
			assert.strictEqual(repo(out.state).head, gitOut(spec.path, ["rev-parse", "HEAD"]));
		}),
	);
});

layer(PlumbingLive)("MountPlumbing: failures that are not refusals", (it) => {
	it.effect(
		"the target path exists as a file: a skip, the file untouched (fileInTheWay.int.test.ts covers the rest)",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				const spec = cloneSpec(w);
				yield* fs.makeDirectory(join(w.superRoot, "vendor"));
				yield* fs.writeFileString(spec.path, "in the way");
				const outcome = yield* plumbing.mount(spec);
				assert.strictEqual(outcome.action, "skipped");
				assert.deepStrictEqual(outcome.reason, Option.some("not-a-repository"));
				assert.strictEqual(yield* fs.readFileString(spec.path), "in the way");
			}),
	);

	it.effect("a file where the checkout's parent directory must go: MountGitError", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* fs.writeFileString(join(w.superRoot, "vendor"), "in the way");
			const error = yield* Effect.flip(plumbing.mount(spec));
			assert.instanceOf(error, MountGitError);
			assert.strictEqual(error.operation, "stat");
		}),
	);

	it.effect("a file at the path is a Directory state that says so; a directory of other things does not", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* fs.makeDirectory(join(w.superRoot, "vendor"));
			yield* fs.writeFileString(spec.path, "in the way");
			assert.deepStrictEqual(yield* plumbing.inspect(spec, { fetch: false }), { _tag: "Directory", file: true });
			const updated = yield* plumbing.update(spec);
			assert.strictEqual(reasonOf(updated), "not-a-repository");
			assert.deepStrictEqual(updated.state, { _tag: "Directory", file: true });
			assert.strictEqual(yield* fs.readFileString(spec.path), "in the way");
			yield* fs.remove(spec.path);
			yield* fs.makeDirectory(spec.path);
			yield* fs.writeFileString(join(spec.path, "mine.md"), "mine");
			assert.deepStrictEqual(yield* plumbing.inspect(spec, { fetch: false }), { _tag: "Directory" });
		}),
	);

	it.effect("a branch the remote lacks: MountGitError", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w, { branch: some("nope") });
			const error = yield* Effect.flip(plumbing.mount(spec));
			assert.strictEqual(error._tag, "MountGitError");
			assert.isFalse(yield* fs.exists(spec.path));
		}),
	);

	it.effect("a directory of other things at the path is skipped, not an error", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* fs.makeDirectory(spec.path, { recursive: true });
			yield* fs.writeFileString(join(spec.path, "mine.md"), "mine");
			const out = yield* plumbing.mount(spec);
			assert.strictEqual(reasonOf(out), "not-a-repository");
			assert.strictEqual(yield* fs.readFileString(join(spec.path, "mine.md")), "mine");
		}),
	);
});

layer(AnyProtocolPlumbingLive)("MountPlumbing: arguments are data", (it) => {
	const marker = (w: { readonly dir: string }) => join(w.dir, "marker");

	it.effect("a URL that reads as an option or a command is refused before git runs", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const urls = [
				`--upload-pack=touch ${marker(w)}`,
				`-oProxyCommand=touch ${marker(w)}`,
				`ext::sh -c "touch ${marker(w)}"`,
				`fd::3`,
				"",
				"file:///x\nsecond",
			];
			for (const url of urls) {
				for (const make of [cloneSpec, submoduleSpec]) {
					const error = yield* Effect.flip(plumbing.mount(make(w, { url })));
					assert.strictEqual(error._tag, "MountGitError");
					assert.strictEqual(error.operation, "validate");
					assert.strictEqual(
						(yield* Effect.flip(plumbing.inspect(make(w, { url }), { fetch: true })))._tag,
						"MountGitError",
					);
				}
			}
			assert.isFalse(yield* fs.exists(marker(w)));
			assert.isFalse(yield* fs.exists(join(w.superRoot, "vendor")));
		}),
	);

	it.effect("the kit's clone would run an ext:: URL; the plumbing closes the transport itself", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const git = yield* Git;
			const w = yield* makeWorld;
			const control = join(w.dir, "control");
			// Control: with nothing closing the transport the command runs (so the marker check below can fail).
			yield* Effect.ignore(
				git
					.clone(w.dir, { url: `ext::sh -c touch% ${control}`, directory: join(w.dir, "ctl") })
					.pipe(Git.withRunOptions({ config: { "protocol.ext.allow": "always" } })),
			);
			assert.isTrue(yield* fs.exists(control), "a user config enabling ext:: makes the kit's clone run the command");
			// The plumbing refuses the scheme, and its network calls also carry protocol.ext.allow=never.
			const plumbing = yield* MountPlumbing;
			const error = yield* Effect.flip(plumbing.mount(cloneSpec(w, { url: `ext::sh -c "touch ${marker(w)}"` })));
			assert.strictEqual(error._tag, "MountGitError");
			assert.isFalse(yield* fs.exists(marker(w)));
		}),
	);

	it.effect("a path or branch that reads as an option is refused or kept literal", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			// Not absolute.
			assert.strictEqual(
				(yield* Effect.flip(plumbing.mount(cloneSpec(w, { path: "-oProxyCommand=x" }))))._tag,
				"MountGitError",
			);
			assert.strictEqual((yield* Effect.flip(plumbing.mount(submoduleSpec(w, { path: "-x" }))))._tag, "MountGitError");
			// A submodule directory named with a leading dash.
			const dash = yield* Effect.flip(plumbing.mount(submoduleSpec(w, { path: join(w.superRoot, "-x") })));
			assert.strictEqual(dash.operation, "validate");
			assert.isFalse(yield* fs.exists(join(w.superRoot, ".gitmodules")));
			// A clone into an absolute directory named with a leading dash: the name is literal.
			const literal = cloneSpec(w, { path: join(w.dir, "-upload-pack=x") });
			assert.strictEqual((yield* plumbing.mount(literal)).action, "cloned");
			assert.isTrue(yield* fs.exists(join(literal.path, "root.md")));
			for (const branch of ["-x", "--upload-pack=touch x", "a..b", "a b", ""]) {
				const error = yield* Effect.flip(plumbing.mount(cloneSpec(w, { branch: some(branch) })));
				assert.strictEqual(error.operation, "validate", branch);
			}
			assert.isFalse(yield* fs.exists(join(w.superRoot, "vendor")));
		}),
	);

	it.effect("sparse entries that are not plain relative paths are refused before git runs", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			for (const entry of ["../x", "/abs", "-x", "!x", "*", "a/../b", "a*", "a?b", "a[b]", "a\\b", "", " ", "."]) {
				const error = yield* Effect.flip(plumbing.mount(cloneSpec(w, { sparse: some(["a", entry]) })));
				assert.strictEqual(error.operation, "validate", JSON.stringify(entry));
			}
			assert.isFalse(yield* fs.exists(join(w.superRoot, "vendor")));
		}),
	);
});

layer(PlumbingLive)("MountPlumbing: a checkout's own config is not trusted", (it) => {
	const withHook = (w: { readonly dir: string }, spec: MountSpec, name: string) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const mark = join(w.dir, `${name}.marker`);
			const hook = join(w.dir, `${name}.sh`);
			yield* fs.writeFileString(hook, `#!/bin/sh\nprintf ran >> '${mark}'\n`);
			yield* fs.chmod(hook, 0o755);
			gitOut(spec.path, ["config", "core.fsmonitor", hook]);
			return mark;
		});

	it.effect("inspect never runs core.fsmonitor (with a control that does)", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const git = yield* Git;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			const mark = yield* withHook(w, spec, "fsmonitor");
			yield* git.workTreeState(spec.path);
			assert.isTrue(yield* fs.exists(mark), "the control: without the mode git runs the program");
			yield* fs.remove(mark);
			const state = yield* plumbing.inspect(spec, { fetch: false });
			assert.strictEqual(state._tag, "Repository");
			assert.isFalse(yield* fs.exists(mark), "inspect without a fetch runs no program");
			yield* plumbing.inspect(spec, { fetch: true });
			assert.isFalse(yield* fs.exists(mark), "fetch: true reads the same way, and its fetch closes the vector");
			// The control: the kit's own fetch inside the checkout runs the program.
			yield* git.fetch(spec.path, { ref: "+refs/heads/main:refs/remotes/origin/main" });
			assert.isTrue(yield* fs.exists(mark), "an unguarded fetch runs core.fsmonitor");
			yield* fs.remove(mark);
			yield* w.remote.push({ "a/new.md": "n\n" }, "more");
			// Behaviour change: core.fsmonitor is not a key git writes for a checkout, so update is skipped before any write.
			const updated = yield* plumbing.update(spec);
			assert.strictEqual(updated.action, "skipped");
			assert.strictEqual(reasonOf(updated), "local-config");
			assert.isFalse(yield* fs.exists(mark), "update (fetch, merge) never runs it");
		}),
	);

	it.effect(
		"a config key holding `=` is refused by the kit before any read: named, skipped, and the filter never runs",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				const spec = cloneSpec(w);
				yield* plumbing.mount(spec);
				yield* w.remote.push({ "a/new.md": "n\n" }, "more");
				const mark = join(w.dir, "equals.marker");
				const script = join(w.dir, "equals.sh");
				yield* fs.writeFileString(script, `#!/bin/sh\nprintf ran >> '${mark}'\ncat\n`);
				yield* fs.chmod(script, 0o755);
				// A filter driver whose name holds `=` cannot be written as a `-c` override; the kit now routes it by environment.
				gitOut(spec.path, ["config", "filter.a=b.clean", script]);
				writeFileSync(join(spec.path, ".gitattributes"), "root.md filter=a=b\n");
				// Same size, so git must hash the file (and so run a clean filter) to know it changed.
				writeFileSync(join(spec.path, "root.md"), "ROOT\n");
				rmSync(mark, { force: true });
				const inspected = repo(yield* plumbing.inspect(spec, { fetch: false }));
				assert.deepStrictEqual(inspected.localConfig, ["filter.a=b.clean"]);
				// The kit's allow-list refuses the repository before any spawn, so nothing about the work tree is read.
				assert.isFalse(inspected.dirty);
				const updated = yield* plumbing.update(spec);
				assert.strictEqual(reasonOf(updated), "local-config");
				assert.isFalse(existsSync(mark), "the filter program never ran");
				assert.strictEqual(gitOut(spec.path, ["rev-list", "--count", "origin/main"]), "1", "nothing was fetched");
				gitRun(spec.path, ["status", "--porcelain"]);
				assert.isTrue(existsSync(mark), "control: raw git runs the clean filter");
			}),
	);
});
