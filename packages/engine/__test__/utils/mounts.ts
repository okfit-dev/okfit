import { chmodSync, existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Git } from "@effected/git";
import type { GitFixture } from "@effected/git/testing";
import type { MountSpec } from "@okfit/engine";
import { MountPlumbing } from "@okfit/engine";
import { Effect, FileSystem, Layer, Option, Path } from "effect";
import { GitFixtureRewrite, networkUrl, rewriteRunOptions } from "./network.js";
import { gitOut, makeRemote } from "./remotes.js";

/** The plumbing over the real `Git` under the kit fixture's environment, with the platform beside it. */
export const GitLive = Layer.mergeAll(Git.layer, GitFixtureRewrite).pipe(Layer.provideMerge(NodeServices.layer));
export const PlumbingLive = MountPlumbing.layer.pipe(Layer.provideMerge(GitLive));

/** The transports a loopback http or ssh server needs (the fixture allows `file` alone by default). */
export const NETWORK_PROTOCOLS = ["file", "http", "https", "ssh"] as const;

/** The plumbing under the fixture environment with `allowProtocol` widened: the narrowest opt-in for one suite. */
const plumbingAllowing = (allowProtocol: ReadonlyArray<string> | "any") =>
	MountPlumbing.layer.pipe(
		Layer.provideMerge(
			Layer.mergeAll(Git.layer, Git.layerRunOptions(rewriteRunOptions(allowProtocol))).pipe(
				Layer.provideMerge(NodeServices.layer),
			),
		),
	);

/** The plumbing for a suite that speaks http, https or ssh to a loopback or closed port. */
export const NetworkPlumbingLive = plumbingAllowing(NETWORK_PROTOCOLS);

/** The plumbing for a suite whose control must run an `ext::` URL: the variable is dropped, config decides. */
export const AnyProtocolPlumbingLive = plumbingAllowing("any");

/**
 * The same plumbing over the kit's `GitFixture.recorder`: every `Git` member call lands in `recorder`. The recorder's
 * layer sits at the outermost composition, beside the live `Git` it wraps; a nested provide would reuse the
 * already-built unwrapped `Git` and record nothing.
 */
export const recordedPlumbing = (recorder: ReturnType<typeof GitFixture.recorder>) =>
	MountPlumbing.layer.pipe(
		Layer.provideMerge(
			Layer.mergeAll(recorder.layer.pipe(Layer.provide(Git.layer)), GitFixtureRewrite).pipe(
				Layer.provideMerge(NodeServices.layer),
			),
		),
	);

export const REMOTE_FILES = {
	"a/f.md": "a\n",
	"b/f.md": "b\n",
	"c/f.md": "c\n",
	"root.md": "root\n",
};

/** A temp directory (real path), a seeded remote, and a superproject repository with one empty commit. */
export const makeWorld = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const dir = yield* fs
		.makeTempDirectoryScoped({ prefix: "okfit-mounts-" })
		.pipe(Effect.flatMap((made) => fs.realPath(made)));
	const remote = yield* makeRemote(dir, REMOTE_FILES);
	const superRoot = path.join(dir, "super");
	yield* fs.makeDirectory(superRoot);
	gitOut(superRoot, ["init", "-q", "-b", "main"]);
	gitOut(superRoot, ["commit", "-q", "--allow-empty", "-m", "init"]);
	return { dir, remote, superRoot };
});

export type World = Effect.Success<typeof makeWorld>;

export const submoduleSpec = (w: World, over: Partial<MountSpec> = {}): MountSpec => ({
	name: "docs",
	url: networkUrl(w.remote.url),
	path: join(w.superRoot, "vendor", "docs"),
	kind: "submodule",
	superproject: w.superRoot,
	sparse: Option.none(),
	branch: Option.none(),
	...over,
});

export const cloneSpec = (w: World, over: Partial<MountSpec> = {}): MountSpec => ({
	name: "docs",
	url: networkUrl(w.remote.url),
	path: join(w.superRoot, "vendor", "docs"),
	kind: "clone",
	superproject: w.superRoot,
	sparse: Option.none(),
	branch: Option.none(),
	...over,
});

/** Every file under `dir` (but `.git`) with its bytes, as base64. */
export const treeBytes = (dir: string, base = dir): Record<string, string> => {
	const out: Record<string, string> = {};
	for (const name of readdirSync(dir).sort()) {
		if (name === ".git") continue;
		const full = join(dir, name);
		const stat = lstatSync(full);
		const key = full.slice(base.length + 1);
		if (stat.isDirectory()) Object.assign(out, treeBytes(full, base));
		else out[key] = readFileSync(full).toString("base64");
	}
	return out;
};

const IN_PROGRESS = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG"];

/**
 * Everything a skip must leave exactly as it was: the working tree bytes, HEAD, status, the index, local branches and
 * tags and stashes, and which in-progress state files exist. Remote-tracking refs are deliberately NOT in it: a fetch
 * (which a skip after the cheap checks may have run) refreshes them, and they hold no local work.
 */
export const fingerprint = (dir: string) => {
	const gitDir = gitOut(dir, ["rev-parse", "--absolute-git-dir"]);
	return {
		tree: treeBytes(dir),
		head: gitOut(dir, ["rev-parse", "HEAD"]),
		status: gitOut(dir, ["status", "--porcelain"]),
		index: gitOut(dir, ["ls-files", "-s"]),
		refs: gitOut(dir, ["for-each-ref", "refs/heads", "refs/tags", "refs/stash"]),
		stash: gitOut(dir, ["stash", "list"]),
		operations: IN_PROGRESS.filter((name) => existsSync(join(gitDir, name))),
	};
};

/** An executable shell script that appends `ran` to `marker`, then runs `after` (default nothing). */
export const writeMarkerScript = (script: string, marker: string, after = ""): string => {
	writeFileSync(script, `#!/bin/sh\nprintf ran >> '${marker}'\n${after}\n`);
	chmodSync(script, 0o755);
	return script;
};
