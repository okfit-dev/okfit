/**
 * The vitest tiers, derived from test file names and two named lists (#639, #640).
 *
 * @remarks
 * `OKFIT_TEST_TIER` selects a run. `vitest.config.ts` wires these functions to the projects it lists; the rules live
 * here so they can be tested, and `packages/plugin/__test__/testTiers.test.ts` pins them.
 *
 * - No tier (a local run): every test file, at full depth.
 * - `fast` (`ci:test`): every file except the e2e files and the release-only files, at sample depth.
 * - `e2e` (`ci:test:e2e`): every `*.e2e.test.{ts,tsx}` file except the release-only ones.
 * - `release` (`ci:test:release`): the release-only files, and the depth-aware files at full depth.
 *
 * Files leave a tier by `include` and `exclude` on each project, never by a tag filter. Every test file is in exactly
 * one of `fast`, `e2e` and `release`, except a depth-aware file, which is in `fast` (sample depth) and `release` (full
 * depth).
 *
 * A depth-aware test reads its depth from `OKFIT_TEST_DEPTH`, which the config sets from {@link depthOf}, so the
 * rule is written here once: `sample` under `fast`, `full` otherwise.
 */
import { globSync } from "node:fs";

/** The tiers `OKFIT_TEST_TIER` names. */
export const TIERS = ["fast", "e2e", "release"] as const;

/** A run `OKFIT_TEST_TIER` selects. */
export type Tier = (typeof TIERS)[number];

/** How much input a depth-aware test reads. */
export type Depth = "sample" | "full";

/** The glob that takes e2e files out of a run, or selects them. */
export const E2E_GLOB = "**/*.e2e.test.{ts,tsx}";

/**
 * The files only a release runs: the packed-install e2e tests, which pack several packages and install them under
 * npm, pnpm and bun. Repo-relative; the config refuses to load when one no longer exists, so a rename cannot drop a
 * file from every tier.
 */
export const RELEASE_ONLY_TESTS: ReadonlyArray<string> = [
	"packages/cli/__test__/e2e/packed-install.e2e.test.ts",
	"packages/mcp/__test__/e2e/packed-install.e2e.test.ts",
	"packages/plugin/__test__/e2e/packed-install.e2e.test.ts",
];

/**
 * The files whose sample and full runs differ: they read `OKFIT_TEST_DEPTH`. Repo-relative, validated to exist.
 * Each runs in `fast` at sample depth and in `release` at full depth.
 */
export const DEPTH_AWARE_TESTS: ReadonlyArray<string> = [
	"packages/engine/__test__/checks/runnerFresh.test.ts",
	"packages/engine/__test__/checks/runnerOracle.test.ts",
	"packages/engine/__test__/checks/runnerOracleSet.test.ts",
];

/** The test projects: one per workspace directory that has tests, and the local-only scratchpad. */
export interface TestProject {
	readonly name: string;
	/** The directory, repo-relative. */
	readonly dir: string;
	/** Setup files, repo-relative. */
	readonly setupFiles?: ReadonlyArray<string>;
	/** A local-only probe venue: a project on a development machine, absent under `CI`. */
	readonly local?: true;
}

/** Every test project. Tests live in `<dir>/__test__/`; a new package is collected only once it is listed here. */
export const PROJECTS: ReadonlyArray<TestProject> = [
	{ name: "@okfit/cli", dir: "packages/cli" },
	{ name: "@okfit/core", dir: "packages/core" },
	{ name: "@okfit/engine", dir: "packages/engine" },
	{ name: "@okfit/lsp", dir: "packages/lsp" },
	{ name: "@okfit/mcp", dir: "packages/mcp" },
	{ name: "@okfit/plugin", dir: "packages/plugin" },
	// The setup file keeps every git spawn in this project away from the host's git config.
	{ name: "@okfit/profiles", dir: "packages/profiles", setupFiles: ["packages/profiles/vitest.setup.ts"] },
	{ name: "@okfit/ai-plugins", dir: "plugin" },
	{ name: "@okfit/vscode-extension", dir: "vscode" },
	// Scratchpad is a local-only probe venue: a normal project on dev machines, invisible to ci:test.
	{ name: "scratchpad", dir: "scratchpad", local: true },
];

/** Whether `file` is an e2e test file. */
export const isE2e = (file: string): boolean => /\.e2e\.test\.tsx?$/.test(file);

/**
 * The tier in `raw`: none when unset, and anything unknown throws, the empty string too.
 *
 * @remarks
 * The empty string is refused so that a workflow expression that expands to nothing cannot read as a local run, which
 * would run every test in a job that meant to run one tier.
 */
export const parseTier = (raw: string | undefined): Tier | undefined => {
	if (raw === undefined) return undefined;
	if ((TIERS as ReadonlyArray<string>).includes(raw)) return raw as Tier;
	throw new Error(`OKFIT_TEST_TIER must be one of ${TIERS.join(", ")} or unset, got ${JSON.stringify(raw)}`);
};

/** The depth a tier runs the depth-aware files at: `sample` under `fast`, `full` for every other run. */
export const depthOf = (tier: Tier | undefined): Depth => (tier === "fast" ? "sample" : "full");

/**
 * Refuses lists that would drop a file from every tier or run it in two.
 *
 * @throws When a listed path does not exist, a depth-aware file is also release-only, or a depth-aware file is an e2e
 * file (the `fast` tier would not run it at sample depth).
 */
export const validateLists = (input: {
	readonly releaseOnly: ReadonlyArray<string>;
	readonly depthAware: ReadonlyArray<string>;
	readonly exists: (path: string) => boolean;
}): void => {
	const missing = [...input.releaseOnly, ...input.depthAware].filter((file) => !input.exists(file));
	if (missing.length > 0) {
		throw new Error(`the test tier lists name files that do not exist:\n  ${missing.join("\n  ")}`);
	}
	const both = input.depthAware.filter((file) => input.releaseOnly.includes(file));
	if (both.length > 0) {
		throw new Error(
			`a file is both release-only and depth-aware; a depth-aware file already runs in the release tier:\n  ${both.join("\n  ")}`,
		);
	}
	const e2e = input.depthAware.filter(isE2e);
	if (e2e.length > 0) {
		throw new Error(
			`a depth-aware file must not be an e2e file, so that the fast tier runs it:\n  ${e2e.join("\n  ")}`,
		);
	}
};

/** What one project runs under a tier. Paths and globs are repo-relative, as the project's own `include` is. */
export interface ProjectSelection {
	readonly include?: ReadonlyArray<string>;
	readonly exclude?: ReadonlyArray<string>;
	readonly env: Readonly<Record<string, string>>;
}

/**
 * What one project runs under `tier`, or `null` to drop the project from the run.
 *
 * @param input - `files` is every test file the project has; `releaseOnly` and `depthAware` are the lists of the
 * files the project owns; all repo-relative.
 */
export const projectSelection = (input: {
	readonly tier: Tier | undefined;
	readonly files: ReadonlyArray<string>;
	readonly releaseOnly: ReadonlyArray<string>;
	readonly depthAware: ReadonlyArray<string>;
}): ProjectSelection | null => {
	const env = { OKFIT_TEST_DEPTH: depthOf(input.tier) };
	switch (input.tier) {
		case undefined:
			return { env };
		case "fast":
			return { exclude: [E2E_GLOB, ...input.releaseOnly], env };
		case "e2e": {
			const include = input.files.filter((file) => isE2e(file) && !input.releaseOnly.includes(file));
			return include.length === 0 ? null : { include, env };
		}
		case "release": {
			const include = [...input.releaseOnly, ...input.depthAware];
			return include.length === 0 ? null : { include, env };
		}
	}
};

/** The files of `list` that are under `dir`. */
export const ownedBy = (list: ReadonlyArray<string>, dir: string): ReadonlyArray<string> =>
	list.filter((file) => file.startsWith(`${dir}/`));

/**
 * Every test file `dir` has, repo-relative: the files vitest collects for a project, which are under
 * `<dir>/__test__/`, outside its top-level `fixtures`, `snapshots` and `utils` directories and outside `node_modules`
 * and `dist`.
 */
export const testFilesOf = (root: string, dir: string): ReadonlyArray<string> =>
	globSync(`${dir}/__test__/**/*.{test,spec}.{ts,tsx,js,jsx}`, { cwd: root })
		.map((file) => file.split("\\").join("/"))
		.filter((file) => !new RegExp(`^${dir}/__test__/(?:fixtures|snapshots|utils)/`).test(file))
		.filter((file) => !/(?:^|\/)(?:node_modules|dist)\//.test(file))
		.sort();
