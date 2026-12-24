/**
 * @module-tag e2e
 */

// A FIFO nobody writes to blocks the thread that opens it, and a blocked thread keeps the process from ending on
// anything but SIGKILL (#704). Each run here is ended by the helper's own timeout, so a regression is a failed test and
// not a process left behind.

import { spawnSync } from "node:child_process";
import { rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { commit, initRepo } from "./utils/repo.js";
import { note } from "./utils/set.js";

const mkfifo = (path: string) => assert.strictEqual(spawnSync("mkfifo", [path]).status, 0, path);

/** A committed project of its own bundle, then `plant` run in its directory, and a runner that ends a hung child. */
const project = (plant: (cwd: string) => Promise<void> | void) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		yield* Effect.promise(async () => {
			await writeSeedInto(sandbox.cwd, {
				"okfit.toml": '[bundle]\npath = "okf"\nprofile = "none"\n',
				"okf/index.md": "# Index\n",
				"okf/log.md": "# Log\n",
				"okf/idea.md": note(),
			});
			await initRepo(sandbox.cwd, sandbox.env);
			await commit(sandbox.cwd, { message: "seed", authoredAt: "2026-09-02T00:00:00+00:00" }, sandbox.env);
			await plant(sandbox.cwd);
		});
		return (args: ReadonlyArray<string>) =>
			runOkfit(args, { ...sandbox, timeout: "20 seconds" }).pipe(Effect.provide(TestPlatform));
	}).pipe(Effect.provide(TestPlatform));

const replaced = (file: string) => async (cwd: string) => {
	await rm(join(cwd, file), { force: true });
	mkfifo(join(cwd, file));
};

const linked = (file: string) => async (cwd: string) => {
	await rm(join(cwd, file), { force: true });
	mkfifo(join(cwd, "okf", "pipe"));
	await symlink("pipe", join(cwd, file));
};

/** Every command that loads the bundle or its config, in an order no earlier one spoils. */
const COMMANDS: ReadonlyArray<ReadonlyArray<string>> = [
	["validate"],
	["lint", "--fix"],
	["context"],
	["context", "--trust"],
	["context", "--index-text", "--format", "json"],
	["query", "list"],
	["graph"],
	["stale"],
	["bundles"],
	["init"],
	["verify", "idea", "--dry-run"],
	["mv", "idea", "thought", "--dry-run"],
	["sync", "--yes"],
	["sync", "--staged"],
];

/** A run of each kind of read: the bundle, its orientation and the derived files. */
const SOME: typeof COMMANDS = [["validate"], ["context", "--trust"], ["sync", "--yes"]];

describe.skipIf(process.platform === "win32")("a FIFO where a command reads a file", () => {
	for (const [name, file, commands, plant] of [
		["the root index", "index.md", COMMANDS, replaced("okf/index.md")],
		["the root index, behind a link", "index.md", SOME, linked("okf/index.md")],
		["the log", "log.md", SOME, replaced("okf/log.md")],
		["a concept path", "pipe.md", SOME, replaced("okf/pipe.md")],
		["a concept path, behind a link", "pipe.md", SOME, linked("okf/pipe.md")],
	] as const) {
		it.effect(
			`${name}: commands end, and validate names the file`,
			() =>
				Effect.gen(function* () {
					const run = yield* project(plant);
					for (const args of commands) yield* run(args);
					const { stdout } = yield* run(["validate"]);
					assert.include(stdout, `${file} warning walk-unreadable "${file}" is not a regular file`);
				}),
			120_000,
		);
	}

	it.effect(
		"sync refuses to write over it and names it",
		() =>
			Effect.gen(function* () {
				const run = yield* project(replaced("okf/index.md"));
				const { exitCode, stderr } = yield* run(["sync", "--yes"]);
				assert.strictEqual(exitCode, 3);
				assert.include(stderr, "okf/index.md");
				assert.include(stderr, "not a regular file");
			}),
		60_000,
	);

	it.effect(
		"context reports an index it could not read, not a missing one",
		() =>
			Effect.gen(function* () {
				const run = yield* project(replaced("okf/index.md"));
				const { exitCode, stdout } = yield* run(["context", "--index-text", "--format", "json"]);
				assert.strictEqual(exitCode, 0);
				const json = JSON.parse(stdout) as Record<string, unknown>;
				assert.strictEqual(json.index_exists, true);
				assert.strictEqual(json.index_unreadable, true);
				assert.notProperty(json, "index_text");
			}),
		60_000,
	);

	// A path the caller names is judged before it is read, so this one is a refused request and not a failed read.
	it.effect(
		"--config naming one is refused with 64",
		() =>
			Effect.gen(function* () {
				const run = yield* project((cwd) => mkfifo(join(cwd, "pipe.toml")));
				const { exitCode, stderr } = yield* run(["validate", "--config", "pipe.toml"]);
				assert.strictEqual(exitCode, 64);
				assert.include(stderr, "pipe.toml");
			}),
		60_000,
	);

	for (const file of ["okfit.toml", "okfit.local.toml"]) {
		it.effect(
			`${file}: every command is refused with the file's name`,
			() =>
				Effect.gen(function* () {
					const run = yield* project(replaced(file));
					for (const args of COMMANDS) {
						const { exitCode, stderr } = yield* run(args);
						assert.strictEqual(exitCode, 3, args.join(" "));
						assert.include(stderr, file, args.join(" "));
					}
				}),
			120_000,
		);
	}
});
