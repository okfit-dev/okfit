import { execFileSync } from "node:child_process";
import { assert, describe, it } from "@effect/vitest";
import { CliEnv, CliExit, CliInteractive, CliLinks } from "@effected/cli-kit";
import { Now, SecretEngine } from "@okfit/engine";
import { Console, DateTime, Effect, FileSystem, Layer, Path } from "effect";
import { Command } from "effect/cli";
import { syncCommand } from "../../src/commands/sync.js";
import { cliPlatform } from "../../src/internal/platform.js";
import { TestPlatform } from "../utils/platform.js";

const WORD = "PLANTED";

/** Finds the first `PLANTED` of a text. */
const scanner = Layer.succeed(SecretEngine, {
	make: () =>
		Effect.succeed({
			scan: (text: string) => {
				const lines = text.split("\n");
				const at = lines.findIndex((line) => line.includes(WORD));
				const column = (lines[at]?.indexOf(WORD) ?? 0) + 1;
				const location = { start_line: at + 1, end_line: at + 1, start_column: column, end_column: column + 6 };
				return Effect.succeed({ skipped: false, findings: at === -1 ? [] : [{ rule: "planted", location }] });
			},
		}),
});

const note = (body: string) =>
	`---\ntype: Note\ntitle: N\ndescription: D.\ngenerated:\n  by: human:ada\n---\n\n${body}\n`;

/** `okfit sync --staged` in a project of two bundles, `aa` and the later `bb`, whose one note each is staged. */
const sync = (options: {
	readonly bb: string;
	readonly lint?: string;
	readonly args?: ReadonlyArray<string>;
	readonly layer?: Layer.Layer<never>;
}) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "okfit-sync-secrets-" }));
		const files = {
			"okfit.toml": `[bundle]\npath = "aa"\nprofile = "none"\n\n[bundles.bb]\npath = "bb"\n\n${options.lint ?? ""}`,
			"aa/n.md": note("Fine."),
			"bb/okfit.toml": `[bundle]\npath = "."\nprofile = "none"\n\n${options.lint ?? ""}`,
			"bb/n.md": note(options.bb),
		};
		for (const [name, text] of Object.entries(files)) {
			yield* fs.makeDirectory(path.dirname(path.join(root, name)), { recursive: true });
			yield* fs.writeFileString(path.join(root, name), text);
		}
		const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
		const git = (...args: ReadonlyArray<string>) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" });
		git("init", "-q");
		// Settings of the user's own repository that git is not run under in one okfit does not trust.
		git("config", "credential.helper", "store");
		git("config", "core.fsmonitor", "false");
		git("config", "gpg.program", "gpg");
		git("add", "-A");
		const before = git("ls-files", "-s");
		const errors: Array<string> = [];
		const code = yield* Effect.gen(function* () {
			yield* Command.runWith(syncCommand, { version: "0.0.0" })(["--staged", "--root", root, ...(options.args ?? [])]);
			return yield* CliExit.get;
		}).pipe(
			Effect.provideService(Now, DateTime.makeUnsafe("2026-10-10T00:00:00Z")),
			Effect.provideService(CliInteractive, false),
			Effect.provideService(Console.Console, {
				...console,
				log: () => {},
				error: (line: string) => void errors.push(line),
			}),
			Effect.provide([
				CliEnv.layerTest({ audience: "human" }),
				CliLinks.layerTest("off"),
				CliExit.layer,
				options.layer ?? scanner,
			]),
			Effect.provide(cliPlatform),
		);
		return {
			code,
			errors: errors.join("\n"),
			isStaged: git("ls-files", "-s") !== before,
			status: git("status", "--short"),
		};
	}).pipe(Effect.scoped, Effect.provide(TestPlatform));

const LEVEL = (level: string) => `[lint]\nsecret_detected = "${level}"\n`;

describe("okfit sync --staged and a staged secret", { timeout: 60_000 }, () => {
	it.live("control: stamps both bundles when neither holds one", () =>
		Effect.gen(function* () {
			const { code, errors, isStaged } = yield* sync({ bb: "Fine." });
			assert.strictEqual(code, 0);
			assert.isTrue(isStaged);
			assert.notInclude(errors, "secret");
		}),
	);

	it.live("exits 1 and writes nothing in any bundle, the one before it included", () =>
		Effect.gen(function* () {
			for (const args of [[], ["--dry-run"], ["--only", "index"], ["--format", "json"]]) {
				const { code, errors, isStaged, status } = yield* sync({ bb: `Use ${WORD} here.`, args });
				assert.strictEqual(code, 1, args.join(" "));
				assert.isFalse(isStaged, args.join(" "));
				assert.notMatch(status, /^.[^ ]/m, "the working tree is as it was staged");
				assert.include(errors, "secret-detected");
				assert.include(errors, "rule planted");
				assert.include(errors, "nothing was written");
				assert.notInclude(errors, WORD);
			}
		}),
	);

	it.live("goes on at warn, with the finding on stderr, and says nothing where the code is off", () =>
		Effect.gen(function* () {
			const warned = yield* sync({ bb: WORD, lint: LEVEL("warn") });
			assert.deepStrictEqual([warned.code, warned.isStaged], [0, true]);
			assert.include(warned.errors, "secret-detected");
			const off = yield* sync({ bb: WORD, lint: LEVEL("off") });
			assert.deepStrictEqual([off.code, off.isStaged], [0, true]);
			assert.notInclude(off.errors, "secret");
		}),
	);

	it.live("goes on where secrets cannot be checked, and says so once", () =>
		Effect.gen(function* () {
			const { code, errors, isStaged } = yield* sync({ bb: WORD, layer: Layer.empty });
			assert.deepStrictEqual([code, isStaged], [0, true]);
			assert.strictEqual(errors.split("secrets: not checked (the Betterleaks SDK is not installed)").length, 2);
		}),
	);
});
