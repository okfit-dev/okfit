import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { Diagnostic } from "@okfit/core";
import { DateTime, Effect, Layer, Option } from "effect";
import { describeChecks } from "../../src/checks/status.js";
import { HostRestriction } from "../../src/config/hostRestriction.js";
import { buildConfigLayer } from "../../src/config/layer.js";
import { resolveProjectConfig } from "../../src/config/resolve.js";
import { resolveBundleSet, selectBundles } from "../../src/config/set.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { describeProfile } from "../../src/render/context.js";
import { diagnosticsOf, runSet } from "../../src/validate/runSet.js";
import { machineEnv } from "../utils/configEnv.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import {
	conceptText,
	installedPlugin,
	loadsOf,
	mountedPluginProject,
	pluginModule,
	uniqueKey,
} from "../utils/plugins.js";
import { HOSTILE_PROSE } from "../utils/profiles.js";
import { entryNamed, writeTree } from "../utils/set.js";

// What a config that declares plugins resolves to and reports, over real files. The rules of the composition itself are in
// compose.test.ts, and those of the resolver in resolver.test.ts.

type Tree = Readonly<Record<string, string>>;

const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));
const now = DateTime.makeUnsafe("2030-01-01T00:00:00Z");
const TIMEOUT = 60_000;

/** A project whose own bundle is `okf`, with `config` after the `[bundle]` table and one concept of the type `Recipe`. */
const project = (config: string, files: Tree = {}, bundle = 'profile = "none"\n'): Tree => ({
	"okfit.toml": `[bundle]\npath = "okf"\n${bundle}\n[lint]\nmissing_index = "off"\ngenerated_missing = "off"\nstatus_missing = "off"\n\n${config}`,
	"okf/index.md": "# Index\n",
	"okf/a.md": conceptText("Recipe"),
	...files,
});

const RECIPES = '[plugins.recipes]\npath = "tools/recipes.js"\n';
const recipesAt = (options?: Parameters<typeof pluginModule>[1]): Tree => ({
	"package.json": '{ "type": "module" }\n',
	"tools/recipes.js": pluginModule("recipes", options),
});

/** The project at `dir` as okfit resolves it when it runs there, or in `cwd`, with `--config` or `--root` when given, its set, and all that a validation reports. */
const validated = (dir: string, cwd = dir, named: { readonly config?: string; readonly root?: string } = {}) =>
	Effect.gen(function* () {
		const systemConfigDir = join(dir, "etc");
		const explicitConfigPath = Option.fromUndefinedOr(named.config);
		const pathArg = Option.fromUndefinedOr(named.root);
		const resolved = yield* resolveProjectConfig({
			pathArg,
			explicitConfigPath,
			cwd,
			systemConfigDir,
		}).pipe(
			Effect.provide(buildConfigLayer({ explicitConfigPath, discoveryCwd: named.root ?? cwd, systemConfigDir })),
			Effect.provide(machineEnv(dir)),
		);
		const set = yield* resolveBundleSet(resolved);
		const { runs, issues } = yield* runSet({ set, bundles: yield* selectBundles(set, Option.none()), now });
		const found: ReadonlyArray<Diagnostic> = [
			...issues,
			...runs.flatMap((ran) =>
				Option.match(ran.result, {
					onNone: () => diagnosticsOf(ran),
					onSome: ({ report, profileDiagnostics }) => [...report.conformance, ...report.lint, ...profileDiagnostics],
				}),
			),
		];
		return { resolved, set, found };
	});

const line = (dir: string, { severity, code, file, message }: Diagnostic): string =>
	`${severity} ${code} ${file.replace(`${dir}/`, "")}: ${message}`;

/** What a validation of `tree` reports, one line per finding. */
const reported = (tree: Tree) =>
	withDir("okfit-plugins-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, tree);
			const { found } = yield* validated(dir);
			return found.map((finding) => line(dir, finding));
		}),
	).pipe(Effect.provide(platform));

const FOUND = "warning recipes/found a.md: recipes found one";
const UNKNOWN = "unknown-type";
const having = (lines: ReadonlyArray<string>, text: string) => lines.filter((each) => each.includes(text));

describe("a declared plugin", { timeout: TIMEOUT }, () => {
	it.effect("runs its checks, chosen or not, at the level its code declares, and gives no type nobody asked for", () =>
		Effect.gen(function* () {
			const lines = yield* reported(project(RECIPES, recipesAt()));
			assert.lengthOf(lines, 1, lines.join("\n"));
			assert.deepStrictEqual(lines, [FOUND]);
			// control: a type the config does not declare is unknown once the config declares any
			const typed = yield* reported(project(`${RECIPES}\n[types.Note]\n`, recipesAt()));
			assert.lengthOf(having(typed, UNKNOWN), 1);
			const listed = yield* reported(project(`${RECIPES}types = ["Recipe"]\n\n[types.Note]\n`, recipesAt()));
			assert.deepStrictEqual(listed, [FOUND]);
		}),
	);

	it.effect("has its levels set by [lint.<plugin>] and by an override", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(yield* reported(project(`[lint.recipes]\nfound = "off"\n\n${RECIPES}`, recipesAt())), []);
			assert.deepStrictEqual(
				yield* reported(
					project(
						`${RECIPES}\n[overrides.one]\nfiles = ["okf/a.md"]\n\n[overrides.one.lint.recipes]\nfound = "error"\n`,
						recipesAt(),
					),
				),
				["error recipes/found a.md: recipes found one"],
			);
		}),
	);

	it.effect("with a pattern okfit cannot use is told which one, as it is written", () =>
		Effect.gen(function* () {
			const rule = (find: string) =>
				`style_rules: { a: { title: "a", guidance: "a", check: { kind: "pattern", patterns: [{ find: ${find}, say: "b" }] } } },`;
			const said = (find: string) =>
				Effect.map(
					reported(
						project(RECIPES, {
							"package.json": '{ "type": "module" }\n',
							"tools/recipes.js": `export default { contract: 1, name: "recipes", ${rule(find)} };\n`,
						}),
					),
					(lines) => lines.join("\n"),
				);
			assert.include(yield* said("/\\-/"), "the pattern /\\-/ is not valid with the flag `u`");
			assert.include(yield* said("/(?:\\bfoo)?/"), "the pattern /(?:\\bfoo)?/ matches an empty text");
			assert.include(yield* said("/\\bfoo|/"), "the pattern /\\bfoo|/ matches an empty text");
			const hidden = yield* said('new RegExp("a?" + String.fromCodePoint(0x202e) + "?")');
			assert.include(hidden, "the pattern /a?<U+202E>?/ matches");
			// control: a real path in what the module says is hidden still
			const thrown = yield* reported(
				project(RECIPES, {
					"package.json": '{ "type": "module" }\n',
					"tools/recipes.js": String.raw`throw new Error("no C:\\Users\\ann\\a.js or \\\\host\\share here");`,
				}),
			);
			assert.include(thrown.join("\n"), "no <path> or <path> here");
		}),
	);

	it.effect("of a package is loaded from node_modules, and a local TypeScript module needs no build", () =>
		Effect.gen(function* () {
			const lines = yield* reported(
				project(
					'[plugins.recipes]\npackage = "@acme/recipes"\nversion = "1.2.0"\n\n[plugins.local]\npath = "local.ts"\n',
					{
						"package.json": '{ "type": "module" }\n',
						...installedPlugin("@acme/recipes", pluginModule("recipes")),
						"local.ts": `const level: string = "x";\nvoid level;\n${pluginModule("local", { type: "Note" })}`,
						"okf/b.md": conceptText("Note"),
					},
				),
			);
			assert.sameMembers(lines, [FOUND, "warning local/found b.md: local found one"]);
		}),
	);

	it.effect("changes nothing of a config that declares none", () =>
		withDir("okfit-plugins-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, project("", {}, ""));
				const { resolved, set } = yield* validated(dir);
				const profile = Option.getOrThrow(resolved.profile);
				assert.strictEqual(resolved.composition.checks, profile.plugin.checks);
				assert.strictEqual(resolved.composition.config, profile.config);
				assert.deepStrictEqual(resolved.composition.plugins, []);
				assert.deepStrictEqual(resolved.moduleSources, []);
				assert.strictEqual(entryNamed(set, "okf").composition, resolved.composition);
			}),
		).pipe(Effect.provide(platform)),
	);
});

describe("[bundle] profile and style", { timeout: TIMEOUT }, () => {
	it.effect("a qualified profile brings the plugin's types, tags and levels", () =>
		withDir("okfit-plugins-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...project(RECIPES, recipesAt(), 'profile = "recipes/home"\n'),
					"okf/b.md": conceptText("Other"),
				});
				const { resolved, found } = yield* validated(dir);
				assert.strictEqual(Option.getOrThrow(resolved.profile).name, "recipes/home");
				assert.strictEqual(resolved.profileName, "recipes/home");
				assert.property(resolved.config.types, "Recipe");
				assert.property(resolved.config.tags, "recipes-tag");
				assert.isUndefined(resolved.config.types?.Decision, "nothing of the default profile");
				const lines = found.map((finding) => line(dir, finding));
				assert.lengthOf(having(lines, UNKNOWN), 1);
				assert.include(having(lines, UNKNOWN)[0], "b.md");
			}),
		).pipe(Effect.provide(platform)),
	);

	it.effect("the project's own table goes over a plugin's definition, and is no clash", () =>
		withDir("okfit-plugins-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(
					dir,
					project(`${RECIPES}\n[types.Recipe]\ndescription = "Ours."\n`, recipesAt(), 'profile = "recipes/home"\n'),
				);
				const { resolved, found } = yield* validated(dir);
				assert.strictEqual(resolved.config.types?.Recipe?.description, "Ours.");
				assert.deepStrictEqual(
					found.map(({ code }) => code),
					["recipes/found"],
				);
			}),
		).pipe(Effect.provide(platform)),
	);

	it.effect("a name that is not there is a finding on the config file, and the defaults hold", () =>
		Effect.gen(function* () {
			for (const [profile, told] of [
				["recipes/nope", 'the plugin "recipes" has no such profile (its profiles are "home")'],
				["cooking/home", 'no plugin named "cooking" is declared in [plugins] (it declares "recipes")'],
				["home", 'for the plugin\'s profile write "recipes/home"'],
			] as const) {
				const lines = yield* reported(project(RECIPES, recipesAt(), `profile = "${profile}"\n`));
				assert.lengthOf(having(lines, "config-unknown-key okfit.toml"), 1, lines.join("\n"));
				assert.include(having(lines, "config-unknown-key")[0], told);
				assert.lengthOf(lines, 2);
			}
		}),
	);

	it.effect("a style of a plugin works by its qualified name, and one nobody has is a finding", () =>
		Effect.gen(function* () {
			const long = conceptText("Recipe", "This sentence has rather more than five words in it.");
			const styled = (style: string) =>
				reported(project(`${RECIPES}`, { ...recipesAt(), "okf/a.md": long }, `profile = "none"\nstyle = "${style}"\n`));
			assert.lengthOf(having(yield* styled("recipes/plain"), "style-sentence-length"), 1);
			const none = yield* reported(project(RECIPES, { ...recipesAt(), "okf/a.md": long }));
			assert.lengthOf(having(none, "style-"), 0, "a style that is not selected does nothing");
			const unknown = yield* styled("recipes/fancy");
			assert.lengthOf(having(unknown, "config-unknown-key"), 1);
			assert.include(having(unknown, "config-unknown-key")[0], "recipes/fancy");
			// The profile's own styles go by their bare name.
			const bare = yield* reported(
				project(RECIPES, { ...recipesAt(), "okf/a.md": long }, 'profile = "recipes/home"\nstyle = "plain"\n'),
			);
			assert.lengthOf(having(bare, "style-sentence-length"), 1);
			assert.lengthOf(having(bare, "config-unknown-key"), 0);
		}),
	);

	it.effect(
		"rules with a mistake are one finding on the file that declares the plugin, and its style does nothing",
		() =>
			Effect.gen(function* () {
				const lines = yield* reported(
					project(
						RECIPES,
						recipesAt({ extra: 'style_graph: () => { throw new Error("no graph"); },' }),
						'profile = "none"\nstyle = "recipes/plain"\n',
					),
				);
				assert.lengthOf(lines, 2, lines.join("\n"));
				const [told = "", ...rest] = having(lines, "plugin-style-invalid");
				assert.lengthOf(rest, 0);
				assert.match(told, /^warning plugin-style-invalid okfit\.toml: the plugin "recipes": .*no graph/);
				const off = yield* reported(
					project(
						`[lint]\nplugin_style_invalid = "off"\n\n${RECIPES}`.replace("[lint]\n", ""),
						recipesAt({ extra: "style_graph: () => 1," }),
						'profile = "none"\nstyle = "recipes/plain"\n',
					),
				);
				assert.lengthOf(having(off, "style"), 0, off.join("\n"));
			}),
	);

	it.effect("a bare style in the local file is looked up in the plugin of the profile the other file names", () =>
		Effect.gen(function* () {
			const lines = yield* reported({
				...project(RECIPES, recipesAt(), 'profile = "recipes/home"\n'),
				"okfit.local.toml": '[bundle]\nstyle = "plain"\n',
			});
			assert.lengthOf(having(lines, "config-unknown-key"), 0, lines.join("\n"));
		}),
	);

	it.effect("a mounted bundle whose plugin may not run has no style, and one finding says why", () =>
		Effect.gen(function* () {
			const mounted = (checkout = "") => {
				const tree = mountedPluginProject(uniqueKey(), checkout);
				const own = tree["ss/aa/okfit.toml"] ?? "";
				return {
					...tree,
					"ss/aa/okfit.toml": own.replace('profile = "none"\n', 'profile = "none"\nstyle = "recipes/plain"\n'),
					"ss/aa/a.md": conceptText("Recipe", "This sentence has rather more than five words in it."),
				};
			};
			const refused = yield* reported(mounted());
			assert.lengthOf(having(refused, "plugin-not-loaded"), 1, refused.join("\n"));
			assert.lengthOf(having(refused, "style"), 0, refused.join("\n"));
			// Control: with the checkout trusted the mounted bundle is judged by its own plugin's style.
			assert.lengthOf(having(yield* reported(mounted("trusted = true\n")), "style-sentence-length"), 1);
		}),
	);
});

describe("a plugin that did not load", { timeout: TIMEOUT }, () => {
	const broken = {
		"package.json": '{ "type": "module" }\n',
		"tools/recipes.js": 'throw new Error("no oven");\n',
	};

	it.effect("is one finding on the file that declares it, and nothing it would have defined is called unknown", () =>
		Effect.gen(function* () {
			const config = `${RECIPES}types = ["Recipe"]\n\n[types.Note]\nrequired = ["owner"]\n\n[types.Note.fields.owner]\ndescription = "Who."\n\n[lint.recipes]\nfound = "error"\nother = "off"\n`;
			const lines = yield* reported({
				...project(config, broken, 'profile = "recipes/home"\nstyle = "recipes/plain"\n'),
				"okf/b.md": conceptText("Note", "See [gone](gone.md)."),
			});
			assert.lengthOf(having(lines, "plugin-unloadable okfit.toml"), 1);
			assert.include(having(lines, "plugin-unloadable")[0], '[plugins.recipes] path "tools/recipes.js"');
			assert.include(having(lines, "plugin-unloadable")[0], "no oven");
			// what okfit knows it still says: the other checks run, and so do those of a type somebody defines
			assert.lengthOf(having(lines, "broken-links"), 1);
			assert.lengthOf(having(lines, "required-key-missing"), 1);
			assert.lengthOf(lines, 3, lines.join("\n"));
		}),
	);

	it.effect("does not make a namespace nobody declares known", () =>
		Effect.gen(function* () {
			const lines = yield* reported(project(`${RECIPES}\n[lint.cooking]\nfound = "error"\n`, broken));
			assert.lengthOf(having(lines, "cooking"), 1);
		}),
	);

	it.effect("is told on the local config file when that declares it", () =>
		Effect.gen(function* () {
			const lines = yield* reported({ ...project("", broken), "okfit.local.toml": RECIPES });
			assert.lengthOf(having(lines, "plugin-unloadable okfit.local.toml"), 1, lines.join("\n"));
		}),
	);
});

describe("two plugins with one definition", { timeout: TIMEOUT }, () => {
	it.effect("are one finding, the same whichever the file declares first", () =>
		Effect.gen(function* () {
			const files = {
				"package.json": '{ "type": "module" }\n',
				"aa.js": pluginModule("aa", { type: "constructor" }),
				"bb.js": pluginModule("bb", { type: "constructor" }),
				"okf/a.md": conceptText("constructor"),
			};
			const table = (name: string) => `[plugins.${name}]\npath = "${name}.js"\ntypes = ["constructor"]\n`;
			const one = yield* reported(project(table("aa") + table("bb"), files));
			const other = yield* reported(project(table("bb") + table("aa"), files));
			assert.sameMembers([...one], [...other]);
			assert.lengthOf(having(one, "plugin-definition-clash okfit.toml"), 1);
			assert.lengthOf(having(one, UNKNOWN), 0);
			assert.lengthOf(having(one, "/found"), 2);
		}),
	);
});

describe("where a plugin may run", { timeout: TIMEOUT }, () => {
	/** What is reported and whether the plugin's module was ever imported. */
	const withheld = (tree: (module: Tree) => Tree, reason?: string) =>
		withDir("okfit-plugins-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, tree(recipesAt({ key })));
				const { found } = yield* validated(dir).pipe(Effect.provideService(HostRestriction, { reason: () => reason }));
				return { loads: loadsOf(key), lines: found.map((finding) => line(dir, finding)) };
			}),
		).pipe(Effect.provide(platform));

	const USER = "xdg/okfit/config.toml";
	const SYSTEM = "etc/okfit/config.toml";

	it.effect("not when a config layer or the host says no: one finding with the reason, and no import", () =>
		Effect.gen(function* () {
			const cases: ReadonlyArray<readonly [string, (module: Tree) => Tree, string?]> = [
				[
					"load_plugins is false in",
					(module) => ({
						...project(RECIPES, module),
						"okfit.toml": `load_plugins = false\n${project(RECIPES)["okfit.toml"]}`,
					}),
				],
				[
					"load_plugins is false in the local",
					(module) => ({
						...project(RECIPES, module),
						"okfit.local.toml": "load_plugins = false\n",
					}),
				],
				["in the user config", (module) => ({ ...project(RECIPES, module), [USER]: "load_plugins = false\n" })],
				["in the system config", (module) => ({ ...project(RECIPES, module), [SYSTEM]: "load_plugins = false\n" })],
				[
					"allow_code is false in okfit.toml",
					(module) => project(`${RECIPES}\n[profiles]\nallow_code = false\n`, module),
				],
				[
					"allow_code is false in the user config",
					(module) => ({
						...project(RECIPES, module),
						[USER]: "[profiles]\nallow_code = false\n",
					}),
				],
				["the window is restricted", (module) => project(RECIPES, module), "the window is restricted"],
			];
			for (const [because, tree, reason] of cases) {
				const { loads, lines } = yield* withheld(tree, reason);
				assert.strictEqual(loads, 0, because);
				assert.lengthOf(having(lines, "plugin-not-loaded okfit.toml"), 1, `${because}\n${lines.join("\n")}`);
				assert.include(having(lines, "plugin-not-loaded")[0] ?? "", because, having(lines, "plugin-not-loaded")[0]);
			}
		}),
	);

	it.effect("in the project's own config, with no allow_code and whatever a user-level config turns on", () =>
		Effect.gen(function* () {
			const { loads, lines } = yield* withheld((module) => ({
				...project(RECIPES, module),
				[USER]: "load_plugins = true\n",
			}));
			assert.strictEqual(loads, 1);
			assert.deepStrictEqual(lines, [FOUND]);
		}),
	);

	it.effect("not from a config in a directory above, outside any git repository, unless it is named", () =>
		withDir("okfit-plugins-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...project(RECIPES, recipesAt()), "deep/er/note.txt": "" });
				const below = join(dir, "deep/er");
				const { resolved, found } = yield* validated(dir, below);
				const lines = found.map((each) => line(dir, each));
				assert.lengthOf(lines, 1, lines.join("\n"));
				assert.match(lines[0] ?? "", /^info plugin-not-loaded okfit\.toml: .*in a directory above.*git repository/);
				assert.notInclude(lines[0] ?? "", dir);
				assert.isDefined(resolved.pluginsOff);
				// controls: the directory that holds it, the file named, and the same place inside a repository
				const ran = (validation: { readonly found: ReadonlyArray<Diagnostic> }) =>
					validation.found.map((each) => line(dir, each));
				assert.deepStrictEqual(ran(yield* validated(dir)), [FOUND]);
				assert.deepStrictEqual(ran(yield* validated(dir, below, { config: join(dir, "okfit.toml") })), [FOUND]);
				assert.deepStrictEqual(ran(yield* validated(dir, below, { root: dir })), [FOUND]);
				const rooted = yield* validated(dir, dir, { root: below });
				assert.isDefined(rooted.resolved.pluginsOff);
				yield* writeTree(dir, { ".git/HEAD": "ref: refs/heads/main\n" });
				assert.deepStrictEqual(ran(yield* validated(dir, below)), [FOUND]);
			}),
		).pipe(Effect.provide(platform)),
	);

	it.effect("from a config under .config of the directory okfit runs in, outside any git repository", () =>
		withDir("okfit-plugins-", (dir) =>
			Effect.gen(function* () {
				const { "okfit.toml": config = "", ...files } = project(RECIPES, recipesAt());
				yield* writeTree(dir, { ...files, ".config/okfit.toml": config });
				assert.deepStrictEqual(
					(yield* validated(dir)).found.map((each) => line(dir, each)),
					[FOUND],
				);
			}),
		).pipe(Effect.provide(platform)),
	);

	it.effect("not from a user-level config, which is told so, whether or not a project's config governs", () =>
		Effect.gen(function* () {
			const below = yield* withheld((module) => ({ ...project("", module), [USER]: RECIPES }));
			assert.strictEqual(below.loads, 0);
			assert.lengthOf(having(below.lines, `config-misplaced-key ${USER}`), 1, below.lines.join("\n"));
			const governing = yield* withheld((module) => {
				const { "okfit.toml": _, ...rest } = project("", module);
				return { ...rest, [USER]: RECIPES };
			});
			assert.strictEqual(governing.loads, 0);
			assert.lengthOf(having(governing.lines, `config-misplaced-key ${USER}`), 1, governing.lines.join("\n"));
			assert.lengthOf(having(governing.lines, "plugin-"), 0);
		}),
	);

	it.effect("whatever a user-level or system config says under [plugins], which no run fails over", () =>
		Effect.gen(function* () {
			const wrong = ['[plugins."Bad Name"]\npath = "x.js"\n', "[plugins.good]\nversion = 3\n", "plugins = 3\n"];
			for (const [file, text] of [USER, SYSTEM].flatMap((each) => wrong.map((said) => [each, said] as const))) {
				const below = yield* withheld((module) => ({ ...project(RECIPES, module), [file]: text }));
				assert.strictEqual(below.loads, 1, text);
				assert.lengthOf(having(below.lines, `config-misplaced-key ${file}`), 1, below.lines.join("\n"));
				assert.lengthOf(below.lines, 2, below.lines.join("\n"));
				const governing = yield* withheld((module) => {
					const { "okfit.toml": _, ...rest } = project("", module);
					return { ...rest, [file]: text };
				});
				assert.lengthOf(having(governing.lines, `config-misplaced-key ${file}`), 1, governing.lines.join("\n"));
			}
			// The rest of such a file still counts: its refusal holds.
			const refusing = yield* withheld((module) => ({
				...project(RECIPES, module),
				[USER]: `load_plugins = false\n${wrong[0]}`,
			}));
			assert.strictEqual(refusing.loads, 0);
			assert.include(having(refusing.lines, "plugin-not-loaded")[0], "in the user config");
		}),
	);

	it.effect("and a wrong table in the project's own config, or a wrong key elsewhere in the user's, still fails", () =>
		Effect.gen(function* () {
			const trees: ReadonlyArray<Tree> = [
				project('[plugins."Bad Name"]\npath = "x.js"\n'),
				{ ...project(""), [USER]: "load_plugins = 3\n" },
			];
			for (const tree of trees) {
				const error = yield* Effect.flip(withheld(() => tree));
				assert.strictEqual(error._tag, "ConfigValidationError");
			}
		}),
	);

	/** A project that mounts the bundle `aa` of the checkout `ss`, whose own config declares the plugin. */
	const mounted =
		(checkout: string, consumer = "", bundle = "") =>
		(module: Tree): Tree => ({
			...project(
				`[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\n${checkout}\n${consumer}`,
			),
			"ss/.git/HEAD": "ref: refs/heads/main\n",
			"ss/aa/okfit.toml": `${bundle}[bundle]\npath = "."\nprofile = "none"\n\n[plugins.recipes]\npath = "../tools/recipes.js"\n`,
			"ss/aa/index.md": "# Index\n",
			"ss/aa/a.md": conceptText("Recipe"),
			"ss/package.json": module["package.json"] ?? "",
			"ss/tools/recipes.js": module["tools/recipes.js"] ?? "",
		});

	it.effect("of a mounted bundle only when its checkout is trusted, and for that bundle alone", () =>
		Effect.gen(function* () {
			const untrusted = yield* withheld(mounted(""));
			assert.strictEqual(untrusted.loads, 0);
			assert.lengthOf(having(untrusted.lines, "plugin-not-loaded"), 1);
			assert.include(having(untrusted.lines, "plugin-not-loaded")[0], 'the checkout "ss" is not trusted');
			const trusted = yield* withheld(mounted("trusted = true\n"));
			assert.strictEqual(trusted.loads, 1);
			// The own bundle has a Recipe too, and declares no plugin.
			assert.deepStrictEqual(having(trusted.lines, "recipes/found"), [FOUND]);
			assert.lengthOf(having(trusted.lines, "plugin-"), 0);
		}),
	);

	/** The checkout's bundle declares an installed package, of which the project and the checkout each have a copy. */
	const shared =
		(consumer: string, bundle: string, checkout = "") =>
		(module: Tree): Tree => {
			const theirs = uniqueKey();
			return {
				...mounted(checkout, consumer)(module),
				...installedPlugin(
					"okfit-recipes",
					(module["tools/recipes.js"] ?? "").replaceAll("found one", "of the project"),
				),
				...Object.fromEntries(
					Object.entries(installedPlugin("okfit-recipes", pluginModule("recipes", { key: theirs }))).map(
						([file, text]) => [`ss/${file}`, text],
					),
				),
				"ss/aa/okfit.toml": `[bundle]\npath = "."\nprofile = "none"\n\n[plugins.recipes]\n${bundle}`,
			};
		};
	const PACKAGE = 'package = "okfit-recipes"\nversion = "1.2.0"\n';

	it.effect("of a mounted bundle as the project's own copy when the project declares the same one", () =>
		Effect.gen(function* () {
			const { loads, lines } = yield* withheld(
				shared(`[plugins.recipes]\n${PACKAGE}`, `${PACKAGE}types = ["Recipe"]\ntags = ["nope"]\n`),
			);
			assert.strictEqual(loads, 1, "the project's copy, loaded once for both bundles");
			assert.lengthOf(having(lines, "plugin-not-loaded"), 0);
			const found = having(lines, "recipes/found");
			assert.lengthOf(found, 2, lines.join("\n"));
			for (const finding of found) assert.include(finding, "of the project");
			// The bundle's own lists apply: its type is known there, and what it lists wrongly is told there.
			assert.lengthOf(
				having(lines, "ss/aa/okfit.toml").filter((text) => text.includes('tags lists "nope"')),
				1,
			);
			assert.lengthOf(
				having(lines, UNKNOWN).filter((text) => text.includes("ss/aa")),
				0,
			);
		}),
	);

	it.effect("of a mounted bundle not when the project declares another version, and both remedies are told", () =>
		Effect.gen(function* () {
			const { lines } = yield* withheld(
				shared(`[plugins.recipes]\n${PACKAGE}`, 'package = "okfit-recipes"\nversion = "1.3.0"\n'),
			);
			const [told = ""] = having(lines, "plugin-not-loaded ss/aa/okfit.toml");
			assert.include(told, "[plugins.recipes]");
			assert.include(told, 'version = "1.3.0"');
			assert.include(told, "set trusted = true on [checkouts.ss]");
			assert.lengthOf(having(lines, "recipes/found"), 1, "the project's own bundle keeps its plugin");
		}),
	);

	it.effect("of a mounted bundle from the checkout once that is trusted, whatever the project declares", () =>
		Effect.gen(function* () {
			const { lines } = yield* withheld(shared(`[plugins.recipes]\n${PACKAGE}`, PACKAGE, "trusted = true\n"));
			const found = having(lines, "recipes/found");
			assert.lengthOf(found, 2, lines.join("\n"));
			assert.lengthOf(
				found.filter((text) => text.includes("of the project")),
				1,
			);
		}),
	);

	it.effect("of a mounted bundle not by path, though the project has one in the same words", () =>
		Effect.gen(function* () {
			const same = '[plugins.recipes]\npath = "../tools/recipes.js"\n';
			const { lines } = yield* withheld(mounted("", same));
			assert.lengthOf(having(lines, "plugin-not-loaded ss/aa/okfit.toml"), 1);
		}),
	);

	it.effect("of a mounted bundle not when the project or that bundle's own config keeps plugins off", () =>
		Effect.gen(function* () {
			const project = yield* withheld(mounted("trusted = true\n", "[profiles]\nallow_code = false\n"));
			assert.strictEqual(project.loads, 0);
			assert.lengthOf(having(project.lines, "plugin-not-loaded"), 1);
			const own = yield* withheld(mounted("trusted = true\n", "", "load_plugins = false\n"));
			assert.strictEqual(own.loads, 0);
			assert.include(having(own.lines, "plugin-not-loaded")[0], "the bundle's own config");
		}),
	);

	it.effect("a mounted bundle cannot silence that its plugin did not run; the project can", () =>
		Effect.gen(function* () {
			const off = '[lint]\nplugin_not_loaded = "off"\n\n';
			const bundle = yield* withheld(mounted("", "", off));
			assert.lengthOf(having(bundle.lines, "plugin-not-loaded"), 1);
			const silenced = yield* withheld((module) => {
				const tree = mounted("")(module);
				return {
					...tree,
					"okfit.toml": (tree["okfit.toml"] ?? "").replace("[lint]\n", '[lint]\nplugin_not_loaded = "off"\n'),
				};
			});
			assert.strictEqual(silenced.loads, 0);
			assert.lengthOf(having(silenced.lines, "plugin-not-loaded"), 0);
		}),
	);

	// A submodule's `.git` is a file.
	for (const git of ["clone/.git/HEAD", "clone/.git"]) {
		it.effect(`not in a nested repository that no declared checkout holds (${git})`, () =>
			Effect.gen(function* () {
				const { loads, lines } = yield* withheld((module) => ({
					...project('[bundles.clone]\npath = "clone"\n'),
					".git/HEAD": "ref: refs/heads/main\n",
					[git]: "gitdir: ../.git/modules/clone\n",
					"clone/okfit.toml": `[bundle]\npath = "."\n\n${RECIPES}`,
					"clone/index.md": "# Index\n",
					"clone/package.json": module["package.json"] ?? "",
					"clone/tools/recipes.js": module["tools/recipes.js"] ?? "",
				}));
				assert.strictEqual(loads, 0);
				assert.include(having(lines, "plugin-not-loaded")[0], "nested git repository (clone)");
			}),
		);
	}

	it.effect("of a bundle in a checkout inside another only when both are trusted", () =>
		Effect.gen(function* () {
			const nested =
				(outer: boolean, inner: boolean) =>
				(module: Tree): Tree => ({
					...project(
						`[checkouts.outer]\nrepo = "o/outer"\npath = "ss"\nkind = "path"\nbundles = []\ntrusted = ${outer}\n\n[checkouts.inner]\nrepo = "o/inner"\npath = "ss/in"\nkind = "path"\nbundles = ["aa"]\ntrusted = ${inner}\n`,
					),
					"ss/in/aa/okfit.toml":
						'[bundle]\npath = "."\nprofile = "none"\n\n[plugins.recipes]\npath = "../tools/recipes.js"\n',
					"ss/in/aa/index.md": "# Index\n",
					"ss/in/package.json": module["package.json"] ?? "",
					"ss/in/tools/recipes.js": module["tools/recipes.js"] ?? "",
				});
			for (const [outer, inner] of [
				[false, true],
				[true, false],
			] as const) {
				const { loads, lines } = yield* withheld(nested(outer, inner));
				assert.strictEqual(loads, 0);
				assert.include(
					having(lines, "plugin-not-loaded")[0],
					`the checkout "${outer ? "inner" : "outer"}" is not trusted`,
				);
			}
			assert.strictEqual((yield* withheld(nested(true, true))).loads, 1);
		}),
	);
});

describe("a config written for an older okfit", { timeout: TIMEOUT }, () => {
	const OLD_PROFILE = '\n[bundle.profile]\npath = "profiles/kitchen/okfit-profile.toml"\n';
	const told = (lines: ReadonlyArray<string>) => having(lines, "config-unknown-key");

	it.effect("loads, reads nothing of its profile, and says what to write now", () =>
		Effect.gen(function* () {
			const { "okfit.toml": config = "", ...rest } = project("[profiles]\nallow_code = true\n", {}, "");
			const lines = yield* reported({
				...rest,
				"okfit.toml": `${config}${OLD_PROFILE}`,
				// It is not read, so it does not matter that it is not TOML.
				"profiles/kitchen/okfit-profile.toml": "[profile\n",
			});
			assert.lengthOf(told(lines), 2, lines.join("\n"));
			assert.include(told(lines)[0], 'path = "profiles/kitchen/<module>.js"');
			assert.include(told(lines)[1], "allow_code = true does nothing");
			assert.lengthOf(having(lines, "plugin-"), 0);
		}),
	);

	it.effect("says it whichever tier holds it, on the file of a machine-wide one, and a false there is obeyed", () =>
		withDir("okfit-plugins-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					...project(RECIPES, recipesAt({ key })),
					"okfit.local.toml": OLD_PROFILE,
					"xdg/okfit/config.toml": "[profiles]\nallow_code = false\n",
					"etc/okfit/config.toml": '[bundle.profile]\npackage = "@acme/okfit-profile"\n',
				});
				const { found } = yield* validated(dir);
				const lines = found.map((finding) => line(dir, finding));
				assert.strictEqual(loadsOf(key), 0);
				assert.lengthOf(told(lines), 3, lines.join("\n"));
				// What the project's own two files say is a finding of its bundle, as an unknown key of theirs is.
				assert.lengthOf(having(told(lines), "config-unknown-key : [bundle] profile is a name"), 1, lines.join("\n"));
				assert.include(having(told(lines), "xdg/okfit/config.toml: ")[0], "load_plugins = false");
				assert.include(having(told(lines), "etc/okfit/config.toml: ")[0], 'package = "@acme/okfit-profile"');
			}),
		).pipe(Effect.provide(platform)),
	);

	it.effect("control: a load_plugins that is no boolean fails the load and names its file", () =>
		withDir("okfit-plugins-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...project(""), "okfit.toml": 'load_plugins = "no"\n' });
				const refused = yield* Effect.flip(validated(dir));
				assert.include(String((refused as { readonly message?: string }).message), "okfit.toml");
			}),
		).pipe(Effect.provide(platform)),
	);
});

describe("what the front ends read of a plugin", { timeout: TIMEOUT }, () => {
	it.effect("its prose is cleaned as a profile's is, and its checks are listed", () =>
		withDir("okfit-plugins-", (dir) =>
			Effect.gen(function* () {
				const hostile = JSON.stringify(`Bad ${HOSTILE_PROSE}`);
				const module = `export default { contract: 1, name: "recipes", types: { Recipe: { description: ${hostile}, guidance: ${hostile} } }, codes: { found: { description: ${hostile}, default: "warn" } }, checks: (okfit) => [okfit.Check.make({ id: "recipes/find", codes: ["recipes/found"], source: "profile", scope: "document", status: "implemented", kind: "memoized", reads: {}, run: () => okfit.Effect.succeed([]) })] };\n`;
				yield* writeTree(
					dir,
					project(`${RECIPES}types = ["Recipe"]\n`, {
						"package.json": '{ "type": "module" }\n',
						"tools/recipes.js": module,
					}),
				);
				const { set } = yield* validated(dir);
				const { config, profile, composition, profileProse } = entryNamed(set, "okf");
				const described = describeProfile({ config, profile, composition, profileProse });
				const text = JSON.stringify(described);
				assert.include(text, "Bad", "control: the prose is there");
				for (const raw of ["\\u001b", "\u202e"]) assert.notInclude(text, raw);
				const checks = describeChecks({ config, profile, composition });
				assert.isTrue(checks.some(({ id }) => id === "recipes/find"));
			}),
		).pipe(Effect.provide(platform)),
	);
});
