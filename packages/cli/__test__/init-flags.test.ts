import { assert, describe, it } from "@effect/vitest";
import { CliExit, CliTheme } from "@effected/cli-kit";
import { Now } from "@okfit/engine";
import { ConfigProvider, DateTime, Effect, FileSystem, Option, Runtime } from "effect";
import type { InitInput } from "../src/commands/init.js";
import { checkFlags, initProgram } from "../src/commands/init.js";
import { InitAddBundleError, InitUsageError } from "../src/internal/init-usage.js";
import { cliPlatform } from "../src/internal/platform.js";
import { failingFileSystem } from "./utils/failingFileSystem.js";

const NONE: InitInput = {
	root: Option.none(),
	config: Option.none(),
	profile: Option.none(),
	bundle: Option.none(),
	configLocation: Option.none(),
	knowledgeRepo: false,
	addBundle: Option.none(),
};

/** HOME and XDG for the platform layer; the paths are never touched. */
const ENV = {
	HOME: "/nowhere/home",
	XDG_CONFIG_HOME: "/nowhere/xdg",
	XDG_STATE_HOME: "/nowhere/xdg",
	XDG_CACHE_HOME: "/nowhere/xdg",
	XDG_DATA_HOME: "/nowhere/xdg",
	NO_COLOR: "1",
};

/** `initProgram` over a filesystem in which any call is recorded and dies; everything else is hermetic. */
const runOver = (input: InitInput, calls: Array<string>) =>
	initProgram(input, "/nowhere").pipe(
		Effect.provideService(FileSystem.FileSystem, failingFileSystem(calls)),
		Effect.provide(cliPlatform),
		Effect.provide(CliTheme.layerTest()),
		Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: ENV }))),
		Effect.provide(CliExit.layer),
		Effect.provideService(Now, DateTime.makeUnsafe("2026-10-01T00:00:00.000Z")),
	);

/** Every conflicting pair, as the input that holds it and the flag the message must name first and second. */
const CONFLICTS: ReadonlyArray<readonly [string, string, string, InitInput]> = [
	["--knowledge-repo", "--profile", "profile", { ...NONE, knowledgeRepo: true, profile: Option.some("none") }],
	["--knowledge-repo", "--bundle", "bundle", { ...NONE, knowledgeRepo: true, bundle: Option.some("docs") }],
	[
		"--knowledge-repo",
		"--config-location",
		"location",
		{ ...NONE, knowledgeRepo: true, configLocation: Option.some("okfit.toml") },
	],
	["--knowledge-repo", "--add-bundle", "add", { ...NONE, knowledgeRepo: true, addBundle: Option.some("patterns") }],
	["--knowledge-repo", "--config", "config", { ...NONE, knowledgeRepo: true, config: Option.some("okfit.toml") }],
	["--add-bundle", "--bundle", "bundle", { ...NONE, addBundle: Option.some("patterns"), bundle: Option.some("docs") }],
	[
		"--add-bundle",
		"--config-location",
		"location",
		{ ...NONE, addBundle: Option.some("patterns"), configLocation: Option.some("okfit.toml") },
	],
];

describe("init flag conflicts", () => {
	for (const [flag, other, , input] of CONFLICTS) {
		it.effect(`${flag} with ${other} fails before any filesystem call`, () =>
			Effect.gen(function* () {
				const calls: Array<string> = [];
				const failure = yield* Effect.flip(runOver(input, calls));
				assert.instanceOf(failure, InitUsageError);
				assert.strictEqual(failure.message, `${flag} cannot be combined with ${other}`);
				assert.strictEqual(failure[Runtime.errorExitCode], 64);
				assert.deepStrictEqual(calls, []);
			}),
		);
	}

	it.effect("compatible combinations pass the check (--add-bundle with --profile and --config)", () =>
		Effect.gen(function* () {
			yield* checkFlags({
				...NONE,
				addBundle: Option.some("p"),
				profile: Option.some("none"),
				config: Option.some("c"),
			});
			yield* checkFlags(NONE);
		}),
	);

	it.effect("control: a bad add-bundle name is an InitBundleDirError, not a flag conflict", () =>
		Effect.gen(function* () {
			const calls: Array<string> = [];
			const failure = yield* Effect.flip(runOver({ ...NONE, addBundle: Option.some(".git") }, calls));
			assert.notInstanceOf(failure, InitUsageError);
			assert.notInstanceOf(failure, InitAddBundleError);
			assert.include(failure.message, "must not start with a dot");
			assert.deepStrictEqual(calls, []);
		}),
	);
});
