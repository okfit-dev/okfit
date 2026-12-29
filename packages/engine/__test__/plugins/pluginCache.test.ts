import { mkdir, rename, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { PluginDeclaration } from "@okfit/core";
import { Clock, ConfigProvider, Duration, Effect, FileSystem, Layer } from "effect";
import { configServicesLayer } from "../../src/config/services.js";
import { registryUrl } from "../../src/plugins/pluginCache.js";
import type { PluginOutcome, PluginResolverShape } from "../../src/plugins/resolver.js";
import { PluginResolver } from "../../src/plugins/resolver.js";
import { withDir } from "../utils/git.js";
import { PlainPlatform } from "../utils/platform.js";
import { cachedPlugin, installedPlugin, loadsOf, pluginModule, registryKey, uniqueKey } from "../utils/plugins.js";
import { recordingPlatform } from "../utils/references.js";
import { writeTree } from "../utils/set.js";

// Where a declared package is looked for: `node_modules`, then the cache `okfit plugins install` fills. What fills it is in
// install.test.ts.

const PKG = "@okfit/recipes";
const DECLARED: PluginDeclaration = { package: PKG, version: "1.2.0" };
const ELSEWHERE = "https://npm.example.com";
const INSTALL = "`okfit plugins install`";
const TIMEOUT = 60_000;

type Tree = Readonly<Record<string, string>>;
const under = (at: string, tree: Tree): Tree =>
	Object.fromEntries(Object.entries(tree).map(([file, text]) => [`${at}/${file}`, text]));

/** A project in `repo` and a plugin cache in `cache`, with a resolver of its own over both. */
const inProject = <A, E, R>(
	files: Tree,
	body: (project: {
		readonly dir: string;
		readonly resolver: PluginResolverShape;
		readonly ask: (declaration?: PluginDeclaration) => Effect.Effect<PluginOutcome>;
	}) => Effect.Effect<A, E, R>,
) =>
	withDir("okfit-cache-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, { "repo/okfit.toml": "", ...files });
			const cache = join(dir, "cache");
			const resolver = yield* PluginResolver.use(Effect.succeed).pipe(
				Effect.provide(PluginResolver.layer({ builtins: [], cache })),
			);
			const root = join(dir, "repo");
			const ask = (declaration = DECLARED) =>
				resolver
					.resolve("recipes", declaration, { projectRoot: root, confineRoot: root, run: true })
					.pipe(Effect.provide(PlainPlatform));
			return yield* body({ dir, resolver, ask });
		}),
	);

const loadedOf = (outcome: PluginOutcome) => {
	if (outcome._tag !== "Loaded") throw new Error(`expected a plugin, got: ${refusedOf(outcome).refusal.message}`);
	return outcome;
};
const refusedOf = (outcome: PluginOutcome) => {
	if (outcome._tag !== "Refused") throw new Error("expected a refusal, got a plugin");
	return outcome;
};
const reasonOf = (outcome: PluginOutcome): string => refusedOf(outcome).refusal.message;

describe("registryUrl", () => {
	it("is one spelling: no user part, no fragment, no slash at the end", () => {
		assert.strictEqual(registryUrl("HTTPS://me:pw@NPM.example.com:443/a//#x"), "https://npm.example.com/a");
		assert.strictEqual(registryUrl("no url"), "");
	});

	it("takes no long time over a long run of slashes that does not end the URL", () => {
		const url = `${ELSEWHERE}${"/".repeat(200_000)}x`;
		const started = performance.now();
		assert.strictEqual(registryUrl(url), url);
		assert.isBelow(performance.now() - started, 1000);
	});
});

describe("a plugin in the cache", { timeout: TIMEOUT }, () => {
	it.effect("loads, with the version the config declares", () =>
		inProject(under("cache", cachedPlugin(PKG, pluginModule("recipes"))), ({ dir, ask }) =>
			Effect.gen(function* () {
				const { plugin, place, sources } = loadedOf(yield* ask());
				assert.strictEqual(plugin.version, "1.2.0");
				assert.strictEqual(place, "cache");
				assert.strictEqual(sources.module, join(dir, "cache/default", PKG, "1.2.0/index.js"));
			}),
		),
	);

	it.effect("is not looked at when node_modules has the version, or the config declares none", () => {
		const key = uniqueKey();
		return inProject(
			{
				...under("cache", cachedPlugin(PKG, pluginModule("recipes", { key }))),
				...under("repo", installedPlugin(PKG, pluginModule("recipes"))),
			},
			({ ask }) =>
				Effect.gen(function* () {
					assert.strictEqual(loadedOf(yield* ask()).place, "node_modules");
					assert.strictEqual(loadedOf(yield* ask({ package: PKG })).place, "node_modules");
					assert.strictEqual(loadsOf(key), 0);
				}),
		);
	});

	it.effect("is used when node_modules has another version, or a copy that cannot be read", () =>
		inProject(
			{
				...under("cache", cachedPlugin(PKG, pluginModule("recipes"))),
				...under("repo", installedPlugin(PKG, pluginModule("recipes"), "1.1.0")),
			},
			({ dir, ask }) =>
				Effect.gen(function* () {
					assert.strictEqual(loadedOf(yield* ask()).place, "cache");
					yield* writeTree(dir, { [`repo/node_modules/${PKG}/package.json`]: "{" });
					assert.strictEqual(loadedOf(yield* ask()).place, "cache");
				}),
		),
	);

	it.effect("of one registry never answers for another's", () =>
		inProject(under("cache", cachedPlugin(PKG, pluginModule("recipes"))), ({ dir, ask }) =>
			Effect.gen(function* () {
				const elsewhere = { ...DECLARED, registry: `${ELSEWHERE}/` };
				assert.include(reasonOf(yield* ask(elsewhere)), INSTALL);
				yield* writeTree(dir, under("cache", cachedPlugin(PKG, pluginModule("recipes"), { registry: ELSEWHERE })));
				const { sources } = loadedOf(yield* ask(elsewhere));
				assert.include(sources.module, `/${registryKey(ELSEWHERE)}/`);
				// One registry however its URL is written.
				loadedOf(yield* ask({ ...DECLARED, registry: "HTTPS://NPM.example.com:443" }));
			}),
		),
	);

	it.effect("that is damaged or half written is as good as none", () => {
		const at = `cache/default/${PKG}/1.2.0`;
		const damage: Readonly<Record<string, (dir: string) => Promise<void>>> = {
			"no record": (dir) => rm(join(dir, at, ".okfit-plugin.json")),
			"a record cut short": (dir) => truncate(join(dir, at, ".okfit-plugin.json"), 20),
			"no package.json": (dir) => rm(join(dir, at, "package.json")),
			"a file cut short": (dir) => truncate(join(dir, at, "index.js"), 10),
			"a file gone": (dir) => rm(join(dir, at, "data.json")),
		};
		return Effect.forEach(Object.entries(damage), ([label, harm]) =>
			inProject(
				under("cache", cachedPlugin(PKG, { "index.js": pluginModule("recipes"), "data.json": "{}" })),
				({ dir, ask }) =>
					Effect.gen(function* () {
						yield* Effect.promise(() => harm(dir));
						const refused = refusedOf(yield* ask());
						assert.include(refused.refusal.message, `not installed: run ${INSTALL}`, label);
						assert.isUndefined(refused.place, label);
						assert.notInclude(refused.refusal.message, dir);
					}),
			),
		);
	});

	it.effect("whose package.json gives another name or version is as good as none", () =>
		Effect.forEach([{ name: "other" }, { name: undefined }, { version: "1.2.1" }, { version: undefined }], (manifest) =>
			inProject(under("cache", cachedPlugin(PKG, pluginModule("recipes"), { manifest })), ({ ask }) =>
				Effect.gen(function* () {
					assert.include(reasonOf(yield* ask()), "not installed", JSON.stringify(manifest));
				}),
			),
		),
	);

	it.effect("may not leave its own directory through a link, and ships JavaScript, as in node_modules", () => {
		const key = uniqueKey();
		const text = pluginModule("recipes", { key });
		return inProject(
			{
				...under("cache", cachedPlugin("okfit-linked", text)),
				...under("cache", cachedPlugin("okfit-typed", { "index.ts": text }, { manifest: { exports: "./index.ts" } })),
				"cache/default/away.js": text,
			},
			({ dir, ask }) =>
				Effect.gen(function* () {
					const entry = join(dir, "cache/default/okfit-linked/1.2.0/index.js");
					yield* Effect.promise(async () => {
						await rm(entry);
						await symlink(join(dir, "cache/default/away.js"), entry);
					});
					const linked = refusedOf(yield* ask({ package: "okfit-linked", version: "1.2.0" }));
					assert.include(linked.refusal.message, "outside the package");
					assert.strictEqual(linked.place, "cache");
					assert.include(reasonOf(yield* ask({ package: "okfit-typed", version: "1.2.0" })), "must ship JavaScript");
					assert.strictEqual(loadsOf(key), 0);
				}),
		);
	});

	it.effect("is not read when plugins may not run", () =>
		withDir("okfit-cache-", (dir) => {
			const calls: Array<string> = [];
			return Effect.gen(function* () {
				yield* writeTree(dir, under("cache", cachedPlugin(PKG, pluginModule("recipes"))));
				const { resolve } = yield* PluginResolver.use(Effect.succeed).pipe(
					Effect.provide(PluginResolver.layer({ builtins: [], cache: join(dir, "cache") })),
				);
				const ask = (run: boolean) =>
					resolve("recipes", DECLARED, { projectRoot: dir, confineRoot: dir, run }).pipe(
						Effect.provide(Layer.provideMerge(recordingPlatform(calls), PlainPlatform)),
					);
				assert.strictEqual(refusedOf(yield* ask(false)).refusal.code, "plugin-not-loaded");
				assert.deepStrictEqual(calls, []);
				loadedOf(yield* ask(true));
				assert.isNotEmpty(calls, "control: the calls are recorded");
			});
		}),
	);
});

describe("a copy that another okfit is replacing", { timeout: TIMEOUT }, () => {
	const AT = `cache/default/${PKG}`;
	const copy = under("cache", cachedPlugin(PKG, pluginModule("recipes")));
	/** What one call takes, in milliseconds. */
	const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
		Effect.gen(function* () {
			const started = performance.now();
			return { outcome: yield* effect, took: performance.now() - started };
		});

	it.live("is looked for again when it is away for a moment", () =>
		inProject(copy, ({ dir, ask }) =>
			Effect.gen(function* () {
				const at = (name: string) => join(dir, AT, name);
				yield* Effect.promise(() => rename(at("1.2.0"), at(".1.2.0.old")));
				const back = Effect.promise(() => rename(at(".1.2.0.old"), at("1.2.0"))).pipe(Effect.delay("20 millis"));
				const [outcome] = yield* Effect.all([ask(), back], { concurrency: 2 });
				assert.strictEqual(loadedOf(outcome).place, "cache");
			}),
		),
	);

	it.live("is read again at once when it was replaced while it was read", () => {
		const key = uniqueKey();
		return inProject({ ...copy, "next/index.js": "" }, ({ dir }) =>
			Effect.gen(function* () {
				const at = (name: string) => join(dir, AT, name);
				yield* writeTree(dir, {
					...Object.fromEntries(Object.entries(copy).map(([file, text]) => [file.replace("/1.2.0/", "/next/"), text])),
				});
				let swaps = 0;
				// The whole swap happens right before the module of the first copy is read.
				const swapping = Layer.effect(
					FileSystem.FileSystem,
					Effect.map(
						FileSystem.FileSystem,
						(fs): FileSystem.FileSystem => ({
							...fs,
							open: (path, options) =>
								Effect.andThen(
									Effect.promise(async () => {
										if (!path.endsWith("1.2.0/package.json") || swaps++ > 0) return;
										await rm(at("1.2.0"), { recursive: true });
									}),
									Effect.tapError(fs.open(path, options), () =>
										Effect.promise(async () => {
											if (swaps === 1) await rename(at("next"), at("1.2.0"));
										}),
									),
								),
						}),
					),
				);
				const { resolve } = yield* PluginResolver.use(Effect.succeed).pipe(
					Effect.provide(PluginResolver.layer({ builtins: [], cache: join(dir, "cache") })),
				);
				const { outcome, took } = yield* timed(
					resolve("recipes", DECLARED, { projectRoot: dir, confineRoot: dir, run: true }),
				).pipe(Effect.provide(Layer.provideMerge(swapping, PlainPlatform)));
				assert.isAbove(swaps, 1, "control: the swap happened, and it was read again");
				assert.strictEqual(loadedOf(outcome).place, "cache");
				assert.isBelow(took, 50, key);
			}),
		);
	});

	it.live("is used when it was away right after its module was imported", () => {
		const key = uniqueKey();
		// The module moves its own copy aside, and back a little later.
		const away = `import { renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const copy = dirname(fileURLToPath(import.meta.url));
const old = join(dirname(copy), ".1.2.0.old");
renameSync(copy, old);
setTimeout(() => renameSync(old, copy), 20);
`;
		const text = away + pluginModule("recipes", { key });
		return inProject(under("cache", cachedPlugin(PKG, text)), ({ ask }) =>
			Effect.gen(function* () {
				assert.strictEqual(loadedOf(yield* ask()).place, "cache");
				assert.strictEqual(loadsOf(key), 1);
			}),
		);
	});

	it.live("costs a wait twice at most, and one that is not there, is damaged or fails by its code costs none", () =>
		inProject(copy, ({ dir, ask }) =>
			Effect.gen(function* () {
				const at = (name: string) => join(dir, AT, name);
				yield* Effect.promise(async () => {
					await rename(at("1.2.0"), at(".1.2.0.old"));
					await writeFile(at(".1.2.0.lock"), "{}");
				});
				const away = yield* timed(ask());
				assert.include(reasonOf(away.outcome), "not installed");
				assert.isAtLeast(away.took, 95);
				assert.isBelow(away.took, 1000);

				// A first install that is under way has nothing to put back.
				yield* Effect.promise(() => rm(at(".1.2.0.old"), { recursive: true }));
				const slept: Array<number> = [];
				const clock = yield* Clock.Clock;
				const counting = Effect.provideService(
					Clock.Clock,
					Object.assign(Object.create(clock) as Clock.Clock, {
						sleep: (duration: Duration.Duration) => {
							slept.push(Duration.toMillis(duration));
							return clock.sleep(duration);
						},
					}),
				);
				assert.include(reasonOf(yield* counting(ask())), "not installed");
				yield* Effect.promise(() => rm(at(".1.2.0.lock")));
				yield* Effect.promise(() => mkdir(at("1.2.0")));
				assert.include(reasonOf(yield* counting(ask())), "not installed");
				yield* writeTree(dir, under("cache", cachedPlugin(PKG, 'throw new Error("mine");\n')));
				assert.include(reasonOf(yield* counting(ask())), "mine");
				assert.notInclude(slept, 50);
			}),
		),
	);
});

describe("a plugin in neither place", { timeout: TIMEOUT }, () => {
	it.effect("is told the command that gets it, and both files whose coming would repair it are sources", () =>
		inProject({}, ({ dir, ask }) =>
			Effect.gen(function* () {
				const { refusal, sources } = refusedOf(yield* ask());
				assert.include(refusal.message, `not installed: run ${INSTALL}`);
				assert.include(refusal.message, "the project's package manager");
				assert.strictEqual(sources?.module, join(dir, "repo/node_modules", PKG, "package.json"));
				assert.deepStrictEqual(sources?.elsewhere, [join(dir, "cache/default", PKG, "1.2.0/package.json")]);
			}),
		),
	);

	it.effect("is told to add a version when the config gives none: okfit chooses none", () =>
		inProject(under("cache", cachedPlugin(PKG, pluginModule("recipes"))), ({ ask }) =>
			Effect.gen(function* () {
				const { refusal, sources } = refusedOf(yield* ask({ package: PKG }));
				assert.include(refusal.message, "add its `version` to the config");
				assert.isUndefined(sources?.elsewhere);
			}),
		),
	);

	it.effect("is told what is wrong with the copy in node_modules, and the command", () =>
		inProject(under("repo", installedPlugin(PKG, pluginModule("recipes"), "1.1.0")), ({ dir, ask }) =>
			Effect.gen(function* () {
				const { refusal, sources } = refusedOf(yield* ask());
				assert.include(refusal.message, "is version 1.1.0");
				assert.include(refusal.message, INSTALL);
				assert.lengthOf(sources?.elsewhere ?? [], 1);
				assert.strictEqual(sources?.module, join(dir, "repo/node_modules", PKG, "package.json"));
			}),
		),
	);
});

describe("configServicesLayer", { timeout: TIMEOUT }, () => {
	it.effect("looks in the user's own cache directory", () =>
		withDir("okfit-cache-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, under("xdg/okfit/plugins", cachedPlugin(PKG, pluginModule("recipes"))));
				const { resolve } = yield* PluginResolver;
				const outcome = yield* resolve("recipes", DECLARED, { projectRoot: dir, confineRoot: dir, run: true });
				assert.strictEqual(loadedOf(outcome).place, "cache");
			}).pipe(
				Effect.provide(
					configServicesLayer({ builtins: [] }).pipe(
						Layer.provide(
							ConfigProvider.layer(
								ConfigProvider.fromEnv({ env: { HOME: join(dir, "home"), XDG_CACHE_HOME: join(dir, "xdg") } }),
							),
						),
					),
				),
			),
		),
	);
});
