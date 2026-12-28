import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Writes `text` to `path`, making the directories above it. */
export const write = async (path: string, text: string): Promise<void> => {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, text, "utf8");
};

/** The table by which a config declares the plugin {@link RECIPES} writes. */
export const DECLARED = '[plugins.recipes]\npath = "tools/recipes.js"\n';

/** The module of the plugin `recipes`: its one check reports `recipes/missing-photo` on every Recipe. */
export const RECIPES = `export default {
	contract: 1,
	name: "recipes",
	types: { Recipe: { description: "One dish." } },
	codes: { "missing-photo": { description: "A Recipe has no photo.", default: "warn" } },
	profiles: { home: { description: "A recipe collection." } },
	checks: (okfit) => [
		okfit.Check.make({
			id: "recipes/photos",
			codes: ["recipes/missing-photo"],
			source: "profile",
			scope: "document",
			status: "implemented",
			kind: "memoized",
			reads: { document: okfit.Facts.Document },
			run: ({ values: { document } }) =>
				okfit.Effect.succeed(
					document.concept !== undefined && document.concept.frontmatter.type === "Recipe"
						? [okfit.Diagnostic.make({ file: document.concept.path, code: "recipes/missing-photo", severity: "warning", message: "The recipe has no photo" })]
						: [],
				),
		}),
	],
};
`;

/** The module of the same plugin with a line before it that writes `marker` when the module is imported. */
export const marking = (marker: string): string =>
	`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\n${RECIPES}`;

/**
 * A repository (a `.git` marker) whose own bundle `okf` holds one Recipe with no photo and whose config is `config`: the
 * plugin `recipes` declared, unless it says otherwise. `module` is the text of `tools/recipes.js`.
 */
export const seedPluginProject = async (
	cwd: string,
	{
		config = `[bundle]\npath = "okf"\nprofile = "recipes/home"\n\n${DECLARED}`,
		module = RECIPES,
	}: { readonly config?: string; readonly module?: string } = {},
): Promise<void> => {
	await write(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
	await write(join(cwd, "okfit.toml"), config);
	await write(join(cwd, "okf", "index.md"), '---\nokf_version: "0.3"\n---\n\n# Index\n');
	await write(
		join(cwd, "okf", "dish.md"),
		"---\ntype: Recipe\ntitle: Dish\ndescription: A dish.\ngenerated:\n  by: okfit/claude-code\n  at: 2026-01-01T00:00:00Z\n---\n\nBody\n",
	);
	await write(join(cwd, "package.json"), '{ "type": "module" }\n');
	await write(join(cwd, "tools", "recipes.js"), module);
};
