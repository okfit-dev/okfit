// `okfit sync` runs from this repository's own pre-commit hook. Its reads of the project's work tree must not descend
// into a nested repository (a mounted checkout inside the project) and run that repository's own programs.

import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { OkfitConfig } from "@okfit/core";
import { DateTime, Effect, Layer } from "effect";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { runSync } from "../../src/sync/run.js";
import { unstagedPaths } from "../../src/sync/unstaged.js";
import { entryOf } from "../utils/entry.js";
import { git } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";

const live = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));

/** A project with a staged concept and a log, and a nested repository at `vendor/n` armed with a hook and an fsmonitor. */
const project = () => {
	const root = mkdtempSync(join(tmpdir(), "okfit-sync-nested-"));
	git(root, ["init", "-q", "-b", "main"]);
	for (const [key, value] of [
		["user.name", "Ada"],
		["user.email", "ada@example.com"],
		["commit.gpgsign", "false"],
	] as const) {
		git(root, ["config", key, value]);
	}
	mkdirSync(join(root, "okf"));
	writeFileSync(join(root, "okf", "index.md"), "# Index\n");
	writeFileSync(join(root, "okf", "log.md"), "# Log\n");
	const nested = join(root, "vendor", "n");
	mkdirSync(nested, { recursive: true });
	git(nested, ["init", "-q", "-b", "main"]);
	git(nested, ["config", "user.name", "Ada"]);
	git(nested, ["config", "user.email", "ada@example.com"]);
	writeFileSync(join(nested, "f.md"), "f\n");
	git(nested, ["add", "-A"]);
	git(nested, ["commit", "-q", "-m", "seed"]);
	git(root, ["add", "-A"]);
	git(root, ["commit", "-q", "-m", "base"]);
	const marks = [
		join(root, "..", `${root.split("/").pop()}-hook.marker`),
		join(root, "..", `${root.split("/").pop()}-fsm.marker`),
	];
	const script = (file: string, marker: string) => {
		writeFileSync(file, `#!/bin/sh\nprintf ran >> '${marker}'\n`);
		chmodSync(file, 0o755);
		return file;
	};
	mkdirSync(join(nested, ".git", "hooks"), { recursive: true });
	script(join(nested, ".git", "hooks", "post-index-change"), marks[0] ?? "");
	git(nested, [
		"config",
		"core.fsmonitor",
		script(join(root, "..", `${root.split("/").pop()}-fsm.sh`), marks[1] ?? ""),
	]);
	// a stat change, so a status in the nested repository has an index to refresh
	writeFileSync(join(nested, "f.md"), "f\n");
	/** Rewrites a tracked file with the same bytes: a stat change a nested `status` would refresh (and fire its hook for). */
	const restat = () => writeFileSync(join(nested, "f.md"), "f\n");
	const fired = () => marks.some((marker) => existsSync(marker));
	const clear = () => {
		for (const marker of marks) rmSync(marker, { force: true });
	};
	return { root, fired, clear, restat };
};

describe("runSync over a project that holds a nested repository", () => {
	for (const staged of [false, true]) {
		it.effect(`${staged ? "--staged" : "plain"}: no nested program runs, and the result is the project's own`, () =>
			Effect.gen(function* () {
				const { root, fired, clear, restat } = project();
				try {
					writeFileSync(
						join(root, "okf", "new.md"),
						"---\ntype: Module\ntitle: New\ngenerated:\n  by: human:ada\n---\n\n# New\n",
					);
					git(root, ["add", "okf/new.md"]);
					// control: the plain `git diff --name-only` of the project fires the nested programs
					clear();
					git(root, ["diff", "--name-only"]);
					assert.isTrue(fired(), "control: plain git diff in the project ran a nested program");
					clear();
					restat();
					const result = yield* runSync({
						bundleRoot: join(root, "okf"),
						entry: entryOf(join(root, "okf"), "read-write"),
						config: OkfitConfig.DEFAULTS,
						modes: new Set(["generated", "index", "log"]),
						dryRun: true,
						...(staged ? { staged: { at: DateTime.makeUnsafe("2026-09-16T10:00:00Z") } } : {}),
					}).pipe(Effect.provide(live));
					assert.isFalse(fired(), "sync ran no nested program");
					if (staged) assert.include(result.generated.written, "new");
				} finally {
					rmSync(root, { recursive: true, force: true });
				}
			}),
		);
	}

	it.effect(
		"the kit's unstagedChanges, as sync's two call sites use it, fires nothing (and descends without the config)",
		() =>
			Effect.gen(function* () {
				const { root, fired, clear, restat } = project();
				try {
					const g = yield* Git;
					clear();
					restat();
					yield* g.unstagedChanges(root);
					assert.isTrue(fired(), "control: the bare call descends into the nested repository");
					clear();
					restat();
					yield* unstagedPaths(root);
					assert.isFalse(fired(), "with the submodules ignored it does not");
				} finally {
					rmSync(root, { recursive: true, force: true });
				}
			}).pipe(Effect.provide(live)),
	);
});
