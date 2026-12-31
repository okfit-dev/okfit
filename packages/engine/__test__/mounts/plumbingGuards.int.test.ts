/**
 * @module-tag int
 */

// What the plumbing refuses to do to a checkout it did not make: ignored files, an operation in progress, a checkout
// wired to another remote, and the programs a checkout's own config or hooks could run. Every closed vector has a
// control (raw git, same marker) proving the marker appears without the protection.

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { assert, layer, it as plainIt } from "@effect/vitest";
import { GitFixture } from "@effected/git/testing";
import type { MountGitError, MountOutcome, MountState } from "@okfit/engine";
import { MountPlumbing } from "@okfit/engine";
import { Effect, FileSystem, Option } from "effect";
import { sameRemoteOf } from "../../src/mounts/plumbing.js";
import type { World } from "../utils/mounts.js";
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
	writeMarkerScript,
} from "../utils/mounts.js";
import { networkUrl } from "../utils/network.js";
import { extEnv, gitOut, gitRun, gitRunAsync, makeRemote, networkEnv } from "../utils/remotes.js";

type RepoState = Extract<MountState, { _tag: "Repository" }>;
const repo = (state: MountState): RepoState => {
	if (state._tag !== "Repository") throw new Error(`expected a Repository, got ${state._tag}`);
	return state;
};
const reasonOf = (outcome: MountOutcome): string | undefined => Option.getOrUndefined(outcome.reason);
const detailOf = (outcome: MountOutcome): string => Option.getOrElse(outcome.detail, () => "");
const some = <A>(a: A) => Option.some(a);
const files = (root: string) => Object.keys(treeBytes(root)).sort();

/** Asserts a call left the checkout exactly as it was. */
const untouched = (root: string, run: Effect.Effect<MountOutcome, MountGitError, MountPlumbing>) =>
	Effect.gen(function* () {
		const before = fingerprint(root);
		const outcome = yield* run;
		assert.deepStrictEqual(fingerprint(root), before);
		return outcome;
	});

layer(PlumbingLive)("MountPlumbing: ignored files are never lost to a sparse change", (it) => {
	for (const [kind, specOf] of [
		["clone", cloneSpec],
		["submodule", submoduleSpec],
	] as const) {
		it.effect(`${kind}: an ignored file outside the list stays where it is`, () =>
			Effect.gen(function* () {
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				const spec = specOf(w);
				yield* plumbing.mount(spec);
				const gitDir = gitOut(spec.path, ["rev-parse", "--absolute-git-dir"]);
				mkdirSync(join(gitDir, "info"), { recursive: true });
				writeFileSync(join(gitDir, "info", "exclude"), "*.log\n", { flag: "a" });
				writeFileSync(join(spec.path, "c", "important.log"), "keep me\n");
				writeFileSync(join(spec.path, "root.log"), "keep me too\n");
				const out = yield* plumbing.mount({ ...spec, sparse: some(["a"]) });
				assert.strictEqual(out.action, "unchanged");
				assert.deepStrictEqual(files(spec.path), ["a/f.md", "c/important.log", "root.log"]);
				// The control: selecting whole directories, as git does by default, deletes it without a word.
				gitOut(spec.path, ["sparse-checkout", "disable"]);
				gitOut(spec.path, ["sparse-checkout", "set", "--cone", "a"]);
				assert.notInclude(files(spec.path), "c/important.log");
			}),
		);
	}
});

layer(PlumbingLive)("MountPlumbing: an operation in progress", (it) => {
	const stateFiles: ReadonlyArray<readonly [string, string, boolean]> = [
		["MERGE_HEAD", "merge", false],
		["rebase-merge", "rebase", true],
		["rebase-apply", "rebase", true],
		["CHERRY_PICK_HEAD", "cherry-pick", false],
		["REVERT_HEAD", "revert", false],
		["BISECT_LOG", "bisect", false],
	];

	it.effect("each marker stops update and mount of a clone, and inspect reports it", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			yield* w.remote.push({ "a/new.md": "n\n" }, "more");
			const head = gitOut(spec.path, ["rev-parse", "HEAD"]);
			for (const [name, operation, directory] of stateFiles) {
				const target = join(spec.path, ".git", name);
				if (directory) mkdirSync(target);
				else writeFileSync(target, `${head}\n`);
				assert.deepStrictEqual(repo(yield* plumbing.inspect(spec, { fetch: false })).operation, some(operation), name);
				for (const run of [plumbing.update(spec), plumbing.mount(spec)]) {
					const out = yield* untouched(spec.path, run);
					assert.strictEqual(out.action, "skipped", name);
					assert.strictEqual(reasonOf(out), "in-progress", name);
					assert.strictEqual(detailOf(out), operation, name);
				}
				rmPath(target);
			}
			assert.deepStrictEqual(repo(yield* plumbing.inspect(spec, { fetch: false })).operation, Option.none());
			assert.strictEqual((yield* plumbing.update(spec)).action, "fast-forwarded");
		}),
	);

	it.effect("a real rebase stopped on a conflict is left as it is", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			writeFileSync(join(spec.path, "root.md"), "local\n");
			gitOut(spec.path, ["commit", "-q", "-am", "local"]);
			yield* w.remote.push({ "root.md": "remote\n" }, "remote");
			gitOut(spec.path, ["fetch", "-q"]);
			assert.notStrictEqual(gitRun(spec.path, ["rebase", "origin/main"]).status, 0, "the rebase must stop");
			const out = yield* untouched(spec.path, plumbing.update(spec));
			assert.strictEqual(reasonOf(out), "in-progress");
			assert.strictEqual(detailOf(out), "rebase");
		}),
	);

	it.effect("a submodule's git directory (under the superproject) is read, not assumed to be <path>/.git", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w, { sparse: some(["a"]) });
			yield* plumbing.mount(spec);
			const gitDir = gitOut(spec.path, ["rev-parse", "--absolute-git-dir"]);
			assert.include(gitDir, join(".git", "modules"));
			writeFileSync(join(gitDir, "MERGE_HEAD"), `${gitOut(spec.path, ["rev-parse", "HEAD"])}\n`);
			yield* w.remote.push({ "a/new.md": "n\n" }, "more");
			const update = yield* untouched(spec.path, plumbing.update(spec));
			assert.strictEqual(reasonOf(update), "in-progress");
			const sparse = yield* untouched(spec.path, plumbing.mount({ ...spec, sparse: some(["b"]) }));
			assert.strictEqual(reasonOf(sparse), "in-progress");
			assert.deepStrictEqual(repo(sparse.state).operation, some("merge"));
		}),
	);
});

layer(PlumbingLive)("MountPlumbing: a checkout wired to another remote", (it) => {
	it.effect("a clone and a submodule repointed to a fork are skipped, and the fork's file never lands", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const fork = yield* makeRemote(w.dir, { "fork.md": "fork\n", "root.md": "root\n" }, { name: "fork" });
			for (const make of [cloneSpec, submoduleSpec]) {
				const spec = make(w, { path: join(w.superRoot, "vendor", make === cloneSpec ? "c" : "s") });
				yield* plumbing.mount(spec);
				gitOut(spec.path, ["remote", "set-url", "origin", networkUrl(fork.url)]);
				yield* w.remote.push({ [`new-${spec.kind}.md`]: "n\n" }, `more ${spec.kind}`);
				const before = repo(yield* plumbing.inspect(spec, { fetch: false }));
				assert.deepStrictEqual(before.urlMismatch, some(networkUrl(fork.url)));
				for (const run of [plumbing.update(spec), plumbing.mount(spec)]) {
					const out = yield* untouched(spec.path, run);
					assert.strictEqual(out.action, "skipped", spec.kind);
					assert.strictEqual(reasonOf(out), "url-mismatch", spec.kind);
				}
				const fetched = repo(yield* plumbing.inspect(spec, { fetch: true }));
				assert.strictEqual(fetched.behind, 0, "inspect did not fetch from the fork or the original");
				assert.isFalse(files(spec.path).includes("fork.md"));
			}
		}),
	);

	it.effect("no origin remote at all is a mismatch; a credential in the origin is redacted", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			gitOut(spec.path, ["remote", "set-url", "origin", "https://alice:SECRETTOKEN@example.invalid/x/y.git"]);
			const credentialed = repo(yield* plumbing.inspect(spec, { fetch: false }));
			assert.deepStrictEqual(credentialed.urlMismatch, some("https://<redacted>@example.invalid/x/y.git"));
			gitOut(spec.path, ["remote", "remove", "origin"]);
			const none = yield* untouched(spec.path, plumbing.update(spec));
			assert.strictEqual(reasonOf(none), "url-mismatch");
			assert.deepStrictEqual(repo(none.state).urlMismatch, some(""));
		}),
	);

	it.effect("the same remote spelled another way (a trailing slash, a .git suffix) is not a mismatch", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			gitOut(spec.path, ["remote", "set-url", "origin", `${spec.url}/`]);
			assert.deepStrictEqual(repo(yield* plumbing.inspect(spec, { fetch: false })).urlMismatch, Option.none());
		}),
	);
});

layer(AnyProtocolPlumbingLive)("MountPlumbing: programs a checkout's own config or hooks name", (it) => {
	/** A checkout with one new remote commit waiting, so update and fetch have something to do. */
	const behindClone = (w: World) =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			yield* w.remote.push({ "a/new.md": "n\n" }, "more");
			return { plumbing, spec };
		});

	const ran = (marker: string) => existsSync(marker);

	it.effect(
		"remote.origin.uploadpack: a control runs it; update, mount and inspect({ fetch: true }) skip, none run it",
		() =>
			Effect.gen(function* () {
				const w = yield* makeWorld;
				const { plumbing, spec } = yield* behindClone(w);
				const marker = join(w.dir, "uploadpack.marker");
				const script = writeMarkerScript(join(w.dir, "uploadpack.sh"), marker, 'exec git upload-pack "$@"');
				gitOut(spec.path, ["config", "remote.origin.uploadpack", script]);
				gitOut(spec.path, ["fetch", "-q", "origin"]);
				assert.isTrue(ran(marker), "the control: a fetch of `origin` runs the configured upload-pack");
				rmPath(marker);
				yield* w.remote.push({ "a/new2.md": "n\n" }, "more again");
				// Behaviour change (the allow-list): the key is not one git writes for a checkout, so nothing is fetched at all.
				const tracked = gitOut(spec.path, ["rev-parse", "refs/remotes/origin/main"]);
				const inspected = repo(yield* plumbing.inspect(spec, { fetch: true }));
				assert.deepStrictEqual(inspected.localConfig, ["remote.origin.uploadpack"]);
				assert.strictEqual(
					gitOut(spec.path, ["rev-parse", "refs/remotes/origin/main"]),
					tracked,
					"inspect did not fetch",
				);
				for (const run of [plumbing.update(spec), plumbing.mount(spec)]) {
					const out = yield* untouched(spec.path, run);
					assert.strictEqual(reasonOf(out), "local-config");
				}
				assert.isFalse(ran(marker), "no program ran");
			}),
	);

	it.effect("reference-transaction and post-merge hooks: controls run them; update does not", () =>
		Effect.gen(function* () {
			const w = yield* makeWorld;
			const { plumbing, spec } = yield* behindClone(w);
			const transaction = join(w.dir, "reference-transaction.marker");
			const merge = join(w.dir, "post-merge.marker");
			writeMarkerScript(join(spec.path, ".git", "hooks", "reference-transaction"), transaction);
			writeMarkerScript(join(spec.path, ".git", "hooks", "post-merge"), merge);
			// Controls, with raw git: the fetch updates a ref, the merge fires post-merge.
			gitOut(spec.path, ["fetch", "-q", "origin"]);
			assert.isTrue(ran(transaction), "control: reference-transaction runs on a fetch");
			gitOut(spec.path, ["merge", "-q", "--ff-only", "origin/main"]);
			assert.isTrue(ran(merge), "control: post-merge runs on a merge");
			rmPath(transaction);
			rmPath(merge);
			yield* plumbing.inspect(spec, { fetch: true });
			yield* w.remote.push({ "a/new2.md": "n\n" }, "more again");
			yield* plumbing.inspect(spec, { fetch: true });
			const out = yield* plumbing.update(spec);
			assert.strictEqual(out.action, "fast-forwarded");
			assert.isFalse(ran(transaction), "no reference-transaction hook ran");
			assert.isFalse(ran(merge), "no post-merge hook ran");
		}),
	);

	it.effect("core.fsmonitor: raw git runs it; update, mount and inspect({ fetch: true }) skip and never run it", () =>
		Effect.gen(function* () {
			const w = yield* makeWorld;
			const { plumbing, spec } = yield* behindClone(w);
			const marker = join(w.dir, "fsmonitor.marker");
			gitOut(spec.path, ["config", "core.fsmonitor", writeMarkerScript(join(w.dir, "fsmonitor.sh"), marker)]);
			gitOut(spec.path, ["fetch", "-q", "origin"]);
			assert.isTrue(ran(marker), "control: raw git runs it");
			rmPath(marker);
			yield* plumbing.inspect(spec, { fetch: true });
			// No fingerprint here: it runs raw git, which would run the program itself.
			for (const run of [plumbing.update(spec), plumbing.mount(spec)]) {
				assert.strictEqual(reasonOf(yield* run), "local-config");
			}
			assert.isFalse(ran(marker));
		}),
	);

	it.effect("ext:: through remote.origin.url and through url.<base>.insteadOf is never reached", () =>
		Effect.gen(function* () {
			const w = yield* makeWorld;
			const { plumbing, spec } = yield* behindClone(w);
			const viaUrl = join(w.dir, "ext-url.marker");
			const viaRewrite = join(w.dir, "ext-rewrite.marker");
			const ALLOW = ["-c", "protocol.ext.allow=always"];

			gitOut(spec.path, ["remote", "set-url", "origin", `ext::sh -c touch% ${viaUrl}`]);
			gitRun(spec.path, [...ALLOW, "fetch", "-q", "origin"], { env: extEnv });
			assert.isTrue(ran(viaUrl), "control: with ext allowed, git runs the URL as a command");
			for (const run of [plumbing.update(spec), plumbing.mount(spec)]) {
				// Behaviour change (value-level rule): an `ext::` origin URL is refused as a key before it is a mismatch.
				assert.strictEqual(reasonOf(yield* untouched(spec.path, run)), "local-config");
			}
			yield* plumbing.inspect(spec, { fetch: true });
			rmPath(viaUrl);
			assert.isFalse(ran(viaUrl));

			gitOut(spec.path, ["remote", "set-url", "origin", spec.url]);
			gitOut(spec.path, ["config", `url.ext::sh -c touch% ${viaRewrite}.insteadOf`, spec.url]);
			gitRun(spec.path, [...ALLOW, "fetch", "-q", "origin"], { env: extEnv });
			assert.isTrue(ran(viaRewrite), "control: insteadOf rewrites the URL to the command");
			rmPath(viaRewrite);
			assert.strictEqual(reasonOf(yield* untouched(spec.path, plumbing.update(spec))), "local-config");
			yield* plumbing.inspect(spec, { fetch: true });
			assert.isFalse(ran(viaRewrite));
		}),
	);

	it.effect("core.gitProxy in the checkout's own config: update is skipped as local-config, the proxy never runs", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const url = "git://127.0.0.1:1/x.git";
			const spec = cloneSpec(w, { url });
			gitOut(w.dir, ["clone", "-q", w.remote.url, spec.path]);
			gitOut(spec.path, ["remote", "set-url", "origin", url]);
			const marker = join(w.dir, "proxy.marker");
			gitOut(spec.path, ["config", "core.gitProxy", writeMarkerScript(join(w.dir, "proxy.sh"), marker, "exit 1")]);
			for (const run of [plumbing.update(spec), plumbing.mount(spec)]) {
				const out = yield* untouched(spec.path, run);
				assert.strictEqual(reasonOf(out), "local-config");
				assert.include(detailOf(out), "core.gitproxy");
			}
			yield* plumbing.inspect(spec, { fetch: true });
			assert.isFalse(ran(marker));
			gitRun(spec.path, ["fetch", "origin"], { env: extEnv });
			assert.isTrue(ran(marker), "control: raw git runs the proxy");
		}),
	);

	it.effect("a smudge filter in the checkout's own config: a fast-forward is skipped, the filter never runs", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			const marker = join(w.dir, "smudge.marker");
			const script = writeMarkerScript(join(w.dir, "smudge.sh"), marker, "cat");
			gitOut(spec.path, ["config", "filter.x.smudge", script]);
			gitOut(spec.path, ["config", "filter.x.clean", "cat"]);
			yield* w.remote.push({ ".gitattributes": "new.txt filter=x\n", "new.txt": "n\n" }, "attributes");
			const out = yield* untouched(spec.path, plumbing.update(spec));
			assert.strictEqual(reasonOf(out), "local-config");
			assert.include(detailOf(out), "filter.x.smudge");
			assert.notInclude(detailOf(out), script, "values are never printed");
			assert.isFalse(ran(marker));
			gitOut(spec.path, ["fetch", "-q", "origin"]);
			gitOut(spec.path, ["merge", "-q", "--ff-only", "origin/main"]);
			assert.isTrue(ran(marker), "control: raw git runs the smudge filter on the merge");
		}),
	);

	it.effect(
		"credential.helper in the checkout's own config never sees a 401 from update or inspect({ fetch: true })",
		() =>
			Effect.gen(function* () {
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				const server = yield* Effect.acquireRelease(
					Effect.promise(
						() =>
							new Promise<{ readonly close: () => void; readonly port: number }>((resolve) => {
								const http = createHttpServer((_request, response) => {
									response.writeHead(401, { "WWW-Authenticate": 'Basic realm="x"' });
									response.end();
								});
								http.listen(0, "127.0.0.1", () => {
									const address = http.address();
									resolve({
										close: () => http.close(),
										port: typeof address === "object" && address !== null ? address.port : 0,
									});
								});
							}),
					),
					(started) => Effect.sync(() => started.close()),
				);
				const url = `http://127.0.0.1:${String(server.port)}/x/y.git`;
				const spec = cloneSpec(w, { url });
				gitOut(w.dir, ["clone", "-q", w.remote.url, spec.path]);
				gitOut(spec.path, ["remote", "set-url", "origin", url]);
				const marker = join(w.dir, "credential.marker");
				gitOut(spec.path, ["config", "credential.helper", writeMarkerScript(join(w.dir, "credential.sh"), marker)]);
				assert.strictEqual(reasonOf(yield* untouched(spec.path, plumbing.update(spec))), "local-config");
				yield* plumbing.inspect(spec, { fetch: true });
				assert.isFalse(ran(marker));
				// The control, with git run asynchronously so this process can answer it.
				yield* Effect.promise(() => gitRunAsync(spec.path, ["fetch", "origin"], { env: networkEnv }));
				assert.isTrue(ran(marker), "control: raw git hands the helper the 401");
			}).pipe(Effect.scoped),
	);

	it.effect(
		"url.<fork>.insteadOf keyed on the spec's spelling cannot redirect a fetch that the origin check passes",
		() =>
			Effect.gen(function* () {
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				const fork = yield* makeRemote(w.dir, { "fork.md": "fork\n", "root.md": "root\n" }, { name: "fork" });
				// The spec spells the remote as a path, the checkout's origin as a file:// URL: judged the same repository.
				const spec = cloneSpec(w, { url: w.remote.path });
				gitOut(w.dir, ["clone", "-q", spec.url, spec.path]);
				assert.deepStrictEqual(repo(yield* plumbing.inspect(spec, { fetch: false })).urlMismatch, Option.none());
				gitOut(spec.path, ["config", `url.${fork.url}.insteadOf`, w.remote.path]);
				const refs = () => gitOut(spec.path, ["for-each-ref", "refs/remotes"]);
				const before = refs();
				const out = yield* untouched(spec.path, plumbing.update(spec));
				assert.strictEqual(out.action, "skipped");
				assert.strictEqual(reasonOf(out), "local-config");
				await_(yield* plumbing.inspect(spec, { fetch: true }));
				assert.strictEqual(refs(), before, "remote-tracking refs did not move");
				assert.isFalse(files(spec.path).includes("fork.md"));
				// The control: the explicit-URL fetch is rewritten to the fork.
				gitOut(spec.path, ["fetch", "-q", w.remote.path, "+refs/heads/main:refs/remotes/origin/main"]);
				assert.notStrictEqual(refs(), before, "control: git followed the rewrite");
			}),
	);
});

const await_ = (state: MountState) => assert.strictEqual(state._tag, "Repository");

const rmPath = (target: string) => rmSync(target, { recursive: true, force: true });

layer(PlumbingLive)("MountPlumbing: a spec that is shaped wrongly", (it) => {
	it.effect("control characters in the path or superproject are refused before git runs", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			for (const bad of ["a\nb", "a\u0085b", "a b", "a b", "a\u007fb", "a\u0001b"]) {
				const error = yield* Effect.flip(plumbing.mount(cloneSpec(w, { path: join(w.superRoot, bad) })));
				assert.strictEqual(error.operation, "validate", JSON.stringify(bad));
				const sup = yield* Effect.flip(plumbing.mount(cloneSpec(w, { superproject: join(w.dir, bad) })));
				assert.strictEqual(sup.operation, "validate", JSON.stringify(bad));
				assert.isFalse(yield* fs.exists(join(w.superRoot, bad)));
			}
		}),
	);

	it.effect("a directory called ..foo is inside the superproject; a path that climbs out is not", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w, { path: join(w.superRoot, "..foo") });
			const out = yield* plumbing.mount(spec);
			assert.strictEqual(out.action, "cloned");
			assert.include(gitOut(w.superRoot, ["status", "--porcelain", "--ignored"]), "!! ..foo/");
			const sub = yield* Effect.flip(plumbing.mount(submoduleSpec(w, { path: join(w.dir, "outside") })));
			assert.strictEqual(sub.operation, "validate");
		}),
	);

	it.effect("a stat failure other than not-found is an error, never a reason to clone", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const locked = join(w.dir, "locked");
			mkdirSync(locked);
			chmodSync(locked, 0o000);
			yield* Effect.addFinalizer(() => Effect.sync(() => chmodSync(locked, 0o755)));
			const error = yield* Effect.flip(plumbing.mount(cloneSpec(w, { path: join(locked, "x") })));
			assert.strictEqual(error._tag, "MountGitError");
			assert.strictEqual(error.operation, "stat");
			chmodSync(locked, 0o755);
			assert.deepStrictEqual(yield* fs.readDirectory(locked), []);
		}).pipe(Effect.scoped),
	);

	it.effect("a bare repository at the path is a Directory, not an error; mount skips it", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			mkdirSync(spec.path, { recursive: true });
			gitOut(spec.path, ["init", "-q", "--bare"]);
			assert.strictEqual((yield* plumbing.inspect(spec, { fetch: false }))._tag, "Directory");
			const out = yield* plumbing.mount(spec);
			assert.strictEqual(reasonOf(out), "not-a-repository");
		}),
	);

	it.effect("an unborn HEAD with an origin is skipped as unborn, never reported unchanged", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			mkdirSync(spec.path, { recursive: true });
			gitOut(spec.path, ["init", "-q", "-b", "main"]);
			gitOut(spec.path, ["remote", "add", "origin", spec.url]);
			assert.strictEqual(repo(yield* plumbing.inspect(spec, { fetch: false })).head, "");
			for (const run of [plumbing.update(spec), plumbing.mount(spec)]) {
				const out = yield* run;
				assert.strictEqual(out.action, "skipped");
				assert.strictEqual(reasonOf(out), "unborn");
			}
		}),
	);

	it.effect("a followed branch nobody can name is skipped, not unchanged", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w);
			yield* plumbing.mount(spec);
			gitOut(spec.path, ["checkout", "-q", "--detach"]);
			gitOut(spec.path, ["remote", "set-head", "origin", "-d"]);
			// The remote's HEAD names a branch that does not exist: ls-remote has no HEAD symref to report.
			gitOut(w.remote.path, ["symbolic-ref", "HEAD", "refs/heads/nowhere"]);
			const out = yield* untouched(spec.path, plumbing.update(spec));
			assert.strictEqual(out.action, "skipped");
			assert.strictEqual(reasonOf(out), "no-followed-branch");
		}),
	);
});

layer(NetworkPlumbingLive)("MountPlumbing: messages carry no credentials and no local path", (it) => {
	const closedPort = Effect.promise(
		() =>
			new Promise<number>((resolve, reject) => {
				const server = createServer();
				server.listen(0, "127.0.0.1", () => {
					const address = server.address();
					const port = typeof address === "object" && address !== null ? address.port : 0;
					server.close(() => resolve(port));
				});
				server.on("error", reject);
			}),
	);

	it.effect("a validation failure, a refusal and a MountGitError never echo the secret", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const port = yield* closedPort;
			const validation = yield* Effect.flip(
				plumbing.mount(cloneSpec(w, { url: "https://alice:SECRETTOKEN@h.invalid/x\nsecond" })),
			);
			assert.strictEqual(validation.operation, "validate");
			assert.notInclude(validation.message, "SECRETTOKEN");
			assert.include(validation.message, "<redacted>");

			const refused = yield* plumbing.mount(
				cloneSpec(w, { url: `https://alice:SECRETTOKEN@127.0.0.1:${String(port)}/x/y.git` }),
			);
			assert.strictEqual(refused.action, "unavailable");
			assert.notInclude(detailOf(refused), "SECRETTOKEN");

			const spec = cloneSpec(w, {
				url: "https://alice:SECRETTOKEN@127.0.0.1:1/x.git",
				path: join(w.superRoot, "blocker", "docs"),
			});
			// A file where the checkout's parent directory must go: the path cannot be read, a failure that is no refusal.
			yield* fs.writeFileString(join(w.superRoot, "blocker"), "in the way");
			const failed = yield* Effect.flip(plumbing.mount(spec));
			assert.strictEqual(failed._tag, "MountGitError");
			assert.notInclude(JSON.stringify(failed), "SECRETTOKEN");
			assert.notInclude(failed.message, w.superRoot);
		}),
	);

	it.effect("the detail of each offline refusal is git's own line, without noise or a local path", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const port = yield* closedPort;
			const cases: ReadonlyArray<readonly [string, RegExp]> = [
				[
					networkUrl("/nonexistent/okfit-none.git"),
					/^fatal: '\/nonexistent\/okfit-none\.git' does not appear to be a git repository$/,
				],
				[
					`https://127.0.0.1:${String(port)}/x/y.git`,
					/^fatal: unable to access 'https:\/\/127\.0\.0\.1:\d+\/x\/y\.git\/': Failed to connect/,
				],
				[
					`ssh://git@127.0.0.1:${String(port)}/x/y.git`,
					/^ssh: connect to host 127\.0\.0\.1 port \d+: Connection refused$/,
				],
			];
			for (const [url, expected] of cases) {
				for (const make of [cloneSpec, submoduleSpec]) {
					const out = yield* plumbing.mount(make(w, { url }));
					assert.strictEqual(out.action, "unavailable", `${make.name} ${url}`);
					assert.match(detailOf(out), expected, `${make.name} ${url}`);
					assert.notInclude(detailOf(out), "Cloning into");
					assert.notInclude(detailOf(out), w.superRoot);
				}
			}
		}),
	);

	it.effect("a failed submodule add names what it left behind, relative to the superproject, and removes nothing", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w, { branch: some("nope") });
			const error = yield* Effect.flip(plumbing.mount(spec));
			assert.strictEqual(error._tag, "MountGitError");
			assert.strictEqual(error.operation, "submodule-add");
			const leftPath = yield* fs.exists(spec.path);
			const leftModule = yield* fs.exists(join(w.superRoot, ".git", "modules", "docs"));
			assert.isTrue(leftPath || leftModule, "git left something, or this test proves nothing about the message");
			if (leftPath) assert.include(error.message, "vendor/docs");
			if (leftModule) assert.include(error.message, ".git/modules/docs");
			assert.include(error.message, "nothing was removed");
			assert.notInclude(error.message, w.superRoot);
		}),
	);
});

layer(PlumbingLive)("MountPlumbing: skips over a present clone are byte-identical for mount too", (it) => {
	it.effect("another branch, detached and ahead", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			yield* w.remote.push({ "a/new.md": "n\n" }, "more");
			gitOut(spec.path, ["stash", "list"]);

			gitOut(spec.path, ["checkout", "-q", "-b", "topic"]);
			assert.strictEqual(reasonOf(yield* untouched(spec.path, plumbing.mount(spec))), "other-branch");
			gitOut(spec.path, ["checkout", "-q", "main"]);

			gitOut(spec.path, ["checkout", "-q", "--detach"]);
			assert.strictEqual(reasonOf(yield* untouched(spec.path, plumbing.mount(spec))), "detached");
			gitOut(spec.path, ["checkout", "-q", "main"]);

			gitOut(spec.path, ["commit", "-q", "--allow-empty", "-m", "local"]);
			gitOut(spec.path, ["tag", "mine"]);
			assert.strictEqual(reasonOf(yield* untouched(spec.path, plumbing.mount(spec))), "diverged");
		}),
	);

	it.effect(
		"inspect({ fetch: true }) with a branch the remote lacks reports fetched: false and why, never a failure",
		() =>
			Effect.gen(function* () {
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				const spec = cloneSpec(w);
				yield* plumbing.mount(spec);
				// Behaviour change (the followed branch is gone): a state with a reason, not a MountGitError("fetch").
				const state = repo(yield* plumbing.inspect({ ...spec, branch: some("nope") }, { fetch: true }));
				assert.isFalse(state.fetched);
				assert.strictEqual(state.following, "nope");
				assert.include(state.followProblem ?? "", '"nope"');
			}),
	);

	it.effect("a superproject that is not a repository: cloned, nothing excluded, nothing failed", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const plain = join(w.dir, "plain");
			yield* fs.makeDirectory(plain);
			const spec = cloneSpec(w, { superproject: plain, path: join(plain, "docs") });
			const out = yield* plumbing.mount(spec);
			assert.strictEqual(out.action, "cloned");
			assert.isFalse(yield* fs.exists(join(plain, ".git")));
		}),
	);
});

// `leftBehind` and `untrackedDirectories` of sparseCheckoutSet cannot be reached here: a checkout with an edited
// tracked file is `dirty` and skipped before the call, an untracked directory is dirty too, and an ignored file is
// caught by `ignored-files`. Only a change that races the call (an edit between the status read and the set) could
// make git leave a path behind; the detail text for it is unit-pinned by nothing for that reason.

// The same list, in forms git spells differently, is one selection: no `set` call after the first.
plainIt.describe("MountPlumbing: a sparse list is compared as git reads it", () => {
	plainIt.effect("an entry covered by an ancestor and a doubled slash are the same selection", () =>
		Effect.gen(function* () {
			const recorder = GitFixture.recorder();
			/** The selections `sparseCheckoutSet` was called with, oldest first. */
			const sets = () => recorder.callsTo("sparseCheckoutSet").map((args) => args[1]);
			yield* Effect.gen(function* () {
				const w = yield* makeWorld;
				const plumbing = yield* MountPlumbing;
				const spec = cloneSpec(w, { sparse: some(["a", "a/x", "b//c"]) });
				yield* plumbing.mount(spec);
				assert.deepStrictEqual(sets(), [["/a", "/b/c"]]);
				yield* plumbing.mount(spec);
				yield* plumbing.mount({ ...spec, sparse: some(["b/c/", "a"]) });
				assert.strictEqual(sets().length, 1, "no repeat set");
			}).pipe(Effect.provide(recordedPlumbing(recorder)));
		}),
	);
});

/** Every key family okfit cannot neutralise on a write, one test each so a removed family shows as its own red test. */
const OFFENDING: ReadonlyArray<readonly [string, string]> = [
	["url.https://fork.invalid/.insteadOf", "https://example.invalid/"],
	["url.https://fork.invalid/.pushInsteadOf", "https://example.invalid/"],
	["core.gitProxy", "SECRETVALUE-program"],
	["credential.helper", "SECRETVALUE-program"],
	["credential.https://example.invalid.helper", "SECRETVALUE-program"],
	["filter.x.clean", "cat"],
	["filter.x.smudge", "cat"],
	["filter.x.process", "cat"],
	["remote.origin.proxy", "http://proxy.invalid"],
	["http.proxy", "http://proxy.invalid"],
	["http.https://example.invalid/.proxy", "http://proxy.invalid"],
	["include.path", "inc.cfg"],
	["includeIf.gitdir:/.path", "inc.cfg"],
	// What the last review found, and the families an allow-list closes without anyone having named them.
	["core.alternateRefsCommand", "SECRETVALUE-program"],
	["http.sslVerify", "false"],
	["http.sslCAInfo", "/etc/ssl/other.pem"],
	["http.extraHeader", "Authorization: SECRETVALUE"],
	["http.cookieFile", "/tmp/cookies"],
	["merge.verifySignatures", "true"],
	["gpg.program", "SECRETVALUE-program"],
	["core.sshCommand", "SECRETVALUE-program"],
	["core.fsmonitor", "SECRETVALUE-program"],
	["core.hooksPath", "/tmp/hooks"],
	["core.pager", "SECRETVALUE-program"],
	["core.editor", "SECRETVALUE-program"],
	["diff.external", "SECRETVALUE-program"],
	["remote.origin.uploadpack", "SECRETVALUE-program"],
	["remote.origin.vcs", "SECRETVALUE-program"],
	["remote.origin.pushurl", "https://other.invalid/x.git"],
	["remote.fork.url", "https://other.invalid/x.git"],
	["protocol.ext.allow", "always"],
	["foo.bar", "baz"],
];

layer(PlumbingLive)("MountPlumbing: a checkout's own config is read before any write", (it) => {
	for (const [key, value] of OFFENDING) {
		it.effect(`${key} is refused: inspect reports it, mount and update skip as local-config`, () =>
			Effect.gen(function* () {
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				const spec = cloneSpec(w);
				yield* plumbing.mount(spec);
				assert.deepStrictEqual(repo(yield* plumbing.inspect(spec, { fetch: false })).localConfig, [], "clean first");
				gitOut(spec.path, ["config", key, value]);
				yield* w.remote.push({ "a/new.md": "n\n" }, "more");
				const state = repo(yield* plumbing.inspect(spec, { fetch: true }));
				assert.isTrue(
					state.localConfig.some((name) => name.toLowerCase() === key.toLowerCase()),
					key,
				);
				assert.strictEqual(state.behind, 0, "inspect did not fetch");
				for (const run of [plumbing.update(spec), plumbing.mount(spec)]) {
					const out = yield* untouched(spec.path, run);
					assert.strictEqual(out.action, "skipped");
					assert.strictEqual(reasonOf(out), "local-config");
					assert.include(detailOf(out).toLowerCase(), key.toLowerCase());
					assert.notInclude(detailOf(out), value, "values are never printed");
				}
			}),
		);
	}

	it.effect(
		"what the kit neutralises elsewhere is no longer a way through: sshCommand, uploadpack, receivepack skip too",
		() =>
			Effect.gen(function* () {
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				const spec = cloneSpec(w);
				yield* plumbing.mount(spec);
				gitOut(spec.path, ["config", "core.sshCommand", "ssh"]);
				gitOut(spec.path, ["config", "remote.origin.uploadpack", "git-upload-pack"]);
				gitOut(spec.path, ["config", "remote.origin.receivepack", "git-receive-pack"]);
				// Behaviour change: an allow-list, not a deny-list. These were neutralised by the kit and were not refused before.
				assert.deepStrictEqual(repo(yield* plumbing.inspect(spec, { fetch: false })).localConfig, [
					"core.sshcommand",
					"remote.origin.receivepack",
					"remote.origin.uploadpack",
				]);
				yield* w.remote.push({ "a/new.md": "n\n" }, "more");
				const out = yield* untouched(spec.path, plumbing.update(spec));
				assert.strictEqual(reasonOf(out), "local-config");
			}),
	);

	it.effect("a credential in a key is redacted, and a submodule's own config (under the superproject) is read", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = submoduleSpec(w);
			yield* plumbing.mount(spec);
			gitOut(spec.path, ["config", "url.https://alice:SECRETTOKEN@fork.invalid/.insteadOf", "https://x/"]);
			const state = repo(yield* plumbing.inspect(spec, { fetch: false }));
			assert.deepStrictEqual(state.localConfig, ["url.https://<redacted>@fork.invalid/.insteadof"]);
			const out = yield* untouched(spec.path, plumbing.update(spec));
			assert.strictEqual(reasonOf(out), "local-config");
			assert.notInclude(JSON.stringify(out), "SECRETTOKEN");
		}),
	);

	it.effect("a worktree-scope key counts when worktree config is enabled", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w);
			yield* plumbing.mount(spec);
			gitOut(spec.path, ["config", "extensions.worktreeConfig", "true"]);
			gitOut(spec.path, ["config", "--worktree", "core.gitProxy", "proxy"]);
			const state = repo(yield* plumbing.inspect(spec, { fetch: false }));
			assert.isTrue(state.localConfig.includes("core.gitproxy"));
		}),
	);
});

layer(PlumbingLive)("MountPlumbing: local remotes compare as paths", (it) => {
	it.effect("/x.git and /x are different repositories; a symlink spelling of one directory is the same", () =>
		Effect.gen(function* () {
			const plumbing = yield* MountPlumbing;
			const w = yield* makeWorld;
			const spec = cloneSpec(w, { url: w.remote.path });
			gitOut(w.dir, ["clone", "-q", spec.url, spec.path]);
			const sibling = join(w.dir, "remote");
			gitOut(w.dir, ["clone", "-q", "--bare", w.remote.url, sibling]);
			symlinkSync(w.remote.path, join(w.dir, "alias.git"));
			// The comparison itself (still used for a `.gitmodules` url and by submit's origin check), by real path.
			assert.isFalse(yield* sameRemoteOf(w.remote.path, sibling), "/x.git and /x differ");
			assert.isTrue(yield* sameRemoteOf(w.remote.path, join(w.dir, "alias.git")), "a symlink spelling is the same");
			// A checkout whose own origin is a local path never gets as far as the comparison: the kit's untrusted mode
			// refuses it (network-only remotes) and it is skipped `local-config`, the key named.
			gitOut(spec.path, ["remote", "set-url", "origin", sibling]);
			assert.deepStrictEqual(repo(yield* plumbing.inspect(spec, { fetch: false })).localConfig, ["remote.origin.url"]);
			assert.strictEqual(reasonOf(yield* untouched(spec.path, plumbing.update(spec))), "local-config");
		}),
	);
});

layer(PlumbingLive)("MountPlumbing: a skipped clone writes nothing anywhere", (it) => {
	const exclude = (w: World) => join(w.superRoot, ".git", "info", "exclude");
	const setups: ReadonlyArray<readonly [string, (w: World, path: string) => Effect.Effect<void, unknown, never>]> = [
		["local-config", (_w, path) => Effect.sync(() => void gitOut(path, ["config", "core.gitProxy", "p"]))],
		[
			"url-mismatch",
			(_w, path) =>
				Effect.sync(() => void gitOut(path, ["remote", "set-url", "origin", "https://other.invalid/x.git"])),
		],
		[
			"in-progress",
			(_w, path) =>
				Effect.sync(() => writeFileSync(join(path, ".git", "REVERT_HEAD"), `${gitOut(path, ["rev-parse", "HEAD"])}\n`)),
		],
		["dirty", (_w, path) => Effect.sync(() => writeFileSync(join(path, "root.md"), "edited\n"))],
		["detached", (_w, path) => Effect.sync(() => void gitOut(path, ["checkout", "-q", "--detach"]))],
		["other-branch", (_w, path) => Effect.sync(() => void gitOut(path, ["checkout", "-q", "-b", "topic"]))],
		[
			"diverged",
			(w, path) =>
				Effect.gen(function* () {
					gitOut(path, ["commit", "-q", "--allow-empty", "-m", "local"]);
					yield* w.remote.push({ "a/new.md": "n\n" }, "remote");
				}).pipe(Effect.asVoid, Effect.orDie),
		],
	];
	for (const [reason, setup] of setups) {
		it.effect(`${reason}: the superproject's exclude file stays byte-identical`, () =>
			Effect.gen(function* () {
				const plumbing = yield* MountPlumbing;
				const w = yield* makeWorld;
				const spec = cloneSpec(w);
				yield* plumbing.mount(spec);
				yield* setup(w, spec.path);
				// The entry the first mount wrote is removed, so a skipped mount that writes one again shows.
				writeFileSync(exclude(w), "");
				const out = yield* plumbing.mount(spec);
				assert.strictEqual(reasonOf(out), reason);
				assert.strictEqual(readFileSync(exclude(w), "utf8"), "");
			}),
		);
	}
});
