import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { CliEnv, CliExit, CliInteractive, CliLinks } from "@effected/cli-kit";
import { ConfigProvider, Console, Effect, Layer, Option } from "effect";
import { Command } from "effect/cli";
import { pluginsInstallCommand } from "../../src/commands/plugins.js";
import { RECIPES, seedPluginProject, write } from "../e2e/utils/plugins.js";
import { makeRegistry } from "../e2e/utils/registry.js";
import { cliPlatform } from "../utils/cliPlatform.js";
import { TestPlatform } from "../utils/platform.js";
import { scopedEnv } from "../utils/scopedEnv.js";

// The two things `okfit plugins install` hands the engine, each in a test that fails when it alone is gone: it resolves with no
// plugin's code, and it knows which process is running.

const PKG = "@okfit/recipes";

/** A project that declares the package at `registry`, the place of its copy in the cache, and the command over the two. */
const project = (registry: string) =>
	Effect.gen(function* () {
		const dir = yield* Effect.acquireRelease(
			Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "okfit-plugins-install-")))),
			(made) => Effect.promise(() => rm(made, { recursive: true, force: true })),
		);
		const root = join(dir, "repo");
		yield* Effect.promise(() =>
			seedPluginProject(root, {
				config: `[bundle]\npath = "okf"\nprofile = "none"\n\n[plugins.recipes]\npackage = "${PKG}"\nversion = "1.2.0"\nregistry = "${registry}"\n`,
			}),
		);
		// The command gives npm's settings the environment of the process.
		yield* scopedEnv({ HOME: join(dir, "home"), npm_config_userconfig: join(dir, "home/.npmrc") });
		const env = ConfigProvider.fromEnv({ env: { HOME: join(dir, "home"), XDG_CACHE_HOME: join(dir, "cache") } });
		const said: Array<string> = [];
		const install = (...args: ReadonlyArray<string>) =>
			Effect.as(Command.runWith(pluginsInstallCommand, { version: "0.0.0" })(["--root", root, ...args]), said).pipe(
				Effect.provideService(CliInteractive, false),
				Effect.provideService(Console.Console, { ...console, log: (line: string) => void said.push(line) }),
				Effect.provide([CliEnv.layerTest({ audience: "human" }), CliLinks.layerTest("off"), CliExit.layer]),
				Effect.provide(cliPlatform.pipe(Layer.provide(ConfigProvider.layer(env)))),
				Effect.provide(TestPlatform),
			);
		const key = createHash("sha256").update(registry).digest("hex").slice(0, 16);
		return { install, copies: join(dir, "cache/okfit/plugins", key, PKG) };
	});

describe("okfit plugins install", { timeout: 60_000 }, () => {
	it.live("finds a copy that is there without running it", () =>
		Effect.gen(function* () {
			const registry = "http://127.0.0.1:1";
			const { install, copies } = yield* project(registry);
			const ran = `okfit-ran-${copies}`;
			const files = {
				"package.json": JSON.stringify({ name: PKG, version: "1.2.0", type: "module", exports: "./index.js" }),
				"index.js": `globalThis[${JSON.stringify(ran)}] = true;\n${RECIPES}`,
			};
			const record = {
				package: PKG,
				version: "1.2.0",
				registry,
				integrity: "sha512-AAAA",
				files: Object.fromEntries(Object.entries(files).map(([file, text]) => [file, Buffer.byteLength(text)])),
			};
			yield* Effect.promise(async () => {
				for (const [file, text] of Object.entries({ ...files, ".okfit-plugin.json": JSON.stringify(record) })) {
					await write(join(copies, "1.2.0", file), text);
				}
			});
			assert.deepStrictEqual(yield* install(), [`present       recipes  ${PKG} 1.2.0`]);
			assert.isFalse(ran in globalThis);
		}),
	);

	it.live("takes the lock of an install whose process is gone", () =>
		Effect.gen(function* () {
			const registry = yield* makeRegistry([{ name: PKG, files: RECIPES }]);
			const { install, copies } = yield* project(registry.url);
			const lock = JSON.stringify({ pid: 999_999, host: hostname(), at: Date.now() });
			yield* Effect.promise(() => write(join(copies, ".1.2.0.lock"), lock));
			const said = yield* install().pipe(Effect.timeoutOption("10 seconds"));
			assert.deepStrictEqual(said, Option.some([`installed     recipes  ${PKG} 1.2.0`]));
		}),
	);
});
