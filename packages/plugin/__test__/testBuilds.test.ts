import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { assert, describe, it } from "@effect/vitest";
import {
	E2E_BIN_PACKAGES,
	E2E_BUILDS,
	FAST_BUILD_READS,
	OKF_BUILDS,
	buildCommand,
	buildFilters,
	buildPackages,
} from "../../../lib/scripts/test-builds.js";
import { OKF_TESTS, PROJECTS, RELEASE_ONLY_TESTS, isE2e } from "../../../lib/scripts/test-tiers.js";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");

/** This file, which names the patterns it scans for and so would match itself. */
const SELF = relative(ROOT, import.meta.filename)
	.split("\\")
	.join("/");

interface Manifest {
	readonly name: string;
	readonly scripts?: Record<string, string>;
	readonly dependencies?: Record<string, string>;
	readonly peerDependencies?: Record<string, string>;
}

/** Every workspace package's manifest, by name. */
const manifests: ReadonlyMap<string, Manifest> = new Map(
	globSync("packages/*/package.json", { cwd: ROOT }).map((file) => {
		const manifest = JSON.parse(readFileSync(join(ROOT, file), "utf8")) as Manifest;
		return [manifest.name, manifest] as const;
	}),
);

/** The `@okfit/*` packages `names` load at run time, themselves included, following `dependencies` and `peerDependencies`. */
const closureOf = (names: ReadonlyArray<string>): ReadonlySet<string> => {
	const seen = new Set<string>();
	const queue = [...names];
	for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
		if (seen.has(name)) continue;
		seen.add(name);
		const manifest = manifests.get(name);
		const loaded = { ...manifest?.dependencies, ...manifest?.peerDependencies };
		queue.push(...Object.keys(loaded).filter((dep) => dep.startsWith("@okfit/")));
	}
	return seen;
};

/**
 * What each tier builds, and the guard that keeps the `fast` list true (#639).
 *
 * @remarks
 * `fast` builds only what its tests read. A non-e2e test that comes to read built output passes locally, where an
 * earlier build left `dist` behind, and fails on a runner's clean checkout, so the files that do are named in
 * `FAST_BUILD_READS` and a scan fails on any that are not. The e2e files read the bins of the packages in `E2E_BUILDS`,
 * and a second scan fails on an e2e reader whose package is not there.
 *
 * The scan sees only a module that anchors a path on `import.meta` and names `dist/prod`, as one string or as joined
 * segments. A test that finds a build another way (a path from `process.cwd()`, from an environment variable or from
 * a variable's value, such as the `builtSiblings.e2e.test.ts` reads of `@okfit/core` and `@okfit/profiles`) is not
 * recognised, and its package has to be kept in the lists by hand; the closure test below covers the e2e ones.
 */
describe("what each tier builds", () => {
	it("builds the engine and the SDK for fast, the three bins and their closure for e2e, the cli, the mcp server and their closure for okf and the whole workspace for release and for no tier", () => {
		assert.deepStrictEqual(buildPackages("fast"), ["@okfit/engine", "@okfit/sdk"]);
		assert.deepStrictEqual(buildPackages("e2e"), [...E2E_BUILDS]);
		assert.deepStrictEqual(buildPackages("okf"), [...OKF_BUILDS]);
		assert.isUndefined(buildPackages("release"));
		assert.isUndefined(buildPackages(undefined));
	});

	it("filters turbo to those packages, or to nothing for the whole workspace", () => {
		assert.deepStrictEqual(buildFilters("fast"), ["--filter=@okfit/engine", "--filter=@okfit/sdk"]);
		assert.deepStrictEqual(
			buildFilters("e2e"),
			E2E_BUILDS.map((name) => `--filter=${name}`),
		);
		assert.deepStrictEqual(buildFilters("release"), []);
		assert.deepStrictEqual(buildFilters(undefined), []);
	});

	it("runs turbo's build with the quiet flags", () => {
		assert.deepStrictEqual(buildCommand("fast"), [
			"turbo",
			"run",
			"build",
			"--filter=@okfit/engine",
			"--filter=@okfit/sdk",
			"--log-order=grouped",
			"--output-logs=errors-only",
			"--log-prefix=none",
		]);
	});

	it("names only packages the workspace has, each with a build script", () => {
		for (const name of [...E2E_BUILDS, ...FAST_BUILD_READS.values()]) {
			assert.isString(manifests.get(name)?.scripts?.build, `${name} has no build script`);
		}
	});

	// A spawned bin loads each @okfit/* sibling from its build with no source fallback, and `build` does not depend on
	// `^build`, so a dependency of a bin package that is not named here is a build-first error on a clean runner.
	it("builds every package a spawned bin loads: the bin packages and their @okfit/* closure", () => {
		const closure = closureOf(E2E_BIN_PACKAGES);
		// Non-vacuity: the closure holds the packages a bin imports today.
		for (const name of ["@okfit/core", "@okfit/engine", "@okfit/profiles"]) assert.isTrue(closure.has(name), name);
		assert.deepStrictEqual(
			[...closure].filter((name) => !E2E_BUILDS.includes(name)),
			[],
			"these packages are loaded from built output by a spawned bin; add them to E2E_BUILDS in lib/scripts/test-builds.ts",
		);
	});

	it("builds the cli, the mcp server and every package their bins load for the okf tier, which spawns them", () => {
		assert.deepStrictEqual([...closureOf(["@okfit/cli", "@okfit/mcp"])].sort(), [...OKF_BUILDS].sort());
	});

	it("would have caught the engine missing from the e2e list", () => {
		const without = E2E_BUILDS.filter((name) => name !== "@okfit/engine");
		assert.deepStrictEqual(
			[...closureOf(E2E_BIN_PACKAGES)].filter((name) => !without.includes(name)),
			["@okfit/engine"],
		);
	});
});

/** A path anchored on the file's own location. */
const ANCHORED = /import\.meta/;

/** A `dist/prod` path, as one string or as joined segments. */
const DIST_PROD = /dist\/prod|["'`]dist["'`]\s*,\s*["'`]prod["'`]/;

/**
 * Modules the scan matches that read no build of a workspace package: they write a fake repository with a built layout
 * into a scratch directory and read that; the reads of the real build are in `builtSiblings.e2e.test.ts`, in the e2e
 * tier. Repo-relative.
 *
 * @remarks
 * An exemption for a file that is later renamed exempts nothing, so a stale entry is harmless; a new reader of the
 * same shape is not exempt until it is named here.
 */
const NOT_A_BUILD_READ: ReadonlySet<string> = new Set([
	"packages/plugin/__test__/builtSiblings.test.ts",
	"packages/plugin/__test__/utils/builtSiblings.ts",
]);

/**
 * The e2e-tier modules the scan recognises as readers of built output, each with the packages it reads. Repo-relative.
 *
 * @remarks
 * Every package named must be in `E2E_BUILDS`: an e2e child that finds no build fails on a clean runner. The
 * release-only files are not here; the release tier builds the whole workspace for them. A module is listed here only
 * while the scan still recognises it, and the packages the scan can derive from its text (the directory it sits in when
 * it walks up to its own `dist`, or a package directory named before `dist`) must be among the ones named.
 */
const E2E_BUILD_READS: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
	["packages/cli/__test__/e2e/utils/okfit.ts", ["@okfit/cli"]],
	["packages/lsp/__test__/e2e/utils/lspBin.ts", ["@okfit/lsp"]],
	["packages/mcp/__test__/e2e/utils/bins.ts", ["@okfit/mcp", "@okfit/cli"]],
	["packages/plugin/__test__/e2e/selfContained.e2e.test.ts", ["@okfit/cli", "@okfit/mcp", "@okfit/lsp"]],
	["plugin/__test__/guard/real.e2e.test.ts", ["@okfit/cli"]],
]);

/** Every test file and helper under a project's `__test__/`, fixtures aside, repo-relative. */
const testModules: ReadonlyArray<string> = PROJECTS.flatMap((project) =>
	globSync(`${project.dir}/__test__/**/*.{ts,tsx,mts,cts}`, { cwd: ROOT }),
)
	.map((file) => file.split("\\").join("/"))
	.filter((file) => file !== SELF && !file.includes("/fixtures/") && !file.includes("/node_modules/"))
	.sort();

/** The modules that build a path into `dist/prod` from their own location. */
const readers = testModules.filter((file) => {
	const source = readFileSync(join(ROOT, file), "utf8");
	return ANCHORED.test(source) && DIST_PROD.test(source);
});

/** Whether a module belongs to the e2e tier: an e2e test, or a helper under an `e2e/` directory. */
const inE2e = (file: string): boolean => isE2e(file) || file.includes("/e2e/");

/** Whether a module is a test file, as opposed to a helper. */
const isTestFile = (file: string): boolean => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file);

/** The modules that read a build of a workspace package, the exempt ones aside. */
const isBuildReader = (file: string): boolean => readers.includes(file) && !NOT_A_BUILD_READ.has(file);

const testModuleSet: ReadonlySet<string> = new Set(testModules);

/** The relative import specifiers of `source`: `from "./x"`, `import "./x"` and `import("./x")`. */
const relativeImports = (source: string): ReadonlyArray<string> =>
	[...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g)].map((match) => match[1] as string);

/** The module `specifier` names from `from`, when it is one of `known`: `.js` stands for `.ts` and `.tsx`, `.mjs` for `.mts`. */
const resolveImport = (from: string, specifier: string, known: ReadonlySet<string>): string | undefined => {
	const base = posix.normalize(posix.join(posix.dirname(from), specifier));
	const stem = base.replace(/\.[cm]?jsx?$/, "");
	const candidates = [
		base,
		`${stem}.ts`,
		`${stem}.tsx`,
		`${stem}.mts`,
		`${stem}.cts`,
		`${base}.ts`,
		`${base}/index.ts`,
	];
	return candidates.find((candidate) => known.has(candidate));
};

/** An import graph: the modules a module imports. */
type ImportGraph = (file: string) => ReadonlyArray<string>;

/** The modules of `known` that `file` imports, read from the source. */
const importsOfSource: ImportGraph = (file) =>
	relativeImports(readFileSync(join(ROOT, file), "utf8")).flatMap((specifier) => {
		const resolved = resolveImport(file, specifier, testModuleSet);
		return resolved === undefined ? [] : [resolved];
	});

/** Every module `file` reaches through imports, transitively, `file` itself left out. */
const reachableFrom = (file: string, imports: ImportGraph): ReadonlySet<string> => {
	const seen = new Set<string>();
	const queue = [...imports(file)];
	for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
		if (seen.has(next)) continue;
		seen.add(next);
		queue.push(...imports(next));
	}
	seen.delete(file);
	return seen;
};

/** The test files outside the e2e tier, which run in `fast`, and the nearest tier they could read a build in. */
const nonE2eTests = testModules.filter((file) => isTestFile(file) && !inE2e(file));

/**
 * The non-e2e test files that read a build, themselves or through a module they import (a helper under an `e2e/`
 * directory is not exempt when a fast test imports it), and are not in `listed`.
 */
const unlistedFastReaders = (
	listed: ReadonlyMap<string, string>,
	imports: ImportGraph,
	tests: ReadonlyArray<string> = nonE2eTests,
	isReader: (file: string) => boolean = isBuildReader,
): ReadonlyArray<string> =>
	tests.filter(
		(file) =>
			!listed.has(file) && !NOT_A_BUILD_READ.has(file) && [file, ...reachableFrom(file, imports)].some(isReader),
	);

/** The e2e-tier readers that the release tier does not cover and that are not in `listed`. */
const unlistedE2eReaders = (listed: ReadonlyMap<string, ReadonlyArray<string>>): ReadonlyArray<string> =>
	readers.filter(
		(file) => inE2e(file) && !NOT_A_BUILD_READ.has(file) && !RELEASE_ONLY_TESTS.includes(file) && !listed.has(file),
	);

/** The directory of every workspace package that has a build, and its name. */
const packageNameByDir: ReadonlyMap<string, string> = new Map(
	[...globSync("packages/*/package.json", { cwd: ROOT }), "plugin/package.json", "vscode/package.json"].map((file) => {
		const manifest = JSON.parse(readFileSync(join(ROOT, file), "utf8")) as Manifest;
		return [dirname(file), manifest.name] as const;
	}),
);

/** The package whose directory `file` sits in. */
const ownerOf = (file: string): string | undefined => {
	const dir = [...packageNameByDir.keys()].find((candidate) => file.startsWith(`${candidate}/`));
	return dir === undefined ? undefined : packageNameByDir.get(dir);
};

/**
 * The packages a reader's text names outright: a `"..", "dist"` walk reads the package the file sits in, and a package
 * directory before `dist` (`"packages", "cli", "dist"` or `packages/cli/dist`) reads that package.
 */
const derivedReads = (file: string): ReadonlySet<string> => {
	const source = readFileSync(join(ROOT, file), "utf8");
	const found = new Set<string>();
	for (const match of source.matchAll(/["'`]([a-z][a-z0-9-]*|\.\.)["'`]\s*,\s*["'`]dist["'`]/g)) {
		const named = match[1] as string;
		const name = named === ".." ? ownerOf(file) : packageNameByDir.get(`packages/${named}`);
		if (name !== undefined) found.add(name);
	}
	for (const match of source.matchAll(/packages\/([a-z][a-z0-9-]*)\/dist/g)) {
		const name = packageNameByDir.get(`packages/${match[1] as string}`);
		if (name !== undefined) found.add(name);
	}
	return found;
};

describe("the tests that read built output", () => {
	it("finds the shape at all, so a regex that stopped matching cannot pass vacuously", () => {
		assert.include(readers, "packages/engine/__test__/boundaries.test.ts");
		assert.include(readers, "packages/cli/__test__/e2e/utils/okfit.ts");
		assert.include(readers, "plugin/__test__/guard/real.e2e.test.ts");
	});

	it("outside the e2e tier, or imported from it by a test that is, are named in FAST_BUILD_READS, which the fast tier builds", () => {
		assert.deepStrictEqual(
			unlistedFastReaders(FAST_BUILD_READS, importsOfSource),
			[],
			"these tests read built output, themselves or through a module they import, outside the e2e tier; add each to FAST_BUILD_READS in lib/scripts/test-builds.ts with the package it reads",
		);
	});

	it("are listed only while they exist and still reach a build, of the package they sit in when they read it themselves", () => {
		for (const [file, name] of FAST_BUILD_READS) {
			const reached = [file, ...reachableFrom(file, importsOfSource)];
			assert.isTrue(reached.some(isBuildReader), `${file} no longer reads a build`);
			if (readers.includes(file)) assert.strictEqual(ownerOf(file), name, file);
			else
				assert.isTrue(packageNameByDir.size > 0 && [...packageNameByDir.values()].includes(name), `${file}: ${name}`);
		}
	});

	it("would have caught the engine's boundary test missing from the list", () => {
		const without = new Map(
			[...FAST_BUILD_READS].filter(([file]) => file !== "packages/engine/__test__/boundaries.test.ts"),
		);
		assert.deepStrictEqual(unlistedFastReaders(without, importsOfSource), [
			"packages/engine/__test__/boundaries.test.ts",
		]);
	});

	// A helper under an `e2e/` directory is the e2e tier's, until a fast test imports it: then the fast tier reads its build.
	describe("through the modules a fast test imports", () => {
		it("flags a fast test whose import chain reaches a reader, and one that is named", () => {
			const graph = new Map<string, ReadonlyArray<string>>([
				["fast.test.ts", ["helper.ts"]],
				["helper.ts", ["e2e/utils/bins.ts"]],
				["e2e/utils/bins.ts", []],
				["clean.test.ts", ["helper.ts"]],
			]);
			const imports: ImportGraph = (file) => graph.get(file) ?? [];
			const isReader = (file: string): boolean => file === "e2e/utils/bins.ts";
			assert.deepStrictEqual(unlistedFastReaders(new Map(), imports, ["fast.test.ts", "clean.test.ts"], isReader), [
				"fast.test.ts",
				"clean.test.ts",
			]);
			assert.deepStrictEqual(
				unlistedFastReaders(
					new Map([["fast.test.ts", "@okfit/mcp"]]),
					imports,
					["fast.test.ts", "clean.test.ts"],
					isReader,
				),
				["clean.test.ts"],
			);
			assert.deepStrictEqual(
				unlistedFastReaders(new Map(), imports, ["helper.ts"], () => false),
				[],
			);
		});

		it("resolves a .js import to the TypeScript file, and does not leave the test directories", () => {
			const known = new Set(["a/b/x.ts", "a/y.tsx", "a/z/index.ts", "a/w.mts"]);
			assert.strictEqual(resolveImport("a/b/t.test.ts", "./x.js", known), "a/b/x.ts");
			assert.strictEqual(resolveImport("a/b/t.test.ts", "../y.js", known), "a/y.tsx");
			assert.strictEqual(resolveImport("a/t.test.ts", "./z", known), "a/z/index.ts");
			assert.strictEqual(resolveImport("a/t.test.ts", "./w.mjs", known), "a/w.mts");
			assert.isUndefined(resolveImport("a/t.test.ts", "../../lib/test/e2e-siblings.mjs", known));
		});
	});
});

describe("the e2e modules that read built output", () => {
	it("are all named in E2E_BUILD_READS, or release-only", () => {
		assert.deepStrictEqual(
			unlistedE2eReaders(E2E_BUILD_READS),
			[],
			"these e2e modules read built output; add each to E2E_BUILD_READS in packages/plugin/__test__/testBuilds.test.ts with the packages it reads, and every one of those to E2E_BUILDS in lib/scripts/test-builds.ts",
		);
	});

	it("name only packages the e2e tier builds, and name what their text shows they read", () => {
		for (const [file, names] of E2E_BUILD_READS) {
			assert.include(readers, file, `${file} no longer reads a build`);
			for (const name of names)
				assert.include(E2E_BUILDS, name, `${file} reads ${name}, which the e2e tier does not build`);
			for (const name of derivedReads(file))
				assert.include(names, name, `${file} reads ${name}, which E2E_BUILD_READS omits`);
		}
	});

	it("find the packages their text names", () => {
		assert.deepStrictEqual([...derivedReads("packages/lsp/__test__/e2e/utils/lspBin.ts")], ["@okfit/lsp"]);
		assert.deepStrictEqual([...derivedReads("packages/mcp/__test__/e2e/utils/bins.ts")].sort(), [
			"@okfit/cli",
			"@okfit/mcp",
		]);
		assert.deepStrictEqual([...derivedReads("plugin/__test__/guard/real.e2e.test.ts")], ["@okfit/cli"]);
	});

	it("would have caught an e2e reader missing from the list", () => {
		const without = new Map(
			[...E2E_BUILD_READS].filter(([file]) => file !== "packages/cli/__test__/e2e/utils/okfit.ts"),
		);
		assert.deepStrictEqual(unlistedE2eReaders(without), ["packages/cli/__test__/e2e/utils/okfit.ts"]);
	});

	// The okf tier builds less than the e2e tier: a file in it that reads another bin must add that package.
	it("name only packages the okf tier builds, for the readers its files reach", () => {
		const reached = OKF_TESTS.flatMap((file) => [file, ...reachableFrom(file, importsOfSource)]).filter(isBuildReader);
		// Non-vacuity: the dogfood suite spawns the built cli.
		assert.include(reached, "packages/cli/__test__/e2e/utils/okfit.ts");
		for (const file of reached) {
			for (const name of E2E_BUILD_READS.get(file) ?? [FAST_BUILD_READS.get(file) ?? `unlisted: ${file}`]) {
				assert.include(OKF_BUILDS, name, `${file} reads ${name}, which the okf tier does not build`);
			}
		}
	});

	it("covers every release-only reader by leaving it to the release tier", () => {
		for (const file of RELEASE_ONLY_TESTS) assert.isFalse(unlistedE2eReaders(new Map()).includes(file), file);
	});
});

// The script runs a build only when node was started with it, and the check compares real paths: through a symlink,
// `argv[1]` is the link and the module's own URL is the target. A guard that compared them as given would exit 0 here
// without building.
describe("lib/scripts/test-builds.ts run as a script", () => {
	const script = join(ROOT, "lib", "scripts", "test-builds.ts");
	const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
	const run = (entry: string, args: ReadonlyArray<string>) =>
		spawnSync(process.execPath, ["--import", tsx, entry, ...args], { encoding: "utf8", cwd: ROOT });

	it("reaches the build branch when started directly, and prints the command with --print without building", () => {
		const answer = run(script, ["--print", "fast"]);
		assert.strictEqual(answer.status, 0, answer.stderr);
		assert.strictEqual(answer.stdout, `pnpm exec ${buildCommand("fast").join(" ")}\n`);
	});

	it("reaches the build branch when started through a symlink", () => {
		const scratch = mkdtempSync(join(tmpdir(), "okfit-test-builds-"));
		try {
			const link = join(scratch, "test-builds.ts");
			symlinkSync(script, link);
			const answer = run(link, ["fast", "--print"]);
			assert.strictEqual(answer.status, 0, answer.stderr);
			assert.strictEqual(answer.stdout, `pnpm exec ${buildCommand("fast").join(" ")}\n`);
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	});

	it("refuses an unknown tier with the error on stderr and a failing exit", () => {
		const answer = run(script, ["--print", "nope"]);
		assert.strictEqual(answer.status, 1);
		assert.include(answer.stderr, "OKFIT_TEST_TIER");
	});
});
