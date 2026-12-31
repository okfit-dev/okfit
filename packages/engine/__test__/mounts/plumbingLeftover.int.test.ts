/**
 * @module-tag int
 */

// Three things the plumbing must not get wrong about repositories it did not create: a module directory left behind by
// `git submodule deinit` (never initialised over), a checkout that uses submodules itself (their gitlinks are not local
// changes, and nothing is ever run inside them), and a followed branch that is gone. Every closed vector has a raw-git
// control proving the marker appears without the protection.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, layer } from "@effect/vitest";
import { Git } from "@effected/git";
import type { MountOutcome, MountState } from "@okfit/engine";
import { MountGitError, MountPlumbing } from "@okfit/engine";
import { Effect, FileSystem, Option } from "effect";
import type { World } from "../utils/mounts.js";
import { PlumbingLive, cloneSpec, makeWorld, submoduleSpec, treeBytes, writeMarkerScript } from "../utils/mounts.js";
import { withNested } from "../utils/nested.js";
import { REWRITE_CONFIG } from "../utils/network.js";
import { gitOut, gitRun } from "../utils/remotes.js";

type RepoState = Extract<MountState, { _tag: "Repository" }>;
const repo = (state: MountState): RepoState => {
	if (state._tag !== "Repository") throw new Error(`expected a Repository, got ${state._tag}`);
	return state;
};
const reasonOf = (outcome: MountOutcome): string | undefined => Option.getOrUndefined(outcome.reason);
const detailOf = (outcome: MountOutcome): string => Option.getOrElse(outcome.detail, () => "");
const some = <A>(a: A) => Option.some(a);
const ran = (marker: string) => existsSync(marker);

/**
 * The reviewer's setup. A submodule is mounted, committed in the superproject, `deinit -f`ed (git keeps
 * `.git/modules/<name>`), and the kept git directory is armed: `core.fsmonitor`, `remote.origin.uploadpack`, a smudge
 * filter and `post-checkout` / `reference-transaction` hooks. The recorded pin is then moved to a commit the old module
 * lacks, so a raw `submodule update --init` has to fetch and check out.
 */
const leftoverWorld = (name: string, options: { readonly worktree?: boolean } = {}) =>
	Effect.gen(function* () {
		const plumbing = yield* MountPlumbing;
		const w = yield* makeWorld;
		// A linked worktree keeps its modules under its OWN git directory (`<common>/worktrees/<wt>/modules`).
		const sup = options.worktree === true ? join(w.dir, "wt") : w.superRoot;
		if (options.worktree === true) gitOut(w.superRoot, ["worktree", "add", "-q", "-b", "wt", sup]);
		const spec = submoduleSpec(w, { name, superproject: sup, path: join(sup, "vendor", "docs") });
		yield* plumbing.mount(spec);
		gitOut(sup, ["commit", "-q", "-m", "add docs"]);
		gitOut(sup, ["submodule", "deinit", "-q", "-f", "--", "vendor/docs"]);
		const module = join(gitOut(sup, ["rev-parse", "--absolute-git-dir"]), "modules", ...name.split("/"));
		const marks = {
			fsmonitor: join(w.dir, "left-fsmonitor.marker"),
			uploadpack: join(w.dir, "left-uploadpack.marker"),
			smudge: join(w.dir, "left-smudge.marker"),
			postCheckout: join(w.dir, "left-post-checkout.marker"),
			transaction: join(w.dir, "left-reference-transaction.marker"),
		};
		const config = (key: string, value: string) => gitOut(sup, ["config", "-f", join(module, "config"), key, value]);
		config("core.fsmonitor", writeMarkerScript(join(w.dir, "left-fsmonitor.sh"), marks.fsmonitor));
		config(
			"remote.origin.uploadpack",
			writeMarkerScript(join(w.dir, "left-uploadpack.sh"), marks.uploadpack, 'exec git upload-pack "$@"'),
		);
		config("filter.x.smudge", writeMarkerScript(join(w.dir, "left-smudge.sh"), marks.smudge, "cat"));
		mkdirSync(join(module, "hooks"), { recursive: true });
		writeMarkerScript(join(module, "hooks", "post-checkout"), marks.postCheckout);
		writeMarkerScript(join(module, "hooks", "reference-transaction"), marks.transaction);
		const sha = yield* w.remote.push({ ".gitattributes": "*.md filter=x\n", "a/more.md": "more\n" }, "more");
		gitOut(sup, ["update-index", "--add", "--cacheinfo", `160000,${sha},vendor/docs`]);
		gitOut(sup, ["commit", "-q", "-m", "move the pin"]);
		return { plumbing, w, sup, spec, module, marks, anyRan: () => Object.values(marks).some(ran) };
	});

layer(PlumbingLive)("MountPlumbing: a leftover submodule directory is never initialised over", (it) => {
	for (const name of ["docs", "group/docs"]) {
		it.effect(
			`${name}: mount and update skip as leftover-module, run nothing, and leave the directory byte-identical`,
			() =>
				Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					const { plumbing, spec, module, marks, anyRan } = yield* leftoverWorld(name);
					const before = treeBytes(module);
					const inspected = yield* plumbing.inspect(spec, { fetch: false });
					assert.strictEqual(inspected._tag, "Missing");
					assert.deepStrictEqual(
						inspected._tag === "Missing" ? inspected.leftoverModule : undefined,
						`.git/modules/${name}`,
					);
					for (const run of [plumbing.mount(spec), plumbing.update(spec)]) {
						const out = yield* run;
						assert.strictEqual(out.action, "skipped");
						assert.strictEqual(reasonOf(out), "leftover-module");
						assert.include(detailOf(out), `.git/modules/${name}`);
						assert.include(detailOf(out), "git submodule update --init -- vendor/docs");
						assert.strictEqual(out.state._tag, "Missing");
					}
					assert.isFalse(anyRan(), "no program ran");
					assert.deepStrictEqual(treeBytes(module), before, "the module directory was not touched");
					assert.deepStrictEqual(yield* fs.readDirectory(spec.path), [], "no working tree was created");
					// The control: raw git reuses the directory and runs what it holds.
					gitRun(spec.superproject, ["submodule", "update", "--init", "--", "vendor/docs"]);
					assert.isTrue(ran(marks.uploadpack), "control: the fetch runs the upload-pack");
					assert.isTrue(ran(marks.transaction), "control: the fetch runs the reference-transaction hook");
					assert.isTrue(ran(marks.postCheckout), "control: the checkout runs post-checkout");
				}),
		);
	}

	it.effect("a second worktree mounts what the main work tree has mounted, and never touches its module", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const main = submoduleSpec(w);
			yield* plumbing.mount(main);
			gitOut(w.superRoot, ["commit", "-q", "-m", "add docs"]);
			const module = join(w.superRoot, ".git", "modules", "docs");
			const marker = join(w.dir, "main-post-checkout.marker");
			mkdirSync(join(module, "hooks"), { recursive: true });
			writeMarkerScript(join(module, "hooks", "post-checkout"), marker);
			const before = treeBytes(module);
			const sup = join(w.dir, "wt");
			gitOut(w.superRoot, ["worktree", "add", "-q", "-b", "wt", sup]);
			const spec = submoduleSpec(w, { superproject: sup, path: join(sup, "vendor", "docs") });
			const out = yield* plumbing.mount(spec);
			assert.strictEqual(out.action, "initialized");
			assert.isTrue(existsSync(join(spec.path, "a", "f.md")));
			assert.isTrue(existsSync(join(w.superRoot, ".git", "worktrees", "wt", "modules", "docs")));
			assert.isFalse(ran(marker), "the main work tree's hook did not run");
			assert.deepStrictEqual(treeBytes(module), before);
		}),
	);

	it.effect("a LINKED WORKTREE superproject: the module under its own git directory is found, nothing runs", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const { plumbing, w, sup, spec, module, marks, anyRan } = yield* leftoverWorld("docs", { worktree: true });
			assert.include(module, "/worktrees/wt/modules/docs", "the module really is under the worktree's git directory");
			assert.isFalse(existsSync(join(w.superRoot, ".git", "modules", "docs")), "and not under the common one");
			const before = treeBytes(module);
			const inspected = yield* plumbing.inspect(spec, { fetch: false });
			assert.strictEqual(inspected._tag, "Missing");
			const reported = inspected._tag === "Missing" ? inspected.leftoverModule : undefined;
			assert.strictEqual(reported, "<common git dir>/worktrees/wt/modules/docs");
			for (const run of [plumbing.mount(spec), plumbing.update(spec)]) {
				const out = yield* run;
				assert.strictEqual(out.action, "skipped");
				assert.strictEqual(reasonOf(out), "leftover-module");
				assert.include(detailOf(out), "<common git dir>/worktrees/wt/modules/docs");
				assert.notInclude(detailOf(out), w.dir, "no absolute local path");
			}
			assert.isFalse(anyRan(), "no program ran");
			assert.deepStrictEqual(treeBytes(module), before, "the module directory was not touched");
			assert.deepStrictEqual(yield* fs.readDirectory(spec.path), [], "no working tree was created");
			gitRun(sup, ["submodule", "update", "--init", "--", "vendor/docs"]);
			assert.isTrue(ran(marks.uploadpack), "control: the fetch runs the upload-pack");
			assert.isTrue(ran(marks.transaction), "control: the fetch runs the reference-transaction hook");
			assert.isTrue(ran(marks.postCheckout), "control: the checkout runs post-checkout");
		}),
	);

	it.effect("a failed submodule add in a linked worktree names what it left behind without an absolute path", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const sup = join(w.dir, "wt");
			gitOut(w.superRoot, ["worktree", "add", "-q", "-b", "wt", sup]);
			const spec = submoduleSpec(w, { branch: some("nope"), superproject: sup, path: join(sup, "vendor", "docs") });
			const error = yield* Effect.flip(plumbing.mount(spec));
			assert.strictEqual(error._tag, "MountGitError");
			assert.strictEqual(error.operation, "submodule-add");
			assert.include(error.message, "nothing was removed");
			assert.include(
				error.message,
				"<common git dir>/worktrees/wt/modules/docs",
				"the module git left, named without its path",
			);
			// The remote's own file:// URL is the spec's, not a checkout path; the superproject and its git directory are.
			assert.notInclude(error.message, sup, "no absolute local path");
			assert.notInclude(error.message, w.superRoot, "no absolute local path");
		}),
	);

	it.effect(
		"a submodule that is not registered any more: git refuses over the directory, nothing runs, the message is scrubbed",
		() =>
			Effect.gen(function* () {
				const { plumbing, w, spec, anyRan } = yield* leftoverWorld("docs");
				// Unregister it: remove the gitlink and the .gitmodules entry; the module directory stays.
				gitOut(w.superRoot, ["rm", "-q", "-f", "--", "vendor/docs"]);
				gitOut(w.superRoot, ["commit", "-q", "-m", "drop docs"]);
				assert.isTrue(existsSync(join(w.superRoot, ".git", "modules", "docs")));
				const error = yield* Effect.flip(plumbing.mount(spec));
				assert.instanceOf(error, MountGitError);
				assert.strictEqual(error.operation, "submodule-add");
				assert.include(error.message, "git directory");
				assert.notInclude(error.message, w.superRoot, "the superproject's path is scrubbed");
				assert.isFalse(anyRan(), "no program ran");
			}),
	);
});

layer(PlumbingLive)("MountPlumbing: a checkout that uses submodules itself is not dirty for them", (it) => {
	for (const kind of ["clone", "submodule"] as const) {
		it.effect(
			`${kind}: three updates in a row fast-forward, the nested checkout never moves and nothing in it runs`,
			() =>
				Effect.gen(function* () {
					const { plumbing, spec, markers, advance, nestedHead } = yield* withNested(kind);
					const nestedAtStart = nestedHead();
					const wanted = kind === "clone" ? "fast-forwarded" : "pinned";
					for (const round of [1, 2, 3]) {
						yield* advance;
						const out = yield* plumbing.update(spec);
						assert.strictEqual(out.action, wanted, `update ${String(round)}: ${reasonOf(out) ?? ""} ${detailOf(out)}`);
						assert.include(detailOf(out), "1 nested submodule(s) not updated: sub");
						assert.deepStrictEqual(repo(out.state).nestedSubmodules, ["sub"]);
						assert.isFalse(repo(out.state).dirty, "the moved gitlink is not a local change");
						assert.strictEqual(nestedHead(), nestedAtStart, "okfit never runs git inside the nested repository");
						assert.isFalse(markers.some(ran), "nothing in the nested repository ran");
					}
					// inspect and mount agree.
					const inspected = repo(yield* plumbing.inspect(spec, { fetch: false }));
					assert.isFalse(inspected.dirty);
					assert.deepStrictEqual(inspected.nestedSubmodules, ["sub"]);
					const mounted = yield* plumbing.mount(spec);
					assert.notStrictEqual(reasonOf(mounted), "dirty");
				}),
		);
	}

	it.effect("a real edit to a tracked file alongside the nested change is still dirty", () =>
		Effect.gen(function* () {
			const { plumbing, spec, advance } = yield* withNested("clone");
			yield* advance;
			const first = yield* plumbing.update(spec);
			assert.strictEqual(first.action, "fast-forwarded");
			yield* advance;
			writeFileSync(join(spec.path, "root.md"), "edited by hand\n");
			const head = gitOut(spec.path, ["rev-parse", "HEAD"]);
			const out = yield* plumbing.update(spec);
			assert.strictEqual(out.action, "skipped");
			assert.strictEqual(reasonOf(out), "dirty");
			assert.strictEqual(gitOut(spec.path, ["rev-parse", "HEAD"]), head, "nothing moved");
		}),
	);

	it.effect("a nested submodule path replaced by a plain file is dirty, and so is a staged gitlink change", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const { plumbing, spec, advance } = yield* withNested("clone");
			yield* advance;
			yield* plumbing.update(spec);
			assert.isFalse(repo(yield* plumbing.inspect(spec, { fetch: false })).dirty);
			// Staging the moved gitlink is a change the user made.
			gitOut(spec.path, ["add", "sub"]);
			assert.isTrue(repo(yield* plumbing.inspect(spec, { fetch: false })).dirty, "a staged gitlink change");
			gitOut(spec.path, ["reset", "-q", "--", "sub"]);
			assert.isFalse(repo(yield* plumbing.inspect(spec, { fetch: false })).dirty);
			// Replacing the nested directory with a file is not a nested submodule any more.
			yield* fs.remove(join(spec.path, "sub"), { recursive: true });
			writeFileSync(join(spec.path, "sub"), "now a file\n");
			assert.isTrue(repo(yield* plumbing.inspect(spec, { fetch: false })).dirty);
		}),
	);
});

layer(PlumbingLive)("MountPlumbing: a dirty skip says which paths make it dirty", (it) => {
	it.effect("an edited file is named relative to the checkout, three at a time with a count of the rest", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			writeFileSync(join(spec.path, "root.md"), "edited\n");
			const one = yield* plumbing.update(spec);
			assert.strictEqual(reasonOf(one), "dirty");
			assert.include(detailOf(one), "root.md");
			assert.notInclude(detailOf(one), spec.path, "no absolute path");
			assert.deepStrictEqual(repo(one.state).dirtyPaths, ["root.md"]);
			for (const name of ["a/f.md", "b/f.md", "c/f.md", "one.txt"]) writeFileSync(join(spec.path, name), "x\n");
			const many = yield* plumbing.update(spec);
			assert.strictEqual(reasonOf(many), "dirty");
			assert.include(detailOf(many), "and 2 more");
			assert.strictEqual(detailOf(many).split(",").length, 4, "three paths and the count");
			assert.isAbove(repo(many.state).dirtyPaths?.length ?? 0, 4);
			// mount agrees, and so does a sparse change on a dirty checkout.
			assert.include(detailOf(yield* plumbing.mount(spec)), "and 2 more");
			const sparse = yield* plumbing.mount({ ...spec, sparse: some(["a"]) });
			assert.strictEqual(reasonOf(sparse), "dirty");
			assert.include(detailOf(sparse), "and 2 more");
		}),
	);

	it.effect(
		"upstream removes a nested submodule: the leftover directory is named as an untracked nested repository",
		() =>
			Effect.gen(function* () {
				const { plumbing, spec, advance, removeNested, nestedHead } = yield* withNested("clone");
				yield* advance;
				assert.strictEqual((yield* plumbing.update(spec)).action, "fast-forwarded");
				const nestedAtEnd = nestedHead();
				yield* removeNested;
				const removed = yield* plumbing.update(spec);
				assert.strictEqual(removed.action, "fast-forwarded", detailOf(removed));
				assert.isTrue(repo(removed.state).dirty, "git leaves `?? sub/`");
				const out = yield* plumbing.update(spec);
				assert.strictEqual(out.action, "skipped");
				assert.strictEqual(reasonOf(out), "dirty");
				assert.include(detailOf(out), "sub/ (untracked nested repository)");
				assert.notInclude(detailOf(out), spec.path, "no absolute path");
				assert.strictEqual(nestedHead(), nestedAtEnd, "nothing ran inside it");
			}),
	);
});

/** A clone on its own branch `dev` (the remote's default stays `main`). */
const onDev = (w: World) =>
	Effect.gen(function* () {
		const plumbing = yield* MountPlumbing;
		const spec = cloneSpec(w);
		yield* plumbing.mount(spec);
		yield* w.remote.push({ "dev.md": "d\n" }, "on dev", { branch: "dev" });
		gitOut(spec.path, ["fetch", "-q", "origin"]);
		gitOut(spec.path, ["checkout", "-q", "-b", "dev", "origin/dev"]);
		return { plumbing, spec };
	});

layer(PlumbingLive)("MountPlumbing: a followed branch that is gone, and a clone with no recorded default", (it) => {
	it.effect("origin/HEAD naming a deleted branch: update and mount skip as no-followed-branch, inspect says why", () =>
		Effect.gen(function* () {
			const w = yield* makeWorld;
			const { plumbing, spec } = yield* onDev(w);
			gitOut(spec.path, ["remote", "set-head", "origin", "dev"]);
			gitOut(w.remote.path, ["update-ref", "-d", "refs/heads/dev"]);
			for (const run of [plumbing.update(spec), plumbing.mount(spec)]) {
				const out = yield* run;
				assert.strictEqual(out.action, "skipped");
				assert.strictEqual(reasonOf(out), "no-followed-branch");
				assert.include(detailOf(out), '"dev"');
			}
			const inspected = repo(yield* plumbing.inspect(spec, { fetch: true }));
			assert.isFalse(inspected.fetched);
			assert.include(inspected.followProblem ?? "", '"dev"');
			assert.strictEqual(inspected.following, "dev");
		}),
	);

	it.effect("a spec branch the remote lacks, on a detached submodule: skipped as no-followed-branch", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w);
			yield* plumbing.mount(spec);
			// A submodule sits detached at its pin once it has been updated; `submodule add` leaves it on a branch.
			gitOut(spec.path, ["checkout", "-q", "--detach"]);
			const gone = { ...spec, branch: some("gone") };
			const out = yield* plumbing.update(gone);
			assert.strictEqual(out.action, "skipped");
			assert.strictEqual(reasonOf(out), "no-followed-branch");
			assert.include(detailOf(out), '"gone"');
		}),
	);

	it.effect(
		"a clone on its own branch with origin/HEAD unset follows that branch; with origin/HEAD at main it is other-branch",
		() =>
			Effect.gen(function* () {
				const w = yield* makeWorld;
				const { plumbing, spec } = yield* onDev(w);
				gitOut(spec.path, ["remote", "set-head", "origin", "-d"]);
				const unset = yield* plumbing.update(spec);
				assert.strictEqual(unset.action, "unchanged");
				assert.strictEqual(repo(unset.state).following, "dev");
				yield* w.remote.push({ "dev2.md": "d\n" }, "more dev", { branch: "dev" });
				assert.strictEqual((yield* plumbing.update(spec)).action, "fast-forwarded");
				gitOut(spec.path, ["remote", "set-head", "origin", "main"]);
				const set = yield* plumbing.update(spec);
				assert.strictEqual(set.action, "skipped");
				assert.strictEqual(reasonOf(set), "other-branch");
			}),
	);
});

layer(PlumbingLive)("MountPlumbing: hook files alone, with no config key, never run", (it) => {
	it.effect("reference-transaction, post-merge and post-checkout stay asleep through inspect, update and mount", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			const marks = ["reference-transaction", "post-merge", "post-checkout"].map((hook) => {
				const marker = join(w.dir, `hook-${hook}.marker`);
				writeMarkerScript(join(spec.path, ".git", "hooks", hook), marker);
				return [hook, marker] as const;
			});
			assert.deepStrictEqual(repo(yield* plumbing.inspect(spec, { fetch: false })).localConfig, [], "no config key");
			yield* w.remote.push({ "a/one.md": "1\n" }, "one");
			yield* plumbing.inspect(spec, { fetch: true });
			yield* w.remote.push({ "a/two.md": "2\n" }, "two");
			assert.strictEqual((yield* plumbing.update(spec)).action, "fast-forwarded");
			yield* plumbing.mount({ ...spec, sparse: some(["a"]) });
			yield* plumbing.mount({ ...spec, sparse: some(["b"]) });
			for (const [hook, marker] of marks) assert.isFalse(ran(marker), `${hook} ran`);
			// The controls: raw git runs each of them.
			yield* w.remote.push({ "a/three.md": "3\n" }, "three");
			gitOut(spec.path, ["fetch", "-q", "origin"]);
			gitOut(spec.path, ["merge", "-q", "--ff-only", "origin/main"]);
			gitOut(spec.path, ["checkout", "-q", "--detach"]);
			for (const [hook, marker] of marks) assert.isTrue(ran(marker), `control: raw git runs ${hook}`);
		}),
	);

	it.effect(
		"a filter driver in the user's own global config still runs on a fast-forward (their program, as expected)",
		() =>
			Effect.gen(function* () {
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				const spec = cloneSpec(w);
				yield* plumbing.mount(spec);
				const marker = join(w.dir, "global-smudge.marker");
				const script = writeMarkerScript(join(w.dir, "global-smudge.sh"), marker, "cat");
				const globalConfig = join(w.dir, "user.gitconfig");
				writeFileSync(globalConfig, `[include]\n\tpath = ${REWRITE_CONFIG}\n[filter "x"]\n\tsmudge = ${script}\n`);
				yield* w.remote.push({ ".gitattributes": "new.txt filter=x\n", "new.txt": "n\n" }, "attributes");
				const out = yield* plumbing.update(spec).pipe(Git.withRunOptions({ env: { GIT_CONFIG_GLOBAL: globalConfig } }));
				assert.strictEqual(out.action, "fast-forwarded");
				assert.isTrue(ran(marker), "the user's own smudge filter ran");
			}),
	);
});
