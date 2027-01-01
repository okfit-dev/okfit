import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import type { BundleEntry } from "../../src/config/set.js";
import { bundleRows } from "../../src/render/bundleRows.js";
import { ContextEnvelope, contextEnvelope, describeProfile } from "../../src/render/context.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { installedPlugin, pluginModule } from "../utils/plugins.js";
import { HOSTILE_PROSE } from "../utils/profiles.js";
import { entryNamed, setAt, writeTree } from "../utils/set.js";

// What `okfit context`, `describe_vocabulary` and `list_bundles` say of a bundle's plugins, over real configs and modules.

type Tree = Readonly<Record<string, string>>;

const LOCAL = '[plugins.local]\npath = "tools/local.js"\n';
const PACKAGE = '[plugins.recipes]\npackage = "@acme/recipes"\nversion = "1.2.0"\n';

const project = (bundle: string, plugins: string, files: Tree = {}): Tree => ({
	"okfit.toml": `[bundle]\npath = "okf"\n${bundle}\n${plugins}`,
	"okf/index.md": "# Index\n",
	"package.json": '{ "type": "module" }\n',
	"tools/local.js": pluginModule("local", { type: "Note" }),
	...installedPlugin("@acme/recipes", pluginModule("recipes")),
	...files,
});

const envelopeOf = (entry: BundleEntry) =>
	contextEnvelope({
		projectRoot: entry.projectRoot,
		bundleRoot: entry.root,
		configPath: null,
		profile: Option.match(entry.profile, { onNone: () => null, onSome: ({ name }) => name }),
		profileRequested: entry.profileName,
		indexPath: null,
		indexExists: false,
		config: entry.config,
		checks: [],
		configStates: [],
		profileDescription: describeProfile(entry),
	});

/** The envelope of the project's own bundle over `tree`, and its row in a list of bundles. */
const described = (tree: Tree) =>
	withDir("okfit-render-plugins-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, tree);
			const set = yield* setAt(dir);
			const envelope = envelopeOf(entryNamed(set, "okf"));
			assert.deepStrictEqual(
				Schema.decodeUnknownSync(ContextEnvelope)(Schema.encodeSync(ContextEnvelope)(envelope)),
				envelope,
			);
			const [row] = yield* bundleRows(set);
			return { dir, envelope, row };
		}),
	).pipe(Effect.provide(TestPlatform));

const OKFIT = {
	name: "okfit",
	origin: "builtin",
	declared_as: null,
	version: null,
	description: "What okfit ships: the software-project profile, with its types, tags, writing style and checks.",
	state: "loaded",
	reason: null,
};
const LOCAL_LOADED = { ...OKFIT, name: "local", origin: "path", declared_as: "tools/local.js", description: null };
const RECIPES_LOADED = {
	...LOCAL_LOADED,
	name: "recipes",
	origin: "package",
	declared_as: "@acme/recipes",
	version: "1.2.0",
};
const originsOf = (entries: ReadonlyArray<{ name: string; origin: string; plugin: string | null }>) =>
	Object.fromEntries(entries.map(({ name, origin, plugin }) => [name, [origin, plugin]]));

describe("the plugins of a bundle", { timeout: 60_000 }, () => {
	it.effect("are listed with where each is from, its version and its state, and the profile names its own", () =>
		Effect.gen(function* () {
			const { envelope, row } = yield* described(project('profile = "recipes/home"\n', `${PACKAGE}\n${LOCAL}`));
			assert.deepStrictEqual<unknown>(envelope.plugins, [LOCAL_LOADED, RECIPES_LOADED]);
			assert.deepStrictEqual(
				[envelope.profile, envelope.profile_plugin, envelope.profile_description],
				["recipes/home", "recipes", "Everything of recipes."],
			);
			assert.strictEqual(row?.profile, "recipes/home");
			assert.deepStrictEqual(row?.plugins, [
				{ name: "local", state: "loaded" },
				{ name: "recipes", state: "loaded" },
			]);
		}),
	);

	it.effect("begin with the built-in one, when the profile is of it", () =>
		Effect.gen(function* () {
			const { envelope } = yield* described(project("", LOCAL));
			assert.deepStrictEqual<unknown>(envelope.plugins, [OKFIT, LOCAL_LOADED]);
			assert.strictEqual(envelope.profile_plugin, "okfit");
			const none = yield* described(project('profile = "none"\n', ""));
			assert.deepStrictEqual(none.envelope.plugins, []);
			assert.deepStrictEqual(none.row?.plugins, []);
		}),
	);

	it.effect("are listed with what each says it is, and one that did not load with nothing", () =>
		Effect.gen(function* () {
			const files = {
				"tools/local.js": pluginModule("local", { extra: 'description: "The house rules.",' }),
				...installedPlugin(
					"@acme/recipes",
					'export default { contract: 1, name: "other", description: "Not ours." };\n',
				),
			};
			const { envelope } = yield* described(project("", `${PACKAGE}\n${LOCAL}`, files));
			assert.deepStrictEqual(
				envelope.plugins.map(({ name, state, description }) => [name, state, description]),
				[
					["okfit", "loaded", OKFIT.description],
					["local", "loaded", "The house rules."],
					["recipes", "refused", null],
				],
			);
		}),
	);

	it.effect("that did not load are listed with the reason alone, and no absolute path", () =>
		Effect.gen(function* () {
			const files = { "tools/local.js": 'throw new Error("boom at " + new URL(import.meta.url).pathname);\n' };
			const plugins = `${PACKAGE.replace("1.2.0", "9.9.9")}\n${LOCAL}`;
			const { dir, envelope, row } = yield* described(project('profile = "recipes/home"\n', plugins, files));
			const [local, recipes] = envelope.plugins;
			assert.deepInclude<unknown>(local, { state: "refused", declared_as: "tools/local.js", version: null });
			assert.match(String(local?.reason), /boom at/);
			assert.notMatch(String(local?.reason), /^\[plugins/);
			assert.deepInclude<unknown>(recipes, { state: "refused", version: "9.9.9" });
			assert.include(String(recipes?.reason), "the installed package is version 1.2.0");
			assert.notInclude(JSON.stringify(envelope.plugins), dir);
			assert.deepStrictEqual(
				[envelope.profile, envelope.profile_plugin, envelope.profile_requested],
				[null, null, "recipes/home"],
			);
			assert.deepStrictEqual(row?.plugins, [
				{ name: "local", state: "refused" },
				{ name: "recipes", state: "refused" },
			]);
		}),
	);

	it.effect("that are switched off say by what, and nothing twice", () =>
		Effect.gen(function* () {
			const tree = project('profile = "none"\n', LOCAL);
			const { envelope } = yield* described({ ...tree, "okfit.toml": `load_plugins = false\n${tree["okfit.toml"]}` });
			assert.deepStrictEqual<unknown>(envelope.plugins, [
				{ ...LOCAL_LOADED, state: "refused", reason: "load_plugins is false in okfit.toml" },
			]);
		}),
	);

	it.effect("are each one plain line of at most 500 characters, whatever a module or a package says", () =>
		Effect.gen(function* () {
			const long = JSON.stringify(`${HOSTILE_PROSE}${"x".repeat(2000)}`);
			const { envelope } = yield* described(
				project('profile = "recipes/home"\n', `${PACKAGE.replace('version = "1.2.0"\n', "")}\n${LOCAL}`, {
					...installedPlugin(
						"@acme/recipes",
						pluginModule("recipes", { extra: `description: ${long},` }),
						HOSTILE_PROSE,
					),
					"tools/local.js": `throw new Error(${long});\n`,
				}),
			);
			const [local, recipes] = envelope.plugins;
			assert.strictEqual(recipes?.version, "[31m x y");
			assert.isAtMost(local?.reason?.length ?? 0, 500);
			assert.isAtMost(recipes?.description?.length ?? 501, 500);
			for (const text of [local?.reason, recipes?.version, recipes?.description])
				assert.notMatch(String(text), /\p{Cc}|\u202e/u);
		}),
	);
});

describe("where a definition is from", { timeout: 60_000 }, () => {
	it.effect(
		"names the plugin that gives it, by the profile or by its own list, and says what the project changed",
		() =>
			Effect.gen(function* () {
				const { envelope } = yield* described(
					project(
						'profile = "recipes/home"\nstyle = "local/plain"\n',
						`${PACKAGE}\n${LOCAL}types = ["Note"]\ntags = ["local-tag"]\n\n[types.Note]\nguidance = "Ours."\n\n[types.Own]\n\n[tags.own]\ndescription = "Ours."\n`,
					),
				);
				assert.deepStrictEqual(originsOf(envelope.types), {
					Note: ["both", "local"],
					Own: ["project", null],
					Recipe: ["plugin", "recipes"],
				});
				assert.deepStrictEqual(originsOf(envelope.tags), {
					"local-tag": ["plugin", "local"],
					own: ["project", null],
					"recipes-tag": ["plugin", "recipes"],
				});
				assert.deepInclude<unknown>(envelope.style, { name: "local/plain", origin: "plugin", plugin: "local" });
				assert.deepStrictEqual(
					envelope.codes.filter(({ owner }) => owner !== "core").map(({ code, owner }) => [code, owner]),
					[
						["local/found", "local"],
						["recipes/found", "recipes"],
					],
				);
			}),
	);

	it.effect("in a clash is the profile's plugin, else the first by name", () =>
		Effect.gen(function* () {
			const files = { "tools/local.js": pluginModule("local") };
			const plugins = `${PACKAGE}types = ["Recipe"]\n\n${LOCAL}types = ["Recipe"]\n`;
			const chosen = yield* described(project('profile = "recipes/home"\n', plugins, files));
			assert.deepStrictEqual(originsOf(chosen.envelope.types), { Recipe: ["plugin", "recipes"] });
			assert.strictEqual(chosen.envelope.types[0]?.description, "A Recipe of recipes.");
			const listed = yield* described(project('profile = "none"\n', plugins, files));
			assert.deepStrictEqual(originsOf(listed.envelope.types), { Recipe: ["plugin", "local"] });
			assert.strictEqual(listed.envelope.types[0]?.description, "A Recipe of local.");
		}),
	);

	it.effect("of a style is its plugin, and a [styles] table of the project changes nothing", () =>
		Effect.gen(function* () {
			const { envelope } = yield* described(
				project('profile = "recipes/home"\nstyle = "plain"\n', `${PACKAGE}\n[styles.plain]\ndescription = "Ours."\n`),
			);
			assert.deepInclude<unknown>(envelope.style, {
				name: "recipes/plain",
				description: null,
				origin: "plugin",
				plugin: "recipes",
			});
		}),
	);
});
