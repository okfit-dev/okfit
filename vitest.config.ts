import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentPlugin } from "@vitest-agent/plugin";
import type { TestProjectConfiguration } from "vitest/config";
import { configDefaults, defineConfig } from "vitest/config";
import { ShardSequencer } from "./lib/scripts/test-sequencer.js";
import {
	DEPTH_AWARE_TESTS,
	OKF_TESTS,
	PROJECTS,
	RELEASE_ONLY_TESTS,
	ownedBy,
	parseTier,
	projectSelection,
	testFilesOf,
	validateLists,
} from "./lib/scripts/test-tiers.js";

/**
 * `OKFIT_TEST_TIER` splits the suite (`fast`, `e2e`, `release`, `okf`; unset runs everything), and
 * `lib/scripts/test-tiers.ts` holds the rules and the three named lists. Files leave a tier through each project's own
 * `include` and `exclude`, never through a tag filter, and a project with nothing to run under a tier is dropped.
 * The config refuses to load when a listed file no longer exists, so a rename cannot drop a file from every tier.
 */
const root = fileURLToPath(new URL(".", import.meta.url));
validateLists({
	releaseOnly: RELEASE_ONLY_TESTS,
	depthAware: DEPTH_AWARE_TESTS,
	okf: OKF_TESTS,
	exists: (file) => existsSync(join(root, file)),
});
const tier = parseTier(process.env.OKFIT_TEST_TIER);

// One project per workspace package that has tests. Tests live in `__test__/`; a new package, or a
// test file somewhere else, is collected only once it is listed in `PROJECTS` (lib/scripts/test-tiers.ts).
const project = ({ name, dir, setupFiles }: (typeof PROJECTS)[number]): TestProjectConfiguration | null => {
	const selection = projectSelection({
		tier,
		files: testFilesOf(root, dir),
		releaseOnly: ownedBy(RELEASE_ONLY_TESTS, dir),
		depthAware: ownedBy(DEPTH_AWARE_TESTS, dir),
		okf: ownedBy(OKF_TESTS, dir),
	});
	if (selection === null) return null;
	return {
		extends: true,
		test: {
			name,
			environment: "node",
			include: selection.include ? [...selection.include] : [`${dir}/__test__/**/*.{test,spec}.{ts,tsx,js,jsx}`],
			exclude: [
				...configDefaults.exclude,
				`${dir}/__test__/{fixtures,snapshots,utils}/**`,
				...(selection.exclude ?? []),
			],
			env: { ...selection.env },
			...(setupFiles ? { setupFiles: [...setupFiles] } : {}),
		},
	};
};

const projects: Array<TestProjectConfiguration> = PROJECTS.filter((each) => !(each.local && process.env.CI))
	.map(project)
	.filter((each) => each !== null);

export default defineConfig({
	plugins: [
		AgentPlugin({
			console: {
				human: "stream",
				agent: "agent",
			},
			// Targets are reported, never enforced: a missed one does not fail a run.
			coverageTargets: { lines: 70, functions: 70, statements: 70, branches: 65 },
		}),
	],
	test: {
		projects,
		// A test has a tag because its file says so (`@module-tag e2e` or `int` at the top); `int` and
		// `e2e` carry the longer timeouts.
		tags: [...AgentPlugin.TAGS],
		// A CI runner takes three to five times as long as a development machine, and a dozen untagged tests took 3 to 5 s
		// there: past Vitest's own 5 s on a slow day. A test that hangs still fails, a little later.
		testTimeout: 15_000,
		pool: "forks",
		// `--shard` splits the files by their measured time, not by count (lib/scripts/test-shards.ts).
		sequence: { sequencer: ShardSequencer },
		globalSetup: ["vitest.setup.ts"],
		coverage: {
			provider: "v8",
			exclude: [
				"**/*.{test,spec}.ts",
				"packages/*/src/bin.ts",
				"packages/*/src/main.ts",
				"packages/plugin/src/bin/*.ts",
				"scratchpad/**",
				"vscode/server/**",
				"vscode/src/extension.ts",
				"vscode/src/generated/**",
			],
		},
	},
});
