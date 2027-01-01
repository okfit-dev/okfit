/**
 * @module-tag e2e
 */

// A project that declares a plugin, through the built bin: declaring it is all it takes, `okfit context` says where it came
// from and that it ran, `okfit validate` runs its check, a module that fails to load is one cleaned finding, and nothing but
// the project's own config can declare one.

import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { ContextEnvelope } from "@okfit/engine";
import { Effect } from "effect";
import type { Sandbox } from "./utils/fixtures.js";
import { makeSandbox } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { DECLARED, RECIPES, marking, seedPluginProject, write } from "./utils/plugins.js";

interface Finding {
	readonly code: string;
	readonly severity: string;
	readonly file: string;
	readonly message: string;
}

/** What `okfit validate` with `args` reports, and its stderr. */
const validate = (sandbox: Pick<Sandbox, "cwd" | "env">, ...args: ReadonlyArray<string>) =>
	Effect.map(runOkfit(["validate", ...args, "--format", "json", "--skip-provenance"], sandbox), (result) => {
		const { diagnostics } = JSON.parse(result.stdout) as { readonly diagnostics: ReadonlyArray<Finding> };
		return { ...result, diagnostics, codes: diagnostics.map(({ code }) => code) };
	});

const context = (sandbox: Pick<Sandbox, "cwd" | "env">) =>
	Effect.map(runOkfit(["context", "--format", "json"], sandbox), (result) => {
		assert.strictEqual(result.exitCode, 0, result.stderr);
		return JSON.parse(result.stdout) as ContextEnvelope;
	});

/** A project whose plugin writes `marker` when it is imported. */
const marked = (options: Parameters<typeof seedPluginProject>[1] = {}) =>
	Effect.promise(async () => {
		const sandbox = await makeSandbox();
		const marker = join(sandbox.cwd, "marker.txt");
		await seedPluginProject(sandbox.cwd, { module: marking(marker), ...options });
		const ran = Effect.promise(() =>
			stat(marker).then(
				() => true,
				() => false,
			),
		);
		return { ...sandbox, marker, ran, userConfig: join(sandbox.env.XDG_CONFIG_HOME ?? "", "okfit", "config.toml") };
	});

const seeded = (options: Parameters<typeof seedPluginProject>[1] = {}) =>
	Effect.promise(async () => {
		const sandbox = await makeSandbox();
		await seedPluginProject(sandbox.cwd, options);
		return sandbox;
	});

describe("a declared plugin, through the built bin", () => {
	it.effect("context names the profile, its origin and path, and that the plugin runs", () =>
		Effect.gen(function* () {
			const sandbox = yield* seeded();
			const envelope = yield* context(sandbox);
			assert.strictEqual(envelope.profile, "recipes/home");
			assert.strictEqual(envelope.profile_plugin, "recipes");
			// Never absolute: no part of the user's home or temp directory reaches the row.
			assert.deepStrictEqual(envelope.plugins, [
				{
					name: "recipes",
					origin: "path",
					declared_as: "tools/recipes.js",
					version: null,
					description: null,
					state: "loaded",
					reason: null,
				},
			]);
			assert.strictEqual(envelope.checks.find(({ id }) => id === "recipes/photos")?.status, "implemented");
			assert.deepStrictEqual(envelope.security?.plugins, { declared: 1, loaded: 1, off: null });
			const human = yield* runOkfit(["context"], sandbox);
			assert.include(human.stdout, "\nplugins:\n  recipes  loaded  file tools/recipes.js\n");
			assert.include(human.stdout, "plugins: 1 of 1 declared runs");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("validate runs the plugin's check", () =>
		Effect.gen(function* () {
			assert.include((yield* validate(yield* seeded())).codes, "recipes/missing-photo");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("a check that fails gives its reason once, cleaned, in the finding and never raw on stderr", () =>
		Effect.gen(function* () {
			const sandbox = yield* seeded();
			const failing = RECIPES.replace(
				"okfit.Effect.succeed(",
				`okfit.Effect.fail(new Error("no answer from https://someone:hunter2@example.com for ${sandbox.cwd}/okf")) ?? okfit.Effect.succeed(`,
			);
			assert.notStrictEqual(failing, RECIPES);
			yield* Effect.promise(() => write(join(sandbox.cwd, "tools", "recipes.js"), failing));
			const { diagnostics, stderr } = yield* validate(sandbox);
			const failed = diagnostics.filter(({ message }) => message.startsWith('check "recipes/photos" failed'));
			assert.isAbove(failed.length, 0);
			for (const { message } of failed) assert.include(message, "no answer from");
			assert.include(stderr, 'check "recipes/photos" failed');
			// The logged cause is the error as it was raised: only the finding's text is cleaned.
			for (const text of [...failed.map(({ message }) => message), stderr]) {
				assert.notInclude(text, "hunter2");
				assert.notInclude(text, sandbox.cwd);
			}
			assert.notInclude(stderr, "no answer from");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("a module that throws on import is one cleaned finding on the config file, and a rejected source", () =>
		Effect.gen(function* () {
			const sandbox = yield* seeded();
			const module = `throw new Error("boom \\u001b[31m\\u202e\\nsecond line in ${sandbox.cwd}");\n`;
			yield* Effect.promise(() => write(join(sandbox.cwd, "tools", "recipes.js"), module));
			const { diagnostics, stdout } = yield* validate(sandbox);
			const found = diagnostics.filter(({ code }) => code === "plugin-unloadable");
			assert.lengthOf(found, 1);
			assert.isTrue(found[0]?.file.endsWith("okfit.toml"));
			const message = found[0]?.message ?? "";
			assert.include(message, "boom");
			// Neither a control, a bidi override nor the sandbox's absolute path is in what the front end printed.
			assert.isFalse([...message].some((ch) => ch.charCodeAt(0) < 0x20 || ch === "\u007f" || ch === "\u202e"));
			assert.notInclude(message, sandbox.cwd);
			assert.notInclude(stdout, "\u202e");

			const { config_states: states, plugins } = yield* context(sandbox);
			assert.strictEqual(plugins[0]?.state, "refused");
			assert.include(plugins[0]?.reason, "boom");
			assert.notInclude(JSON.stringify(plugins), sandbox.cwd);
			const rejected = states.filter(({ tier }) => tier === "plugin");
			assert.lengthOf(rejected, 1);
			assert.strictEqual(rejected[0]?.state, "rejected");
			assert.include(rejected[0]?.reason, "boom");
			assert.isTrue(rejected[0]?.path.endsWith("recipes.js"));
			// control: the project file is committed
			assert.isTrue(states.some(({ tier, state }) => tier === "project" && state === "committed"));
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});

describe("what keeps a plugin off, through the built bin", () => {
	it.effect("a user-level config that declares one never runs the module of the repository the user stands in", () =>
		Effect.gen(function* () {
			const sandbox = yield* marked();
			yield* Effect.promise(async () => {
				await rm(join(sandbox.cwd, "okfit.toml"));
				await write(sandbox.userConfig, DECLARED);
			});
			const found = (yield* validate(sandbox)).diagnostics.filter(({ file }) => file === sandbox.userConfig);
			assert.deepStrictEqual(
				found.map(({ code }) => code),
				["config-misplaced-key"],
			);
			assert.isFalse(yield* sandbox.ran, "the repository's module was imported");

			// Control: the same module declared by the project's own config does run, so the marker can appear.
			yield* Effect.promise(async () => {
				await rm(sandbox.userConfig);
				await write(join(sandbox.cwd, "okfit.toml"), DECLARED);
			});
			yield* validate(sandbox);
			assert.isTrue(yield* sandbox.ran);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	const userLevel = (sandbox: { readonly userConfig: string }) => sandbox.userConfig;
	const local = (sandbox: { readonly cwd: string }) => join(sandbox.cwd, "okfit.local.toml");
	for (const [name, place, text, args, says] of [
		["load_plugins = false in the local file", local, "load_plugins = false\n", [], "load_plugins is false in"],
		["the same under --no-local", local, "load_plugins = false\n", ["--no-local"], "load_plugins is false in"],
		["load_plugins = false in the user's config", userLevel, "load_plugins = false\n", [], "in the user config"],
		[
			"the older allow_code = false in the user's config, under --config too",
			userLevel,
			"[profiles]\nallow_code = false\n",
			["--config", "okfit.toml"],
			"[profiles] allow_code is false in",
		],
	] as const) {
		it.effect(`${name}: one finding, no import, and the control without it runs the module`, () =>
			Effect.gen(function* () {
				const sandbox = yield* marked();
				const file = place(sandbox);
				yield* Effect.promise(() => write(file, text));
				const { diagnostics, codes } = yield* validate(sandbox, ...args);
				const skipped = diagnostics.filter(({ code }) => code === "plugin-not-loaded");
				assert.lengthOf(skipped, 1);
				assert.include(skipped[0]?.message, says);
				assert.notInclude(codes, "recipes/missing-photo");
				assert.isFalse(yield* sandbox.ran, "the module was imported");
				yield* Effect.promise(() => rm(file));
				yield* validate(sandbox, ...args);
				assert.strictEqual(yield* Effect.promise(() => readFile(sandbox.marker, "utf8")), "ran");
			}).pipe(Effect.provide(NodeServices.layer)),
		);
	}
});

describe("a config written for an older okfit, through the built bin", () => {
	it.effect("loads, and each form that is gone is a finding that says what to write now", () =>
		Effect.gen(function* () {
			const sandbox = yield* marked({
				config:
					'[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n\n[bundle.profile]\npath = "profiles/recipes/okfit-profile.toml"\n',
			});
			const { diagnostics, exitCode } = yield* validate(sandbox);
			assert.notStrictEqual(exitCode, 3);
			const told = diagnostics.filter(({ code }) => code === "config-unknown-key").map(({ message }) => message);
			assert.lengthOf(told, 2, told.join("\n"));
			assert.isTrue(told.some((message) => message.includes("[plugins.<name>]")));
			assert.isTrue(told.some((message) => message.includes("allow_code")));
			assert.isFalse(yield* sandbox.ran);
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
