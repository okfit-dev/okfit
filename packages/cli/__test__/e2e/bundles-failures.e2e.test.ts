/**
 * @module-tag e2e
 */

// `okfit bundles`, `bundles mount` and `bundles update` when something is wrong: a remote that is gone, a checkout
// that cannot be mounted, a set that cannot exist, a git failure.
// Real git and `file://` remotes; the isolation is described in `./utils/bundles.ts`.

import { existsSync } from "node:fs";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeRemote } from "../utils/remotes.js";
import { linesOf, remoteFiles, remotesDir, sandboxOf, writeConsumer } from "./utils/bundles.js";
import { snapshot } from "./utils/escape.js";
import type { Sandbox } from "./utils/fixtures.js";
import { envelopeOf, git, run } from "./utils/mounts.js";
import { OWN_CONFIG, note } from "./utils/set.js";

describe("okfit bundles mount: a remote that is gone", () => {
	it.effect("exits 0 with `unavailable` and still mounts the other checkout", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const gone = yield* makeRemote(remotesDir(sandbox), remoteFiles("gone"), { name: "gone" });
			const ok = yield* makeRemote(remotesDir(sandbox), remoteFiles("ok"), { name: "ok" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "gone", url: gone.url, path: "co/gone", kind: "clone" },
					{ name: "ok", url: ok.url, path: "co/ok", kind: "clone" },
				]),
			);
			yield* Effect.promise(() => rm(gone.path, { recursive: true, force: true }));

			const mount = yield* run(sandbox, ["bundles", "mount"]);
			assert.strictEqual(mount.exitCode, 0, mount.stderr);
			const lines = linesOf(mount.stdout);
			assert.isTrue(
				lines.some((line) => line.startsWith("unavailable gone: ")),
				mount.stdout,
			);
			assert.include(lines, "cloned ok");
			assert.include(lines, "  unavailable");
			assert.strictEqual(lines.filter((line) => line.includes("fatal:")).length, 1, "git's line once");
			assert.strictEqual(git(join(sandbox.cwd, "co", "ok"), ["rev-parse", "--is-inside-work-tree"]), "true");

			const asJson = envelopeOf(yield* run(sandbox, ["bundles", "mount", "--format", "json"]));
			assert.strictEqual(asJson.exit_code, 0);
			assert.deepStrictEqual(
				asJson.checkouts.map((c) => [c.name, c.state]),
				[
					["gone", "unavailable"],
					["ok", "present"],
				],
			);
			assert.strictEqual(asJson.checkouts[0]?.action, "unavailable");
		}),
	);
});

describe("okfit bundles: output that must not mislead", () => {
	it.effect("--fetch against a remote that is gone says so, keeps exit 0 and reports the counts as last fetched", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const gone = yield* makeRemote(remotesDir(sandbox), remoteFiles("gone"), { name: "gone" });
			const ok = yield* makeRemote(remotesDir(sandbox), remoteFiles("ok"), { name: "ok" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "gone", url: gone.url, path: "co/gone", kind: "clone" },
					{ name: "ok", url: ok.url, path: "co/ok", kind: "clone" },
				]),
			);
			assert.strictEqual((yield* run(sandbox, ["bundles", "mount"])).exitCode, 0);
			yield* Effect.promise(() => rm(gone.path, { recursive: true, force: true }));

			// control: the reachable checkout fetches and is current
			const text = yield* run(sandbox, ["bundles", "--fetch"]);
			assert.strictEqual(text.exitCode, 0, text.stderr);
			const lines = linesOf(text.stdout);
			assert.isTrue(
				lines.some(
					(line) => line.startsWith("  could not reach the remote: ") && line.endsWith("(counts are as last fetched)"),
				),
				text.stdout,
			);
			assert.include(lines, "  present, up to date with origin/main as last fetched");
			assert.include(lines, "  present, up to date with origin/main");

			const json = envelopeOf(yield* run(sandbox, ["bundles", "--fetch", "--format", "json"]));
			assert.strictEqual(json.exit_code, 0);
			const [goneRow, okRow] = json.checkouts;
			assert.isString(goneRow?.git?.fetch_problem);
			assert.isUndefined(goneRow?.git?.fetched_now);
			assert.isUndefined(okRow?.git?.fetch_problem);
			assert.strictEqual(okRow?.git?.fetched_now, true);
			// without --fetch nothing is attempted, so nothing is a problem
			const plain = envelopeOf(yield* run(sandbox, ["bundles", "--format", "json"]));
			assert.isUndefined(plain.checkouts[0]?.git?.fetch_problem);
			assert.isUndefined(plain.checkouts[1]?.git?.fetched_now);
		}),
	);

	it.effect("names a clone on another branch and a detached clone, which `update` will skip", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const a = yield* makeRemote(remotesDir(sandbox), remoteFiles("a"), { name: "a" });
			const b = yield* makeRemote(remotesDir(sandbox), remoteFiles("b"), { name: "b" });
			const c = yield* makeRemote(remotesDir(sandbox), remoteFiles("c"), { name: "c" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "healthy", url: a.url, path: "co/healthy", kind: "clone" },
					{ name: "side", url: b.url, path: "co/side", kind: "clone" },
					{ name: "loose", url: c.url, path: "co/loose", kind: "clone" },
				]),
			);
			assert.strictEqual((yield* run(sandbox, ["bundles", "mount"])).exitCode, 0);
			git(join(sandbox.cwd, "co", "side"), ["checkout", "-q", "-b", "side"]);
			const loose = join(sandbox.cwd, "co", "loose");
			git(loose, ["checkout", "-q", "--detach"]);
			const head7 = git(loose, ["rev-parse", "HEAD"]).slice(0, 7);

			const list = yield* run(sandbox, ["bundles"]);
			assert.strictEqual(list.exitCode, 0, list.stderr);
			const lines = linesOf(list.stdout);
			// the healthy clone reads as it always did; the other two say where they are
			assert.include(lines, "  present, up to date with origin/main as last fetched");
			assert.include(lines, "  present, on branch side (follows main), up to date with origin/main as last fetched");
			assert.include(lines, `  present, detached at ${head7}, up to date with origin/main as last fetched`);
			const update = yield* run(sandbox, ["bundles", "update"]);
			assert.include(update.stdout, "skipped side: it is on a branch other than the one it follows");
			assert.include(update.stdout, "skipped loose: HEAD is detached");
		}),
	);
});

describe("okfit bundles: a checkout that can never be mounted as declared (invalid) fails mount and update with 64", () => {
	/**
	 * `inner` is declared at `bundles/outer/inner`, a path through a link stored in the unmanaged checkout `outer`: its
	 * row is `invalid`. `ok` is a valid clone; with `withBad`, `bad` is a mounted clone whose remote then advertises a ref
	 * that names no object, so a fetch in it is a git failure row.
	 */
	const layout = (options: { readonly withBad: boolean; readonly mountOk: boolean }) =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const outside = join(dirname(sandbox.cwd), "outside");
			const ok = yield* makeRemote(remotesDir(sandbox), remoteFiles("ok"), { name: "ok" });
			const inner = yield* makeRemote(remotesDir(sandbox), remoteFiles("inner"), { name: "inner" });
			const bad = yield* makeRemote(remotesDir(sandbox), remoteFiles("bad"), { name: "bad" });
			yield* Effect.promise(async () => {
				await mkdir(join(sandbox.cwd, "bundles", "outer"), { recursive: true });
				await writeFile(join(sandbox.cwd, "bundles", "outer", "README.md"), "# outer\n");
				git(dirname(sandbox.cwd), ["clone", "-q", inner.url, outside]);
				await symlink("../../../outside", join(sandbox.cwd, "bundles", "outer", "inner"));
			});
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "outer", url: "file:///nowhere/outer.git", path: "bundles/outer", kind: "path" },
					{ name: "inner", url: inner.url, path: "bundles/outer/inner", kind: "clone" },
					{ name: "ok", url: ok.url, path: "co/ok", kind: "clone" },
					...(options.withBad ? [{ name: "bad", url: bad.url, path: "co/bad", kind: "clone" as const }] : []),
				]),
			);
			if (options.mountOk) assert.strictEqual((yield* run(sandbox, ["bundles", "mount", "ok"])).exitCode, 0);
			if (options.withBad) {
				assert.strictEqual((yield* run(sandbox, ["bundles", "mount", "bad"])).exitCode, 0);
				yield* Effect.promise(() =>
					writeFile(join(bad.path, "refs", "heads", "main"), "0000000000000000000000000000000000000001\n"),
				);
			}
			return { sandbox, outside };
		});

	const CONFIG_LINE =
		"error: 1 checkout(s) cannot be mounted as declared: inner; fix the config (see the invalid rows above)";

	it.effect("mount, unnamed: the valid checkout is cloned, the invalid row prints, exit 64 and the stderr line", () =>
		Effect.gen(function* () {
			const { sandbox, outside } = yield* layout({ withBad: false, mountOk: false });
			const before = yield* Effect.promise(() => snapshot(outside));
			const text = yield* run(sandbox, ["bundles", "mount"]);
			assert.strictEqual(text.exitCode, 64, text.stderr);
			assert.include(linesOf(text.stdout), "cloned ok");
			assert.isTrue(
				linesOf(text.stdout).some((line) => line.startsWith("  invalid: ")),
				text.stdout,
			);
			assert.include(linesOf(text.stderr), CONFIG_LINE);
			assert.isTrue(existsSync(join(sandbox.cwd, "co", "ok", ".git")), "the valid checkout was mounted");
			assert.deepStrictEqual(yield* Effect.promise(() => snapshot(outside)), before, "the outside is untouched");
			// once more as JSON: one document, exit_code 64 equal to the process exit, the rows and the message
			const json = yield* run(sandbox, ["bundles", "mount", "--format", "json"]);
			assert.strictEqual(json.exitCode, 64);
			assert.strictEqual(json.stdout.trimEnd().split("\n").length, 1);
			const envelope = envelopeOf(json);
			assert.strictEqual(envelope.exit_code, 64);
			assert.strictEqual(envelope.config_error, CONFIG_LINE.slice("error: ".length));
			assert.strictEqual(envelope.set_error, undefined);
			assert.deepStrictEqual(
				envelope.checkouts.filter((c) => c.state === "invalid").map((c) => c.name),
				["inner"],
			);
			assert.include(linesOf(json.stderr), CONFIG_LINE);
		}),
	);

	it.effect("mount, named invalid: 64 (it was 1); named valid while another is invalid: 0", () =>
		Effect.gen(function* () {
			const { sandbox } = yield* layout({ withBad: false, mountOk: false });
			const named = yield* run(sandbox, ["bundles", "mount", "inner"]);
			assert.strictEqual(named.exitCode, 64, named.stderr);
			assert.include(linesOf(named.stderr), CONFIG_LINE);
			assert.strictEqual(
				envelopeOf(yield* run(sandbox, ["bundles", "mount", "inner", "--format", "json"])).exit_code,
				64,
			);
			const valid = yield* run(sandbox, ["bundles", "mount", "ok"]);
			assert.strictEqual(valid.exitCode, 0, valid.stderr);
			assert.notInclude(valid.stderr, "cannot be mounted");
			const validJson = envelopeOf(yield* run(sandbox, ["bundles", "mount", "ok", "--format", "json"]));
			assert.strictEqual(validJson.exit_code, 0);
			assert.strictEqual(validJson.config_error, undefined);
		}),
	);

	it.effect("update: the same, unnamed 64, named invalid 64, named valid 0", () =>
		Effect.gen(function* () {
			const { sandbox } = yield* layout({ withBad: false, mountOk: true });
			const all = yield* run(sandbox, ["bundles", "update"]);
			assert.strictEqual(all.exitCode, 64, all.stderr);
			assert.include(linesOf(all.stdout), "unchanged ok");
			assert.include(linesOf(all.stderr), CONFIG_LINE);
			const named = yield* run(sandbox, ["bundles", "update", "inner"]);
			assert.strictEqual(named.exitCode, 64, named.stderr);
			assert.strictEqual(envelopeOf(yield* run(sandbox, ["bundles", "update", "--format", "json"])).exit_code, 64);
			const valid = yield* run(sandbox, ["bundles", "update", "ok"]);
			assert.strictEqual(valid.exitCode, 0, valid.stderr);
		}),
	);

	it.effect(
		"the list is unchanged unnamed (0, with or without --fetch); a named invalid row is 64; a named valid one 0",
		() =>
			Effect.gen(function* () {
				const { sandbox } = yield* layout({ withBad: false, mountOk: true });
				for (const args of [["bundles"], ["bundles", "--fetch"]]) {
					const list = yield* run(sandbox, args);
					assert.strictEqual(list.exitCode, 0, `${args.join(" ")}: ${list.stderr}`);
					assert.notInclude(list.stderr, "cannot be mounted");
					assert.isTrue(linesOf(list.stdout).some((line) => line.startsWith("  invalid: ")));
				}
				for (const args of [
					["bundles", "inner"],
					["bundles", "--fetch", "inner"],
				]) {
					const named = yield* run(sandbox, args);
					assert.strictEqual(named.exitCode, 64, `${args.join(" ")}: ${named.stderr}`);
					assert.include(
						linesOf(named.stderr),
						"error: 1 checkout(s) cannot be used as declared: inner; fix the config (see the invalid rows above)",
					);
					const namedJson = envelopeOf(yield* run(sandbox, [...args, "--format", "json"]));
					assert.strictEqual(namedJson.exit_code, 64);
				}
				const valid = yield* run(sandbox, ["bundles", "ok"]);
				assert.strictEqual(valid.exitCode, 0, valid.stderr);
				const json = envelopeOf(yield* run(sandbox, ["bundles", "--format", "json"]));
				assert.strictEqual(json.exit_code, 0);
				assert.strictEqual(json.config_error, undefined);
			}),
	);

	it.effect("an invalid row beside a git failure row: 64 wins, both rows print", () =>
		Effect.gen(function* () {
			const { sandbox } = yield* layout({ withBad: true, mountOk: true });
			for (const verb of ["mount", "update"] as const) {
				const out = yield* run(sandbox, ["bundles", verb]);
				assert.strictEqual(out.exitCode, 64, `${verb}: ${out.stderr}`);
				assert.isTrue(
					linesOf(out.stdout).some((line) => line.startsWith("failed bad: ")),
					out.stdout,
				);
				assert.isTrue(
					linesOf(out.stdout).some((line) => line.startsWith("  invalid: ")),
					out.stdout,
				);
				assert.include(linesOf(out.stderr), CONFIG_LINE);
				const json = envelopeOf(yield* run(sandbox, ["bundles", verb, "--format", "json"]));
				assert.strictEqual(json.exit_code, 64);
				assert.isDefined(json.checkouts.find((c) => c.name === "bad")?.error);
			}
			// the git failure alone (named) stays 1
			const alone = yield* run(sandbox, ["bundles", "update", "bad"]);
			assert.strictEqual(alone.exitCode, 1, alone.stderr);
			// the list: a named invalid row beside a named failing row under --fetch is 64, both rows printed
			const listed = yield* run(sandbox, ["bundles", "--fetch", "bad", "inner"]);
			assert.strictEqual(listed.exitCode, 64, listed.stderr);
			assert.isTrue(
				linesOf(listed.stdout).some((line) => line.startsWith("failed bad: ")),
				listed.stdout,
			);
			assert.isTrue(
				linesOf(listed.stdout).some((line) => line.startsWith("  invalid: ")),
				listed.stdout,
			);
		}),
	);
});

describe("okfit bundles: a set that cannot exist after the write", () => {
	/** Two remotes that each hold a bundle named `plan`: once both are mounted the set has a duplicate bundle name. */
	const twoPlans = (sandbox: Sandbox, second: Record<string, string> = remoteFiles("plan")) =>
		Effect.gen(function* () {
			const a = yield* makeRemote(remotesDir(sandbox), remoteFiles("plan"), { name: "alpha" });
			const b = yield* makeRemote(remotesDir(sandbox), second, { name: "beta" });
			return { a, b };
		});

	const DUPLICATE = 'bundle name "plan" is declared more than once';
	const TAIL = "the checkouts above were changed on disk; fix the config and run okfit bundles again";

	/** Two clones declared, each remote holding `plan`: unmounted, the set resolves. */
	const unmounted = () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const { a, b } = yield* twoPlans(sandbox);
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "alpha", url: a.url, path: "co/alpha", kind: "clone" },
					{ name: "beta", url: b.url, path: "co/beta", kind: "clone" },
				]),
			);
			return sandbox;
		});

	it.effect("mount: the write is reported, the resolve error follows on stderr, exit 64", () =>
		Effect.gen(function* () {
			const sandbox = yield* unmounted();
			// control: before the write the set resolves, and the list works
			const control = yield* run(sandbox, ["bundles"]);
			assert.strictEqual(control.exitCode, 0, control.stderr);

			const mount = yield* run(sandbox, ["bundles", "mount"]);
			assert.strictEqual(mount.exitCode, 64, mount.stderr);
			assert.deepStrictEqual(linesOf(mount.stdout), [
				"cloned alpha",
				"alpha  github.com/acme/alpha  co/alpha  clone  read-write",
				"  present, up to date with origin/main",
				"cloned beta",
				"beta  github.com/acme/beta  co/beta  clone  read-write",
				"  present, up to date with origin/main",
			]);
			const stderr = linesOf(mount.stderr);
			assert.isTrue(stderr[0]?.startsWith(`error: ${DUPLICATE}`), mount.stderr);
			assert.include(
				stderr,
				'hint: checkouts alpha and beta each hold a bundle named "plan"; set bundles = [...] on one of them to take only the bundles you want',
			);
			assert.strictEqual(stderr.at(-1), TAIL);
			// the checkouts really are on disk
			assert.strictEqual(git(join(sandbox.cwd, "co", "alpha"), ["rev-parse", "--is-inside-work-tree"]), "true");
			assert.strictEqual(git(join(sandbox.cwd, "co", "beta"), ["rev-parse", "--is-inside-work-tree"]), "true");

			// the list fails whole (slice 1's rule), with the same hint naming the two declarations
			const list = yield* run(sandbox, ["bundles"]);
			assert.strictEqual(list.exitCode, 64);
			assert.strictEqual(list.stdout, "");
			assert.isTrue(list.stderr.includes(DUPLICATE) && list.stderr.includes("hint: "), list.stderr);
			const listJson = yield* run(sandbox, ["bundles", "--format", "json"]);
			assert.strictEqual(listJson.exitCode, 64);
			assert.strictEqual((JSON.parse(listJson.stdout) as { exit_code: number }).exit_code, 64);
		}),
	);

	it.effect("mount --format json: the envelope of the write, with set_error and exit_code 64", () =>
		Effect.gen(function* () {
			const sandbox = yield* unmounted();
			const json = yield* run(sandbox, ["bundles", "mount", "--format", "json"]);
			assert.strictEqual(json.exitCode, 64, json.stderr);
			assert.strictEqual(json.stdout.trimEnd().split("\n").length, 1);
			const envelope = envelopeOf(json);
			assert.strictEqual(envelope.exit_code, 64);
			assert.include(envelope.set_error ?? "", DUPLICATE);
			assert.deepStrictEqual(
				envelope.checkouts.map((c) => [c.name, c.state, c.action, c.bundles.length]),
				[
					["alpha", "present", "cloned", 0],
					["beta", "present", "cloned", 0],
				],
			);
		}),
	);

	/** `alpha` mounted with `plan`; `beta` mounted with `other`, then its remote gains a `plan` bundle. */
	const brewing = () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const { a, b } = yield* twoPlans(sandbox, remoteFiles("other"));
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "alpha", url: a.url, path: "co/alpha", kind: "clone" },
					{ name: "beta", url: b.url, path: "co/beta", kind: "clone" },
				]),
			);
			assert.strictEqual((yield* run(sandbox, ["bundles", "mount"])).exitCode, 0);
			const next = yield* b.push(
				{ "plan/okfit.toml": OWN_CONFIG, "plan/index.md": "# Index\n", "plan/a.md": note() },
				"adds plan",
			);
			return { sandbox, next };
		});

	it.effect("update: a fast-forward that brings in the clashing bundle is still reported", () =>
		Effect.gen(function* () {
			const { sandbox, next } = yield* brewing();
			const update = yield* run(sandbox, ["bundles", "update"]);
			assert.strictEqual(update.exitCode, 64, update.stderr);
			assert.include(linesOf(update.stdout), "updated beta (fast-forwarded)");
			assert.include(linesOf(update.stdout), "unchanged alpha");
			assert.strictEqual(git(join(sandbox.cwd, "co", "beta"), ["rev-parse", "HEAD"]), next);
			const stderr = linesOf(update.stderr);
			assert.isTrue(stderr[0]?.startsWith(`error: ${DUPLICATE}`), update.stderr);
			assert.strictEqual(stderr.at(-1), TAIL);
		}),
	);

	it.effect("update --format json: set_error and exit_code 64 beside the fast-forward", () =>
		Effect.gen(function* () {
			const { sandbox } = yield* brewing();
			const json = yield* run(sandbox, ["bundles", "update", "--format", "json"]);
			assert.strictEqual(json.exitCode, 64, json.stderr);
			const envelope = envelopeOf(json);
			assert.strictEqual(envelope.exit_code, 64);
			assert.include(envelope.set_error ?? "", DUPLICATE);
			assert.strictEqual(envelope.checkouts.find((c) => c.name === "beta")?.action, "fast-forwarded");
		}),
	);

	it.effect("add: the `added` line, the mount's outcome and the error all print, exit 64", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const { a, b } = yield* twoPlans(sandbox);
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [{ name: "alpha", url: a.url, path: "co/alpha", kind: "clone" }]),
			);
			assert.strictEqual((yield* run(sandbox, ["bundles", "mount"])).exitCode, 0);

			const added = yield* run(sandbox, [
				"bundles",
				"add",
				"acme/beta",
				"--kind",
				"clone",
				"--path",
				"co/beta",
				"--url",
				b.url,
			]);
			assert.strictEqual(added.exitCode, 64, added.stderr);
			assert.deepStrictEqual(linesOf(added.stdout).slice(0, 2), ["added checkout beta to okfit.toml", "cloned beta"]);
			assert.isTrue(linesOf(added.stderr)[0]?.startsWith(`error: ${DUPLICATE}`), added.stderr);
			assert.strictEqual(linesOf(added.stderr).at(-1), TAIL);
			assert.strictEqual(git(join(sandbox.cwd, "co", "beta"), ["rev-parse", "--is-inside-work-tree"]), "true");
		}),
	);
});

describe("okfit bundles: a failure on one checkout is said in the text list", () => {
	/** A mounted clone whose remote now advertises a ref that names no object: a fetch fails as a git error, not a refusal. */
	const corrupt = () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxOf();
			const bad = yield* makeRemote(remotesDir(sandbox), remoteFiles("bad"), { name: "bad" });
			const ok = yield* makeRemote(remotesDir(sandbox), remoteFiles("ok"), { name: "ok" });
			yield* Effect.promise(() =>
				writeConsumer(sandbox, [
					{ name: "bad", url: bad.url, path: "co/bad", kind: "clone" },
					{ name: "ok", url: ok.url, path: "co/ok", kind: "clone" },
				]),
			);
			assert.strictEqual((yield* run(sandbox, ["bundles", "mount"])).exitCode, 0);
			yield* Effect.promise(() =>
				writeFile(join(bad.path, "refs", "heads", "main"), "0000000000000000000000000000000000000001\n"),
			);
			return sandbox;
		});

	it.effect(
		"`bundles --fetch` prints `failed <name>: <git's line>` above the row, exits 1, and the other row is still fine",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* corrupt();
				const list = yield* run(sandbox, ["bundles", "--fetch"]);
				assert.strictEqual(list.exitCode, 1, list.stderr);
				const lines = linesOf(list.stdout);
				const failed = lines.findIndex((line) => line.startsWith("failed bad: "));
				assert.isAtLeast(failed, 0, list.stdout);
				assert.include(lines[failed] ?? "", "fatal: git upload-pack: not our ref");
				assert.isTrue((lines[failed + 1] ?? "").startsWith("bad  github.com/acme/bad  co/bad  clone"), list.stdout);
				assert.isFalse(lines.some((line) => line.startsWith("failed ok")));
				assert.include(lines, "  present, up to date with origin/main");
				// control: without --fetch nothing is attempted, so nothing failed and the exit is 0
				const plain = yield* run(sandbox, ["bundles"]);
				assert.strictEqual(plain.exitCode, 0, plain.stderr);
				assert.isFalse(plain.stdout.includes("failed"));
				// and the JSON said so already
				const json = envelopeOf(yield* run(sandbox, ["bundles", "--fetch", "--format", "json"]));
				assert.strictEqual(json.exit_code, 1);
				assert.include(json.checkouts[0]?.error ?? "", "not our ref");
			}),
	);

	it.effect("`update` says the same line", () =>
		Effect.gen(function* () {
			const sandbox = yield* corrupt();
			const update = yield* run(sandbox, ["bundles", "update"]);
			assert.strictEqual(update.exitCode, 1, update.stderr);
			assert.isTrue(
				linesOf(update.stdout).some((line) => line.startsWith("failed bad: ")),
				update.stdout,
			);
			assert.include(linesOf(update.stdout), "unchanged ok");
		}),
	);
});
