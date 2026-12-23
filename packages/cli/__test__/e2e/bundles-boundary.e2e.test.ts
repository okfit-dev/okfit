/**
 * @module-tag e2e
 */

// Where `okfit bundles` will and will not run git, and what a mounted repository's own text and config can do.
// Real git and `file://` remotes; the isolation is described in `./utils/bundles.ts`.

import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeRemote } from "../utils/remotes.js";
import { linesOf, remoteFiles, remotesDir, sandboxOf, writeConsumer } from "./utils/bundles.js";
import { snapshot } from "./utils/escape.js";
import type { Sandbox } from "./utils/fixtures.js";
import { checkoutState, envelopeOf, git, makeGitTracer, run, touches } from "./utils/mounts.js";
import { OWN_CONFIG, note } from "./utils/set.js";

const ESC = String.fromCharCode(27);

describe("okfit bundles: text from a mounted repository", () => {
	it.effect("a file name with a line break or an escape sequence never forges a line or reaches the terminal", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const evilName = "evil\nfake line.md";
			const colourName = `${ESC}[31mred${ESC}[0m.md`;
			const remote = yield* makeRemote(
				remotesDir(sandbox),
				{ ...remoteFiles("hostile"), [evilName]: "x\n", [colourName]: "y\n" },
				{ name: "hostile" },
			);
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [{ name: "hostile", url: remote.url, path: "co/hostile", kind: "clone" }]),
			);
			assert.strictEqual((yield* run(sandbox, ["bundles", "mount"])).exitCode, 0);
			const dir = join(sandbox.cwd, "co", "hostile");
			yield* Effect.promise(() => writeFile(join(dir, evilName), "changed\n"));
			yield* Effect.promise(() => writeFile(join(dir, colourName), "changed\n"));

			for (const args of [["bundles"], ["bundles", "update"], ["bundles", "mount"]]) {
				const result = yield* run(sandbox, args);
				assert.strictEqual(result.exitCode, 0, `${args.join(" ")}: ${result.stderr}`);
				assert.notInclude(result.stdout, ESC, args.join(" "));
				assert.notInclude(result.stderr, ESC, args.join(" "));
				// no line is the forged one, and the names are on the lines that report them
				for (const line of linesOf(result.stdout)) assert.isFalse(line.startsWith("fake line"), line);
				assert.isTrue(
					linesOf(result.stdout).some((line) => line.includes("evil fake line.md")),
					`${args.join(" ")}: ${result.stdout}`,
				);
				assert.isTrue(linesOf(result.stdout).some((line) => line.includes("red.md")));
			}

			// JSON carries them JSON-escaped, on one line
			const json = yield* run(sandbox, ["bundles", "update", "--format", "json"]);
			assert.notInclude(json.stdout, ESC);
			assert.strictEqual(json.stdout.trimEnd().split("\n").length, 1);
			assert.include(json.stdout, "evil\\nfake line.md");
			assert.include(json.stdout, "\\u001b[31mred");
			const envelope = envelopeOf(json);
			assert.deepStrictEqual(envelope.checkouts[0]?.git?.dirty_paths?.slice().sort(), [colourName, evilName].sort());
		}),
	);
});

describe("okfit bundles: the checkout boundary", () => {
	/**
	 * `outer` is a directory of the project; `inner` is declared at `bundles/outer/inner`, a path through a link stored in
	 * `outer` (or, for the control, a real repository there). `outside` is a committed repository beside the project.
	 */
	const layout = (kind: "link" | "directory") =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const outside = join(dirname(sandbox.cwd), "outside");
			const innerPath = join(sandbox.cwd, "bundles", "outer", "inner");
			yield* Effect.promise(async () => {
				await mkdir(join(sandbox.cwd, "bundles", "outer"), { recursive: true });
				await writeFile(join(sandbox.cwd, "bundles", "outer", "README.md"), "# outer\n");
				const target = kind === "link" ? outside : innerPath;
				await mkdir(target, { recursive: true });
				await writeFile(join(target, "leak.md"), "SECRET\n");
				git(target, ["init", "-q", "-b", "main"]);
				git(target, ["add", "-A"]);
				git(target, ["commit", "-qm", "seed"]);
				if (kind === "link") await symlink("../../../outside", innerPath);
			});
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "outer", url: "file:///nowhere/outer.git", path: "bundles/outer", kind: "path" },
					{ name: "inner", url: "file:///nowhere/inner.git", path: "bundles/outer/inner", kind: "path" },
				]),
			);
			return { sandbox, outside, innerPath };
		});

	const commands = [["bundles"], ["bundles", "--fetch"], ["bundles", "mount"], ["bundles", "update"]] as const;

	it.effect("positive control: with a real directory in place of the link, git runs there", () =>
		Effect.gen(function* () {
			const { sandbox, innerPath } = yield* layout("directory");
			const tracer = yield* Effect.promise(() => makeGitTracer(dirname(sandbox.cwd)));
			for (const args of commands) {
				const { result, spawns } = yield* tracer.traced(sandbox, args);
				assert.strictEqual(result.exitCode, 0, `${args.join(" ")}: ${result.stderr}`);
				assert.isTrue(touches(spawns, innerPath), `${args.join(" ")}: git never ran in the inner checkout`);
			}
		}),
	);

	it.effect(
		"a checkout whose path goes through a link out of another checkout: no git runs there, the outside is untouched",
		() =>
			Effect.gen(function* () {
				const { sandbox, outside, innerPath } = yield* layout("link");
				const tracer = yield* Effect.promise(() => makeGitTracer(dirname(sandbox.cwd)));
				const before = yield* Effect.promise(() => snapshot(outside));
				const beforeHead = git(outside, ["rev-parse", "HEAD"]);
				for (const args of commands) {
					const { result, spawns } = yield* tracer.traced(sandbox, args);
					const what = args.join(" ");
					// the list reports the invalid row (0); a write over it fails the run after the rest (64)
					assert.strictEqual(
						result.exitCode,
						args[1] === "mount" || args[1] === "update" ? 64 : 0,
						`${what}: ${result.stderr}`,
					);
					// the trace sees the project's own git (so the hook works), and none of it touches the link or the outside
					assert.isTrue(spawns.length > 0, `${what}: the tracer saw no git at all`);
					assert.isFalse(touches(spawns, outside), `${what}: git ran in or was handed the outside directory`);
					assert.isFalse(touches(spawns, innerPath), `${what}: git ran in or was handed the link`);
					assert.notInclude(result.stdout, "SECRET");
					assert.isTrue(
						linesOf(result.stdout).some((line) => line.startsWith("  invalid: ")),
						`${what}: ${result.stdout}`,
					);
				}
				assert.deepStrictEqual(yield* Effect.promise(() => snapshot(outside)), before);
				assert.strictEqual(git(outside, ["rev-parse", "HEAD"]), beforeHead);
				// naming the invalid checkout to a write is a config error (64, was 1) and still runs nothing there
				const { result, spawns } = yield* tracer.traced(sandbox, ["bundles", "mount", "inner"]);
				assert.strictEqual(result.exitCode, 64, result.stderr);
				assert.isFalse(touches(spawns, outside));
				assert.isFalse(touches(spawns, innerPath));
			}),
	);
	// The managed case: `inner` is a kind = "clone" checkout with a real, reachable remote, so a `mount` or an `update` that
	// followed the link would clone, fetch or fast-forward INSIDE the outside repository. The PATH wrapper sees only the git
	// processes okfit starts itself (not git's own helpers), so the byte-identical snapshot of the outside directory, taken
	// before and after EACH command, is the stronger evidence; the trace says which process would have done it.
	const managed = (kind: "link" | "directory") =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const remote = yield* makeRemote(remotesDir(sandbox), remoteFiles("inner"), { name: "inner" });
			const outside = join(dirname(sandbox.cwd), "outside");
			// a real directory cannot sit inside the unmanaged `outer` (a managed checkout inside another checkout is a
			// config error), so the control declares the same managed clone at an ordinary path of its own
			const innerPath = join(sandbox.cwd, "bundles", kind === "link" ? join("outer", "inner") : "inner");
			yield* Effect.promise(async () => {
				await mkdir(join(sandbox.cwd, "bundles", "outer"), { recursive: true });
				await writeFile(join(sandbox.cwd, "bundles", "outer", "README.md"), "# outer\n");
				// the repository the link reaches, or (control) the clone itself: a work tree with a `.git/config` of its own
				git(dirname(sandbox.cwd), ["clone", "-q", remote.url, kind === "link" ? outside : innerPath]);
				if (kind === "link") await symlink("../../../outside", innerPath);
			});
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "outer", url: "file:///nowhere/outer.git", path: "bundles/outer", kind: "path" },
					{
						name: "inner",
						url: remote.url,
						path: `bundles/${kind === "link" ? "outer/inner" : "inner"}`,
						kind: "clone",
					},
				]),
			);
			return { sandbox, outside, innerPath, remote };
		});

	const managedCommands = [
		["bundles"],
		["bundles", "--fetch"],
		["bundles", "mount"],
		["bundles", "update"],
		["bundles", "mount", "inner"],
	] as const;

	it.effect("positive control (managed clone): git runs in a real directory for every command", () =>
		Effect.gen(function* () {
			const { sandbox, innerPath, remote } = yield* managed("directory");
			yield* remote.push({ "inner/b.md": note() }, "more");
			const tracer = yield* Effect.promise(() => makeGitTracer(dirname(sandbox.cwd)));
			for (const args of managedCommands) {
				const { result, spawns } = yield* tracer.traced(sandbox, args);
				assert.strictEqual(result.exitCode, 0, `${args.join(" ")}: ${result.stderr}`);
				assert.isTrue(touches(spawns, innerPath), `${args.join(" ")}: git never ran in the inner clone`);
			}
			// and the writes really did happen there: mount and update fetched and fast-forwarded it
			assert.strictEqual(git(innerPath, ["rev-parse", "HEAD"]), yield* remote.head());
		}),
	);

	it.effect(
		"a managed clone whose path goes through a link out of another checkout: nothing runs there, nothing changes",
		() =>
			Effect.gen(function* () {
				const { sandbox, outside, innerPath, remote } = yield* managed("link");
				// the remote has a commit the outside repository lacks, so a fetch or fast-forward there would change it
				yield* remote.push({ "inner/b.md": note() }, "more");
				const tracer = yield* Effect.promise(() => makeGitTracer(dirname(sandbox.cwd)));
				for (const args of managedCommands) {
					const what = args.join(" ");
					const before = yield* Effect.promise(() => snapshot(outside));
					const { result, spawns } = yield* tracer.traced(sandbox, args);
					const named = args.at(-1) === "inner";
					// a write over the invalid row (named or not) is 64; the list reports it and stays 0
					assert.strictEqual(
						result.exitCode,
						args[1] === "mount" || args[1] === "update" ? 64 : 0,
						`${what}: ${result.stderr}`,
					);
					// naming only the invalid checkout asks git nothing at all; the others see the project's own git
					if (!named) assert.isTrue(spawns.length > 0, `${what}: the tracer saw no git at all`);
					assert.isFalse(touches(spawns, outside), `${what}: git ran in or was handed the outside directory`);
					assert.isFalse(touches(spawns, innerPath), `${what}: git ran in or was handed the link`);
					assert.isTrue(
						linesOf(result.stdout).some((line) => line.startsWith("  invalid: ")),
						`${what}: ${result.stdout}`,
					);
					// the outside directory, `.git/config` and all, is byte-identical after this command
					assert.deepStrictEqual(yield* Effect.promise(() => snapshot(outside)), before, what);
				}
				assert.notStrictEqual(git(outside, ["rev-parse", "HEAD"]), yield* remote.head());
			}),
	);
});

describe("okfit bundles: a mounted repository whose root config cannot be read", () => {
	it.effect("lists it present with `bundles: could not be read: ...`, and the JSON says why", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const broken = yield* makeRemote(
				remotesDir(sandbox),
				{ "okfit.toml": "[bundle_set\n", "kit/okfit.toml": OWN_CONFIG, "kit/index.md": "# I\n" },
				{ name: "broken" },
			);
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [{ name: "broken", url: broken.url, path: "co/broken", kind: "clone" }]),
			);
			const mount = yield* run(sandbox, ["bundles", "mount"]);
			assert.strictEqual(mount.exitCode, 0, mount.stderr);
			assert.isTrue(
				linesOf(mount.stdout).some((line) => line.startsWith("  bundles: could not be read: ")),
				mount.stdout,
			);
			const list = yield* run(sandbox, ["bundles"]);
			assert.strictEqual(list.exitCode, 0, list.stderr);
			const lines = linesOf(list.stdout);
			assert.include(lines, "  present, up to date with origin/main as last fetched");
			assert.isTrue(
				lines.some((line) => line.startsWith("  bundles: could not be read: ")),
				list.stdout,
			);
			assert.isTrue(lines.some((line) => line.includes("were not resolved")));
			const json = envelopeOf(yield* run(sandbox, ["bundles", "--format", "json"]));
			assert.deepStrictEqual(json.checkouts[0]?.bundles, []);
			assert.include(json.checkouts[0]?.bundles_problem ?? "", "were not resolved");
		}),
	);
});

describe("okfit: no command runs a nested repository's programs through the project's own git", () => {
	it.effect(
		"bundles, --fetch, mount, update and context leave two armed nested repositories' hooks and fsmonitor alone",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				const remotes = remotesDir(sandbox);
				const subA = yield* makeRemote(remotes, remoteFiles("alpha"), { name: "suba" });
				const subB = yield* makeRemote(remotes, remoteFiles("beta"), { name: "subb" });
				const sup = yield* makeRemote(remotes, { "readme.md": "super\n" }, { name: "super" });
				yield* Effect.promise(() =>
					writeConsumer(sandbox, [
						{ name: "aa", url: subA.url, path: "vendor/a", kind: "submodule" },
						{ name: "bb", url: subB.url, path: "vendor/b", kind: "submodule" },
					]),
				);
				const first = yield* run(sandbox, ["bundles", "mount"]);
				assert.strictEqual(first.exitCode, 0, first.stderr + first.stdout);
				// a RELATIVE .gitmodules url, resolved against the project's own remote, and a hand clone where b was registered
				git(sandbox.cwd, ["remote", "add", "origin", sup.url]);
				yield* Effect.promise(async () => {
					const file = join(sandbox.cwd, ".gitmodules");
					const text = (await readFile(file, "utf8")).replace(subA.url, "../suba.git").replace(subB.url, "../subb.git");
					await writeFile(file, text);
				});
				git(sandbox.cwd, ["submodule", "deinit", "-q", "-f", "--", "vendor/b"]);
				yield* Effect.promise(async () => {
					await rm(join(sandbox.cwd, ".git", "modules", "vendor", "b"), { recursive: true, force: true });
					await rm(join(sandbox.cwd, "vendor", "b"), { recursive: true, force: true });
				});
				git(sandbox.cwd, ["clone", "-q", subB.url, join(sandbox.cwd, "vendor", "b")]);
				const root = dirname(sandbox.cwd);
				const marks = { a: join(root, "a.marker"), b: join(root, "b.marker"), fs: join(root, "fs.marker") };
				const hook = async (dir: string, marker: string) => {
					await mkdir(join(dir, "hooks"), { recursive: true });
					await writeFile(join(dir, "hooks", "post-index-change"), `#!/bin/sh\nprintf ran >> '${marker}'\n`);
					await chmod(join(dir, "hooks", "post-index-change"), 0o755);
				};
				yield* Effect.promise(async () => {
					await hook(git(join(sandbox.cwd, "vendor", "a"), ["rev-parse", "--absolute-git-dir"]), marks.a);
					await hook(join(sandbox.cwd, "vendor", "b", ".git"), marks.b);
					const script = join(root, "fsmonitor.sh");
					await writeFile(script, `#!/bin/sh\nprintf ran >> '${marks.fs}'\n`);
					await chmod(script, 0o755);
					git(join(sandbox.cwd, "vendor", "b"), ["config", "core.fsmonitor", script]);
				});
				const fired = () =>
					Object.entries(marks)
						.filter(([, file]) => existsSync(file))
						.map(([name]) => name);
				// control: the project's own `git status` runs them
				yield* Effect.promise(async () => git(sandbox.cwd, ["status", "--porcelain"]));
				assert.isAbove(fired().length, 0, "control: plain git status fired a nested program");
				yield* Effect.promise(async () => {
					for (const file of Object.values(marks)) await rm(file, { force: true });
				});
				for (const args of [
					["bundles"],
					["bundles", "--fetch"],
					["bundles", "mount"],
					["bundles", "update"],
					["context", "--format", "json"],
				]) {
					const out = yield* run(sandbox, args);
					assert.strictEqual(out.exitCode, 0, `${args.join(" ")}: ${out.stderr}`);
					assert.deepStrictEqual(fired(), [], args.join(" "));
				}
				// and context knows the hand clone is not initialised, from `submodule status` alone
				const context = JSON.parse((yield* run(sandbox, ["context", "--format", "json"])).stdout) as {
					checkouts: ReadonlyArray<{ name: string; state: string; blocked?: string }>;
				};
				assert.deepStrictEqual(
					context.checkouts.map((c) => [c.name, c.state, c.blocked]),
					[
						["aa", "present", undefined],
						["bb", "present", "not-initialized"],
					],
				);
				assert.deepStrictEqual(fired(), []);
			}),
	);
});

describe("okfit bundles: a repository at the path of a submodule that is not initialised", () => {
	it.effect("mount and update skip it, run no hook, change nothing and say how to initialise it by hand", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const shared = yield* makeRemote(remotesDir(sandbox), remoteFiles("patterns"), { name: "shared" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [{ name: "shared", url: shared.url, path: "bundles/shared", kind: "submodule" }]),
			);
			assert.strictEqual((yield* run(sandbox, ["bundles", "mount"])).exitCode, 0);
			git(sandbox.cwd, ["commit", "-qm", "mount shared"]);
			// The consumer's fresh clone registers the submodule without initialising it; somebody cloned one by hand there.
			const fresh = join(dirname(sandbox.cwd), "fresh");
			git(dirname(sandbox.cwd), ["clone", "-q", sandbox.cwd, fresh]);
			const at = join(fresh, "bundles", "shared");
			yield* Effect.promise(() => mkdir(join(fresh, "bundles"), { recursive: true }));
			git(fresh, ["clone", "-q", shared.url, at]);
			git(at, ["checkout", "-q", "-b", "mywork"]);
			yield* Effect.promise(() => writeFile(join(at, "mine.md"), "mine\n"));
			git(at, ["add", "mine.md"]);
			git(at, ["commit", "-qm", "my work"]);
			const marker = join(dirname(sandbox.cwd), "post-checkout.marker");
			const hook = join(at, ".git", "hooks", "post-checkout");
			yield* Effect.promise(async () => {
				await mkdir(dirname(hook), { recursive: true });
				await writeFile(hook, `#!/bin/sh\nprintf ran >> '${marker}'\n`);
				await chmod(hook, 0o755);
			});
			const there: Sandbox = { ...sandbox, cwd: fresh };
			const before = {
				checkout: yield* Effect.promise(() => checkoutState(at)),
				index: git(fresh, ["ls-files", "-s"]),
			};

			const list = yield* run(there, ["bundles"]);
			assert.strictEqual(list.exitCode, 0, list.stderr);
			assert.deepStrictEqual(linesOf(list.stdout), [
				"shared  github.com/acme/shared  bundles/shared  submodule  read-write",
				"  present, on branch mywork (follows main), 1 ahead of origin/main as last fetched",
				"  mount will skip it: a repository is already at the path but the submodule is not initialised",
				"  bundles: patterns (present)",
			]);

			for (const verb of ["mount", "update"] as const) {
				const out = yield* run(there, ["bundles", verb]);
				assert.strictEqual(out.exitCode, 0, out.stderr);
				assert.strictEqual(
					linesOf(out.stdout)[0],
					"skipped shared: a repository is already at the path but the submodule is not initialised (run `git submodule init -- bundles/shared` yourself if this repository is the one you want)",
				);
				const json = envelopeOf(yield* run(there, ["bundles", verb, "--format", "json"]));
				assert.strictEqual(json.exit_code, 0);
				assert.strictEqual(json.checkouts[0]?.action, "skipped");
				assert.strictEqual(json.checkouts[0]?.reason, "not-initialized");
				assert.strictEqual(json.checkouts[0]?.git?.not_initialized, true);
			}
			assert.isFalse(existsSync(marker), "no hook ran");
			assert.deepStrictEqual(
				{ checkout: yield* Effect.promise(() => checkoutState(at)), index: git(fresh, ["ls-files", "-s"]) },
				before,
				"HEAD, branch, status, tree and the consumer's index are as they were",
			);
			assert.strictEqual(git(at, ["rev-parse", "--abbrev-ref", "HEAD"]), "mywork");
			// The control: raw git runs the hook.
			git(fresh, ["submodule", "update", "--init", "--", "bundles/shared"]);
			assert.isTrue(existsSync(marker), "control: raw git ran the hook");
		}),
	);
});

describe("okfit bundles: a repository at a submodule path the project does not register", () => {
	it.effect("mount and update never adopt it, whatever state it is in, and say how to add it by hand", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const shared = yield* makeRemote(remotesDir(sandbox), remoteFiles("patterns"), { name: "shared" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [{ name: "shared", url: shared.url, path: "bundles/shared", kind: "submodule" }]),
			);
			const at = join(sandbox.cwd, "bundles", "shared");
			yield* Effect.promise(() => mkdir(join(sandbox.cwd, "bundles"), { recursive: true }));
			git(sandbox.cwd, ["clone", "-q", shared.url, at]);
			git(at, ["checkout", "-q", "-b", "wip"]);
			yield* Effect.promise(() => writeFile(join(at, "mine.md"), "mine\n"));
			git(at, ["add", "mine.md"]);
			git(at, ["commit", "-qm", "unpublished"]);
			yield* Effect.promise(() => writeFile(join(at, "dirty.md"), "dirty\n"));
			const before = {
				checkout: yield* Effect.promise(() => checkoutState(at)),
				index: git(sandbox.cwd, ["ls-files", "-s"]),
				status: git(sandbox.cwd, ["status", "--porcelain"]),
			};
			const list = yield* run(sandbox, ["bundles"]);
			assert.include(
				linesOf(list.stdout),
				"  mount will skip it: a repository is already at the path and the project does not register it as a submodule",
			);
			for (const verb of ["mount", "update"] as const) {
				const out = yield* run(sandbox, ["bundles", verb]);
				assert.strictEqual(out.exitCode, 0, out.stderr);
				assert.strictEqual(
					linesOf(out.stdout)[0],
					`skipped shared: a repository is already at the path and the project does not register it as a submodule (run \`git submodule add ${shared.url} bundles/shared\` yourself if it is the one you want)`,
				);
			}
			assert.deepStrictEqual(
				{
					checkout: yield* Effect.promise(() => checkoutState(at)),
					index: git(sandbox.cwd, ["ls-files", "-s"]),
					status: git(sandbox.cwd, ["status", "--porcelain"]),
				},
				before,
			);
			assert.isFalse(existsSync(join(sandbox.cwd, ".gitmodules")));
		}),
	);
});

describe("okfit bundles: git cannot be asked about the project's own repository", () => {
	it.effect(
		"is exit 1 with git's message on stderr, and a JSON error envelope with exit_code 1, for every command",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				const a = yield* makeRemote(remotesDir(sandbox), remoteFiles("a"), { name: "alpha" });
				yield* Effect.promise(() =>
					writeConsumer(sandbox, [{ name: "alpha", url: a.url, path: "co/alpha", kind: "clone" }]),
				);
				// control: with the repository intact the same command works
				assert.strictEqual((yield* run(sandbox, ["bundles"])).exitCode, 0);
				// a `.git` file that points nowhere: git cannot tell whether this is a repository
				yield* Effect.promise(async () => {
					await rm(join(sandbox.cwd, ".git"), { recursive: true, force: true });
					await writeFile(join(sandbox.cwd, ".git"), "gitdir: /nonexistent/okfit-no-such-repo\n");
				});
				for (const args of [["bundles"], ["bundles", "mount"], ["bundles", "update"]]) {
					const text = yield* run(sandbox, args);
					const what = args.join(" ");
					assert.strictEqual(text.exitCode, 1, `${what}: ${text.stderr}`);
					assert.strictEqual(text.stdout, "", what);
					assert.isTrue(
						linesOf(text.stderr).every((line) => line.startsWith("error: ")),
						`${what}: ${text.stderr}`,
					);
					assert.include(text.stderr, "gitfile does not point to a valid repository", what);
					const json = yield* run(sandbox, [...args, "--format", "json"]);
					assert.strictEqual(json.exitCode, 1, `${what}: ${json.stderr}`);
					const envelope = JSON.parse(json.stdout) as { exit_code: number; error: { tag: string; message: string } };
					assert.strictEqual(envelope.exit_code, 1);
					assert.strictEqual(envelope.error.tag, "ProjectGitError");
					assert.include(envelope.error.message, "gitfile does not point to a valid repository");
					// git's own text ends in a newline; the message does not
					assert.isFalse(envelope.error.message.endsWith("\n"), JSON.stringify(envelope.error.message));
				}
				// nothing was cloned
				assert.isFalse(existsSync(join(sandbox.cwd, "co", "alpha")));
			}),
	);
});
