/**
 * What each test tier builds before it runs, and the command that builds it (#639).
 *
 * @remarks
 * Workspace links resolve to source, so a test sees a sibling's edit with nothing built. Only a test that reads built
 * output (`dist/prod`) needs a build, and only of the package it reads. The e2e files are the exception that reaches
 * further: a spawned bin loads its `@okfit/*` siblings from their builds too (`lib/test/built-siblings.mjs`), so the
 * e2e tier builds the bins' whole closure.
 *
 * - No tier (a local run) and `release`: the whole workspace. The packed-install tests pack several packages.
 * - `fast`: the packages {@link FAST_BUILD_READS} names, which are the non-e2e test files that read built output.
 * - `e2e`: the bin packages the e2e files spawn and the `@okfit/*` packages they load from built output,
 *   {@link E2E_BUILDS}.
 * - `okf`: the `okfit` and `okfit-mcp` bins, which its e2e files spawn, and what they load, {@link OKF_BUILDS}.
 *   `okf:check`, the other half of `ci:okf`, runs the bin from source.
 *
 * Neither the `fast` nor the `e2e` tier type-checks or builds the rest of the workspace. On a pull request the Savvy
 * Web bot's `Build` lane (`.github/workflows/silk.yml`) runs `ci:build`, and that is what type-checks and builds every
 * package.
 *
 * The BATS suite (`pnpm test:bats`) reads no built output: its hooks run from the committed `plugin/builds/` trees. The
 * bot's `Shell Tests` lane runs it, a lane of its own beside `Build` with no build before it, so `fast` does not build
 * anything for it. Only the case tagged `okf` calls the real `okfit`, the workspace shim that runs
 * `packages/cli/src/bin.ts` from source; it runs in `ci:okf` through `test:bats:okf`.
 *
 * The lists are checked against the test files, but only against the files the scan in
 * `packages/plugin/__test__/testBuilds.test.ts` can recognise: a module that anchors a path on `import.meta` and names
 * `dist/prod`, as one string or as joined segments. A test that reads a build another way (a path from `process.cwd()`,
 * from an environment variable or from a variable's value) is not seen, so it must be added by hand. For what the scan
 * does see, the guard fails when a non-e2e test file reaches such a module (itself or through its relative imports)
 * and is not named in `FAST_BUILD_READS`, and when a module in the e2e tier does and its package is not in
 * `E2E_BUILDS`, so a new reader cannot pass locally, where an earlier build left `dist` behind, and fail on a clean
 * runner. Run as a script it builds a tier for CI: `tsx lib/scripts/test-builds.ts fast`; with `--print` it prints the
 * command and builds nothing.
 */
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Tier } from "./test-tiers.js";
import { parseTier } from "./test-tiers.js";

/**
 * The non-e2e test files that read built output, each with the package it reads. Repo-relative.
 *
 * @remarks
 * `boundaries.test.ts` reads the engine's own built `index.d.ts`, and the SDK's `built.test.ts` its own built package.
 */
export const FAST_BUILD_READS: ReadonlyMap<string, string> = new Map([
	["packages/engine/__test__/boundaries.test.ts", "@okfit/engine"],
	["packages/sdk/__test__/built.test.ts", "@okfit/sdk"],
]);

/**
 * The packages the e2e files load from built output: the three bin packages, and every `@okfit/*` workspace package
 * those bins depend on at run time.
 *
 * @remarks
 * A spawned bin loads each `@okfit/<name>` it imports from `packages/<name>/dist/prod/npm/pkg` through
 * `lib/test/built-siblings.mjs`, with no source fallback, so a package missing from this list is a build-first error on
 * a clean runner. `build` does not depend on `^build`, so a dependency is built only when it is named. The list is
 * explicit and `testBuilds.test.ts` fails when it misses a package in the closure of the bin packages' `dependencies`
 * and `peerDependencies`. `@okfit/cli` is also read by the mcp e2e files (`CLI_BIN`) and by
 * `plugin/__test__/guard/real.e2e.test.ts`; `@okfit/core` and `@okfit/profiles` by
 * `packages/plugin/__test__/builtSiblings.e2e.test.ts`.
 */
export const E2E_BIN_PACKAGES: ReadonlyArray<string> = ["@okfit/cli", "@okfit/lsp", "@okfit/mcp"];

/** The bin packages and their `@okfit/*` closure, which the e2e tier builds. */
export const E2E_BUILDS: ReadonlyArray<string> = [
	...E2E_BIN_PACKAGES,
	"@okfit/core",
	"@okfit/engine",
	"@okfit/profiles",
	"@okfit/sdk",
];

/** The `okfit` and `okfit-mcp` bin packages and their `@okfit/*` closure, which the okf tier builds. */
export const OKF_BUILDS: ReadonlyArray<string> = [
	"@okfit/cli",
	"@okfit/mcp",
	"@okfit/core",
	"@okfit/engine",
	"@okfit/profiles",
	"@okfit/sdk",
];

/** The package names whose build `tier` needs, or `undefined` for the whole workspace. */
export const buildPackages = (tier: Tier | undefined): ReadonlyArray<string> | undefined => {
	switch (tier) {
		case "fast":
			return [...new Set(FAST_BUILD_READS.values())].sort();
		case "e2e":
			return E2E_BUILDS;
		case "okf":
			return OKF_BUILDS;
		case "release":
		case undefined:
			return undefined;
	}
};

/** The `turbo run build` filters for `tier`: its packages, or none for the whole workspace. */
export const buildFilters = (tier: Tier | undefined): ReadonlyArray<string> => {
	const packages = buildPackages(tier);
	return packages === undefined ? [] : packages.map((name) => `--filter=${name}`);
};

/** How turbo reports a build: the output of a failed task alone, grouped, with no prefix on its lines. */
const LOG_FLAGS = ["--log-order=grouped", "--output-logs=errors-only", "--log-prefix=none"] as const;

/** The whole build command for `tier`, as arguments to `pnpm exec`. */
export const buildCommand = (tier: Tier | undefined): ReadonlyArray<string> => [
	"turbo",
	"run",
	"build",
	...buildFilters(tier),
	...LOG_FLAGS,
];

/**
 * Whether this module is the script node was started with. Both sides are real paths: invoked through a symlink,
 * `argv[1]` is the link and `import.meta.url` is the target, and comparing them as given would skip the build and
 * exit 0.
 */
const isEntryPoint = (): boolean => {
	const entry = process.argv[1];
	if (entry === undefined) return false;
	try {
		return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
	} catch {
		return false;
	}
};

if (isEntryPoint()) {
	try {
		const args = process.argv.slice(2);
		const print = args.includes("--print");
		const command = ["pnpm", "exec", ...buildCommand(parseTier(args.find((arg) => arg !== "--print")))];
		if (print) {
			process.stdout.write(`${command.join(" ")}\n`);
		} else {
			const [file, ...rest] = command as [string, ...string[]];
			const built = spawnSync(file, rest, { stdio: "inherit" });
			process.exitCode = built.status ?? 1;
		}
	} catch (error) {
		process.stderr.write(`test-builds: ${error instanceof Error ? error.message : String(error)}\n`);
		process.exitCode = 1;
	}
}
