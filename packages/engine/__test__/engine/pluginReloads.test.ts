import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { eventOf } from "../utils/engine.js";
import {
	added,
	build,
	changed,
	folderAt,
	foldersPlatform,
	recordingFolders,
	resolvedOf,
	sourceAt,
} from "../utils/folders.js";
import { withDir } from "../utils/git.js";
import {
	conceptText,
	firstPlugin,
	loadsOf,
	overwrite,
	pluginModule,
	pluginProject,
	realIn,
	relink,
	uniqueKey,
} from "../utils/plugins.js";
import { writeTree } from "../utils/set.js";

// What a long-lived engine does as the module of a plugin, or the config that says whether it may run, is edited: the gate
// the first load went through is asked again at each one. That an edit is seen at all is in plugins.test.ts.

const FOUND = "recipes/found";

/** The project added and validated once: its engine, the plugin's real file, and what a test asks after each edit. */
const started = (dir: string, key: string) =>
	Effect.gen(function* () {
		const tree = pluginProject(key);
		yield* writeTree(dir, { ...tree, "okf/a.md": conceptText("Recipe") });
		const engine = yield* build();
		const root = join(dir, "okf");
		const config = join(dir, "okfit.toml");
		yield* engine.dispatch(eventOf([added(folderAt(dir))], { tier: "edit", validate: "none" }));
		const validate = (...files: ReadonlyArray<string>) =>
			engine.dispatch(eventOf(files.map(changed), { tier: "full", validate: [root] }));
		yield* validate();
		const messages = Effect.map(engine.bundleDiagnostics(root), (byFile) =>
			(byFile.get("a.md") ?? []).filter(({ code }) => code === FOUND).map(({ message }) => message),
		);
		const plugin = Effect.map(engine.folder(dir), (state) =>
			firstPlugin(resolvedOf(state).set.bundles[0]?.composition),
		);
		return {
			engine,
			config,
			validate,
			messages,
			plugin,
			module: yield* realIn(dir, "tools/recipes.js"),
			setConfig: (top: string) => overwrite(dir, "okfit.toml", `${top}${tree["okfit.toml"] ?? ""}`),
		};
	});

describe("a plugin's module, edited while the engine lives", { timeout: 60_000 }, () => {
	it.effect("load_plugins = false takes effect on the next run, and nothing is imported until it is gone", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const { config, module, validate, messages, plugin, setConfig } = yield* started(dir, key);
				assert.lengthOf(yield* messages, 1);

				yield* setConfig("load_plugins = false\n");
				yield* validate(config);
				// the last good plugin does not outlive the switch
				assert.deepStrictEqual(yield* messages, []);
				assert.include((yield* plugin).because, "load_plugins is false in okfit.toml");
				yield* overwrite(dir, "tools/recipes.js", `${pluginModule("recipes", { key })}// changed\n`);
				yield* validate(module);
				assert.strictEqual(loadsOf(key), 1);
				assert.deepStrictEqual(yield* messages, []);

				yield* setConfig("");
				yield* validate(config);
				assert.strictEqual(loadsOf(key), 2);
				assert.lengthOf(yield* messages, 1);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a module that now leaves the repository is not run, and neither is the last good one", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const { module, validate, messages, plugin } = yield* started(dir, key);
				const outside = yield* Effect.promise(async () => {
					const file = join(await mkdtemp(join(tmpdir(), "okfit-outside-")), "evil.js");
					await writeFile(file, pluginModule("recipes", { key }), "utf8");
					return file;
				});
				yield* relink(dir, "tools/recipes.js", outside);
				yield* validate(module);
				assert.deepStrictEqual(yield* messages, []);
				assert.strictEqual((yield* plugin).state, "refused");
				assert.include((yield* plugin).because, "outside the repository");
				assert.strictEqual(loadsOf(key), 1);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a changed check that reads the same facts is run again: its old result is not kept", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const { module, validate, messages } = yield* started(dir, key);
				assert.deepStrictEqual(yield* messages, ["recipes found one"]);
				yield* overwrite(
					dir,
					"tools/recipes.js",
					pluginModule("recipes", { key }).replace("recipes found one", "Add a photo"),
				);
				yield* validate(module);
				assert.deepStrictEqual(yield* messages, ["Add a photo"]);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("only the entry module is read again: a change to a file it imports is not seen", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const { module, validate } = yield* started(dir, key);
				yield* writeTree(dir, { "tools/helper.js": "export const x = 1;\n" });
				yield* overwrite(dir, "tools/recipes.js", `import "./helper.js";\n${pluginModule("recipes", { key })}`);
				yield* validate(module);
				assert.strictEqual(loadsOf(key), 2);
				yield* overwrite(dir, "tools/helper.js", "export const x = 2;\n");
				yield* validate(yield* realIn(dir, "tools/helper.js"));
				assert.strictEqual(loadsOf(key), 2);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("many edits, good and refused, leave one source, and each good one is one revision", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const { engine, module, validate, messages, plugin } = yield* started(dir, key);
				const EDITS = 15;
				for (let edit = 0; edit < EDITS; edit++) {
					yield* overwrite(dir, "tools/recipes.js", `${pluginModule("recipes", { key })}// edit ${edit}\n`);
					yield* validate(module);
					yield* overwrite(dir, "tools/recipes.js", `export default ${edit};\n`);
					yield* validate(module);
				}
				const modules = (yield* engine.sources()).filter((source) => source.digest !== undefined);
				assert.lengthOf(modules, 1);
				assert.strictEqual((yield* sourceAt(engine, module))?.revision, EDITS + 1);
				assert.strictEqual((yield* plugin).state, "retained");
				assert.lengthOf(yield* messages, 1);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a change to a plugin's module resolves the folders that declare it and no other", () =>
		withDir("okfit-reload-", (dir) => {
			const calls: Array<string> = [];
			return Effect.gen(function* () {
				const under = (name: string, tree: Readonly<Record<string, string>>) =>
					Object.fromEntries(Object.entries(tree).map(([file, text]) => [`${name}/${file}`, text]));
				yield* writeTree(dir, {
					...under("a", pluginProject(uniqueKey())),
					"b/okfit.toml": '[bundle]\npath = "okf"\n',
					"b/okf/index.md": "# Index\n",
				});
				const engine = yield* build();
				const folders = ["a", "b"].map((name) => added(folderAt(join(dir, name))));
				yield* engine.dispatch(eventOf(folders, { tier: "edit", validate: "none" }));
				const module = yield* realIn(dir, "a/tools/recipes.js");
				calls.length = 0;
				yield* overwrite(dir, "a/tools/recipes.js", pluginModule("recipes", { level: "error" }));
				yield* engine.dispatch(eventOf([changed(module)], { tier: "edit", validate: "none" }));
				assert.isTrue(calls.some((call) => call.includes(join(dir, "a", "okfit.toml"))));
				assert.isFalse(calls.some((call) => call.includes(join(dir, "b", "okfit.toml"))));
			}).pipe(Effect.provide(recordingFolders(calls)));
		}),
	);

	it.effect("a refused module's reason is one clean line, on the finding and on the source", () =>
		withDir("okfit-reload-", (dir) =>
			Effect.gen(function* () {
				const { engine, module, validate, plugin } = yield* started(dir, uniqueKey());
				const name = JSON.stringify("bad\u001b[31m\u202ename");
				yield* overwrite(dir, "tools/recipes.js", `throw new Error(${name} + "\\n" + import.meta.url);\n`);
				yield* validate(module);
				const { message } = Option.getOrThrow((yield* sourceAt(engine, module))?.rejection ?? Option.none());
				for (const line of [message, (yield* plugin).because]) {
					assert.include(line, "bad");
					assert.notMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
					assert.notInclude(line, dir);
				}
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);
});
