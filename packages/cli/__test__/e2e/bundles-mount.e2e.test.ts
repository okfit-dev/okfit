/**
 * @module-tag e2e
 */

// `okfit bundles`, `bundles mount` and `bundles update`: listing and mounting checkouts, names and exit codes, and
// what `context` says about them.
// Real git and `file://` remotes; the isolation is described in `./utils/bundles.ts`.

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { BundlesEnvelope } from "@okfit/engine";
import { Effect, Schema } from "effect";
import { makeRemote } from "../utils/remotes.js";
import { linesOf, remoteFiles, remotesDir, sandboxOf, writeConsumer } from "./utils/bundles.js";
import { snapshot } from "./utils/escape.js";
import type { Sandbox } from "./utils/fixtures.js";
import { checkoutState, envelopeOf, git, run } from "./utils/mounts.js";
import { note } from "./utils/set.js";

describe("okfit bundles: a fresh consumer with a submodule and a local clone", () => {
	it.effect("lists both missing, mounts them, and leaves the consumer's index as git would", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const shared = yield* makeRemote(remotesDir(sandbox), remoteFiles("patterns"), { name: "shared" });
			const priv = yield* makeRemote(remotesDir(sandbox), remoteFiles("plan"), { name: "private" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "shared", url: shared.url, path: "bundles/shared", kind: "submodule", purpose: "Shared patterns" },
					{ name: "private", url: priv.url, path: "private", kind: "clone", local: true },
				]),
			);
			const head = git(sandbox.cwd, ["rev-parse", "HEAD"]);

			const list = yield* run(sandbox, ["bundles"]);
			assert.strictEqual(list.exitCode, 0, list.stderr);
			assert.deepStrictEqual(linesOf(list.stdout), [
				"private  github.com/acme/private  private  clone  read-write  (local config)",
				"  missing",
				"shared  github.com/acme/shared  bundles/shared  submodule  read-write",
				"  missing",
				"  purpose: Shared patterns",
			]);
			// the list changed nothing
			assert.strictEqual(git(sandbox.cwd, ["status", "--porcelain"]), "");

			const mount = yield* run(sandbox, ["bundles", "mount"]);
			assert.strictEqual(mount.exitCode, 0, mount.stderr);
			assert.deepStrictEqual(linesOf(mount.stdout), [
				"cloned private",
				// a clone just made is current by construction, so no `as last fetched`
				"private  github.com/acme/private  private  clone  read-write  (local config)",
				"  present, up to date with origin/main",
				"  bundles: plan (present)",
				"mounted shared (added)",
				"shared  github.com/acme/shared  bundles/shared  submodule  read-write",
				"  present, up to date with origin/main, new pin staged, not committed",
				"  bundles: patterns (present)",
				"  purpose: Shared patterns",
			]);

			// validate sees the mounted bundles
			const validate = yield* run(sandbox, ["validate", "--format", "json"]);
			const bundles = (
				JSON.parse(validate.stdout) as { readonly bundles: ReadonlyArray<{ name: string; state: string }> }
			).bundles;
			assert.deepStrictEqual(bundles.map((b) => [b.name, b.state]).sort(), [
				["okf", "present"],
				["patterns", "present"],
				["plan", "present"],
			]);

			// the newly added submodule is staged (.gitmodules and the gitlink); the clone path is excluded; nothing committed
			assert.deepStrictEqual(linesOf(git(sandbox.cwd, ["status", "--porcelain"])), [
				"A  .gitmodules",
				"A  bundles/shared",
			]);
			assert.strictEqual(git(sandbox.cwd, ["rev-parse", "HEAD"]), head);
		}),
	);

	it.effect(
		"mount leaves the pin, --fetch says the pin is behind by 1, update stages the new gitlink and commits nothing",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				const shared = yield* makeRemote(remotesDir(sandbox), remoteFiles("patterns"), { name: "shared" });
				yield* Effect.promise(() =>
					writeConsumer(sandbox, [{ name: "shared", url: shared.url, path: "bundles/shared", kind: "submodule" }]),
				);
				assert.strictEqual((yield* run(sandbox, ["bundles", "mount"])).exitCode, 0);
				// the consumer commits what a person would: the submodule and its pin
				git(sandbox.cwd, ["commit", "-qm", "add shared"]);
				const pin = git(sandbox.cwd, ["rev-parse", "HEAD:bundles/shared"]);
				assert.strictEqual(pin, shared.seedHead);

				const next = yield* shared.push({ "patterns/b.md": note() }, "second");
				const consumerHead = git(sandbox.cwd, ["rev-parse", "HEAD"]);

				// mount never moves a submodule off its pinned commit
				const mounted = yield* run(sandbox, ["bundles", "mount"]);
				assert.strictEqual(mounted.exitCode, 0, mounted.stderr);
				assert.strictEqual(git(join(sandbox.cwd, "bundles", "shared"), ["rev-parse", "HEAD"]), pin);
				assert.strictEqual(git(sandbox.cwd, ["status", "--porcelain"]), "");

				// nothing fetched the submodule since the remote moved: the plain list is as last fetched, and says so
				const plain = yield* run(sandbox, ["bundles"]);
				assert.include(linesOf(plain.stdout), "  present, up to date with origin/main as last fetched");

				const fetched = yield* run(sandbox, ["bundles", "--fetch"]);
				assert.strictEqual(fetched.exitCode, 0, fetched.stderr);
				assert.include(linesOf(fetched.stdout), "  present, pinned commit is behind origin/main by 1");
				const asJson = envelopeOf(yield* run(sandbox, ["bundles", "--fetch", "--format", "json"]));
				assert.strictEqual(asJson.checkouts[0]?.git?.behind, 1);
				assert.deepStrictEqual(asJson.checkouts[0]?.git?.pin, { commit: pin, moved: false });

				const updated = yield* run(sandbox, ["bundles", "update"]);
				assert.strictEqual(updated.exitCode, 0, updated.stderr);
				assert.strictEqual(linesOf(updated.stdout)[0], "updated shared (pin moved; staged, not committed)");
				assert.include(
					linesOf(updated.stdout),
					"  present, up to date with origin/main, new pin staged, not committed",
				);
				// the staged pin shows in the list afterwards, with the counts as last fetched
				const after = yield* run(sandbox, ["bundles"]);
				assert.include(
					linesOf(after.stdout),
					"  present, up to date with origin/main as last fetched, new pin staged, not committed",
				);
				assert.strictEqual(git(join(sandbox.cwd, "bundles", "shared"), ["rev-parse", "HEAD"]), next);
				// the new gitlink is staged and nothing was committed
				assert.strictEqual(git(sandbox.cwd, ["rev-parse", ":bundles/shared"]), next);
				assert.strictEqual(git(sandbox.cwd, ["status", "--porcelain"]), "M  bundles/shared");
				assert.strictEqual(git(sandbox.cwd, ["rev-parse", "HEAD"]), consumerHead);
				assert.strictEqual(git(sandbox.cwd, ["log", "--format=%H"]).split("\n").length, 2);
			}),
	);

	it.effect(
		"--format json for the list, mount and update decodes through BundlesEnvelope with the right exit_code",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				const shared = yield* makeRemote(remotesDir(sandbox), remoteFiles("patterns"), { name: "shared" });
				yield* Effect.promise(() =>
					writeConsumer(sandbox, [{ name: "shared", url: shared.url, path: "bundles/shared", kind: "submodule" }]),
				);
				for (const [args, command] of [
					[["bundles"], "bundles"],
					[["bundles", "mount"], "bundles mount"],
					[["bundles", "update"], "bundles update"],
				] as const) {
					const result = yield* run(sandbox, [...args, "--format", "json"]);
					assert.strictEqual(result.exitCode, 0, `${command}: ${result.stderr}`);
					// the whole of stdout is one JSON line
					assert.strictEqual(result.stdout.trimEnd().split("\n").length, 1, command);
					const envelope = Schema.decodeUnknownSync(BundlesEnvelope)(JSON.parse(result.stdout));
					assert.strictEqual(envelope.command, command);
					assert.strictEqual(envelope.exit_code, 0);
					assert.strictEqual(envelope.project_root, sandbox.cwd);
					assert.deepStrictEqual(
						envelope.checkouts.map((c) => c.name),
						["shared"],
					);
				}
				// after the mount, each checkout's bundles and state are what is there now
				const after = envelopeOf(yield* run(sandbox, ["bundles", "update", "--format", "json"]));
				assert.deepStrictEqual(after.checkouts[0]?.bundles, [{ name: "patterns", state: "present" }]);
				assert.strictEqual(after.checkouts[0]?.state, "present");
				assert.strictEqual(after.checkouts[0]?.action, "unchanged");
			}),
	);
});

describe("okfit bundles update: local work is never discarded", () => {
	it.effect("a dirty clone and an ahead clone are skipped with their reason and stay byte-identical", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const dirty = yield* makeRemote(remotesDir(sandbox), remoteFiles("dirty"), { name: "dirty" });
			const ahead = yield* makeRemote(remotesDir(sandbox), remoteFiles("ahead"), { name: "ahead" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "dirty", url: dirty.url, path: "co/dirty", kind: "clone" },
					{ name: "ahead", url: ahead.url, path: "co/ahead", kind: "clone" },
				]),
			);
			assert.strictEqual((yield* run(sandbox, ["bundles", "mount"])).exitCode, 0);
			const dirtyDir = join(sandbox.cwd, "co", "dirty");
			const aheadDir = join(sandbox.cwd, "co", "ahead");
			yield* Effect.promise(() => writeFile(join(dirtyDir, "dirty", "a.md"), note("title_extra: x\n")));
			git(aheadDir, ["config", "user.name", "T"]);
			git(aheadDir, ["config", "user.email", "t@example.com"]);
			yield* Effect.promise(() => writeFile(join(aheadDir, "ahead", "local.md"), note()));
			git(aheadDir, ["add", "-A"]);
			git(aheadDir, ["commit", "-qm", "local"]);
			// the remote moved for the dirty one, so a fast-forward would be possible were it clean
			yield* dirty.push({ "dirty/new.md": note() }, "second");

			const before = {
				dirty: yield* Effect.promise(() => checkoutState(dirtyDir)),
				ahead: yield* Effect.promise(() => checkoutState(aheadDir)),
			};
			const updated = yield* run(sandbox, ["bundles", "update"]);
			assert.strictEqual(updated.exitCode, 0, updated.stderr);
			const lines = linesOf(updated.stdout);
			assert.include(lines, "skipped ahead: local commits the remote does not have");
			const skipDirty = lines.find((line) => line.startsWith("skipped dirty:"));
			assert.isDefined(skipDirty);
			assert.include(skipDirty, "uncommitted changes");
			assert.include(skipDirty, "dirty/a.md");
			assert.include(lines, "  present, up to date with origin/main as last fetched, uncommitted changes: dirty/a.md");
			// ahead is only known after the fetch `update` ran before it skipped, so its count is current; the dirty one was
			// skipped before any fetch, so its count is as last fetched
			assert.include(lines, "  present, 1 ahead of origin/main");

			assert.deepStrictEqual(yield* Effect.promise(() => checkoutState(dirtyDir)), before.dirty);
			assert.deepStrictEqual(yield* Effect.promise(() => checkoutState(aheadDir)), before.ahead);

			const asJson = envelopeOf(yield* run(sandbox, ["bundles", "update", "--format", "json"]));
			assert.strictEqual(asJson.exit_code, 0);
			assert.deepStrictEqual(
				asJson.checkouts.map((c) => [c.name, c.action, c.reason]),
				[
					["dirty", "skipped", "dirty"],
					["ahead", "skipped", "ahead"],
				],
			);
		}),
	);
});

describe("okfit bundles: names and exit codes", () => {
	it.effect("an unknown name is exit 64 and lists the declared names, in text and in JSON", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const a = yield* makeRemote(remotesDir(sandbox), remoteFiles("a"), { name: "a" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "alpha", url: a.url, path: "co/alpha", kind: "clone" },
					{ name: "beta", url: a.url, path: "co/beta", kind: "clone" },
				]),
			);
			for (const args of [
				["bundles", "nope"],
				["bundles", "mount", "nope"],
				["bundles", "update", "alpha", "nope"],
			]) {
				const text = yield* run(sandbox, args);
				assert.strictEqual(text.exitCode, 64, args.join(" "));
				assert.strictEqual(text.stdout, "", args.join(" "));
				assert.include(text.stderr, 'error: unknown checkout "nope"; declared: alpha, beta');
				const json = yield* run(sandbox, [...args, "--format", "json"]);
				assert.strictEqual(json.exitCode, 64, args.join(" "));
				const envelope = JSON.parse(json.stdout) as { exit_code: number; error: { tag: string; message: string } };
				assert.strictEqual(envelope.exit_code, 64);
				assert.strictEqual(envelope.error.tag, "UnknownCheckoutError");
				assert.include(envelope.error.message, "declared: alpha, beta");
			}
			// nothing was cloned by the refused request
			const status = yield* run(sandbox, ["bundles", "--format", "json"]);
			assert.deepStrictEqual(
				envelopeOf(status).checkouts.map((c) => c.state),
				["missing", "missing"],
			);
		}),
	);

	it.effect(
		"a submodule outside the project is a config error (64) for mount, and a named invalid row (64) for the list",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				const a = yield* makeRemote(remotesDir(sandbox), remoteFiles("a"), { name: "a" });
				yield* Effect.promise(() =>
					writeConsumer(sandbox, [
						{ name: "outer", url: a.url, path: "../outer-sub", kind: "submodule" },
						{ name: "fine", url: a.url, path: "co/fine", kind: "clone" },
					]),
				);
				const mount = yield* run(sandbox, ["bundles", "mount", "outer"]);
				assert.strictEqual(mount.exitCode, 64, mount.stderr);
				assert.include(mount.stderr, "outside the project root");
				const json = yield* run(sandbox, ["bundles", "mount", "outer", "--format", "json"]);
				assert.strictEqual(json.exitCode, 64);
				assert.strictEqual((JSON.parse(json.stdout) as { exit_code: number }).exit_code, 64);
				// the checkout that was not named is not blocked by the one that is misconfigured
				const fine = yield* run(sandbox, ["bundles", "mount", "fine"]);
				assert.strictEqual(fine.exitCode, 0, fine.stderr);

				// the list reports the row instead; naming an invalid checkout is exit 1, naming none is 0
				const all = yield* run(sandbox, ["bundles"]);
				assert.strictEqual(all.exitCode, 0, all.stderr);
				assert.isTrue(
					linesOf(all.stdout).some((line) => line.startsWith("  invalid: ")),
					all.stdout,
				);
				const named = yield* run(sandbox, ["bundles", "outer"]);
				assert.strictEqual(named.exitCode, 64, named.stderr);
				assert.include(
					linesOf(named.stderr),
					"error: 1 checkout(s) cannot be used as declared: outer; fix the config (see the invalid rows above)",
				);
				const namedJson = yield* run(sandbox, ["bundles", "outer", "--format", "json"]);
				assert.strictEqual(namedJson.exitCode, 64);
				const envelope = envelopeOf(namedJson);
				assert.strictEqual(envelope.exit_code, 64);
				assert.strictEqual(envelope.checkouts[0]?.state, "invalid");
				assert.strictEqual(envelope.checkouts[0]?.reason, "config");
			}),
	);
});

describe("okfit bundles: a checkout named like a subcommand", () => {
	it.effect("is addressed after `--`; without it the word is the subcommand", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const remote = yield* makeRemote(remotesDir(sandbox), remoteFiles("mine"), { name: "mount" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [{ name: "mount", url: remote.url, path: "co/mount", kind: "clone" }]),
			);
			const listed = yield* run(sandbox, ["bundles", "--", "mount"]);
			assert.strictEqual(listed.exitCode, 0, listed.stderr);
			assert.deepStrictEqual(linesOf(listed.stdout), [
				"mount  github.com/acme/mount  co/mount  clone  read-write",
				"  missing",
			]);
			// the subcommand: it mounts, and prints an outcome line the list never does
			const mounted = yield* run(sandbox, ["bundles", "mount"]);
			assert.strictEqual(mounted.exitCode, 0, mounted.stderr);
			assert.strictEqual(linesOf(mounted.stdout)[0], "cloned mount");
			// and after `--` the subcommand can still name it
			const named = yield* run(sandbox, ["bundles", "update", "--", "mount"]);
			assert.strictEqual(named.exitCode, 0, named.stderr);
			assert.strictEqual(linesOf(named.stdout)[0], "unchanged mount");
		}),
	);
});

describe("okfit bundles: no checkouts", () => {
	it.effect("a project with one bundle and no checkouts prints `no checkouts declared`, exits 0 and runs no git", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			yield* Effect.promise(() => writeConsumer(sandbox, []));
			for (const args of [["bundles"], ["bundles", "--fetch"], ["bundles", "mount"], ["bundles", "update"]]) {
				const result = yield* run(sandbox, args);
				assert.strictEqual(result.exitCode, 0, `${args.join(" ")}: ${result.stderr}`);
				assert.strictEqual(result.stdout, "no checkouts declared\n");
				const json = envelopeOf(yield* run(sandbox, [...args, "--format", "json"]));
				assert.deepStrictEqual(json.checkouts, []);
				assert.strictEqual(json.exit_code, 0);
			}
		}),
	);

	it.effect("a config with no bundle of its own (a knowledge repository's root) works the same", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			yield* Effect.promise(() =>
				writeFile(
					join(sandbox.cwd, "okfit.toml"),
					'repo = "acme/knowledge"\n\n[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
				),
			);
			git(sandbox.cwd, ["init", "-q", "-b", "main"]);
			const result = yield* run(sandbox, ["bundles"]);
			assert.strictEqual(result.exitCode, 0, result.stderr);
			assert.strictEqual(result.stdout, "no checkouts declared\n");
		}),
	);

	it.effect("a project's own checkout-less state is not touched by a named request", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			yield* Effect.promise(() => writeConsumer(sandbox, []));
			const result = yield* run(sandbox, ["bundles", "mount", "x"]);
			assert.strictEqual(result.exitCode, 64);
			assert.include(result.stderr, 'unknown checkout "x"; declared: none');
		}),
	);
});

describe("okfit context: the checkouts agree with okfit bundles", () => {
	const contextOf = (sandbox: Sandbox) =>
		Effect.gen(function* () {
			const out = yield* run(sandbox, ["context", "--format", "json"]);
			assert.strictEqual(out.exitCode, 0, out.stderr);
			return JSON.parse(out.stdout) as {
				checkouts: ReadonlyArray<{ name: string; state: string; blocked?: string }>;
			};
		});

	it.effect("a leftover module directory is not-mounted and blocked, as `bundles` skips it", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const shared = yield* makeRemote(remotesDir(sandbox), remoteFiles("patterns"), { name: "shared" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [{ name: "shared", url: shared.url, path: "bundles/shared", kind: "submodule" }]),
			);
			assert.strictEqual((yield* run(sandbox, ["bundles", "mount"])).exitCode, 0);
			git(sandbox.cwd, ["commit", "-qm", "mount shared"]);
			git(sandbox.cwd, ["submodule", "deinit", "-q", "-f", "--", "bundles/shared"]);
			const context = yield* contextOf(sandbox);
			assert.deepStrictEqual(
				context.checkouts.map((c) => [c.name, c.state, c.blocked]),
				[["shared", "not-mounted", "leftover-module"]],
			);
			const mount = yield* run(sandbox, ["bundles", "mount"]);
			assert.include(mount.stdout, "skipped shared: a git directory is left over");
			const human = yield* run(sandbox, ["context"]);
			assert.include(human.stdout, "mount will skip it: a git directory is left over");
		}),
	);

	it.effect("a submodule the local file moves is invalid and blocked, not present", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const shared = yield* makeRemote(remotesDir(sandbox), remoteFiles("patterns"), { name: "shared" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [{ name: "shared", url: shared.url, path: "bundles/shared", kind: "submodule" }]),
			);
			assert.strictEqual((yield* run(sandbox, ["bundles", "mount"])).exitCode, 0);
			yield* Effect.promise(() =>
				writeFile(join(sandbox.cwd, "okfit.local.toml"), '[checkouts.shared]\npath = "bundles/other"\n'),
			);
			const context = yield* contextOf(sandbox);
			assert.deepStrictEqual(
				context.checkouts.map((c) => [c.name, c.state, c.blocked]),
				[["shared", "invalid", "config"]],
			);
			const list = envelopeOf(yield* run(sandbox, ["bundles", "--format", "json"]));
			assert.strictEqual(list.checkouts[0]?.state, "invalid");
		}),
	);
});

describe("okfit bundles update: something that is not mounted", () => {
	it.effect("says `not mounted` with what to run, exits 0 and writes nothing", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const a = yield* makeRemote(remotesDir(sandbox), remoteFiles("a"), { name: "a" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [{ name: "alpha", url: a.url, path: "co/alpha", kind: "clone" }]),
			);
			const before = yield* Effect.promise(() => snapshot(sandbox.cwd));
			const update = yield* run(sandbox, ["bundles", "update"]);
			assert.strictEqual(update.exitCode, 0, update.stderr);
			assert.deepStrictEqual(linesOf(update.stdout), [
				"skipped alpha: not mounted (run okfit bundles mount alpha)",
				"alpha  github.com/acme/alpha  co/alpha  clone  read-write",
				"  missing",
			]);
			assert.isFalse(existsSync(join(sandbox.cwd, "co", "alpha")));
			assert.deepStrictEqual(yield* Effect.promise(() => snapshot(sandbox.cwd)), before);
			const json = envelopeOf(yield* run(sandbox, ["bundles", "update", "--format", "json"]));
			assert.strictEqual(json.exit_code, 0);
			assert.strictEqual(json.checkouts[0]?.reason, "not-mounted");
			assert.strictEqual(json.checkouts[0]?.action, "skipped");
			// control: a directory of other things is still the other reason, with its own words
			yield* Effect.promise(async () => {
				await mkdir(join(sandbox.cwd, "co", "alpha"), { recursive: true });
				await writeFile(join(sandbox.cwd, "co", "alpha", "mine.md"), "mine");
			});
			const other = yield* run(sandbox, ["bundles", "update"]);
			assert.strictEqual(other.exitCode, 0, other.stderr);
			assert.include(other.stdout, "skipped alpha: the directory exists but is not a git repository");
		}),
	);
});

describe("okfit bundles: a checkout with no commits", () => {
	it.effect("reads `no commits yet`", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const a = yield* makeRemote(remotesDir(sandbox), remoteFiles("a"), { name: "a" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [{ name: "alpha", url: a.url, path: "co/alpha", kind: "clone" }]),
			);
			yield* Effect.promise(() => mkdir(join(sandbox.cwd, "co", "alpha"), { recursive: true }));
			git(join(sandbox.cwd, "co", "alpha"), ["init", "-q", "-b", "main"]);
			const list = yield* run(sandbox, ["bundles"]);
			assert.strictEqual(list.exitCode, 0, list.stderr);
			assert.include(linesOf(list.stdout), "  present, no commits yet");
		}),
	);
});

describe("okfit: prototype-named keys in the config are ordinary names", () => {
	const tables: ReadonlyArray<readonly [string, string, string]> = [
		["checkout", "constructor", '[checkouts.constructor]\nrepo = "o/r"\npath = "x"\n'],
		["checkout", "prototype", '[checkouts.prototype]\nrepo = "o/r"\npath = "x"\n'],
		["bundle", "prototype", '[bundles.prototype]\npath = "x"\n'],
		["reference", "constructor", '[references.constructor]\nrepo = "o/r"\n'],
		["tag", "prototype", '[tags.prototype]\ndescription = "d"\n'],
	];
	for (const [kind, name, table] of tables) {
		it.effect(`${kind} ${name}: accepted by bundles and validate (never exit 64), with and without a local file`, () =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxOf();
				yield* Effect.promise(async () => {
					await mkdir(join(sandbox.cwd, "okf"), { recursive: true });
					await writeFile(join(sandbox.cwd, "okf", "index.md"), "# Index\n");
					await writeFile(join(sandbox.cwd, "okfit.toml"), `[bundle]\npath = "okf"\nprofile = "none"\n\n${table}`);
				});
				for (const withLocal of [false, true]) {
					if (withLocal) yield* Effect.promise(() => writeFile(join(sandbox.cwd, "okfit.local.toml"), ""));
					for (const args of [["bundles"], ["validate"], ["bundles", "--format", "json"]]) {
						const result = yield* run(sandbox, args);
						const what = `${args.join(" ")} (local file: ${String(withLocal)})`;
						assert.notStrictEqual(result.exitCode, 64, `${what}: ${result.stderr}`);
						assert.notInclude(result.stderr, "cannot be used for", what);
						if (kind === "checkout" && args.includes("json")) {
							const envelope = JSON.parse(result.stdout) as { checkouts: ReadonlyArray<{ name: string }> };
							assert.deepStrictEqual(
								envelope.checkouts.map((c) => c.name),
								[name],
								what,
							);
						}
					}
				}
			}),
		);
	}
});
