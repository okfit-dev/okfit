import { randomUUID } from "node:crypto";
import { mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { PluginDeclaration } from "@okfit/core";
import { Duration, Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import { MAX_MODULE_BYTES, MODULE_IMPORT_LIMIT, MODULE_IMPORT_TIMEOUT } from "../../src/plugins/moduleFile.js";
import type { PluginOutcome, PluginResolverShape, PluginScope } from "../../src/plugins/resolver.js";
import { PluginResolver } from "../../src/plugins/resolver.js";
import { UNTRUSTED_LINE_CAP } from "../../src/render/plainLine.js";
import { withDir } from "../utils/git.js";
import { PlainPlatform } from "../utils/platform.js";
import { writeTree } from "../utils/set.js";

/** One resolver of its own, so no test shares another's cache. */
const fresh = PluginResolver.use(Effect.succeed).pipe(Effect.provide(PluginResolver.layer({ builtins: [] })));

const scopeOf = (projectRoot: string, confineRoot = projectRoot): PluginScope => ({
	projectRoot,
	confineRoot,
	run: true,
});

const resolve = (resolver: PluginResolverShape, name: string, declaration: PluginDeclaration, scope: PluginScope) =>
	resolver.resolve(name, declaration, scope).pipe(Effect.provide(PlainPlatform));

const refusalOf = (outcome: PluginOutcome) => {
	if (outcome._tag !== "Refused") throw new Error("expected a refusal, got a plugin");
	return outcome.refusal;
};

const loadedOf = (outcome: PluginOutcome) => {
	if (outcome._tag !== "Loaded") throw new Error(`expected a plugin, got: ${refusalOf(outcome).message}`);
	return outcome;
};

const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;
const loadsOf = (key: string): number => ((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;

/** The text of a plugin's module that counts its evaluations under `key`; `extra` goes into the definition. */
const moduleOf = (name: string, key = "__okfit_plugin", extra = ""): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default { contract: 1, name: ${JSON.stringify(name)}, ${extra} };\n`;

/** The files of an installed package that is a plugin named `plugin`. */
const installed = (
	name: string,
	manifest: Readonly<Record<string, unknown>> = {},
	files: Readonly<Record<string, string>> = { "index.js": moduleOf("recipes") },
	at = "node_modules",
): Readonly<Record<string, string>> => ({
	[`${at}/${name}/package.json`]: JSON.stringify({ name, version: "1.2.0", type: "module", ...manifest }),
	...Object.fromEntries(Object.entries(files).map(([file, text]) => [`${at}/${name}/${file}`, text])),
});

const link = (target: string, path: string) =>
	Effect.promise(async () => {
		await mkdir(dirname(path), { recursive: true });
		await symlink(target, path);
	});

const PKG = "@okfit/recipes";

describe("a plugin at a path", { timeout: 60_000 }, () => {
	it.effect("loads from JavaScript and from TypeScript, with its sources", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"tools/a.mjs": moduleOf("recipes"),
					"tools/b.ts": `const name: string = "recipes";\nexport default { contract: 1, name };\n`,
				});
				const resolver = yield* fresh;
				for (const path of ["tools/a.mjs", "tools/b.ts"]) {
					const { plugin, sources, retained } = loadedOf(yield* resolve(resolver, "recipes", { path }, scopeOf(dir)));
					assert.strictEqual(plugin.name, "recipes");
					assert.strictEqual(plugin.origin, "path");
					assert.strictEqual(plugin.display, path);
					assert.isTrue(sources.module.endsWith(path));
					assert.match(sources.digest, /^[0-9a-f]{64}$/u);
					assert.isUndefined(retained);
				}
			}),
		),
	);

	it.effect("may leave the project but not the repository, through a link or not", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					"outside.mjs": moduleOf("recipes", key),
					"repo/shared.mjs": moduleOf("recipes"),
					"repo/project/okfit.toml": "",
				});
				yield* link(join(dir, "outside.mjs"), join(dir, "repo/project/linked.mjs"));
				yield* link(join(dir, "repo/shared.mjs"), join(dir, "repo/project/inside.mjs"));
				const resolver = yield* fresh;
				const scope = scopeOf(join(dir, "repo/project"), join(dir, "repo"));
				for (const path of ["../../outside.mjs", "linked.mjs"]) {
					const refusal = refusalOf(yield* resolve(resolver, "recipes", { path }, scope));
					assert.strictEqual(refusal.code, "plugin-unloadable");
					assert.include(refusal.message, "outside the repository");
					assert.include(refusal.message, "[plugins.recipes]");
					assert.notInclude(refusal.message, dir);
				}
				assert.strictEqual(loadsOf(key), 0);
				for (const path of ["../shared.mjs", "inside.mjs"]) {
					loadedOf(yield* resolve(resolver, "recipes", { path }, scope));
				}
			}),
		),
	);

	it.effect("that is missing, too large, a directory or no module is refused with that reason", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"large.mjs": `${moduleOf("recipes")}//${" ".repeat(MAX_MODULE_BYTES)}`,
					"dir.mjs/file": "",
					"data.json": "{}",
				});
				yield* link(join(dir, "data.json"), join(dir, "data.mjs"));
				const resolver = yield* fresh;
				for (const [path, reason] of [
					["missing.mjs", "does not exist"],
					["large.mjs", `larger than ${MAX_MODULE_BYTES} bytes`],
					["dir.mjs", "could not be read"],
					["data.mjs", "must be an ES module"],
				] as const) {
					const refusal = refusalOf(yield* resolve(resolver, "recipes", { path }, scopeOf(dir)));
					assert.strictEqual(refusal.code, "plugin-unloadable", path);
					assert.include(refusal.message, reason, path);
				}
			}),
		),
	);
});

describe("a plugin that is a package", { timeout: 60_000 }, () => {
	it.effect("is found in the node_modules of a parent, the nearest first, and never above the repository", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...installed("above", {}, undefined, "node_modules"),
					...installed(PKG, {}, undefined, "repo/node_modules"),
					...installed("near", { version: "1.0.0" }, undefined, "repo/node_modules"),
					...installed("near", { version: "2.0.0" }, undefined, "repo/a/node_modules"),
					"repo/a/b/okfit.toml": "",
				});
				const resolver = yield* fresh;
				const scope = scopeOf(join(dir, "repo/a/b"), join(dir, "repo"));
				const { plugin } = loadedOf(yield* resolve(resolver, "recipes", { package: PKG }, scope));
				assert.strictEqual(plugin.origin, "package");
				assert.strictEqual(plugin.display, PKG);
				assert.strictEqual(plugin.version, "1.2.0");
				const near = loadedOf(yield* resolve(resolver, "recipes", { package: "near" }, scope));
				assert.strictEqual(near.plugin.version, "2.0.0");
				const { code, message } = refusalOf(yield* resolve(resolver, "recipes", { package: "above" }, scope));
				assert.strictEqual(code, "plugin-unloadable");
				assert.include(message, "not installed");
				assert.include(message, "the project's package manager");
				assert.notInclude(message, "plugins install");
			}),
		),
	);

	it.effect("must be the version the config declares, when it declares one", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					...installed(PKG, {}, { "index.js": moduleOf("recipes", key) }),
					...installed("unversioned", { version: undefined }),
				});
				const resolver = yield* fresh;
				const wrong = refusalOf(yield* resolve(resolver, "recipes", { package: PKG, version: "1.3.0" }, scopeOf(dir)));
				assert.strictEqual(wrong.code, "plugin-unloadable");
				assert.include(wrong.message, "1.2.0");
				assert.include(wrong.message, "1.3.0");
				assert.strictEqual(loadsOf(key), 0);
				loadedOf(yield* resolve(resolver, "recipes", { package: PKG, version: "1.2.0" }, scopeOf(dir)));
				const none = { package: "unversioned", version: "1.2.0" };
				assert.include(refusalOf(yield* resolve(resolver, "recipes", none, scopeOf(dir))).message, "no version");
				const { plugin } = loadedOf(yield* resolve(resolver, "recipes", { package: "unversioned" }, scopeOf(dir)));
				assert.notProperty(plugin, "version");
			}),
		),
	);

	it.effect("whose package.json gives another name is refused: its version is another package's", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, installed("alias", { name: "real" }));
				const { message } = refusalOf(yield* resolve(yield* fresh, "recipes", { package: "alias" }, scopeOf(dir)));
				assert.include(message, '"real"');
			}),
		),
	);

	it.effect("is entered as Node enters it: exports first, by its conditions in its own order, else main", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const right = { "right.js": moduleOf("recipes"), "wrong.js": 'throw new Error("the wrong entry");\n' };
				const manifests: ReadonlyArray<Readonly<Record<string, unknown>>> = [
					{ exports: "./right.js", main: "./wrong.js" },
					{ exports: { ".": "./right.js" } },
					{
						exports: { ".": { types: "./x.d.ts", require: "./wrong.js", import: "./right.js", default: "./wrong.js" } },
					},
					{ exports: { ".": { node: { import: "./right.js" }, import: "./wrong.js" } } },
					{ exports: { ".": { default: "./right.js", import: "./wrong.js" } } },
					{ exports: { import: "./right.js" } },
					{ main: "right.js" },
				];
				const resolver = yield* fresh;
				for (const [index, manifest] of manifests.entries()) {
					const name = `entry-${index}`;
					yield* writeTree(dir, installed(name, manifest, right));
					loadedOf(yield* resolve(resolver, "recipes", { package: name }, scopeOf(dir)));
				}
				yield* writeTree(dir, installed("legacy", {}, { "index.js": moduleOf("recipes") }));
				loadedOf(yield* resolve(resolver, "recipes", { package: "legacy" }, scopeOf(dir)));
			}),
		),
	);

	it.effect(
		"with no entry, one outside the package, a TypeScript or CommonJS one, or a bad package.json is refused",
		() =>
			withDir("okfit-plugin-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						...installed("subpaths", { exports: { "./x": "./index.js" }, main: "./index.js" }),
						...installed("requires", { exports: { ".": { require: "./index.js" } } }),
						...installed("escapes", { exports: "./../subpaths/index.js" }),
						...installed("linked", { exports: "./link.js" }, {}),
						...installed("typescript", { exports: "./index.ts" }, { "index.ts": moduleOf("recipes") }),
						...installed("commonjs", { main: "index.cjs" }, { "index.cjs": "module.exports = {};" }),
						...installed("absent", { exports: "./gone.js" }),
						"node_modules/broken/package.json": "{",
						"node_modules/list/package.json": "[]",
						"node_modules/bare/README.md": "",
					});
					yield* link(join(dir, "node_modules/subpaths/index.js"), join(dir, "node_modules/linked/link.js"));
					const resolver = yield* fresh;
					for (const [name, reason] of [
						["subpaths", "no entry"],
						["requires", "no entry"],
						["escapes", "no entry"],
						["linked", "outside the package"],
						["typescript", "cannot be loaded from node_modules"],
						["commonjs", "must be an ES module"],
						["absent", "does not exist"],
						["broken", "package.json is not"],
						["list", "package.json is not"],
						["bare", "package.json does not exist"],
					] as const) {
						const { code, message } = refusalOf(yield* resolve(resolver, "recipes", { package: name }, scopeOf(dir)));
						assert.strictEqual(code, "plugin-unloadable", name);
						assert.include(message, reason, name);
						assert.include(message, `"${name}"`);
						assert.notInclude(message, dir, name);
					}
				}),
			),
	);

	it.effect("may import its own files and its own dependencies", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...installed(
						PKG,
						{ exports: "./index.js" },
						{
							"index.js":
								'import { name } from "./name.js";\nimport "helper";\nexport default { contract: 1, name };\n',
							"name.js": 'export const name = "recipes";\n',
						},
					),
					...installed(
						"helper",
						{ main: "index.js" },
						{ "index.js": "export {};\n" },
						`node_modules/${PKG}/node_modules`,
					),
				});
				loadedOf(yield* resolve(yield* fresh, "recipes", { package: PKG }, scopeOf(dir)));
			}),
		),
	);

	it.effect("linked from the workspace loads its TypeScript, and one linked from outside the repository does not", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...installed("local", { exports: "./index.ts" }, { "index.ts": moduleOf("recipes") }, "repo/packages"),
					...installed("away", {}, undefined, "elsewhere"),
				});
				yield* link(join(dir, "repo/packages/local"), join(dir, "repo/node_modules/local"));
				yield* link(join(dir, "elsewhere/away"), join(dir, "repo/node_modules/away"));
				const resolver = yield* fresh;
				const scope = scopeOf(join(dir, "repo"));
				loadedOf(yield* resolve(resolver, "recipes", { package: "local" }, scope));
				const { message } = refusalOf(yield* resolve(resolver, "recipes", { package: "away" }, scope));
				assert.include(message, "outside the repository");
				assert.notInclude(message, "global virtual store");
			}),
		),
	);

	it.effect("in pnpm's global virtual store is refused with the setting that turns it off", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const at = "store/links/@okfit/recipes/1.2.0/abc/node_modules";
				yield* writeTree(dir, {
					...installed(PKG, {}, undefined, at),
					"repo/node_modules/.modules.yaml": JSON.stringify({ virtualStoreDir: "../../store/links" }),
				});
				yield* link(join(dir, at, PKG), join(dir, "repo/node_modules", PKG));
				const { message } = refusalOf(
					yield* resolve(yield* fresh, "recipes", { package: PKG }, scopeOf(join(dir, "repo"))),
				);
				assert.include(message, "virtualStoreType: project");
			}),
		),
	);
});

describe("a plugin's module is loaded totally", { timeout: 60_000 }, () => {
	it.effect("nothing is imported when plugins may not run, and the refusal says so", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { "p.mjs": moduleOf("recipes", key) });
				const resolver = yield* fresh;
				const off = { ...scopeOf(dir), run: false };
				loadedOf(yield* resolve(resolver, "recipes", { path: "p.mjs" }, scopeOf(dir)));
				assert.strictEqual(loadsOf(key), 1);
				yield* writeTree(dir, { "p.mjs": `${moduleOf("recipes", key)}// edited\n` });
				const refusal = refusalOf(yield* resolve(resolver, "recipes", { path: "p.mjs" }, off));
				assert.strictEqual(refusal.code, "plugin-not-loaded");
				assert.include(refusal.message, "[plugins.recipes]");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	const cases: ReadonlyArray<readonly [string, string, string]> = [
		["no default export", "export const recipes = 1;", "no default export"],
		["a default export that is no definition", "export default 5;", "no plugin definition"],
		["another name than its key", 'export default { contract: 1, name: "other" };', '"other"'],
		["a syntax error", "export default (", "importing the module threw"],
		[
			"code that throws with paths in the text",
			`throw new Error("boom\\u001b[31m\\u202e at /Users/someone/x/home.txt and ${"${"}import.meta.url}\\nnext");`.replace(
				/"(boom.*next)"/u,
				"`$1`",
			),
			"boom",
		],
		["a dependency that is not there", 'import "okfit-no-such-package";\nexport default {};', "okfit-no-such-package"],
		[
			"a code nothing declares",
			'export default { contract: 1, name: "recipes", checks: () => [{ id: "recipes/x", codes: ["recipes/y"], source: "profile", status: "implemented", scope: "document", kind: "memoized", reads: {}, run() {} }] };',
			'"recipes/y"',
		],
		[
			"checks that throws",
			'export default { contract: 1, name: "recipes", checks: () => { throw new Error("nope"); } };',
			"checks threw: nope",
		],
		["a getter that throws", 'export default { contract: 1, get name() { throw new Error("getter"); } };', "getter"],
	];
	for (const [label, body, expected] of cases) {
		it.effect(`a module with ${label} is one cleaned refusal`, () =>
			withDir("okfit-plugin-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "p.mjs": `${body}\n` });
					const { code, message } = refusalOf(yield* resolve(yield* fresh, "recipes", { path: "p.mjs" }, scopeOf(dir)));
					assert.strictEqual(code, "plugin-unloadable");
					assert.include(message, "[plugins.recipes]");
					assert.include(message, expected);
					assert.notInclude(message, dir);
					assert.notInclude(message, "/Users/someone");
					assert.notInclude(message, "file://");
					assert.isFalse(/[\p{Cc}\p{Cf}]/u.test(message), JSON.stringify(message));
				}),
			),
		);
	}

	it.effect("a long error keeps its start and its end, where the cause often stands", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"p.mjs": `throw new Error("step one " + "and so on ".repeat(200) + "the port is taken");\n`,
				});
				const { reason } = refusalOf(yield* resolve(yield* fresh, "recipes", { path: "p.mjs" }, scopeOf(dir)));
				assert.isAtMost(reason.length, UNTRUSTED_LINE_CAP);
				assert.match(reason, /^importing the module threw: step one .* … .*the port is taken$/u);
			}),
		),
	);

	it.effect("a long list of problems names whole ones and counts the rest", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const types = Object.fromEntries(Array.from({ length: 40 }, (_, at) => [`Type${at}`, { description: 3 }]));
				const definition = { contract: 1, name: "recipes", types };
				yield* writeTree(dir, { "p.mjs": `export default ${JSON.stringify(definition)};\n` });
				const { reason } = refusalOf(yield* resolve(yield* fresh, "recipes", { path: "p.mjs" }, scopeOf(dir)));
				assert.isAtMost(reason.length, UNTRUSTED_LINE_CAP);
				const parts = reason.split("; ");
				const last = parts.pop();
				for (const part of parts) assert.match(part, /^types\.Type\d+\.description: Expected string$/u);
				assert.strictEqual(last, `and ${40 - parts.length} more`);
			}),
		),
	);

	it.effect("a definition of a later contract is plugin-contract-unsupported", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "p.mjs": "export default { contract: 2 };\n" });
				const refusal = refusalOf(yield* resolve(yield* fresh, "recipes", { path: "p.mjs" }, scopeOf(dir)));
				assert.strictEqual(refusal.code, "plugin-contract-unsupported");
				assert.include(refusal.message, "contract 2");
			}),
		),
	);

	// `it.live`: on the test clock the bound never elapses.
	it.live("a module that never finishes is given up at the limit", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "p.mjs": "await new Promise(() => {});\nexport default {};\n" });
				const { message } = refusalOf(yield* resolve(yield* fresh, "recipes", { path: "p.mjs" }, scopeOf(dir)));
				assert.include(message, `within ${Duration.toSeconds(MODULE_IMPORT_TIMEOUT)} seconds`);
			}),
		),
	);

	it.effect("a plugin named constructor loads", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "p.mjs": moduleOf("constructor") });
				const outcome = yield* resolve(yield* fresh, "constructor", { path: "p.mjs" }, scopeOf(dir));
				assert.strictEqual(loadedOf(outcome).plugin.name, "constructor");
			}),
		),
	);
});

describe("what the resolver keeps", { timeout: 60_000 }, () => {
	it.effect("one frozen value for the bundles that share a plugin, imported once until its text changes", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { "p.mjs": moduleOf("recipes", key) });
				const resolver = yield* fresh;
				const ask = resolve(resolver, "recipes", { path: "p.mjs" }, scopeOf(dir));
				const [a, b] = yield* Effect.all([ask, ask], { concurrency: 2 });
				assert.strictEqual(loadedOf(a).plugin, loadedOf(b).plugin);
				assert.isTrue(Object.isFrozen(loadedOf(a).plugin));
				assert.strictEqual(loadsOf(key), 1);
				yield* writeTree(dir, { "p.mjs": moduleOf("recipes", key, 'description: "New."') });
				const next = loadedOf(yield* ask);
				assert.strictEqual(next.plugin.definition.description, "New.");
				assert.notStrictEqual(next.sources.digest, loadedOf(a).sources.digest);
				assert.strictEqual(loadsOf(key), 2);
			}),
		),
	);

	it.effect("the answer for one name or path is not another's, although the module is the same", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "a/p.mjs": moduleOf("recipes") });
				const resolver = yield* fresh;
				loadedOf(yield* resolve(resolver, "recipes", { path: "a/p.mjs" }, scopeOf(dir)));
				refusalOf(yield* resolve(resolver, "cooking", { path: "a/p.mjs" }, scopeOf(dir)));
				const nested = yield* resolve(resolver, "recipes", { path: "p.mjs" }, scopeOf(join(dir, "a"), dir));
				assert.strictEqual(loadedOf(nested).plugin.display, "p.mjs");
			}),
		),
	);

	it.effect("the last good plugin after an edit that does not load, with the refusal, until one does", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const resolver = yield* fresh;
				const ask = (text: string) =>
					Effect.andThen(
						writeTree(dir, { "p.mjs": text }),
						resolve(resolver, "recipes", { path: "p.mjs" }, scopeOf(dir)),
					);
				const good = loadedOf(yield* ask(moduleOf("recipes"))).plugin;
				const unique = uniqueKey();
				for (const [bad, reason] of [
					[`throw new Error("edit ${unique}");`, "edit"],
					[`export default 5; // ${unique}`, "no plugin definition"],
					[`//${" ".repeat(MAX_MODULE_BYTES)}`, "larger than"],
				] as const) {
					const kept = loadedOf(yield* ask(bad));
					assert.strictEqual(kept.plugin, good);
					assert.strictEqual(kept.retained?.code, "plugin-unloadable");
					assert.include(kept.retained?.message, reason);
				}
				const next = loadedOf(yield* ask(moduleOf("recipes", unique)));
				assert.isUndefined(next.retained);
				assert.notStrictEqual(next.plugin, good);
				// a file that is gone is no edit: nothing of it stays
				yield* Effect.promise(() => rm(join(dir, "p.mjs")));
				refusalOf(yield* resolve(resolver, "recipes", { path: "p.mjs" }, scopeOf(dir)));
			}),
		),
	);

	it.effect("a new version of a package whose module is the same text is a plugin of that version", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const resolver = yield* fresh;
				for (const version of ["1.2.0", "1.3.0"]) {
					yield* writeTree(dir, installed(PKG, { version }));
					const { plugin } = loadedOf(yield* resolve(resolver, "recipes", { package: PKG }, scopeOf(dir)));
					assert.strictEqual(plugin.version, version);
				}
			}),
		),
	);

	it.effect("no last good plugin of a version the config no longer declares", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const resolver = yield* fresh;
				const ask = (version?: string) =>
					resolve(resolver, "recipes", { package: PKG, ...(version === undefined ? {} : { version }) }, scopeOf(dir));
				yield* writeTree(dir, installed(PKG));
				loadedOf(yield* ask("1.2.0"));
				yield* writeTree(dir, installed(PKG, { version: "1.3.0" }, { "index.js": "export default 5;\n" }));
				refusalOf(yield* ask("1.3.0"));
				assert.strictEqual(loadedOf(yield* ask()).plugin.version, "1.2.0");
			}),
		),
	);

	it.effect("no module that changed while it was loading", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const text = moduleOf("recipes");
				yield* writeTree(dir, { "p.mjs": text });
				// Between the digest of the text and its import, the file becomes another.
				const swapping = Layer.effect(
					Digest.Digest,
					Digest.Digest.use((digest) =>
						Effect.succeed({
							...digest,
							digestHex: (algorithm: Digest.Algorithm, data: Uint8Array) =>
								Effect.tap(digest.digestHex(algorithm, data), () =>
									Effect.promise(() => writeFile(join(dir, "p.mjs"), `${text}// other\n`)),
								),
						}),
					),
				).pipe(Layer.provide(PlainPlatform));
				const resolver = yield* fresh;
				const outcome = yield* resolver
					.resolve("recipes", { path: "p.mjs" }, scopeOf(dir))
					.pipe(Effect.provide(swapping), Effect.provide(PlainPlatform));
				assert.include(refusalOf(outcome).message, "changed while it was loading");
				loadedOf(yield* resolve(resolver, "recipes", { path: "p.mjs" }, scopeOf(dir)));
			}),
		),
	);

	it.effect("no more versions of a module than the process may import: the last good one stays", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const resolver = yield* fresh;
				const edit = (version: number) =>
					Effect.andThen(
						writeTree(dir, { "p.mjs": `${moduleOf("recipes", key)}// ${version}\n` }),
						resolve(resolver, "recipes", { path: "p.mjs" }, scopeOf(dir)),
					);
				for (let version = 1; version <= MODULE_IMPORT_LIMIT; version++) {
					assert.isUndefined(loadedOf(yield* edit(version)).retained);
				}
				const past = loadedOf(yield* edit(MODULE_IMPORT_LIMIT + 1));
				assert.include(past.retained?.message, "restart");
				assert.strictEqual(loadsOf(key), MODULE_IMPORT_LIMIT);
			}),
		),
	);

	it.effect("a bounded number of plugins, however many it is asked for", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const resolver = yield* fresh;
				const names = Array.from({ length: 100 }, (_, index) => `p${index}`);
				yield* writeTree(dir, Object.fromEntries(names.map((name) => [`${name}.mjs`, moduleOf(name)])));
				for (const name of names) loadedOf(yield* resolve(resolver, name, { path: `${name}.mjs` }, scopeOf(dir)));
				const { loads, lastGood } = resolver.held();
				assert.strictEqual(loads, 64);
				assert.strictEqual(lastGood, 64);
			}),
		),
	);
});

describe("a plugin that is not there yet", { timeout: 60_000 }, () => {
	const sourceOf = (outcome: PluginOutcome) => (outcome._tag === "Refused" ? outcome.sources?.module : undefined);
	const realOf = (dir: string) => Effect.promise(() => realpath(dir));

	it.effect("a file that is missing is a source, so what watches it sees it made, and made again", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const real = yield* realOf(dir);
				const resolver = yield* fresh;
				const ask = resolve(resolver, "recipes", { path: "tools/p.mjs" }, scopeOf(dir));
				assert.strictEqual(sourceOf(yield* ask), join(real, "tools/p.mjs"));
				yield* writeTree(dir, { "tools/p.mjs": moduleOf("recipes") });
				loadedOf(yield* ask);
				yield* Effect.promise(() => rm(join(dir, "tools/p.mjs")));
				const gone = yield* ask;
				assert.include(refusalOf(gone).message, "does not exist");
				assert.strictEqual(sourceOf(gone), join(real, "tools/p.mjs"));
				yield* writeTree(dir, { "tools/p.mjs": moduleOf("recipes") });
				loadedOf(yield* ask);
			}),
		),
	);

	it.effect("a package that is missing or of another version is known by the package.json that would repair it", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const manifest = join(yield* realOf(dir), "node_modules", PKG, "package.json");
				const ask = resolve(yield* fresh, "recipes", { package: PKG, version: "1.2.0" }, scopeOf(dir));
				const absent = yield* ask;
				assert.include(refusalOf(absent).message, "not installed");
				assert.strictEqual(sourceOf(absent), manifest);
				yield* writeTree(dir, installed(PKG, { version: "1.1.0" }));
				const older = yield* ask;
				assert.include(refusalOf(older).message, "1.1.0");
				assert.strictEqual(sourceOf(older), manifest);
				yield* writeTree(dir, installed(PKG));
				loadedOf(yield* ask);
			}),
		),
	);

	it.effect(
		"nothing outside the repository is a source: a path, a link, a dangling link or a linked node_modules",
		() =>
			withDir("okfit-plugin-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "repo/okfit.toml": "", "away/there.mjs": moduleOf("recipes") });
					yield* link(join(dir, "away/there.mjs"), join(dir, "repo/linked.mjs"));
					yield* link(join(dir, "away/not-there.mjs"), join(dir, "repo/dangling.mjs"));
					yield* link(join(dir, "away"), join(dir, "repo/out"));
					yield* link(join(dir, "away"), join(dir, "repo/node_modules"));
					const resolver = yield* fresh;
					for (const declaration of [
						{ path: "../away/not-there.mjs" },
						{ path: "../away/there.mjs" },
						{ path: "linked.mjs" },
						{ path: "dangling.mjs" },
						{ path: "out/not-there.mjs" },
						{ package: PKG },
					]) {
						const outcome = yield* resolve(resolver, "recipes", declaration, scopeOf(join(dir, "repo")));
						refusalOf(outcome);
						assert.isUndefined(sourceOf(outcome), JSON.stringify(declaration));
					}
				}),
			),
	);
});

describe("a plugin whose import failed", { timeout: 60_000 }, () => {
	it.effect("is imported again at the next resolution: a file or a package it needs may have come", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					"file.mjs": `import "./helper.mjs";\n${moduleOf("recipes", key)}`,
					"dep.mjs": `import "okfit-late-dependency";\n${moduleOf("recipes", key)}`,
				});
				const resolver = yield* fresh;
				const ask = (path: string) => resolve(resolver, "recipes", { path }, scopeOf(dir));
				for (const path of ["file.mjs", "dep.mjs"]) refusalOf(yield* ask(path));
				assert.strictEqual(loadsOf(key), 0);
				yield* writeTree(dir, {
					"helper.mjs": "export {};\n",
					...installed("okfit-late-dependency", { main: "index.js" }, { "index.js": "export {};\n" }),
				});
				for (const path of ["file.mjs", "dep.mjs"]) loadedOf(yield* ask(path));
				// And what loaded is kept, as any plugin that loaded is.
				loadedOf(yield* ask("file.mjs"));
				assert.strictEqual(loadsOf(key), 2);
			}),
		),
	);

	it.effect("uses up no budget and runs no code while it stays broken, however often it is asked for", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const broken = `${moduleOf("recipes", key)}throw new Error("still broken");\n`;
				yield* writeTree(dir, { "p.mjs": broken });
				const resolver = yield* fresh;
				const ask = resolve(resolver, "recipes", { path: "p.mjs" }, scopeOf(dir));
				for (let turn = 0; turn < MODULE_IMPORT_LIMIT * 2; turn++) {
					assert.include(refusalOf(yield* ask).message, "still broken");
				}
				assert.strictEqual(loadsOf(key), 1);
				yield* writeTree(dir, { "p.mjs": moduleOf("recipes", key) });
				loadedOf(yield* ask);
			}),
		),
	);

	it.effect("a definition that was judged and refused is not judged again", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const count = `globalThis.${key} = (globalThis.${key} ?? 0) + 1;`;
				yield* writeTree(dir, {
					"p.mjs": `export default { contract: 1, name: "recipes", checks: () => { ${count} return 5; } };\n`,
				});
				const resolver = yield* fresh;
				const ask = resolve(resolver, "recipes", { path: "p.mjs" }, scopeOf(dir));
				for (let turn = 0; turn < 3; turn++) assert.include(refusalOf(yield* ask).message, "did not return a list");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	// `it.live`: on the test clock the bound never elapses.
	it.live("one that ran out of time is waited for once, and loads when it has finished since", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					"p.mjs": `await new Promise((resolve) => { globalThis.${key} = resolve; });\nexport default { contract: 1, name: "recipes" };\n`,
				});
				const resolver = yield* fresh;
				const ask = resolve(resolver, "recipes", { path: "p.mjs" }, scopeOf(dir));
				refusalOf(yield* ask);
				const [took, again] = yield* Effect.timed(ask);
				assert.include(refusalOf(again).message, "did not finish importing");
				assert.isBelow(Duration.toMillis(took), 2000);
				(globalThis as unknown as Record<string, () => void>)[key]?.();
				loadedOf(yield* ask);
			}),
		),
	);

	it.effect("a default export that is a rejected promise is one refusal", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "p.mjs": 'export default Promise.reject(new Error("late"));\n' });
				const outcome = yield* resolve(yield* fresh, "recipes", { path: "p.mjs" }, scopeOf(dir));
				assert.include(refusalOf(outcome).message, "the default export is a promise");
			}),
		),
	);

	it.effect("the front end is told before the first plugin's code may run, and never for a built-in", () =>
		withDir("okfit-plugin-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, { "p.mjs": moduleOf("recipes", key) });
				const told: Array<number> = [];
				const resolver = yield* PluginResolver.use(Effect.succeed).pipe(
					Effect.provide(
						PluginResolver.layer({
							builtins: [{ contract: 1, name: "okfit" }],
							onPluginCode: () => told.push(loadsOf(key)),
						}),
					),
				);
				yield* resolver.builtins;
				refusalOf(yield* resolve(resolver, "recipes", { path: "absent.mjs" }, scopeOf(dir)));
				assert.deepStrictEqual(told, []);
				loadedOf(yield* resolve(resolver, "recipes", { path: "p.mjs" }, scopeOf(dir)));
				assert.deepStrictEqual(told, [0]);
			}),
		),
	);
});
