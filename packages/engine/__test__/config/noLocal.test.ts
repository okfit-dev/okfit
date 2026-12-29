import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Layer, Option } from "effect";
import { buildConfigLayer } from "../../src/config/layer.js";
import { resolveProjectConfig } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { resolveFolderSet } from "../../src/engine/run.js";
import { testEnv } from "../utils/configEnv.js";
import { build, folderAt, foldersPlatform } from "../utils/folders.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { firstPlugin, loadsOf, mountedPluginProject, pluginProject, uniqueKey } from "../utils/plugins.js";
import { entryNamed, gitAnswering, writeTree } from "../utils/set.js";

// `--no-local` drops the local overlay's content and the trust it gives. It never drops its refusals: a local
// `load_plugins = false` or `trusted = false` is a protection the user wrote for themselves, and a flag that skips the
// overlay must not undo it.

const resolveAt = (dir: string, noLocal: boolean) => {
	const explicit = Option.some(join(dir, "okfit.toml"));
	return resolveProjectConfig({ pathArg: Option.some(dir), explicitConfigPath: explicit, cwd: dir, noLocal }).pipe(
		Effect.provide(buildConfigLayer({ explicitConfigPath: explicit, discoveryCwd: dir })),
		Effect.provide(testEnv),
	);
};

/** What became of the plugin of the mounted bundle. */
const mountedPlugin = (dir: string, noLocal: boolean) =>
	Effect.gen(function* () {
		const set = yield* resolveBundleSet(yield* resolveAt(dir, noLocal));
		return firstPlugin(entryNamed(set, "aa").composition);
	}).pipe(Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))));

describe("--no-local never undoes a local refusal", { timeout: 60_000 }, () => {
	for (const [name, off] of [
		["load_plugins = false", "load_plugins = false\n"],
		["the older allow_code = false", "[profiles]\nallow_code = false\n"],
	] as const) {
		it.effect(`a local ${name} still keeps plugins off (the control without the flag does too)`, () =>
			withDir("okfit-nolocal-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, { ...pluginProject(key), "okfit.local.toml": off });
					for (const noLocal of [false, true]) {
						const { pluginsOff, composition } = yield* resolveAt(dir, noLocal);
						assert.include(pluginsOff, "is false in the local config file", `noLocal=${noLocal}`);
						assert.strictEqual(firstPlugin(composition).state, "refused", `noLocal=${noLocal}`);
					}
					assert.strictEqual(loadsOf(key), 0);
					// the flag still drops the overlay's content: it is not a source
					const dropped = yield* resolveAt(dir, true);
					assert.isTrue(Option.isNone(dropped.localConfig));
					assert.isUndefined(dropped.sources.find((source) => source.tier === "local"));
				}),
			),
		);
	}

	it.effect("control: with no local file the plugin runs under the flag as without it", () =>
		withDir("okfit-nolocal-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, pluginProject(key));
				assert.strictEqual(firstPlugin((yield* resolveAt(dir, true)).composition).state, "loaded");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("a local load_plugins = true turns nothing on, with the flag or without: the project's false stands", () =>
		withDir("okfit-nolocal-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					...pluginProject(key, "load_plugins = false\n"),
					"okfit.local.toml": "load_plugins = true\n",
				});
				for (const noLocal of [false, true]) {
					assert.include((yield* resolveAt(dir, noLocal)).pluginsOff, "load_plugins is false in okfit.toml");
				}
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("a local trusted = true counts for nothing under the flag; a local trusted = false still withdraws", () =>
		withDir("okfit-nolocal-", (dir) =>
			Effect.gen(function* () {
				const trusted = { "okfit.local.toml": "[checkouts.ss]\ntrusted = true\n" };
				const granted = uniqueKey();
				yield* writeTree(dir, { ...mountedPluginProject(granted), ...trusted });
				// control: without the flag the local trust runs the plugin
				assert.strictEqual((yield* mountedPlugin(dir, false)).state, "loaded");
				assert.strictEqual(loadsOf(granted), 1);
				const refused = uniqueKey();
				yield* writeTree(dir, { ...mountedPluginProject(refused), ...trusted });
				assert.strictEqual((yield* mountedPlugin(dir, true)).state, "refused");
				assert.strictEqual(loadsOf(refused), 0);

				const withdrawn = uniqueKey();
				yield* writeTree(dir, {
					...mountedPluginProject(withdrawn, "trusted = true\n"),
					"okfit.local.toml": "[checkouts.ss]\ntrusted = false\n",
				});
				assert.strictEqual((yield* mountedPlugin(dir, true)).state, "refused");
				assert.strictEqual(loadsOf(withdrawn), 0);
			}),
		),
	);

	it.effect("a local file that cannot be read does not fail the flagged command, and keeps plugins off", () =>
		withDir("okfit-nolocal-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { ...pluginProject(key), "okfit.local.toml": "[checkouts\nload_plugins = false\n" });
				// without the flag it still fails the command
				assert.strictEqual((yield* Effect.result(resolveAt(dir, false)))._tag, "Failure");
				const { pluginsOff, composition } = yield* resolveAt(dir, true);
				assert.include(pluginsOff, "local config file could not be read");
				assert.strictEqual(firstPlugin(composition).state, "refused");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("the folder engine takes the flag the same way", () =>
		withDir("okfit-nolocal-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const offUnderFlag = Effect.gen(function* () {
					const engine = yield* build();
					const { resolved } = yield* resolveFolderSet(engine, folderAt(dir, { noLocal: true }), {
						now: DateTime.makeUnsafe("2026-10-01T00:00:00Z"),
						tier: "edit",
					});
					return resolved.pluginsOff;
				}).pipe(Effect.scoped, Effect.provide(foldersPlatform));
				yield* writeTree(dir, { ...pluginProject(key), "okfit.local.toml": "load_plugins = false\n" });
				assert.include(yield* offUnderFlag, "is false in the local config file");
				yield* writeTree(dir, { "okfit.local.toml": "[checkouts\n" });
				assert.include(yield* offUnderFlag, "could not be read");
				assert.strictEqual(loadsOf(key), 0);
				// control: with nothing in the local file the plugin runs under the flag
				yield* writeTree(dir, { "okfit.local.toml": "# nothing\n" });
				assert.isUndefined(yield* offUnderFlag);
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("trusted checkouts are read from the project file and the local overlay alone", () =>
		withDir("okfit-nolocal-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml":
						'[checkouts.alpha]\nrepo = "o/alpha"\npath = "alpha"\nkind = "path"\nbundles = ["xx"]\ntrusted = true\n\n[checkouts.bravo]\nrepo = "o/bravo"\npath = "bravo"\nkind = "path"\nbundles = ["xx"]\n\n[checkouts.charlie]\nrepo = "o/charlie"\npath = "charlie"\nkind = "path"\nbundles = ["xx"]\ntrusted = true\n',
					"okfit.local.toml": "[checkouts.bravo]\ntrusted = true\n\n[checkouts.charlie]\ntrusted = false\n",
				});
				assert.deepStrictEqual([...(yield* resolveAt(dir, false)).trustedCheckouts].sort(), ["alpha", "bravo"]);
				assert.deepStrictEqual([...(yield* resolveAt(dir, true)).trustedCheckouts].sort(), ["alpha"]);
			}),
		),
	);
});
