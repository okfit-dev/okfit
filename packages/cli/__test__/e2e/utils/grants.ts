import { cp, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Sandbox } from "./fixtures.js";

/** The engine's `recipes` profile: a manifest and a code module that reports `recipes/missing-photo`. */
export const RECIPES = resolve(
	import.meta.dirname,
	"..",
	"..",
	"..",
	"..",
	"engine",
	"__test__",
	"fixtures",
	"profiles",
	"recipes",
);

const write = async (path: string, text: string): Promise<void> => {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, text, "utf8");
};

/**
 * A repository (a `.git` marker) whose own bundle `okf` holds one Recipe with no photo, whose config names the profile directory
 * `prof` and sets `[profiles] allow_code = true` unless `config` says otherwise, with the recipes profile in `prof`.
 */
export const seedProfileProject = async (cwd: string, options: { readonly config?: string } = {}): Promise<void> => {
	await write(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
	await write(
		join(cwd, "okfit.toml"),
		options.config ?? `[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n\n[bundle.profile]\npath = "prof"\n`,
	);
	await write(join(cwd, "okf", "index.md"), '---\nokf_version: "0.3"\n---\n\n# Index\n');
	await write(
		join(cwd, "okf", "dish.md"),
		"---\ntype: Recipe\ntitle: Dish\ndescription: A dish.\ngenerated:\n  by: okfit/claude-code\n  at: 2026-01-01T00:00:00Z\n---\n\nBody\n",
	);
	await Promise.all(
		["okfit-profile.toml", "checks.js"].map((file) => cp(join(RECIPES, file), join(cwd, "prof", file))),
	);
};

/** The grants file inside a sandbox's data directory. */
export const grantsFileOf = (sandbox: Sandbox): string =>
	join(sandbox.env.XDG_DATA_HOME ?? "", "okfit", "profile-grants.json");

/**
 * A second project inside the repository `cwd` (already seeded): `dir` holds its own `okfit.toml` (allow_code, a bundle `okf`,
 * the recipes profile in `prof`), so `okfit trust` run in `dir` plans only that profile for the repository root's grant.
 */
export const seedSubProject = async (cwd: string, dir: string): Promise<string> => {
	const sub = join(cwd, dir);
	await write(
		join(sub, "okfit.toml"),
		`[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n\n[bundle.profile]\npath = "prof"\n`,
	);
	await write(join(sub, "okf", "index.md"), '---\nokf_version: "0.3"\n---\n\n# Index\n');
	await Promise.all(
		["okfit-profile.toml", "checks.js"].map((file) => cp(join(RECIPES, file), join(sub, "prof", file))),
	);
	return sub;
};
