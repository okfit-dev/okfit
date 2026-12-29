/**
 * @module-tag e2e
 */

// `okfit plugins install` through the built bin, over a registry on this machine: what a person sees from "not installed" to
// a check that runs, what a refusal looks like, and that no other command loads npm's settings or its client.

import { readFileSync, readdirSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Scope } from "effect";
import type { Sandbox } from "./utils/fixtures.js";
import { makeSandbox, removeSandbox } from "./utils/fixtures.js";
import { BIN, runOkfit } from "./utils/okfit.js";
import { RECIPES, seedPluginProject, write } from "./utils/plugins.js";
import type { Published } from "./utils/registry.js";
import { makeRegistry } from "./utils/registry.js";

const PKG = "@okfit/recipes";
const TOKEN = "npm_abcdefghijklmnopqrstuvwxyz0123456789";
const PUBLISHED: Published = { name: PKG, files: RECIPES };

/** The table of the plugin `name`, the package `pkg` at 1.2.0. */
const table = (name: string, pkg = PKG): string => `\n[plugins.${name}]\npackage = "${pkg}"\nversion = "1.2.0"\n`;
const configOf = (plugins: string): string => `[bundle]\npath = "okf"\nprofile = "none"\n${plugins}`;

/** A project whose config is `config`, and a user whose npmrc is `npmrc`. */
const project = (npmrc: string, config = configOf(table("recipes"))) =>
	Effect.acquireRelease(
		Effect.promise(async () => {
			const sandbox = await makeSandbox();
			await seedPluginProject(sandbox.cwd, { config });
			await write(join(sandbox.env.HOME ?? "", ".npmrc"), npmrc);
			return sandbox;
		}),
		(sandbox) => Effect.promise(() => removeSandbox(sandbox)),
	);

/** The code and message of each finding of `okfit validate`. */
const findings = (sandbox: Sandbox) =>
	Effect.map(runOkfit(["validate", "--format", "json", "--skip-provenance"], sandbox), ({ stdout }) => {
		const { diagnostics } = JSON.parse(stdout) as {
			readonly diagnostics: ReadonlyArray<{ readonly code: string; readonly message: string }>;
		};
		return diagnostics.map(({ code, message }) => `${code}: ${message}`);
	});

const install = (sandbox: Sandbox, ...args: ReadonlyArray<string>) =>
	runOkfit(["plugins", "install", ...args], sandbox);

describe("okfit plugins install", () => {
	it.live("takes a project from a plugin that is not installed to its check, which needs no server after that", () =>
		Effect.gen(function* () {
			const open = yield* Scope.make();
			const registry = yield* Scope.provide(makeRegistry([PUBLISHED]), open);
			const sandbox = yield* project(`registry=${registry.url}/\n`);

			const before = yield* findings(sandbox);
			assert.lengthOf(before, 1);
			assert.match(before[0] ?? "", /^plugin-unloadable: .*not installed.*`okfit plugins install`/);
			assert.deepStrictEqual(registry.asked, [], "validate downloads nothing");

			const first = yield* install(sandbox);
			assert.deepStrictEqual(first, {
				stdout: `installed     recipes  ${PKG} 1.2.0\n`,
				stderr: "",
				exitCode: 0,
			});
			assert.deepStrictEqual(yield* findings(sandbox), ["recipes/missing-photo: The recipe has no photo"]);

			yield* Scope.close(open, yield* Effect.exit(Effect.void));
			assert.deepStrictEqual(yield* findings(sandbox), ["recipes/missing-photo: The recipe has no photo"]);
			const second = yield* install(sandbox);
			assert.strictEqual(second.stdout, `present       recipes  ${PKG} 1.2.0\n`);
			assert.strictEqual(second.exitCode, 0);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.live(
		"replaces a copy whose code ends the process, whose code it never runs, and takes a dead install's lock",
		() =>
			Effect.gen(function* () {
				const registry = yield* makeRegistry([{ name: PKG, files: `process.exit(0);\n${RECIPES}` }]);
				const sandbox = yield* project(`registry=${registry.url}/\n`);
				yield* install(sandbox);
				const stopped = yield* runOkfit(["validate", "--format", "json"], sandbox);
				assert.strictEqual(stopped.stdout, "", "control: a command that loads it is ended by it");

				const home = sandbox.env.HOME ?? "";
				const copy = readdirSync(home, { recursive: true, encoding: "utf8" }).find((at) =>
					at.endsWith(join(PKG, "1.2.0")),
				);
				const lock = JSON.stringify({ pid: 999_999, host: hostname(), at: Date.now() });
				yield* Effect.promise(() => write(join(dirname(join(home, copy ?? "")), ".1.2.0.lock"), lock));
				const started = Date.now();
				const { stdout, exitCode } = yield* install(sandbox, "--force", "--format", "json");
				assert.strictEqual(exitCode, 0);
				assert.strictEqual(JSON.parse(stdout).plugins[0].state, "installed");
				assert.lengthOf(registry.asked, 4);
				assert.isBelow(Date.now() - started, 15_000, "it did not wait until the lock was old");
			}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.live("gives a failed row and exit 1 when the registry refuses the credential, and prints it nowhere", () =>
		Effect.gen(function* () {
			const registry = yield* makeRegistry([PUBLISHED], (_request, response) => {
				response.writeHead(401, { connection: "close" });
				response.end(JSON.stringify({ error: `bad token ${TOKEN}` }));
				return true;
			});
			const sandbox = yield* project(`registry=${registry.url}/\n//${registry.host}/:_authToken=${TOKEN}\n`);
			const human = yield* install(sandbox);
			const json = yield* install(sandbox, "--format", "json");
			assert.isTrue(
				registry.asked.some(({ authorization }) => authorization === `Bearer ${TOKEN}`),
				"the credential was sent",
			);
			assert.match(human.stdout, /^failed {8}recipes {2}@okfit\/recipes 1\.2\.0: .*401.*\n$/);
			const { plugins, exit_code } = JSON.parse(json.stdout);
			assert.deepStrictEqual([plugins.length, plugins[0].state, exit_code], [1, "failed", 1]);
			for (const { stdout, stderr, exitCode } of [human, json]) {
				assert.strictEqual(exitCode, 1);
				assert.strictEqual(stderr, "");
				assert.notInclude(stdout, TOKEN);
				assert.notInclude(stdout, sandbox.env.HOME ?? "");
			}
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.live("does the rest when one fails: installed, present, skipped and failed in one run", () =>
		Effect.gen(function* () {
			const registry = yield* makeRegistry([
				PUBLISHED,
				{ name: "@okfit/food", files: RECIPES.replace('name: "recipes"', 'name: "food"') },
			]);
			const sandbox = yield* project(
				`registry=${registry.url}/\n`,
				configOf(
					`${table("recipes")}${table("food", "@okfit/food")}${table("gone", "@okfit/gone")}\n[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\n`,
				),
			);
			yield* Effect.promise(async () => {
				await write(
					join(sandbox.cwd, "ss/aa/okfit.toml"),
					`[bundle]\npath = "."\nprofile = "none"\n${table("theirs", "@okfit/theirs")}`,
				);
				await write(join(sandbox.cwd, "ss/aa/index.md"), "# Index\n");
			});
			assert.strictEqual((yield* install(sandbox, "recipes")).exitCode, 0);

			const human = yield* install(sandbox);
			const states = human.stdout.split("\n").map((text) => text.split(/ +/).slice(0, 2).join(" "));
			assert.sameMembers(states, ["present recipes", "installed food", "failed gone", "skipped theirs", ""]);
			assert.strictEqual(human.exitCode, 1);
			const json = yield* install(sandbox, "--format", "json");
			assert.strictEqual(json.exitCode, 1);
			assert.isFalse(registry.asked.some(({ path }) => path.includes("theirs")));
			// A skipped one alone is no failure.
			assert.strictEqual((yield* install(sandbox, "theirs")).exitCode, 0);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.live(
		"says what there is nothing to download for, refuses a name no config declares, and prints its help bare",
		() =>
			Effect.gen(function* () {
				const none = yield* project("", configOf('\n[plugins.recipes]\npath = "tools/recipes.js"\n'));
				const nothing = yield* install(none);
				assert.strictEqual(
					nothing.stdout,
					"no config declares an npm package as a plugin, so there is nothing to download\n",
				);
				assert.strictEqual(nothing.exitCode, 0);
				const file = yield* install(none, "recipes");
				assert.strictEqual(
					file.stdout,
					"recipes is a file of its repository, not a package, so there is nothing to download\n",
				);
				assert.strictEqual(file.exitCode, 0);

				const unknown = yield* install(none, "nope");
				assert.strictEqual(unknown.exitCode, 64);
				assert.strictEqual(unknown.stderr, "error: no config declares the plugin nope (declared: recipes)\n");
				const document = JSON.parse((yield* install(none, "nope", "--format", "json")).stdout);
				assert.strictEqual(document.exit_code, 64);

				const bare = yield* runOkfit(["plugins"], none);
				assert.strictEqual(bare.exitCode, 0);
				assert.include(bare.stdout, "install");
			}).pipe(Effect.provide(NodeServices.layer)),
	);
});

/** The preload that records every module the child loads, and the built files that hold the download and npm's client. */
const LOAD_OBSERVER = pathToFileURL(resolve(import.meta.dirname, "utils", "loadObserver.mjs")).href;
const PACKAGE = resolve(dirname(BIN), "..");
const DOWNLOAD = /\/(?:download|Undici)-[^/]+\.js$/;

describe("the files that download a plugin", () => {
	it.live("are loaded by plugins install alone", () =>
		Effect.gen(function* () {
			const files = readdirSync(PACKAGE, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".js"));
			const built = files.filter((file) => DOWNLOAD.test(`/${file}`));
			assert.isAbove(built.length, 0, "the bundle has the download in a file of its own");
			// npm's settings are read in those files and no other.
			assert.deepStrictEqual(
				files.filter((file) => readFileSync(join(PACKAGE, file), "utf8").includes("_authToken")),
				built.filter((file) => file.includes("download-")),
			);

			const registry = yield* makeRegistry([PUBLISHED]);
			const sandbox = yield* project(`registry=${registry.url}/\n`);
			const loaded = (args: ReadonlyArray<string>) =>
				Effect.gen(function* () {
					const log = join(dirname(sandbox.cwd), `loads-${args.join("-")}`);
					yield* runOkfit(args, {
						cwd: sandbox.cwd,
						env: { ...sandbox.env, OKFIT_TEST_LOAD_LOG: log },
						nodeArgs: ["--import", LOAD_OBSERVER],
					});
					const urls = readFileSync(log, "utf8").split("\n");
					assert.include(urls, pathToFileURL(join(PACKAGE, "main.js")).href, "the observer saw the run");
					return urls.filter((url) => DOWNLOAD.test(url));
				});
			for (const args of [["--version"], ["validate"], ["context"]]) {
				assert.deepStrictEqual(yield* loaded(args), [], args.join(" "));
			}
			assert.isAbove((yield* loaded(["plugins", "install"])).length, 0);
			// With the plugin in the cache, validate loads it and still nothing that downloads.
			assert.deepStrictEqual(yield* loaded(["validate"]), []);
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
