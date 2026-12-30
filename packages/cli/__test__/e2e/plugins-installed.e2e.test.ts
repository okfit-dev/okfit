/**
 * @module-tag e2e
 */

// The plugins of the approved design (2026-12-28), through the built bin: an installed package and a local TypeScript
// file, each written with `@okfit/sdk`, and the `okfit.toml` that declares them. The design is not in the repository, so its config
// and its module are here as it has them; a change that breaks one of them changes the design.

import { mkdir, rm, symlink } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { ContextEnvelope } from "@okfit/engine";
import { Effect } from "effect";
import type { Sandbox } from "./utils/fixtures.js";
import { makeSandbox } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { write } from "./utils/plugins.js";

const CONFIG = `[plugins.recipes]
package = "@okfit/recipes"
version = "1.2.0"

[plugins.house-rules]
path = "tools/house-rules.ts"

[bundle]
path = "okf"
profile = "recipes/cookbook"
style = "house-rules/plain"
`;

const RECIPES = `import { definePlugin } from "@okfit/sdk";

export default definePlugin({
  name: "recipes",
  description: "A collection of recipes.",
  types: {
    Recipe: { description: "One dish.", required: ["serves"] },
  },
  codes: {
    "unused-ingredient": { description: "An ingredient no step uses.", default: "warn" },
  },
  profiles: {
    cookbook: {
      description: "A cookbook.",
      concepts: { required: ["title", "description"] },
    },
  },
  checks: (okfit) => [
    okfit.Check.make({
      id: "recipes/ingredients",
      codes: ["recipes/unused-ingredient"],
      source: "profile",
      scope: "document",
      status: "implemented",
      kind: "memoized",
      reads: { document: okfit.Facts.Document },
      run: ({ values: { document } }) =>
        okfit.Effect.succeed(
          document.concept === undefined
            ? []
            : [okfit.Diagnostic.make({ file: document.concept.path, code: "recipes/unused-ingredient", severity: "warning", message: "No step uses the salt" })],
        ),
    }),
  ],
});
`;

/** It has types to remove, so that Node, and no build, is what reads it. */
const HOUSE_RULES = `import type { StyleRule } from "@okfit/sdk";
import { definePlugin, defineStyle, defineStyleRule } from "@okfit/sdk";

const use: StyleRule = defineStyleRule({
  title: "use",
  guidance: "Write use.",
  check: { kind: "word", word: "use", replaces: { utilize: "report" } },
});

export default definePlugin({
  name: "house-rules",
  style_rules: { use },
  styles: { plain: defineStyle({ rules: { use: true } }) },
});
`;

const DISH =
	"---\ntype: Recipe\ntitle: Soup\ndescription: A soup.\nstatus: stable\ngenerated:\n  by: okfit/claude-code\n  at: 2026-01-01T00:00:00Z\n---\n\n# Soup\n\nYou can utilize a pan.\n";

/** Lays the package `name` out as pnpm does: its files in the virtual store, and `node_modules/<name>` a relative link to them. */
const installed = async (cwd: string, name: string, version: string, module: string): Promise<void> => {
	const store = join(cwd, "node_modules", ".pnpm", `${name.replace("/", "+")}@${version}`, "node_modules", name);
	await write(
		join(store, "package.json"),
		JSON.stringify({ name, version, type: "module", exports: { ".": "./index.js" } }),
	);
	await write(join(store, "index.js"), module);
	const link = join(cwd, "node_modules", name);
	await mkdir(dirname(link), { recursive: true });
	await rm(link, { force: true });
	await symlink(relative(dirname(link), store), link);
};

const project = Effect.promise(async () => {
	const sandbox = await makeSandbox();
	const { cwd } = sandbox;
	await write(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
	await write(join(cwd, "package.json"), '{ "type": "module" }\n');
	await write(join(cwd, "okfit.toml"), CONFIG);
	await write(join(cwd, "tools", "house-rules.ts"), HOUSE_RULES);
	await installed(cwd, "@okfit/recipes", "1.2.0", RECIPES);
	await write(join(cwd, "okf", "index.md"), '---\nokf_version: "0.3"\n---\n\n# Index\n\n- [Soup](soup.md)\n');
	await write(join(cwd, "okf", "soup.md"), DISH);
	return sandbox;
});

/** The code and message of each finding of `okfit validate`. */
const findings = (sandbox: Pick<Sandbox, "cwd" | "env">) =>
	Effect.map(runOkfit(["validate", "--format", "json", "--skip-provenance"], sandbox), ({ stdout }) => {
		const { diagnostics } = JSON.parse(stdout) as {
			readonly diagnostics: ReadonlyArray<{ readonly code: string; readonly message: string }>;
		};
		return diagnostics.map(({ code, message }) => `${code}: ${message}`).sort();
	});

const context = (sandbox: Pick<Sandbox, "cwd" | "env">) =>
	Effect.map(runOkfit(["context", "--format", "json"], sandbox), ({ stdout }) => JSON.parse(stdout) as ContextEnvelope);

describe("the design's own example, through the built bin", () => {
	it.effect("loads the installed package and the TypeScript file, and each gives what it defines", () =>
		Effect.gen(function* () {
			const sandbox = yield* project;
			assert.deepStrictEqual(yield* findings(sandbox), [
				"recipes/unused-ingredient: No step uses the salt",
				'required-key-missing: Required key "serves" is missing',
				'style-avoid: "utilize": write "use" (house-rules/use)',
			]);
			const { stdout } = yield* runOkfit(["context"], sandbox);
			for (const text of [
				"\nprofile: recipes/cookbook (plugin recipes)\nprofile description: A cookbook.\nplugins:\n  house-rules  loaded  file tools/house-rules.ts\n  recipes  loaded  package @okfit/recipes, version 1.2.0\n",
				"\nstyle: house-rules/plain (from the plugin house-rules)\n",
			]) {
				assert.include(stdout, text);
			}
			const { types, style } = yield* context(sandbox);
			assert.deepStrictEqual(
				types.map(({ name, origin, plugin }) => [name, origin, plugin]),
				[["Recipe", "plugin", "recipes"]],
			);
			assert.strictEqual(style?.plugin, "house-rules");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("says which version is installed when it is another one, once, and the other plugin still runs", () =>
		Effect.gen(function* () {
			const sandbox = yield* project;
			yield* Effect.promise(() => installed(sandbox.cwd, "@okfit/recipes", "1.3.0", RECIPES));
			// Not one word about the type `Recipe`, which nobody can know now.
			assert.deepStrictEqual(yield* findings(sandbox), [
				'plugin-unloadable: [plugins.recipes] package "@okfit/recipes": the config declares version 1.2.0 but the installed package is version 1.3.0: install the declared one, or change `version`. `okfit plugins install` downloads a copy for okfit alone',
				'style-avoid: "utilize": write "use" (house-rules/use)',
			]);
			const { stdout } = yield* runOkfit(["context"], sandbox);
			assert.include(
				stdout,
				"\nprofile: (none) (requested recipes/cookbook, whose plugin did not load)\nplugins:\n  house-rules  loaded  file tools/house-rules.ts\n  recipes  NOT LOADED  package @okfit/recipes, version 1.2.0\n    why: the config declares version 1.2.0 but the installed package is version 1.3.0",
			);
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
