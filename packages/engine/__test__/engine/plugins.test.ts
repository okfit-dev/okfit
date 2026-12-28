import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { eventOf } from "../utils/engine.js";
import type { FoldersEngine } from "../utils/folders.js";
import { added, build, changed, folderAt, foldersPlatform, resolvedOf, sourceAt } from "../utils/folders.js";
import { withDir } from "../utils/git.js";
import { conceptText, installedPlugin, pluginModule } from "../utils/plugins.js";
import { loadsOf, overwrite, realIn, uniqueKey } from "../utils/profileReload.js";
import { writeTree } from "../utils/set.js";

// A plugin through the engine, as the three front ends run it: a real project on disk, and its module as a config source,
// so that an edit of it is seen while the engine lives.

const CONFIG = `[bundle]
path = "okf"
profile = "local/home"
style = "recipes/plain"

[lint]
generated_missing = "off"
missing_index = "off"

[lint.recipes]
found = "error"

[plugins.local]
path = "tools/local.ts"

[plugins.recipes]
package = "@acme/recipes"
types = ["Recipe"]
`;

const files = (key: string): Readonly<Record<string, string>> => ({
	"package.json": '{ "type": "module" }\n',
	"okfit.toml": CONFIG,
	"tools/local.ts": pluginModule("local", { key, type: "Note" }),
	...installedPlugin("@acme/recipes", pluginModule("recipes")),
	"okf/index.md": "# Index\n",
	"okf/note.md": conceptText("Note"),
	"okf/recipe.md": conceptText("Recipe", "This sentence has rather more than five words in it."),
	"okf/other.md": conceptText("Other"),
});

/** Every finding of the bundle at `root`, as `<severity> <code> <file>`, sorted. */
const findingsOf = (engine: FoldersEngine, root: string) =>
	Effect.map(engine.bundleDiagnostics(root), (byFile) =>
		[...byFile].flatMap(([file, found]) => found.map(({ severity, code }) => `${severity} ${code} ${file}`)).sort(),
	);

const EXPECTED = [
	"error recipes/found recipe.md",
	"error unknown-type other.md",
	"info style-sentence-length recipe.md",
	"warning local/found note.md",
];

const started = (dir: string, key: string) =>
	Effect.gen(function* () {
		yield* writeTree(dir, files(key));
		const engine = yield* build();
		yield* engine.dispatch(eventOf([added(folderAt(dir))], { tier: "edit", validate: "none" }));
		const root = join(dir, "okf");
		const validate = (changes: ReadonlyArray<ReturnType<typeof changed>> = []) =>
			engine.dispatch(eventOf(changes, { tier: "full", validate: [root] }));
		yield* validate();
		const entry = Effect.map(engine.folder(dir), (state) => {
			const [bundle] = resolvedOf(state).set.bundles;
			if (bundle === undefined) throw new Error("the set has no bundle");
			return bundle;
		});
		return { engine, root, validate, entry, module: yield* realIn(dir, "tools/local.ts") };
	});

describe("plugins through the engine", { timeout: 60_000 }, () => {
	it.effect("a local TypeScript plugin and an installed one check the bundle of the project that declares them", () =>
		withDir("okfit-engine-plugins-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				const { engine, root, entry, module } = yield* started(dir, key);
				assert.deepStrictEqual(yield* findingsOf(engine, root), EXPECTED);
				const { composition, issues } = yield* entry;
				assert.deepStrictEqual(issues, []);
				assert.deepStrictEqual(
					composition?.plugins.map(({ name, origin, display, version, state }) => [
						name,
						origin,
						display,
						version,
						state,
					]),
					[
						["local", "path", "tools/local.ts", undefined, "loaded"],
						["recipes", "package", "@acme/recipes", "1.2.0", "loaded"],
					],
				);
				for (const file of [module, yield* realIn(dir, "node_modules/@acme/recipes/index.js")]) {
					const source = yield* sourceAt(engine, file);
					assert.strictEqual(source?.revision, 1);
					assert.isTrue(Option.isNone(source?.rejection ?? Option.none()));
				}
				assert.strictEqual(loadsOf(key), 1);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect(
		"a module edited into one that throws leaves the last good plugin in force, with the finding; a fix is seen",
		() =>
			withDir("okfit-engine-plugins-", (dir) =>
				Effect.gen(function* () {
					const { engine, root, validate, entry, module } = yield* started(dir, uniqueKey());
					yield* overwrite(dir, "tools/local.ts", 'throw new Error("no oven");\n');
					yield* validate([changed(module)]);
					assert.deepStrictEqual(yield* findingsOf(engine, root), EXPECTED);
					const kept = yield* entry;
					assert.strictEqual(kept.composition?.plugins[0]?.state, "retained");
					assert.deepStrictEqual(
						kept.issues.map(({ code, file }) => [code, file]),
						[["plugin-unloadable", join(dir, "okfit.toml")]],
					);
					assert.include(kept.issues[0]?.message ?? "", "no oven");
					const rejected = yield* sourceAt(engine, module);
					assert.strictEqual(Option.getOrThrow(rejected?.rejection ?? Option.none()).role, "plugin");

					yield* overwrite(dir, "tools/local.ts", pluginModule("local", { type: "Note", level: "info" }));
					yield* validate([changed(module)]);
					assert.include(yield* findingsOf(engine, root), "info local/found note.md");
					const fixed = yield* entry;
					assert.deepStrictEqual(fixed.issues, []);
					assert.strictEqual(fixed.composition?.plugins[0]?.state, "loaded");
				}),
			).pipe(Effect.provide(foldersPlatform)),
	);

	it.effect("a module that never loaded is watched too, so the fix of it is seen without another change", () =>
		withDir("okfit-engine-plugins-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...files(uniqueKey()), "tools/local.ts": "export default {};\n" });
				const engine = yield* build();
				const root = join(dir, "okf");
				yield* engine.dispatch(eventOf([added(folderAt(dir))], { tier: "full", validate: [root] }));
				// Its profile was chosen and its type is on a page: neither is called unknown.
				assert.deepStrictEqual(yield* findingsOf(engine, root), [EXPECTED[0], EXPECTED[2]]);
				yield* overwrite(dir, "tools/local.ts", pluginModule("local", { type: "Note" }));
				const module = yield* realIn(dir, "tools/local.ts");
				yield* engine.dispatch(eventOf([changed(module)], { tier: "full", validate: [root] }));
				assert.deepStrictEqual(yield* findingsOf(engine, root), EXPECTED);
			}),
		).pipe(Effect.provide(foldersPlatform)),
	);
});
