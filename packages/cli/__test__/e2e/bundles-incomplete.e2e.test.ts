/**
 * @module-tag e2e
 */

// An update that would leave part of a pull request's change out, against the built bin: every command the refusal
// prints is run by a shell exactly as printed. GitHub is a preload the test owns (`utils/fakeGitHub.mjs`).

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { REASONS } from "@okfit/engine";
import { Effect } from "effect";
import { git, isolatedEnv } from "./utils/mounts.js";
import { BIN, SIBLINGS_IMPORT } from "./utils/okfit.js";
import { note } from "./utils/set.js";
import type { SettleSandbox } from "./utils/settle.js";
import { badEntry, settleSandbox, writeRecord } from "./utils/settle.js";

const FAKE_GITHUB = new URL("./utils/fakeGitHub.mjs", import.meta.url).href;
const ODD = 'alpha/it\'s a "note".md';
const TITLE = `Fix 'a' & "b" $(touch pwned)`;

/** The world's shell: `okfit` on its PATH is the built bin over the fake GitHub, and a command runs in the project. */
const shellOf = (world: SettleSandbox) => {
	const root = dirname(world.sandbox.cwd);
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	const quoted = [process.execPath, ...SIBLINGS_IMPORT, "--import", FAKE_GITHUB, BIN].map((word) => `'${word}'`);
	writeFileSync(join(bin, "okfit"), `#!/bin/sh\nexec ${quoted.join(" ")} "$@"\n`);
	chmodSync(join(bin, "okfit"), 0o755);
	const title = join(root, "title");
	writeFileSync(title, "Before");
	const env = isolatedEnv(world.sandbox, {
		PATH: `${bin}:${world.sandbox.env.PATH ?? ""}`,
		FORCE_COLOR: "0",
		GH_TOKEN: "placeholder-token",
		OKFIT_TEST_REMOTE: world.remote,
		OKFIT_TEST_PR_BRANCH: "okf/fix-a",
		OKFIT_TEST_PR_TITLE: title,
	});
	const sh = (command: string) => {
		const done = spawnSync("sh", ["-c", command], { cwd: world.sandbox.cwd, env, encoding: "utf8" });
		return { stdout: done.stdout, stderr: done.stderr, exitCode: done.status };
	};
	return { sh, title: () => readFileSync(title, "utf8") };
};

/** The pull request of fix-a changes `a.md` and adds {@link ODD}; it is marked, and the checkout holds only the first. */
const incomplete = (project: string) =>
	Effect.gen(function* () {
		const world = yield* settleSandbox("okfit-cli-incomplete-", project);
		const base = git(world.kb, ["rev-parse", "HEAD"]).trim();
		writeFileSync(join(world.kb, "alpha", "a.md"), note("", "More.\n"));
		writeFileSync(join(world.kb, ODD), note("", "Odd.\n"));
		git(world.kb, ["checkout", "-q", "--detach"]);
		git(world.kb, ["add", "-A"]);
		git(world.kb, ["commit", "-qm", "Edit for fix-a\n\nOkfit-Topic: fix-a\nOkfit-Branch: okf/fix-a"]);
		const pushed = git(world.kb, ["rev-parse", "HEAD"]).trim();
		git(world.kb, ["push", "-q", world.remote, "HEAD:refs/heads/okf/fix-a"]);
		git(world.kb, ["checkout", "-q", "main"]);
		assert.strictEqual(git(world.kb, ["rev-parse", "HEAD"]).trim(), base);
		writeFileSync(join(world.kb, "alpha", "a.md"), note("", "More.\n\nFixed.\n"));
		yield* writeRecord(world, [
			badEntry({
				branch: "okf/fix-a",
				pr: 1,
				paths: ["alpha/a.md", ODD],
				pushedCommit: pushed,
				state: "needs-resolution",
				reason: REASONS.conflict,
			}),
		]);
		return { world, ...shellOf(world) };
	});

const branchHolds = (world: SettleSandbox, path: string): string =>
	git(world.remote, ["show", `okf/fix-a:${path}`, "--"]);

/** The one command in `text` that starts with `start` and ends before `end`. */
const printed = (text: string, start: string, end: string): string => {
	const from = text.indexOf(start);
	assert.isAtLeast(from, 0, `${start} in ${text}`);
	const to = end === "" ? text.indexOf("\n", from) : text.indexOf(end, from);
	return text.slice(from, to < 0 ? undefined : to).trimEnd();
};

const quote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

describe("okfit bundles submit: a change that is not whole", () => {
	it.effect("the printed restore, run as printed, puts the file back, and the submit then goes out", () =>
		Effect.gen(function* () {
			const { world, sh, title } = yield* incomplete(`it's a "project"`);
			const submit = `okfit bundles submit kb --topic fix-a --title ${quote(TITLE)}`;
			const refused = sh(submit);
			assert.strictEqual(refused.exitCode, 64, refused.stdout + refused.stderr);
			assert.include(refused.stdout, "change-incomplete");
			assert.include(refused.stdout, `the pull request's change to ${ODD} is not in the checkout`);

			const restored = sh(printed(refused.stdout, "okfit bundles settle kb --restore", ","));
			assert.include(restored.stdout, `what the pull request changes is back in ${ODD}`, restored.stderr);
			assert.include(readFileSync(join(world.kb, ODD), "utf8"), "Odd.");

			const updated = sh(submit);
			assert.strictEqual(updated.exitCode, 0, updated.stdout + updated.stderr);
			assert.include(branchHolds(world, ODD), "Odd.");
			assert.include(branchHolds(world, "alpha/a.md"), "Fixed.");
			assert.strictEqual(title(), TITLE);
		}),
	);

	it.effect(
		"the printed --confirm-removed, run as printed, keeps the title and names every file, in both formats",
		() =>
			Effect.gen(function* () {
				for (const format of ["human", "json"]) {
					const { world, sh, title } = yield* incomplete("two words");
					const refused = sh(`okfit bundles submit kb --topic fix-a --title ${quote(TITLE)}`);
					const command = printed(refused.stdout, "okfit bundles submit kb --topic fix-a", "");
					assert.isTrue(command.endsWith("--confirm-removed"), command);
					const updated = sh(format === "json" ? `${command} --format json` : command);
					assert.strictEqual(updated.exitCode, 0, updated.stdout + updated.stderr);
					if (format === "json") {
						assert.deepStrictEqual(JSON.parse(updated.stdout).outcomes[0].removed, [ODD]);
					} else {
						assert.include(updated.stdout, `the pull request no longer changes, or changes less of: ${ODD}`);
					}
					assert.strictEqual(title(), TITLE);
					assert.include(branchHolds(world, "alpha/a.md"), "Fixed.");
					assert.throws(() => branchHolds(world, ODD));
				}
			}),
	);

	it.effect("the pushed commit gone for good: the printed drop, run as printed, leaves the files to a new submit", () =>
		Effect.gen(function* () {
			const { world, sh } = yield* incomplete("two words");
			git(world.kb, ["update-ref", "-d", "refs/remotes/origin/okf/fix-a"]);
			git(world.kb, ["reflog", "expire", "--expire=now", "--all"]);
			git(world.kb, ["-c", "gc.pruneExpire=now", "gc", "-q", "--prune=now"]);
			git(world.remote, ["update-ref", "-d", "refs/heads/okf/fix-a"]);
			const refs = git(world.remote, ["for-each-ref"]);
			const failed = sh("okfit bundles submit kb --topic fix-a --title T");
			assert.notStrictEqual(failed.exitCode, 0);
			assert.include(failed.stdout, "git no longer has the commit okfit pushed for fix-a", failed.stderr);
			assert.strictEqual(git(world.remote, ["for-each-ref"]), refs);
			const dropped = sh(printed(failed.stdout, "okfit bundles settle kb --drop", ","));
			assert.strictEqual(dropped.exitCode, 0, dropped.stdout + dropped.stderr);
			assert.include(readFileSync(join(world.kb, "alpha/a.md"), "utf8"), "Fixed.");
			const again = sh("okfit bundles submit kb --topic fix-a --title T --check");
			assert.strictEqual(again.exitCode, 0, again.stdout + again.stderr);
			assert.include(again.stdout, "would submit 1 file");
		}),
	);

	it.effect("a clean checkout names the restore beside the drop, and it works as printed", () =>
		Effect.gen(function* () {
			const { world, sh } = yield* incomplete("two words");
			git(world.kb, ["restore", "alpha/a.md"]);
			const open = sh("okfit bundles submit kb --topic fix-a --title T");
			const restored = sh(printed(open.stdout, "okfit bundles settle kb --restore", " puts back"));
			assert.include(restored.stdout, "alpha/a.md", open.stdout + restored.stderr);
			assert.include(readFileSync(join(world.kb, ODD), "utf8"), "Odd.");
			assert.include(readFileSync(join(world.kb, "alpha/a.md"), "utf8"), "More.");
		}),
	);
});
