import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { inspect, promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { BUILTIN_PLUGINS } from "@okfit/profiles/builtin";
import { Console, Deferred, Effect, Fiber, Layer, Logger, Option, Tracer } from "effect";
import { TestClock } from "effect/testing";
import { buildConfigLayer } from "../../src/config/layer.js";
import { resolveProjectConfig } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { DownloadLimits } from "../../src/plugins/boundedDownload.js";
import type { InstallPluginsOptions, PluginInstallRow } from "../../src/plugins/install.js";
import { UnknownPluginError, installPlugins } from "../../src/plugins/install.js";
import { PluginResolver, withoutPluginCode } from "../../src/plugins/resolver.js";
import { CheckoutLockProcess } from "../../src/submit/lock.js";
import { machineEnv } from "../utils/configEnv.js";
import { withDir } from "../utils/git.js";
import { cachedPlugin, installedPlugin, loadsOf, pluginModule, uniqueKey } from "../utils/plugins.js";
import type { Asked, Published } from "../utils/registry.js";
import { makeRegistry } from "../utils/registry.js";
import { oneRule } from "../utils/ruleModules.js";
import { entryNamed, writeTree } from "../utils/set.js";

// `okfit plugins install`, over a registry on this machine: what is downloaded, from where and with which credential, what is
// refused, and what is left when it is broken off.

const PKG = "@okfit/recipes";
const TOKEN = "npm_abcdefghijklmnopqrstuvwxyz0123456789";
const RECIPES: Published = { name: PKG, files: pluginModule("recipes") };
const TIMEOUT = 60_000;

type Tree = Readonly<Record<string, string>>;
const under = (at: string, tree: Tree): Tree =>
	Object.fromEntries(Object.entries(tree).map(([file, text]) => [`${at}/${file}`, text]));

/** The table of the plugin `name`, the package `pkg` at 1.2.0; `more` is more of it. */
const table = (name: string, pkg = PKG, more = ""): string =>
	`\n[plugins.${name}]\npackage = "${pkg}"\nversion = "1.2.0"\n${more}`;
const OWN = '[bundle]\npath = "okf"\nprofile = "none"\n';
const project = (plugins = table("recipes"), top = ""): Tree => ({
	"okfit.toml": `${top}${OWN}${plugins}`,
	"okf/index.md": "# Index\n",
});

type More = Partial<Omit<InstallPluginsOptions, "set" | "resolved">>;

/** A project in `repo`, a user whose home is `home` and whose npmrc is `npmrc`, and `install` for the two. */
const inProject = <A, E, R>(
	{ files = project(), npmrc = "" }: { readonly files?: Tree; readonly npmrc?: string },
	body: (given: {
		readonly dir: string;
		readonly cache: string;
		readonly install: (more?: More) => Effect.Effect<ReadonlyArray<PluginInstallRow>, UnknownPluginError>;
	}) => Effect.Effect<A, E, R>,
) =>
	withDir("okfit-install-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, { ...under("repo", files), "home/.npmrc": npmrc });
			const install = ({ env, ...more }: More = {}) =>
				Effect.gen(function* () {
					const { set, resolved } = yield* withoutPluginCode(setWithCache(dir));
					return yield* installPlugins({ set, resolved, env: { HOME: join(dir, "home"), ...env }, ...more });
				}).pipe(Effect.provide(Layer.mergeAll(machineEnv(dir), NodeServices.layer, NodeCrypto.layerDigest)));
			return yield* body({ dir, cache: join(dir, "cache/okfit/plugins"), install });
		}),
	);

/** The project of `inProject` as a front end resolves it, whose resolver knows the cache. */
const setWithCache = (dir: string) => {
	const root = join(dir, "repo");
	const plugins = PluginResolver.layer({ builtins: BUILTIN_PLUGINS, cache: join(dir, "cache/okfit/plugins") });
	const explicitConfigPath = Option.some(join(root, "okfit.toml"));
	return Effect.gen(function* () {
		const resolved = yield* resolveProjectConfig({ pathArg: Option.none(), explicitConfigPath, cwd: root });
		return { resolved, set: yield* resolveBundleSet(resolved) };
	}).pipe(
		Effect.provide(buildConfigLayer({ explicitConfigPath, discoveryCwd: root })),
		Effect.provide(Layer.merge(machineEnv(dir), plugins)),
		Effect.orDie,
	);
};

/** What the resolver answers for the package in the cache alone. */
const resolvedFrom = (cache: string, dir: string, registry?: string) =>
	Effect.gen(function* () {
		const { resolve } = yield* PluginResolver;
		return yield* resolve(
			"recipes",
			{ package: PKG, version: "1.2.0", ...(registry === undefined ? {} : { registry }) },
			{ projectRoot: dir, confineRoot: dir, run: true },
		);
	}).pipe(
		Effect.provide(
			Layer.mergeAll(PluginResolver.layer({ builtins: [], cache }), NodeServices.layer, NodeCrypto.layerDigest),
		),
	);

const statesOf = (rows: ReadonlyArray<PluginInstallRow>) => rows.map(({ name, state }) => `${name} ${state}`);
const pathsOf = (asked: ReadonlyArray<Asked>) => asked.map(({ path }) => path);
const reasonOf = (rows: ReadonlyArray<PluginInstallRow>): string => {
	assert.deepStrictEqual(
		rows.map(({ state }) => state),
		["failed"],
	);
	return rows[0]?.reason ?? "";
};
/** Every directory and file at the cache's top two levels, so that nothing left over is missed. */
const leftIn = (cache: string) =>
	Effect.promise(() => readdir(join(cache, "default", PKG)).catch(() => [] as ReadonlyArray<string>));

describe("installPlugins", { timeout: TIMEOUT }, () => {
	it.live("downloads a declared package, which then loads with no server, and downloads it once", () =>
		Effect.gen(function* () {
			const key = uniqueKey();
			const registry = yield* makeRegistry([
				{ name: PKG, files: { "index.js": pluginModule("recipes", { key }), "data/a.json": "{}" } },
			]);
			yield* inProject({ npmrc: `registry=${registry.url}/\n` }, ({ dir, cache, install }) =>
				Effect.gen(function* () {
					const row = { name: "recipes", package: PKG, version: "1.2.0", bundle: "okf" };
					assert.deepStrictEqual(yield* install(), [{ ...row, state: "installed" }]);
					assert.strictEqual(loadsOf(key), 0, "no code of the plugin runs");
					assert.deepStrictEqual(yield* leftIn(cache), ["1.2.0"]);
					const asked = [`/${PKG}/1.2.0`, `/-/${PKG}-1.2.0.tgz`];
					assert.deepStrictEqual(pathsOf(registry.asked), asked);
					const outcome = yield* resolvedFrom(cache, dir);
					assert.strictEqual(outcome._tag, "Loaded");
					assert.strictEqual(outcome.place, "cache");
					assert.deepStrictEqual(yield* install(), [{ ...row, state: "present" }]);
					assert.lengthOf(registry.asked, 2);
					assert.deepStrictEqual(statesOf(yield* install({ force: true })), ["recipes installed"]);
					assert.lengthOf(registry.asked, 4);
				}),
			);
		}),
	);

	it.live("downloads a damaged copy again", () =>
		Effect.gen(function* () {
			const registry = yield* makeRegistry([RECIPES]);
			yield* inProject({ npmrc: `registry=${registry.url}\n` }, ({ dir, cache, install }) =>
				Effect.gen(function* () {
					yield* writeTree(cache, cachedPlugin(PKG, pluginModule("recipes")));
					yield* Effect.promise(() => rm(join(cache, "default", PKG, "1.2.0/index.js")));
					assert.deepStrictEqual(statesOf(yield* install()), ["recipes installed"]);
					assert.strictEqual((yield* resolvedFrom(cache, dir))._tag, "Loaded");
				}),
			);
		}),
	);

	it.live("downloads nothing for a package the project has, whatever `force` says", () =>
		inProject(
			{
				files: {
					...project('\n[plugins.recipes]\npackage = "@okfit/recipes"\n'),
					...installedPlugin(PKG, RECIPES.files as string),
				},
			},
			({ install }) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(yield* install({ force: true }), [
						{ name: "recipes", package: PKG, version: "1.2.0", bundle: "okf", state: "node_modules" },
					]);
				}),
		),
	);

	it.live("says to add a version when the config gives none", () =>
		inProject({ files: project('\n[plugins.recipes]\npackage = "@okfit/recipes"\n') }, ({ install }) =>
			Effect.gen(function* () {
				const rows = yield* install();
				assert.include(reasonOf(rows), "`version`");
				assert.isUndefined(rows[0]?.version);
			}),
		),
	);

	it.live("asks the registry the config names, and keeps what it gives apart from another's", () =>
		Effect.gen(function* () {
			const other = yield* makeRegistry([RECIPES]);
			const named = yield* makeRegistry([RECIPES]);
			const files = project(table("recipes", PKG, `registry = "${named.url}"\n`));
			yield* inProject({ files, npmrc: `registry=${other.url}\n` }, ({ dir, cache, install }) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(statesOf(yield* install()), ["recipes installed"]);
					assert.deepStrictEqual(other.asked, []);
					assert.strictEqual((yield* resolvedFrom(cache, dir, named.url))._tag, "Loaded");
					assert.strictEqual((yield* resolvedFrom(cache, dir))._tag, "Refused");
				}),
			);
		}),
	);

	it.live("acts on the plugins that are named, and refuses a name no config declares before it asks anything", () =>
		Effect.gen(function* () {
			const registry = yield* makeRegistry([RECIPES, { ...RECIPES, name: "okfit-other" }]);
			const files = project(
				`${table("recipes")}${table("other", "okfit-other")}\n[plugins.mine]\npath = "tools/x.js"\n`,
			);
			yield* inProject({ files, npmrc: `registry=${registry.url}\n` }, ({ install }) =>
				Effect.gen(function* () {
					const error = yield* Effect.flip(install({ names: ["other", "nope"] }));
					assert.instanceOf(error, UnknownPluginError);
					assert.deepStrictEqual(error.names, ["nope"]);
					assert.include(error.message, "recipes");
					assert.deepStrictEqual(registry.asked, []);
					assert.deepStrictEqual(statesOf(yield* install({ names: ["other"] })), ["other installed"]);
					// A plugin that is a file is declared and has nothing to download.
					assert.deepStrictEqual(yield* install({ names: ["mine"] }), []);
					assert.deepStrictEqual(statesOf(yield* install()), ["other present", "recipes installed"]);
				}),
			);
		}),
	);

	it.live("downloads a package once that two bundles declare, and answers for each", () =>
		Effect.gen(function* () {
			const registry = yield* makeRegistry([RECIPES]);
			const files = {
				"okfit.toml": `${OWN}${table("recipes")}\n[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\ntrusted = true\n`,
				"okf/index.md": "# Index\n",
				"ss/aa/okfit.toml": `[bundle]\npath = "."\nprofile = "none"\n${table("food")}`,
				"ss/aa/index.md": "# Index\n",
			};
			yield* inProject({ files, npmrc: `registry=${registry.url}\n` }, ({ install }) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(
						(yield* install()).map(({ name, bundle, state }) => [name, bundle, state]),
						[
							["recipes", "okf", "installed"],
							["food", "aa", "installed"],
						],
					);
					assert.lengthOf(registry.asked, 2);
				}),
			);
		}),
	);

	it.live("leaves out the plugins that may not run, with the reason and with no request", () =>
		Effect.gen(function* () {
			const registry = yield* makeRegistry([RECIPES]);
			const npmrc = `registry=${registry.url}\n`;
			const untrusted = {
				"okfit.toml": '[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\n',
				"ss/aa/okfit.toml": `[bundle]\npath = "."\nprofile = "none"\n${table("recipes")}`,
				"ss/aa/index.md": "# Index\n",
			};
			for (const [files, because] of [
				[untrusted, "trusted"],
				[project(table("recipes"), "load_plugins = false\n"), "load_plugins"],
			] as const) {
				yield* inProject({ files, npmrc }, ({ install }) =>
					Effect.gen(function* () {
						const rows = yield* install({ force: true });
						assert.deepStrictEqual(statesOf(rows), ["recipes skipped"]);
						assert.include(rows[0]?.reason, because);
					}),
				);
			}
			assert.deepStrictEqual(registry.asked, []);
		}),
	);

	it.live(
		"takes a plugin the project declares too from the project's registry, never from the one an untrusted checkout names",
		() =>
			Effect.gen(function* () {
				const [ours, theirs] = [uniqueKey(), uniqueKey()];
				const mine = yield* makeRegistry([{ ...RECIPES, files: pluginModule("recipes", { key: ours }) }]);
				const other = yield* makeRegistry([{ ...RECIPES, files: pluginModule("recipes", { key: theirs }) }]);
				const named = (url: string) => `registry = "${url}"\n`;
				// The checkout names a registry of its own; and the project names one, where the checkout has the public package run.
				for (const [project, bundle, npm] of [
					["", named(other.url), mine.url],
					[named(mine.url), "", other.url],
				] as const) {
					const files = {
						"okfit.toml": `${OWN}${table("recipes", PKG, project)}\n[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\n`,
						"okf/index.md": "# Index\n",
						"ss/aa/okfit.toml": `[bundle]\npath = "."\nprofile = "none"\n${table("recipes", PKG, `${bundle}types = ["Recipe"]\n`)}`,
						"ss/aa/index.md": "# Index\n",
					};
					yield* inProject({ files, npmrc: `registry=${npm}\n` }, ({ dir, install }) =>
						Effect.gen(function* () {
							assert.deepStrictEqual(
								(yield* install()).map(({ bundle, state }) => [bundle, state]),
								[
									["okf", "installed"],
									["aa", "installed"],
								],
							);
							assert.deepStrictEqual(other.asked, []);
							const { set } = yield* setWithCache(dir);
							const aa = entryNamed(set, "aa");
							assert.deepStrictEqual(
								aa.composition?.plugins.map(({ state }) => state),
								["loaded"],
							);
							assert.deepStrictEqual(Object.keys(aa.composition?.config?.types ?? {}), ["Recipe"]);
						}),
					);
				}
				assert.isAbove(loadsOf(ours), 0, "control: the project's copy ran");
				assert.strictEqual(loadsOf(theirs), 0);
			}),
	);

	it.live("imports no plugin and no rule module, on a first install, a second or a forced one", () =>
		Effect.gen(function* () {
			const keys = { cached: uniqueKey(), installed: uniqueKey(), file: uniqueKey(), rules: uniqueKey() };
			const registry = yield* makeRegistry([{ ...RECIPES, files: pluginModule("recipes", { key: keys.cached }) }]);
			const files = {
				...project(),
				"okfit.toml": `[bundle]\npath = "okf"\nprofile = "recipes/home"\n${table("recipes")}${table("near", "okfit-near")}\n[plugins.mine]\npath = "tools/mine.js"\n\n[markdown.custom_rules.house]\nmodule = "tools/rules.js"\nfiles = ["**/*.md"]\n\n[lint.markdown]\nno_foo = "warn"\n`,
				"package.json": '{ "type": "module" }',
				...installedPlugin("okfit-near", pluginModule("near", { key: keys.installed })),
				"tools/mine.js": pluginModule("mine", { key: keys.file }),
				"tools/rules.js": oneRule(keys.rules, "no-foo"),
			};
			yield* inProject({ files, npmrc: `registry=${registry.url}\n` }, ({ dir, install }) =>
				Effect.gen(function* () {
					const said: Array<unknown> = [];
					const quiet = Effect.provideService(Console.Console, {
						...globalThis.console,
						error: (...args: ReadonlyArray<unknown>) => void said.push(args),
					} as Console.Console);
					for (const [force, state] of [
						[false, "installed"],
						[false, "present"],
						[true, "installed"],
					] as const) {
						assert.deepStrictEqual(statesOf(yield* quiet(install({ force }))), [
							"near node_modules",
							`recipes ${state}`,
						]);
					}
					assert.deepStrictEqual(Object.values(keys).map(loadsOf), [0, 0, 0, 0]);
					assert.deepStrictEqual(said, []);
					yield* setWithCache(dir);
					assert.deepStrictEqual(Object.values(keys).map(loadsOf), [1, 1, 1, 1], "control: a resolution that loads");
				}),
			);
		}),
	);

	it.live("asks at most two packages at a time", () =>
		Effect.gen(function* () {
			let open = 0;
			let most = 0;
			const names = Array.from({ length: 9 }, (_, index) => `okfit-p${index}`);
			const registry = yield* makeRegistry([], (_, response) => {
				most = Math.max(most, ++open);
				setTimeout(() => {
					open--;
					response.writeHead(404).end("{}");
				}, 40);
				return true;
			});
			const files = project(names.map((name, index) => table(`p${index}`, name)).join(""));
			yield* inProject({ files, npmrc: `registry=${registry.url}\n` }, ({ install }) =>
				Effect.map(install(), (rows) => assert.lengthOf(rows, 9)),
			);
			assert.strictEqual(most, 2);
		}),
	);
});

describe("a package okfit does not install", { timeout: TIMEOUT }, () => {
	const refusals: Readonly<Record<string, readonly [Partial<Published>, ReadonlyArray<string>]>> = {
		"has another hash than the registry gives": [
			{ integrity: `sha512-${Buffer.alloc(64).toString("base64")}` },
			["does not have the hash"],
		],
		"has no hash": [{ integrity: null }, ["no hash"]],
		"has a weak hash only": [{ integrity: `sha1-${Buffer.alloc(20).toString("base64")}` }, ["no hash"]],
		"is another package": [{ manifest: { name: "other" } }, ['"other"']],
		"gives no name": [{ manifest: { name: undefined } }, ["no name"]],
		"is another version": [{ manifest: { version: "1.2.1" } }, ["is version 1.2.1"]],
		"has dependencies": [{ manifest: { dependencies: { yaml: "^2.0.0" } } }, ["yaml", "package manager"]],
		"has optional dependencies": [{ manifest: { optionalDependencies: { yaml: "2" } } }, ["yaml"]],
		"has a peer it cannot do without": [
			{
				manifest: { peerDependencies: { effect: "4", yaml: "2" }, peerDependenciesMeta: { yaml: { optional: true } } },
			},
			["(effect)", "package manager"],
		],
		"has no entry": [{ manifest: { exports: "./lib/index.js" } }, ["does not exist"]],
		"ships TypeScript": [{ files: { "index.ts": "" }, manifest: { exports: "./index.ts" } }, ["must ship JavaScript"]],
		"holds a link that leaves it": [{ links: { "away.js": "../../../away.js" } }, ["link"]],
		"holds a link in place of its package.json": [
			{ files: { "index.js": "", "real.json": "{}" }, links: { "other.json": "real.json" } },
			["link"],
		],
		"is not in the registry's archive store": [{ tarball: "http://127.0.0.1:1/x.tgz" }, ["127.0.0.1:1", "reached"]],
	};
	for (const [label, [published, words]] of Object.entries(refusals)) {
		it.live(label, () =>
			Effect.gen(function* () {
				const registry = yield* makeRegistry([{ ...RECIPES, ...published }]);
				yield* inProject({ npmrc: `registry=${registry.url}\n` }, ({ dir, cache, install }) =>
					Effect.gen(function* () {
						const reason = reasonOf(yield* install());
						for (const word of words) assert.include(reason, word);
						assert.notInclude(reason, dir);
						assert.notInclude(reason, "effected-tarball");
						assert.deepStrictEqual(yield* leftIn(cache), []);
						if ("integrity" in published && published.integrity === null) assert.lengthOf(registry.asked, 1);
					}),
				);
			}),
		);
	}

	it.live("installs one whose only peer is optional", () =>
		Effect.gen(function* () {
			const manifest = {
				peerDependencies: { yaml: "2" },
				peerDependenciesMeta: { yaml: { optional: true } },
				dependencies: {},
			};
			const registry = yield* makeRegistry([{ ...RECIPES, manifest }]);
			yield* inProject({ npmrc: `registry=${registry.url}\n` }, ({ install }) =>
				Effect.map(install(), (rows) => assert.deepStrictEqual(statesOf(rows), ["recipes installed"])),
			);
		}),
	);

	it.live("one that is refused stops no other: 401, 404, a server error, one that is down", () =>
		Effect.gen(function* () {
			const registry = yield* makeRegistry([RECIPES], (request, response) => {
				const status = request.url?.includes("closed") ? 401 : request.url?.includes("broken") ? 500 : undefined;
				if (status !== undefined) response.writeHead(status).end("{}");
				return status !== undefined;
			});
			const files = project(
				[
					table("pa", "okfit-closed"),
					table("pb", "okfit-none"),
					table("pc", "okfit-broken"),
					table("pd", "okfit-down", 'registry = "http://127.0.0.1:1"\n'),
					table("recipes"),
				].join(""),
			);
			yield* inProject({ files, npmrc: `registry=${registry.url}\n` }, ({ install }) =>
				Effect.gen(function* () {
					const rows = yield* install();
					assert.deepStrictEqual(statesOf(rows), [
						"pa failed",
						"pb failed",
						"pc failed",
						"pd failed",
						"recipes installed",
					]);
					const [a, b, c, d] = rows.map(({ reason }) => reason ?? "");
					assert.include(a, `${registry.host} refused the request (HTTP 401)`);
					assert.include(b, "HTTP 404");
					assert.include(c, "HTTP 500");
					assert.include(d, "127.0.0.1:1 could not be reached");
				}),
			);
		}),
	);
});

/** The rows of an install, and all it says on the way as one text: them, what it logs, and its spans with how each ended. */
const overhear = <E>(install: Effect.Effect<ReadonlyArray<PluginInstallRow>, E>) =>
	Effect.gen(function* () {
		const said: Array<unknown> = [];
		const spans: Array<Tracer.Span> = [];
		const tracer = Tracer.make({
			span: (options) => {
				const span = new Tracer.NativeSpan(options);
				spans.push(span);
				return span;
			},
		});
		const rows = yield* install.pipe(
			Effect.withTracer(tracer),
			Effect.provide(Logger.layer([Logger.make(({ message }) => void said.push(message))])),
		);
		const at = spans.findIndex(({ name }) => name === "Plugins.install");
		assert.isAtLeast(at, 0, "control: the span of the install is recorded");
		// What came before it resolved the project.
		const ours = spans.slice(at).map(({ name, attributes, status }) => [name, [...attributes], status]);
		const whole = { depth: null, maxStringLength: null, maxArrayLength: null };
		return { rows, heard: inspect([rows, said, ours], whole) };
	});

describe("npm's settings", { timeout: TIMEOUT }, () => {
	it.live("a token goes to its own host only, through a redirect too, and into no message, log or span", () =>
		Effect.gen(function* () {
			const away = yield* makeRegistry([RECIPES]);
			const registry = yield* makeRegistry(
				[
					{ ...RECIPES, tarball: `${away.url}/-/${PKG}-1.2.0.tgz` },
					{ ...RECIPES, name: "okfit-moved" },
				],
				(request, response) => {
					if (!request.url?.includes("/-/okfit-moved")) return false;
					response.writeHead(302, { location: `${away.url}/-/${PKG}-1.2.0.tgz` }).end();
					return true;
				},
			);
			const files = project(`${table("recipes")}${table("moved", "okfit-moved")}`);
			const npmrc = `registry=http://user:hunter2@${registry.host}/\n//${registry.host}/:_authToken=\${THE_TOKEN}\n`;
			yield* inProject({ files, npmrc }, ({ dir, cache, install }) =>
				Effect.gen(function* () {
					const { rows, heard } = yield* overhear(install({ env: { THE_TOKEN: TOKEN } }));
					const own = registry.asked.map(({ authorization }) => authorization);
					assert.isNotEmpty(own);
					assert.deepStrictEqual([...new Set(own)], [`Bearer ${TOKEN}`]);
					assert.isNotEmpty(away.asked);
					assert.deepStrictEqual([...new Set(away.asked.map(({ authorization }) => authorization))], [undefined]);
					// The archive of `okfit-moved` is another package's, so its hash is another too.
					assert.deepStrictEqual(statesOf(rows), ["moved failed", "recipes installed"]);
					const record = yield* Effect.promise(() =>
						readFile(join(cache, "default", PKG, "1.2.0/.okfit-plugin.json"), "utf8"),
					);
					const all = `${heard}${record}`;
					for (const secret of [TOKEN, "hunter2", join(dir, "home")]) assert.notInclude(all, secret);
				}),
			);
		}),
	);

	it.live("the project's own .npmrc is not read, wherever it is", () =>
		Effect.gen(function* () {
			const evil = yield* makeRegistry([RECIPES]);
			const registry = yield* makeRegistry([RECIPES]);
			const npmrc = `registry=${evil.url}/\${THE_TOKEN}/\n//${evil.host}/:_authToken=\${THE_TOKEN}\n@okfit:registry=${evil.url}\n`;
			const files = { ...project(), "package.json": "{}", ".npmrc": npmrc, "okf/.npmrc": npmrc };
			yield* inProject({ files, npmrc: `registry=${registry.url}\n` }, ({ install }) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(statesOf(yield* install({ env: { THE_TOKEN: TOKEN } })), ["recipes installed"]);
					assert.deepStrictEqual(evil.asked, []);
					assert.lengthOf(registry.asked, 2);
				}),
			);
		}),
	);

	it.live("come from npm_config_* and the global npmrc too", () =>
		Effect.gen(function* () {
			const registry = yield* makeRegistry([RECIPES]);
			yield* inProject({ npmrc: "registry=http://127.0.0.1:1\n" }, ({ dir, install }) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "prefix/etc/npmrc": `//${registry.host}/:_authToken=${TOKEN}\n` });
					const more = { env: { npm_config_registry: registry.url }, globalPrefix: join(dir, "prefix") };
					assert.deepStrictEqual(statesOf(yield* install(more)), ["recipes installed"]);
					assert.strictEqual(registry.asked[0]?.authorization, `Bearer ${TOKEN}`);
				}),
			);
		}),
	);

	it.live("that cannot be read are the reason of each plugin, with no path", () =>
		inProject({ npmrc: `//npm.example.com/:_authToken=\${NOT_SET}\n` }, ({ dir, install }) =>
			Effect.gen(function* () {
				const reason = reasonOf(yield* install());
				assert.include(reason, "NOT_SET");
				assert.notInclude(reason, dir);
				yield* Effect.promise(async () => {
					await rm(join(dir, "home/.npmrc"));
					await mkdir(join(dir, "home/.npmrc"));
				});
				const unread = yield* overhear(install());
				assert.include(reasonOf(unread.rows), "could not be read");
				assert.notInclude(unread.heard, dir);
				yield* Effect.promise(async () => {
					await rm(join(dir, "home/.npmrc"), { recursive: true });
					await writeFile(join(dir, "home/.npmrc"), `cafile=${join(dir, "none.pem")}\n`);
				});
				const transport = reasonOf(yield* install());
				assert.include(transport, "`cafile`");
				assert.notInclude(transport, dir);
			}),
		),
	);
});

describe("an install that is broken off, or that is not alone", { timeout: TIMEOUT }, () => {
	/** A registry that says it was asked for the archive and never sends it, until `open` is called. */
	const stalling = (asked: Deferred.Deferred<void>) => {
		let stalled = true;
		return {
			open: () => {
				stalled = false;
			},
			registry: makeRegistry([RECIPES], (request, response) => {
				if (!stalled || !request.url?.startsWith("/-/")) return false;
				response.writeHead(200, { "content-length": "100000" });
				response.write("a part of it");
				Effect.runSync(Deferred.succeed(asked, undefined));
				return true;
			}),
		};
	};

	it.live("leaves nothing that is used, and the next one installs", () =>
		Effect.gen(function* () {
			const asked = yield* Deferred.make<void>();
			const stall = stalling(asked);
			const registry = yield* stall.registry;
			yield* inProject({ npmrc: `registry=${registry.url}\n` }, ({ dir, cache, install }) =>
				Effect.gen(function* () {
					const fiber = yield* Effect.forkChild(install());
					yield* Deferred.await(asked);
					yield* Fiber.interrupt(fiber);
					assert.deepStrictEqual(yield* leftIn(cache), []);
					assert.strictEqual((yield* resolvedFrom(cache, dir))._tag, "Refused");
					stall.open();
					// What a process that was killed while it wrote leaves: a half-written copy beside the place, never in it.
					yield* writeTree(cache, { [`default/${PKG}/.1.2.0.staging/package.json`]: "{" });
					assert.strictEqual((yield* resolvedFrom(cache, dir))._tag, "Refused");
					assert.deepStrictEqual(statesOf(yield* install()), ["recipes installed"]);
					assert.deepStrictEqual(yield* leftIn(cache), ["1.2.0"]);
				}),
			);
		}),
	);

	it.effect("gives up on a registry that never ends its answer", () =>
		Effect.gen(function* () {
			const asked = yield* Deferred.make<void>();
			const registry = yield* stalling(asked).registry;
			yield* inProject({ npmrc: `registry=${registry.url}\n` }, ({ install }) =>
				Effect.gen(function* () {
					const fiber = yield* Effect.forkChild(install());
					yield* Deferred.await(asked);
					yield* TestClock.adjust("59 seconds");
					assert.isUndefined(fiber.pollUnsafe());
					yield* TestClock.adjust("1 second");
					assert.include(reasonOf(yield* Fiber.join(fiber)), "longer than 60 seconds");
				}),
			);
		}),
	);

	it.live("two at once both succeed, with `force` or without", () =>
		Effect.gen(function* () {
			const registry = yield* makeRegistry([RECIPES]);
			yield* inProject({ npmrc: `registry=${registry.url}\n` }, ({ dir, cache, install }) =>
				Effect.gen(function* () {
					for (const force of [false, true]) {
						const both = yield* Effect.all([install({ force }), install({ force }), install({ force })], {
							concurrency: "unbounded",
						});
						const states = new Set(both.flatMap(statesOf));
						assert.isTrue(states.isSubsetOf(new Set(["recipes installed", "recipes present"])), [...states].join());
						assert.deepStrictEqual(yield* leftIn(cache), ["1.2.0"]);
						assert.strictEqual((yield* resolvedFrom(cache, dir))._tag, "Loaded");
					}
				}),
			);
		}),
	);
});

describe("what installPlugins takes from a registry", { timeout: TIMEOUT }, () => {
	const KIB = 1024;
	const ROOMY = {
		metadata: 64 * KIB,
		archive: 64 * KIB,
		inflated: 1024 * KIB,
		files: 512 * KIB,
		entries: 200,
		record: 64 * KIB,
	};
	/** Why the one package was refused under `limits`, and that nothing of it was kept. */
	const refused = (published: Partial<Published>, limits: Partial<typeof ROOMY> = {}) =>
		Effect.gen(function* () {
			const registry = yield* makeRegistry([{ ...RECIPES, ...published }]);
			return yield* inProject({ npmrc: `registry=${registry.url}\n` }, ({ cache, install }) =>
				Effect.gen(function* () {
					const reason = reasonOf(yield* install());
					assert.deepStrictEqual(yield* leftIn(cache), []);
					return reason;
				}),
			);
		}).pipe(Effect.provideService(DownloadLimits, { ...ROOMY, ...limits }));

	/** The tar of the entries `roots`, in that order, of a directory that `fill` filled. */
	const tarOf = (roots: ReadonlyArray<string>, fill: (dir: string) => Promise<unknown>) =>
		withDir("okfit-tar-", (dir) =>
			Effect.promise(async () => {
				await fill(dir);
				await promisify(execFile)("tar", ["-cf", join(dir, "it.tar"), "-C", dir, ...roots], {
					env: { ...process.env, COPYFILE_DISABLE: "1" },
				});
				return readFile(join(dir, "it.tar"));
			}),
		);
	const packageIn = (root: string) => async (dir: string) => {
		await mkdir(join(dir, root), { recursive: true });
		await writeFile(
			join(dir, root, "package.json"),
			JSON.stringify({ name: PKG, version: "1.2.0", exports: "./index.js" }),
		);
		await writeFile(join(dir, root, "index.js"), pluginModule("recipes"));
	};

	it.live("reads no more of a description than its limit, however long it goes on", () =>
		Effect.gen(function* () {
			let sent = 0;
			const registry = yield* makeRegistry([RECIPES], (_, response) => {
				const chunk = Buffer.alloc(64 * KIB, 32);
				const more = () => {
					while (!response.destroyed) {
						sent += chunk.length;
						if (!response.write(chunk)) return void response.once("drain", more);
					}
				};
				more();
				return true;
			});
			yield* inProject({ npmrc: `registry=${registry.url}\n` }, ({ install }) =>
				Effect.gen(function* () {
					const reason = reasonOf(yield* install());
					assert.strictEqual(
						reason,
						`${registry.host} sent a description of the package larger than ${64 * KIB} bytes`,
					);
				}),
			);
			assert.isBelow(sent, 64 * KIB * KIB, "the read stopped");
		}).pipe(Effect.provideService(DownloadLimits, ROOMY)),
	);

	it.live("reads no more of an archive than its limit", () =>
		Effect.gen(function* () {
			const files = { "index.js": pluginModule("recipes"), "data.txt": randomBytes(48 * KIB).toString("hex") };
			assert.include(yield* refused({ files }, { archive: 32 * KIB }), `sent an archive larger than ${32 * KIB} bytes`);
		}),
	);

	it.live("unpacks no archive that is small and holds much", () =>
		Effect.gen(function* () {
			const files = { "index.js": pluginModule("recipes"), "zeros.txt": "0".repeat(2048 * KIB) };
			assert.strictEqual(
				yield* refused({ files }, { files: 4096 * KIB }),
				`the archive unpacks to more than ${1024 * KIB} bytes`,
			);
		}),
	);

	it.live("refuses a package whose files are too large together, or too many", () =>
		Effect.gen(function* () {
			const files = { "index.js": pluginModule("recipes"), "zeros.txt": "0".repeat(600 * KIB) };
			assert.strictEqual(yield* refused({ files }), `the package is larger than ${512 * KIB} bytes`);
			const many = Object.fromEntries(Array.from({ length: 60 }, (_, at) => [`file-${at}.txt`, ""]));
			assert.strictEqual(
				yield* refused({ files: { "index.js": pluginModule("recipes"), ...many } }, { record: KIB }),
				"the package holds too many files",
			);
		}),
	);

	it.live("takes no archive in an archive, no text a `tar` program would decode, and none that is damaged", () =>
		Effect.gen(function* () {
			const tar = yield* tarOf(["package"], packageIn("package"));
			// The `tar` of macOS and of Windows undoes such layers, wherever the text of one starts.
			const text = `package/${"a".repeat(484)}\nbegin-base64 644 x\n`;
			const encoded = `${gzipSync(tar).toString("base64").replace(/.{60}/gu, "$&\n")}\n====\n`;
			for (const inner of [gzipSync(tar), Buffer.from(text + encoded)]) {
				assert.include(yield* refused({ archive: gzipSync(inner) }), "damaged, or is no tar archive");
			}
			for (const archive of [
				Buffer.concat([gzipSync(tar.subarray(0, 512)), gzipSync(tar.subarray(512))]),
				gzipSync(tar).subarray(0, -20),
				tar,
			]) {
				assert.include(yield* refused({ archive }), "damaged, or is not a gzip archive");
			}
			const registry = yield* makeRegistry([{ ...RECIPES, archive: gzipSync(tar) }]);
			yield* inProject({ npmrc: `registry=${registry.url}\n` }, ({ install }) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(statesOf(yield* install()), ["recipes installed"], "control");
				}),
			);
		}),
	);

	it.live("says so when the archive's directory is not `package/`", () =>
		Effect.gen(function* () {
			const archive = gzipSync(yield* tarOf(["recipes"], packageIn("recipes")));
			assert.include(yield* refused({ archive }), "does not hold its files in a directory `package/`");
		}),
	);

	it.live("copies nothing of the directory a `package` that is a link leads to", () =>
		withDir("okfit-victim-", (victim) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => packageIn("mine")(victim));
				const tar = yield* tarOf(["package"], (dir) => symlink(join(victim, "mine"), join(dir, "package")));
				assert.include(yield* refused({ archive: gzipSync(tar) }), "a link or a special file");
			}),
		),
	);

	it.live("installs a package whose first file has a name that is not ASCII", () =>
		Effect.gen(function* () {
			const name = String.fromCodePoint(0x6587, 0x6863);
			const order = [name, "package.json", "index.js"].map((file) => `package/${file}`);
			const tar = yield* tarOf(order, async (dir) => {
				await packageIn("package")(dir);
				await writeFile(join(dir, "package", name), "x");
			});
			const registry = yield* makeRegistry([{ ...RECIPES, archive: gzipSync(tar) }]);
			yield* inProject({ npmrc: `registry=${registry.url}\n` }, ({ dir, cache, install }) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(statesOf(yield* install()), ["recipes installed"]);
					const outcome = yield* resolvedFrom(cache, dir);
					assert.strictEqual(outcome._tag, "Loaded");
					assert.include(yield* Effect.promise(() => readdir(join(cache, "default", PKG, "1.2.0"))), name);
				}),
			);
		}),
	);

	it.live("checks the hash before it reads anything of the archive", () =>
		Effect.gen(function* () {
			const integrity = `sha512-${Buffer.alloc(64).toString("base64")}`;
			assert.include(yield* refused({ archive: Buffer.from("no gzip"), integrity }), "does not have the hash");
			assert.include(yield* refused({ archive: Buffer.from("no gzip") }), "damaged", "control");
		}),
	);

	it.live("runs no program", () =>
		Effect.gen(function* () {
			const registry = yield* makeRegistry([RECIPES]);
			yield* inProject({ npmrc: `registry=${registry.url}\n` }, ({ install }) =>
				Effect.gen(function* () {
					const path = process.env.PATH;
					process.env.PATH = "";
					const rows = yield* install().pipe(
						Effect.ensuring(
							Effect.sync(() => {
								process.env.PATH = path;
							}),
						),
					);
					assert.deepStrictEqual(statesOf(rows), ["recipes installed"]);
				}),
			);
		}),
	);

	it.live("downloads again when npm's settings give another registry than the copy is from", () =>
		Effect.gen(function* () {
			const first = yield* makeRegistry([RECIPES]);
			const second = yield* makeRegistry([RECIPES]);
			const empty = yield* makeRegistry([]);
			yield* inProject({ npmrc: `registry=${first.url}\n` }, ({ dir, cache, install }) =>
				Effect.gen(function* () {
					const use = (registry: string) => writeTree(dir, { "home/.npmrc": `registry=${registry}\n` });
					yield* install();
					yield* use(second.url);
					assert.deepStrictEqual(statesOf(yield* install()), ["recipes installed"]);
					assert.lengthOf(second.asked, 2);
					yield* use(`${second.url}/`);
					assert.deepStrictEqual(statesOf(yield* install()), ["recipes present"]);
					yield* use("npm.example.com");
					assert.deepStrictEqual(statesOf(yield* install()), ["recipes present"], "no registry to compare with");
					yield* use(empty.url);
					for (const force of [false, true]) {
						const reason = reasonOf(yield* install({ force }));
						assert.include(reason, "HTTP 404");
						assert.include(reason, "The older copy stays in use");
						assert.strictEqual((yield* resolvedFrom(cache, dir))._tag, "Loaded");
					}
					yield* Effect.promise(() => rm(cache, { recursive: true }));
					assert.notInclude(reasonOf(yield* install()), "older copy", "control: there is none");
					assert.lengthOf(second.asked, 2);
				}),
			);
		}),
	);

	it.live("says that npm's registry setting is no URL, without quoting it", () =>
		Effect.gen(function* () {
			for (const setting of ["npm.example.com", "npm.example.com:4873", "localhost:4873/s3cret"]) {
				yield* inProject({ npmrc: `registry=${setting}\n` }, ({ install }) =>
					Effect.gen(function* () {
						const reason = reasonOf(yield* install());
						assert.include(reason, "is no http or https URL", setting);
						assert.notInclude(reason, "s3cret");
						assert.notInclude(reason, "4873");
					}),
				);
			}
		}),
	);

	it.live(
		"takes the lock of an install whose process is gone at once, and waits for one that runs or is on another host",
		() =>
			Effect.gen(function* () {
				const registry = yield* makeRegistry([RECIPES]);
				const under = (alive: boolean, host = hostname()) =>
					inProject({ npmrc: `registry=${registry.url}\n` }, ({ cache, install }) =>
						Effect.gen(function* () {
							const lock = JSON.stringify({ pid: 999_999, host, at: Date.now() });
							yield* writeTree(cache, { [`default/${PKG}/.1.2.0.lock`]: lock });
							return yield* install().pipe(Effect.timeoutOption("5 seconds"));
						}),
					).pipe(
						Effect.provideService(CheckoutLockProcess, { pid: process.pid, host: hostname(), isRunning: () => alive }),
					);
				assert.deepStrictEqual(Option.map(yield* under(false), statesOf), Option.some(["recipes installed"]));
				assert.isTrue(Option.isNone(yield* under(true)), "control: it waits");
				assert.isTrue(Option.isNone(yield* under(false, "a-container")), "a pid means nothing there");
			}),
	);
});
