/**
 * @module-tag e2e
 */

// `okfit bundles add`: what it writes and mounts, and what it refuses.
// Real git and `file://` remotes; the isolation is described in `./utils/bundles.ts`.

import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { BundlesAddEnvelope } from "../../src/commands/bundles.js";
import { makeRemote } from "../utils/remotes.js";
import { linesOf, remoteFiles, remotesDir, sandboxOf, writeConsumer } from "./utils/bundles.js";
import { snapshot } from "./utils/escape.js";
import type { Sandbox } from "./utils/fixtures.js";
import { git, run } from "./utils/mounts.js";
import { note } from "./utils/set.js";

// ---------------------------------------------------------------------------------------------------------------------
// okfit bundles add
// ---------------------------------------------------------------------------------------------------------------------

/** The project's files and bytes with `.git` left out: what "nothing was written" means for a refused add. */
const projectBytes = async (sandbox: Sandbox): Promise<Record<string, string>> =>
	Object.fromEntries(
		Object.entries(await snapshot(sandbox.cwd)).filter(([key]) => key !== ".git/" && !key.startsWith(".git/")),
	);

describe("okfit bundles add", () => {
	const consumer = (sandbox: Sandbox) => Effect.promise(() => writeConsumer(sandbox, []));
	const remote = (sandbox: Sandbox, bundle = "patterns") =>
		makeRemote(remotesDir(sandbox), remoteFiles(bundle), { name: "shared" });

	it.effect("says why a repository it mounted gives no bundle", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const plain = yield* makeRemote(remotesDir(sandbox), { "main.ts": "export {};\n" }, { name: "plain" });
			yield* consumer(sandbox);
			const added = yield* run(sandbox, ["bundles", "add", "acme/plain", "--url", plain.url]);
			assert.strictEqual(added.exitCode, 0, added.stderr);
			assert.include(added.stdout, "bundles: none: it holds no okfit config (looked for .okfit.toml,");
		}),
	);

	it.effect(
		"declares a submodule in the project config (rest byte-identical), mounts it, and validate sees the bundle",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				const shared = yield* remote(sandbox);
				yield* consumer(sandbox);
				const before = yield* Effect.promise(() => readFile(join(sandbox.cwd, "okfit.toml"), "utf8"));
				const head = git(sandbox.cwd, ["rev-parse", "HEAD"]);

				const added = yield* run(sandbox, [
					"bundles",
					"add",
					"acme/shared",
					"--url",
					shared.url,
					"--bundles",
					"patterns",
				]);
				assert.strictEqual(added.exitCode, 0, added.stderr);
				const lines = linesOf(added.stdout);
				assert.strictEqual(lines[0], "added checkout shared to okfit.toml");
				assert.strictEqual(lines[1], "mounted shared (added)");
				assert.include(lines, "  bundles: patterns (present)");

				const after = yield* Effect.promise(() => readFile(join(sandbox.cwd, "okfit.toml"), "utf8"));
				assert.strictEqual(
					after,
					`${before}\n[checkouts.shared]\nrepo = "acme/shared"\nurl = "${shared.url}"\npath = "bundles/shared"\nkind = "submodule"\nbundles = ["patterns"]\n`,
				);
				assert.strictEqual(git(sandbox.cwd, ["rev-parse", "HEAD"]), head);
				assert.deepStrictEqual(linesOf(git(sandbox.cwd, ["status", "--porcelain"])), [
					"A  .gitmodules",
					"A  bundles/shared",
					" M okfit.toml",
				]);
				const validate = yield* run(sandbox, ["validate", "--format", "json"]);
				assert.strictEqual(validate.exitCode, 0, validate.stderr);
				const names = (
					JSON.parse(validate.stdout) as { readonly bundles: ReadonlyArray<{ name: string }> }
				).bundles.map((b) => b.name);
				assert.include(names, "patterns");
			}),
	);

	it.effect(
		"--local creates the local file with only the table as a clone, git-ignores it, and changes nothing tracked",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				const shared = yield* remote(sandbox);
				yield* consumer(sandbox);
				// The consumer ignores okfit.local.toml already; take that away so the add has to create the ignore.
				git(sandbox.cwd, ["rm", "-q", ".gitignore"]);
				git(sandbox.cwd, ["commit", "-qm", "no ignore"]);
				const head = git(sandbox.cwd, ["rev-parse", "HEAD"]);
				const project = yield* Effect.promise(() => readFile(join(sandbox.cwd, "okfit.toml"), "utf8"));

				const added = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", shared.url, "--local"]);
				assert.strictEqual(added.exitCode, 0, added.stderr);
				assert.include(linesOf(added.stdout), "added checkout shared to okfit.local.toml");
				assert.include(linesOf(added.stdout), "cloned shared");
				assert.strictEqual(
					yield* Effect.promise(() => readFile(join(sandbox.cwd, "okfit.local.toml"), "utf8")),
					`[checkouts.shared]\nrepo = "acme/shared"\nurl = "${shared.url}"\npath = "bundles/shared"\nkind = "clone"\n`,
				);
				assert.strictEqual(yield* Effect.promise(() => readFile(join(sandbox.cwd, "okfit.toml"), "utf8")), project);
				// a clone, not a submodule; the local file is ignored; the only new thing git sees is the .gitignore it created
				assert.strictEqual(git(join(sandbox.cwd, "bundles", "shared"), ["rev-parse", "--is-inside-work-tree"]), "true");
				assert.deepStrictEqual(linesOf(git(sandbox.cwd, ["status", "--porcelain"])), ["?? .gitignore"]);
				assert.include(
					yield* Effect.promise(() => readFile(join(sandbox.cwd, ".gitignore"), "utf8")),
					"/okfit.local.toml",
				);
				assert.strictEqual(git(sandbox.cwd, ["rev-parse", "HEAD"]), head);
			}),
	);

	it.effect("--local warns, and still writes, when git tracks the local file", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const shared = yield* remote(sandbox);
			yield* consumer(sandbox);
			yield* Effect.promise(() => writeFile(join(sandbox.cwd, "okfit.local.toml"), "# mine\n"));
			git(sandbox.cwd, ["add", "-f", "okfit.local.toml"]);
			git(sandbox.cwd, ["commit", "-qm", "track local"]);
			const added = yield* run(sandbox, [
				"bundles",
				"add",
				"acme/shared",
				"--url",
				shared.url,
				"--local",
				"--no-mount",
			]);
			assert.strictEqual(added.exitCode, 0, added.stderr);
			assert.include(added.stderr, "okfit.local.toml is tracked by git");
			assert.include(
				yield* Effect.promise(() => readFile(join(sandbox.cwd, "okfit.local.toml"), "utf8")),
				"# mine\n\n[checkouts.shared]",
			);
		}),
	);

	it.effect("every refusal is exit 64 and leaves the whole project directory byte-identical", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const shared = yield* remote(sandbox);
			const other = yield* makeRemote(remotesDir(sandbox), remoteFiles("other"), { name: "other" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "taken", url: other.url, path: "bundles/taken", kind: "submodule" },
					{ name: "mine", url: other.url, path: "mine", kind: "clone", local: true },
				]),
			);
			const before = yield* Effect.promise(() => projectBytes(sandbox));
			const head = git(sandbox.cwd, ["rev-parse", "HEAD"]);
			const cases: ReadonlyArray<readonly [string, ReadonlyArray<string>, string]> = [
				["a name in the project file", ["acme/taken", "--url", shared.url], "already declared in the project config"],
				["a name in the local file", ["acme/mine", "--url", shared.url], "already declared in the local config"],
				["a name in the local file, added as local", ["acme/mine", "--url", shared.url, "--local"], "already declared"],
				[
					"--local with a submodule",
					["acme/shared", "--url", shared.url, "--local", "--kind", "submodule"],
					"local config",
				],
				["a reserved name", ["acme/shared", "--name", "mount", "--url", shared.url], "subcommand"],
				["a reserved name, update", ["acme/update", "--url", shared.url], "subcommand"],
				["a reserved name, submit", ["acme/submit", "--url", shared.url], "subcommand"],
				["a reserved name, settle", ["acme/settle", "--url", shared.url], "subcommand"],
				["a name that fails the pattern", ["acme/My.Repo", "--url", shared.url], "--name"],
				["a one-letter name", ["acme/x", "--url", shared.url], "--name"],
				["a path with no identity", ["./some/where", "--url", shared.url], "names no repository"],
				["a file URL with no identity", ["file:///srv/shared.git"], "names no repository"],
				["a path under .git", ["acme/shared", "--path", ".git/x", "--url", shared.url], ".git"],
				[
					"a path inside another checkout",
					["acme/shared", "--path", "bundles/taken/in", "--url", shared.url],
					"inside checkout",
				],
				[
					"a path inside the project's own bundle",
					["acme/shared", "--path", "okf/in", "--url", shared.url],
					"inside bundle",
				],
				[
					"a clone that is the project root",
					["acme/shared", "--kind", "clone", "--path", ".", "--url", shared.url],
					"project root",
				],
				["a bad branch", ["acme/shared", "--branch", "a b", "--url", shared.url], "branch"],
				["a bad bundle name", ["acme/shared", "--bundles", "ok,Bad Name", "--url", shared.url], "Bad Name"],
			];
			for (const [what, args, text] of cases) {
				const result = yield* run(sandbox, ["bundles", "add", ...args]);
				assert.strictEqual(result.exitCode, 64, `${what}: ${result.stdout}${result.stderr}`);
				assert.include(`${result.stdout}${result.stderr}`, text, what);
				assert.deepStrictEqual(yield* Effect.promise(() => projectBytes(sandbox)), before, what);
				assert.strictEqual(git(sandbox.cwd, ["rev-parse", "HEAD"]), head, what);
			}
		}),
	);

	it.effect("--no-mount writes the table and mounts nothing", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const shared = yield* remote(sandbox);
			yield* consumer(sandbox);
			const added = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", shared.url, "--no-mount"]);
			assert.strictEqual(added.exitCode, 0, added.stderr);
			assert.deepStrictEqual(linesOf(added.stdout), ["added checkout shared to okfit.toml"]);
			assert.include(
				yield* Effect.promise(() => readFile(join(sandbox.cwd, "okfit.toml"), "utf8")),
				"[checkouts.shared]",
			);
			const list = yield* run(sandbox, ["bundles"]);
			assert.include(linesOf(list.stdout), "  missing");
			assert.strictEqual(git(sandbox.cwd, ["status", "--porcelain"]), " M okfit.toml");
		}),
	);

	it.effect("an unreachable remote still writes the table, reports unavailable, exits 0 and says how to retry", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const shared = yield* remote(sandbox);
			yield* consumer(sandbox);
			yield* Effect.promise(() => rm(fileURLToPath(shared.fileUrl), { recursive: true, force: true }));
			const added = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", shared.url]);
			assert.strictEqual(added.exitCode, 0, `${added.stdout}${added.stderr}`);
			const lines = linesOf(added.stdout);
			assert.strictEqual(lines[0], "added checkout shared to okfit.toml");
			assert.isTrue(
				lines.some((line) => line.startsWith("unavailable shared")),
				added.stdout,
			);
			assert.strictEqual(
				lines.at(-1),
				"the checkout is declared; run okfit bundles mount shared when the repository is reachable",
			);
			assert.include(
				yield* Effect.promise(() => readFile(join(sandbox.cwd, "okfit.toml"), "utf8")),
				"[checkouts.shared]",
			);
		}),
	);

	it.effect(
		"a skipped mount says the declaration stands and the checkout was not changed, not `mount when reachable`",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				const shared = yield* remote(sandbox);
				yield* consumer(sandbox);
				const at = join(sandbox.cwd, "co", "shared");
				git(sandbox.cwd, ["clone", "-q", shared.url, at]);
				yield* Effect.promise(() => writeFile(join(at, "mine.md"), "uncommitted\n"));
				const added = yield* run(sandbox, [
					"bundles",
					"add",
					"acme/shared",
					"--url",
					shared.url,
					"--kind",
					"clone",
					"--path",
					"co/shared",
				]);
				assert.strictEqual(added.exitCode, 0, `${added.stdout}${added.stderr}`);
				const lines = linesOf(added.stdout);
				assert.isTrue(
					lines.some((line) => line.startsWith("skipped shared: ")),
					added.stdout,
				);
				assert.strictEqual(lines.at(-1), "the checkout is declared; it was not changed (uncommitted changes)");
				assert.notInclude(added.stdout, "when the repository is reachable");
			}),
	);

	it.effect("a fast-forward adds no note: the checkout is there and current", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const shared = yield* remote(sandbox);
			yield* consumer(sandbox);
			const at = join(sandbox.cwd, "co", "shared");
			git(sandbox.cwd, ["clone", "-q", shared.url, at]);
			yield* shared.push({ "patterns/b.md": note() }, "more");
			const added = yield* run(sandbox, [
				"bundles",
				"add",
				"acme/shared",
				"--url",
				shared.url,
				"--kind",
				"clone",
				"--path",
				"co/shared",
			]);
			assert.strictEqual(added.exitCode, 0, `${added.stdout}${added.stderr}`);
			const lines = linesOf(added.stdout);
			assert.include(lines, "updated shared (fast-forwarded)");
			assert.notInclude(added.stdout, "the checkout is declared");
		}),
	);

	it.effect("--format json prints one document: added, and the mount envelope (null with --no-mount)", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const shared = yield* remote(sandbox);
			yield* consumer(sandbox);
			const noMount = yield* run(sandbox, [
				"bundles",
				"add",
				"acme/shared",
				"--url",
				shared.url,
				"--name",
				"first",
				"--path",
				"bundles/first",
				"--no-mount",
				"--format",
				"json",
			]);
			assert.strictEqual(noMount.exitCode, 0, noMount.stderr);
			assert.strictEqual(noMount.stdout.trimEnd().split("\n").length, 1);
			const first = Schema.decodeUnknownSync(BundlesAddEnvelope)(JSON.parse(noMount.stdout));
			assert.deepStrictEqual(first.added, {
				name: "first",
				config_path: join(sandbox.cwd, "okfit.toml"),
				local: false,
			});
			assert.isNull(first.mount);

			const mounted = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", shared.url, "--format", "json"]);
			assert.strictEqual(mounted.exitCode, 0, mounted.stderr);
			assert.strictEqual(mounted.stdout.trimEnd().split("\n").length, 1);
			const second = Schema.decodeUnknownSync(BundlesAddEnvelope)(JSON.parse(mounted.stdout));
			assert.strictEqual(second.command, "bundles add");
			assert.strictEqual(second.mount?.command, "bundles mount");
			assert.deepStrictEqual(
				second.mount?.checkouts.map((c) => [c.name, c.action, c.state]),
				[["shared", "added", "present"]],
			);
			assert.strictEqual(second.exit_code, 0);

			const refused = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", shared.url, "--format", "json"]);
			assert.strictEqual(refused.exitCode, 64);
			assert.strictEqual((JSON.parse(refused.stdout) as { exit_code: number }).exit_code, 64);
		}),
	);

	it.effect(
		"a config path that is a link leaving its directory is refused (64) and nothing is written through it",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				const shared = yield* remote(sandbox);
				const real = join(dirname(sandbox.cwd), "real.toml");
				yield* Effect.promise(async () => {
					await writeFile(real, '[bundle]\npath = "okf"\nprofile = "none"\n');
					await mkdir(join(sandbox.cwd, "okf"), { recursive: true });
					await writeFile(join(sandbox.cwd, "okf", "index.md"), "# Index\n");
					await symlink(real, join(sandbox.cwd, "okfit.toml"));
				});
				const before = yield* Effect.promise(() => projectBytes(sandbox));
				const added = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", shared.url, "--kind", "clone"]);
				assert.strictEqual(added.exitCode, 64, `${added.stdout}${added.stderr}`);
				assert.include(
					added.stderr,
					`${join(sandbox.cwd, "okfit.toml")} is a symbolic link; okfit does not write through links: edit the file it points to, or pass --config <that file>`,
				);
				assert.notInclude(added.stderr, "PlatformError");
				assert.notInclude(added.stderr, "AtomicFile");
				assert.deepStrictEqual(yield* Effect.promise(() => projectBytes(sandbox)), before);
				assert.strictEqual(
					yield* Effect.promise(() => readFile(real, "utf8")),
					'[bundle]\npath = "okf"\nprofile = "none"\n',
				);
			}),
	);

	it.effect("with no project config it is exit 64 and says to run okfit init", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const before = yield* Effect.promise(() => projectBytes(sandbox));
			const added = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", "file:///nowhere"]);
			assert.strictEqual(added.exitCode, 64, `${added.stdout}${added.stderr}`);
			assert.include(`${added.stdout}${added.stderr}`, "okfit init");
			assert.deepStrictEqual(yield* Effect.promise(() => projectBytes(sandbox)), before);
		}),
	);
	it.effect("--no-local is an unrecognised flag (64) for add, in human and json, and nothing is written", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const shared = yield* remote(sandbox);
			yield* consumer(sandbox);
			const before = yield* Effect.promise(() => projectBytes(sandbox));
			const added = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", shared.url, "--no-local"]);
			assert.strictEqual(added.exitCode, 64, `${added.stdout}${added.stderr}`);
			assert.include(`${added.stdout}${added.stderr}`, "Unrecognized flag: --no-local");
			const json = yield* run(sandbox, [
				"bundles",
				"add",
				"acme/shared",
				"--url",
				shared.url,
				"--no-local",
				"--format",
				"json",
			]);
			assert.strictEqual(json.exitCode, 64, `${json.stdout}${json.stderr}`);
			const document = JSON.parse(json.stdout) as {
				readonly exit_code: number;
				readonly error: { readonly message: string };
			};
			assert.strictEqual(document.exit_code, 64);
			assert.include(document.error.message, "--no-local");
			const help = yield* run(sandbox, ["bundles", "add", "--help"]);
			assert.notInclude(help.stdout, "--no-local");
			assert.include(help.stdout, "--local");
			assert.deepStrictEqual(yield* Effect.promise(() => projectBytes(sandbox)), before);
		}),
	);

	it.effect("a refusal does not repeat the checkout's name as a prefix", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const other = yield* makeRemote(remotesDir(sandbox), remoteFiles("other"), { name: "other" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [{ name: "taken", url: other.url, path: "bundles/taken", kind: "submodule" }]),
			);
			const taken = yield* run(sandbox, ["bundles", "add", "acme/taken", "--url", other.url]);
			assert.strictEqual(taken.exitCode, 64);
			assert.strictEqual(taken.stderr.trim(), 'error: checkout "taken" is already declared in the project config');
		}),
	);

	it.effect(
		"a credential in --url or <repo> is refused for the project config (value never echoed); scp and ssh users are fine",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				yield* consumer(sandbox);
				const before = yield* Effect.promise(() => projectBytes(sandbox));
				for (const url of [
					"https://user:s3cr3t@example.invalid/a/b.git",
					"https://ghp_s3cr3ttoken@example.invalid/a/b.git",
				]) {
					const refused = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", url, "--no-mount"]);
					assert.strictEqual(refused.exitCode, 64, refused.stderr);
					assert.include(refused.stderr, "--local");
					assert.include(refused.stderr, "credential helper");
					assert.notInclude(`${refused.stdout}${refused.stderr}`, "s3cr3t");
					assert.deepStrictEqual(yield* Effect.promise(() => projectBytes(sandbox)), before);
				}
				const viaRepo = yield* run(sandbox, [
					"bundles",
					"add",
					"https://user:s3cr3t@example.invalid/a/b.git",
					"--no-mount",
				]);
				assert.strictEqual(viaRepo.exitCode, 64, viaRepo.stderr);
				assert.notInclude(`${viaRepo.stdout}${viaRepo.stderr}`, "s3cr3t");
				for (const [index, url] of ["git@example.invalid:a/b.git", "ssh://git@example.invalid/a/b.git"].entries()) {
					const allowed = yield* run(sandbox, [
						"bundles",
						"add",
						"acme/shared",
						"--name",
						`ok${String(index)}x`,
						"--url",
						url,
						"--no-mount",
					]);
					assert.strictEqual(allowed.exitCode, 0, allowed.stderr);
				}
			}),
	);

	it.effect("--local allows a credential and says on stderr to keep the local file out of version control", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			yield* consumer(sandbox);
			const added = yield* run(sandbox, [
				"bundles",
				"add",
				"acme/shared",
				"--url",
				"https://user:s3cr3t@example.invalid/a/b.git",
				"--local",
				"--no-mount",
			]);
			assert.strictEqual(added.exitCode, 0, added.stderr);
			assert.include(
				added.stderr,
				"the local config now holds a credential; keep okfit.local.toml out of version control",
			);
			assert.notInclude(`${added.stdout}${added.stderr}`, "s3cr3t");
			assert.include(yield* Effect.promise(() => readFile(join(sandbox.cwd, "okfit.local.toml"), "utf8")), "s3cr3t");
		}),
	);

	it.effect(
		"--local beside a custom --config puts that exact file under .gitignore; in a non-git project no .gitignore appears",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				yield* Effect.promise(async () => {
					await mkdir(join(sandbox.cwd, "x"), { recursive: true });
					await writeFile(join(sandbox.cwd, "x", "custom.toml"), '[bundle]\npath = "../okf"\nprofile = "none"\n');
					await mkdir(join(sandbox.cwd, "okf"), { recursive: true });
					await writeFile(join(sandbox.cwd, "okf", "index.md"), "# Index\n");
				});
				const args = (repo: string) => [
					"bundles",
					"add",
					repo,
					"--local",
					"--url",
					`file:///nowhere/${repo.slice(-3)}`,
					"--config",
					"x/custom.toml",
					"--no-mount",
				];
				// not a repository yet: the table is written, nothing is created beside it
				const plain = yield* run(sandbox, args("acme/one"));
				assert.strictEqual(plain.exitCode, 0, plain.stderr);
				assert.isFalse(existsSync(join(sandbox.cwd, ".gitignore")));
				git(sandbox.cwd, ["init", "-q", "-b", "main"]);
				const added = yield* run(sandbox, args("acme/two"));
				assert.strictEqual(added.exitCode, 0, added.stderr);
				assert.include(
					yield* Effect.promise(() => readFile(join(sandbox.cwd, "x", "custom.local.toml"), "utf8")),
					"[checkouts.two]",
				);
				// git check-ignore exits 0 and prints the path when it is ignored (git() throws otherwise)
				assert.strictEqual(git(sandbox.cwd, ["check-ignore", "x/custom.local.toml"]), "x/custom.local.toml");
			}),
	);

	it.effect(
		"a read-only config is exit 1 with a clean sentence; a leftover lock is exit 1 with the hint and validate ignores it",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				const shared = yield* remote(sandbox);
				yield* consumer(sandbox);
				const file = join(sandbox.cwd, "okfit.toml");
				const bytes = yield* Effect.promise(() => readFile(file, "utf8"));
				yield* Effect.promise(() => chmod(file, 0o444));
				const readOnly = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", shared.url, "--no-mount"]);
				yield* Effect.promise(() => chmod(file, 0o644));
				assert.strictEqual(readOnly.exitCode, 1, `${readOnly.stdout}${readOnly.stderr}`);
				assert.include(readOnly.stderr, `cannot write ${file}: permission denied`);
				assert.notInclude(readOnly.stderr, "PlatformError");
				assert.notInclude(readOnly.stderr, ".effected-");
				assert.strictEqual(yield* Effect.promise(() => readFile(file, "utf8")), bytes);

				yield* Effect.promise(() => writeFile(`${file}.okfit-lock`, "123 2026-01-01T00:00:00.000Z\n"));
				const locked = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", shared.url, "--no-mount"]);
				assert.strictEqual(locked.exitCode, 1, `${locked.stdout}${locked.stderr}`);
				assert.include(
					locked.stderr,
					`another okfit process is editing ${file} (lock ${file}.okfit-lock); if none is running, delete the lock file`,
				);
				assert.strictEqual(yield* Effect.promise(() => readFile(file, "utf8")), bytes);
				// a leftover lock is not a config name: nothing else notices it
				const validate = yield* run(sandbox, ["validate"]);
				assert.strictEqual(validate.exitCode, 0, `${validate.stdout}${validate.stderr}`);
			}),
	);

	it.effect(
		"ten rounds of two simultaneous adds: both tables, or one exit 1 with the lock message and exactly the other's table",
		() =>
			Effect.gen(function* () {
				for (let round = 0; round < 10; round++) {
					const sandbox = yield* sandboxOf();
					yield* consumer(sandbox);
					const file = join(sandbox.cwd, "okfit.toml");
					const args = (repo: string) => [
						"bundles",
						"add",
						repo,
						"--url",
						`file:///nowhere/${repo.slice(-2)}`,
						"--kind",
						"clone",
						"--no-mount",
					];
					const [first, second] = yield* Effect.all([run(sandbox, args("x/ca")), run(sandbox, args("x/cb"))], {
						concurrency: 2,
					});
					const text = yield* Effect.promise(() => readFile(file, "utf8"));
					const has = (name: string) => text.includes(`[checkouts.${name}]`);
					for (const [result, name] of [
						[first, "ca"],
						[second, "cb"],
					] as const) {
						if (result.exitCode === 0) {
							assert.isTrue(has(name), `round ${String(round)}: ${name} exited 0 but is missing\n${text}`);
						} else {
							assert.strictEqual(result.exitCode, 1, result.stderr);
							assert.include(result.stderr, "another okfit process is editing");
							assert.isFalse(has(name));
						}
					}
					assert.isTrue(has("ca") || has("cb"));
					assert.isFalse(existsSync(`${file}.okfit-lock`), "no lock left behind");
				}
			}),
		180_000,
	);

	it.effect("--format json when the mount leaves the set invalid: one document, added present, exit_code 64", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const first = yield* makeRemote(remotesDir(sandbox), remoteFiles("patterns"), { name: "first" });
			const second = yield* makeRemote(remotesDir(sandbox), remoteFiles("patterns"), { name: "second" });
			yield* consumer(sandbox);
			const one = yield* run(sandbox, ["bundles", "add", "acme/first", "--url", first.url]);
			assert.strictEqual(one.exitCode, 0, `${one.stdout}${one.stderr}`);
			const two = yield* run(sandbox, ["bundles", "add", "acme/second", "--url", second.url, "--format", "json"]);
			assert.strictEqual(two.exitCode, 64, `${two.stdout}${two.stderr}`);
			assert.strictEqual(two.stdout.trimEnd().split("\n").length, 1);
			const document = Schema.decodeUnknownSync(BundlesAddEnvelope)(JSON.parse(two.stdout));
			assert.strictEqual(document.added.name, "second");
			assert.strictEqual(document.exit_code, 64);
			assert.include(
				yield* Effect.promise(() => readFile(join(sandbox.cwd, "okfit.toml"), "utf8")),
				"[checkouts.second]",
			);
		}),
	);

	it.effect("a clone at exactly the project's own bundle directory and a clone outside the project are accepted", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			yield* consumer(sandbox);
			const same = yield* run(sandbox, [
				"bundles",
				"add",
				"acme/same",
				"--kind",
				"clone",
				"--path",
				"okf",
				"--url",
				"file:///nowhere/same",
				"--no-mount",
			]);
			assert.strictEqual(same.exitCode, 0, same.stderr);
			const outside = yield* run(sandbox, [
				"bundles",
				"add",
				"acme/away",
				"--kind",
				"clone",
				"--path",
				"../away",
				"--url",
				"file:///nowhere/away",
				"--no-mount",
			]);
			assert.strictEqual(outside.exitCode, 0, outside.stderr);
		}),
	);
	it.effect(
		"the same name added to the project file and the local file at once: never both exit 0, never in both files; different names still both land",
		() =>
			Effect.gen(function* () {
				for (let round = 0; round < 10; round++) {
					const sandbox = yield* sandboxOf();
					yield* consumer(sandbox);
					const project = join(sandbox.cwd, "okfit.toml");
					const local = join(sandbox.cwd, "okfit.local.toml");
					const args = (repo: string, extra: ReadonlyArray<string>) => [
						"bundles",
						"add",
						repo,
						"--url",
						"file:///nowhere/dup",
						"--kind",
						"clone",
						"--no-mount",
						...extra,
					];
					const [first, second] = yield* Effect.all(
						[run(sandbox, args("x/dup", [])), run(sandbox, args("y/dup", ["--local"]))],
						{ concurrency: 2 },
					);
					const where = [project, local].filter(
						(file) => existsSync(file) && readFileSync(file, "utf8").includes("[checkouts.dup]"),
					);
					assert.strictEqual(where.length, 1, `round ${String(round)}: in ${String(where.length)} files`);
					assert.isFalse(
						[first, second].every((result) => result.exitCode === 0),
						`round ${String(round)}: both exited 0`,
					);
					for (const result of [first, second]) {
						if (result.exitCode !== 0) {
							assert.isTrue(
								result.exitCode === 64 || result.exitCode === 1,
								`round ${String(round)}: ${String(result.exitCode)} ${result.stderr}`,
							);
							assert.match(result.stderr, /already declared|another okfit process is editing/);
						}
					}
					assert.isFalse(existsSync(`${project}.okfit-lock`));
				}
			}),
		180_000,
	);

	it.effect("a credential in a fragment, or a user on git+https, is refused for the project config", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			yield* consumer(sandbox);
			const before = yield* Effect.promise(() => projectBytes(sandbox));
			for (const url of ["https://example.invalid/a/b#TOKXYZ", "git+https://TOKXYZ@example.invalid/a/b"]) {
				const refused = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", url, "--no-mount"]);
				assert.strictEqual(refused.exitCode, 64, refused.stderr);
				assert.notInclude(`${refused.stdout}${refused.stderr}`, "TOKXYZ");
				assert.deepStrictEqual(yield* Effect.promise(() => projectBytes(sandbox)), before);
			}
		}),
	);

	it.effect("a schema refusal names the flag and carries no document pointer", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			yield* consumer(sandbox);
			const refused = yield* run(sandbox, [
				"bundles",
				"add",
				"acme/shared",
				"--branch",
				"a b",
				"--url",
				"file:///x",
				"--no-mount",
			]);
			assert.strictEqual(refused.exitCode, 64);
			assert.strictEqual(refused.stderr.trim().split("\n").length, 1);
			assert.match(refused.stderr, /^error: --branch: /);
			assert.notInclude(refused.stderr, 'at ["checkouts"]');
		}),
	);

	it.effect("--local with a standard name writes all three standard entries into .gitignore", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			yield* consumer(sandbox);
			git(sandbox.cwd, ["rm", "-q", ".gitignore"]);
			git(sandbox.cwd, ["commit", "-qm", "no ignore"]);
			const added = yield* run(sandbox, [
				"bundles",
				"add",
				"acme/shared",
				"--url",
				"file:///x",
				"--local",
				"--no-mount",
			]);
			assert.strictEqual(added.exitCode, 0, added.stderr);
			const ignore = yield* Effect.promise(() => readFile(join(sandbox.cwd, ".gitignore"), "utf8"));
			for (const entry of ["/okfit.local.toml", "/.okfit.local.toml", "/.config/okfit.local.toml"]) {
				assert.include(ignore, entry);
			}
		}),
	);

	it.effect("an unreadable config prints the same single line and exit 3 as validate (okfit's code for it)", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			yield* consumer(sandbox);
			const file = join(sandbox.cwd, "okfit.toml");
			yield* Effect.promise(() => chmod(file, 0o000));
			const added = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", "file:///x", "--no-mount"]);
			const validate = yield* run(sandbox, ["validate"]);
			yield* Effect.promise(() => chmod(file, 0o644));
			assert.strictEqual(added.exitCode, 3, added.stderr);
			assert.strictEqual(validate.exitCode, 3);
			assert.strictEqual(added.stderr, validate.stderr);
			assert.strictEqual(added.stderr.trim().split("\n").length, 1);
		}),
	);

	it.effect("a leftover lock says which file to delete, and a directory in the lock's place reads the same", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			yield* consumer(sandbox);
			const file = join(sandbox.cwd, "okfit.toml");
			const lock = `${file}.okfit-lock`;
			yield* Effect.promise(() => writeFile(lock, "4242 2026-01-01T00:00:00.000Z\n"));
			const held = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", "file:///x", "--no-mount"]);
			assert.strictEqual(held.exitCode, 1, held.stderr);
			assert.include(
				held.stderr,
				`another okfit process is editing ${file} (lock ${lock}); if none is running, delete the lock file`,
			);
			yield* Effect.promise(() => rm(lock));
			yield* Effect.promise(() => mkdir(lock));
			const inTheWay = yield* run(sandbox, ["bundles", "add", "acme/shared", "--url", "file:///x", "--no-mount"]);
			assert.strictEqual(inTheWay.exitCode, 1, inTheWay.stderr);
			assert.include(
				inTheWay.stderr,
				`another okfit process is editing ${file} (lock ${lock}); if none is running, delete the lock file`,
			);
		}),
	);
});
