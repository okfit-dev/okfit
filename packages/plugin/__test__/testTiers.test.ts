import { existsSync, readFileSync } from "node:fs";
import { join, posix, relative, resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { TestProject, Tier } from "../../../lib/scripts/test-tiers.js";
import {
	DEPTH_AWARE_TESTS,
	E2E_GLOB,
	OKF_TESTS,
	PROJECTS,
	RELEASE_ONLY_TESTS,
	TIERS,
	depthOf,
	isE2e,
	ownedBy,
	parseTier,
	projectSelection,
	testFilesOf,
	validateLists,
} from "../../../lib/scripts/test-tiers.js";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");

/** Whether a test source reads the run's depth: through `testDepth` or the variable itself. */
const readsDepth = (source: string): boolean => /\btestDepth\b|OKFIT_TEST_DEPTH/.test(source);

/** This file, which names the depth variable it scans for and so would match itself. */
const SELF = relative(ROOT, import.meta.filename)
	.split("\\")
	.join("/");

/**
 * The run each `OKFIT_TEST_TIER` selects, derived from file names and three named lists (#639).
 *
 * @remarks
 * `vitest.config.ts` only wires the functions of `lib/scripts/test-tiers.ts` to the projects it lists, so the rules
 * are pinned here: which files a tier includes or excludes, which projects it drops, which mistakes stop the config
 * loading, and, over the real files of the workspace, that each test file runs in exactly one tier.
 */
describe("the tier variable", () => {
	it("names the four tiers", () => {
		assert.deepStrictEqual([...TIERS], ["fast", "e2e", "release", "okf"]);
	});

	it("reads an unset tier as none and a named one as itself", () => {
		assert.strictEqual(parseTier(undefined), undefined);
		for (const tier of TIERS) assert.strictEqual(parseTier(tier), tier);
	});

	it("refuses an unknown tier, the empty string included", () => {
		assert.throws(() => parseTier("slow"), /OKFIT_TEST_TIER must be one of fast, e2e, release, okf/);
		// A workflow expression that expands to nothing must not read as a local run, which runs every test.
		assert.throws(() => parseTier(""), /OKFIT_TEST_TIER/);
		assert.throws(() => parseTier("Fast"), /OKFIT_TEST_TIER/);
	});

	it("runs the depth-aware files at sample depth under fast and at full depth everywhere else", () => {
		assert.strictEqual(depthOf("fast"), "sample");
		assert.strictEqual(depthOf("e2e"), "full");
		assert.strictEqual(depthOf("release"), "full");
		assert.strictEqual(depthOf("okf"), "full");
		assert.strictEqual(depthOf(undefined), "full");
	});
});

describe("validateLists", () => {
	const exists = (path: string): boolean => path !== "packages/a/__test__/gone.test.ts";

	it("accepts lists whose files exist", () => {
		validateLists({
			releaseOnly: ["packages/a/__test__/e2e/p.e2e.test.ts"],
			depthAware: ["packages/a/__test__/d.test.ts"],
			okf: ["packages/a/__test__/o.test.ts"],
			exists,
		});
	});

	it("refuses a path that is missing, in any list", () => {
		assert.throws(
			() => validateLists({ releaseOnly: ["packages/a/__test__/gone.test.ts"], depthAware: [], okf: [], exists }),
			/do not exist[\s\S]*gone\.test\.ts/,
		);
		assert.throws(
			() => validateLists({ releaseOnly: [], depthAware: ["packages/a/__test__/gone.test.ts"], okf: [], exists }),
			/do not exist[\s\S]*gone\.test\.ts/,
		);
		assert.throws(
			() => validateLists({ releaseOnly: [], depthAware: [], okf: ["packages/a/__test__/gone.test.ts"], exists }),
			/do not exist[\s\S]*gone\.test\.ts/,
		);
	});

	// A depth-aware file already runs in the release tier; listed there too, it would run twice in one run.
	it("refuses a file that is both release-only and depth-aware", () => {
		const file = "packages/a/__test__/d.test.ts";
		assert.throws(
			() => validateLists({ releaseOnly: [file], depthAware: [file], okf: [], exists }),
			/both release-only/,
		);
	});

	// The fast tier excludes every e2e file, so an e2e depth-aware file would never run at sample depth.
	it("refuses a depth-aware e2e file", () => {
		assert.throws(
			() => validateLists({ releaseOnly: [], depthAware: ["packages/a/__test__/e2e/d.e2e.test.ts"], okf: [], exists }),
			/must not be an e2e file/,
		);
	});

	// The okf tier takes its files out of every other tier, so a file in a second list would run twice or not at all.
	it("refuses an okf file that is also release-only or depth-aware", () => {
		const file = "packages/a/__test__/d.test.ts";
		assert.throws(
			() => validateLists({ releaseOnly: [file], depthAware: [], okf: [file], exists }),
			/also an okf file/,
		);
		assert.throws(
			() => validateLists({ releaseOnly: [], depthAware: [file], okf: [file], exists }),
			/also an okf file/,
		);
	});

	it("accepts the real lists, which name files that exist", () => {
		validateLists({
			releaseOnly: RELEASE_ONLY_TESTS,
			depthAware: DEPTH_AWARE_TESTS,
			okf: OKF_TESTS,
			exists: (file) => existsSync(join(ROOT, file)),
		});
	});
});

describe("projectSelection", () => {
	const files = [
		"packages/p/__test__/a.test.ts",
		"packages/p/__test__/e2e/s.e2e.test.ts",
		"packages/p/__test__/e2e/t.e2e.test.tsx",
		"packages/p/__test__/e2e/packed-install.e2e.test.ts",
		"packages/p/__test__/d.test.ts",
		"packages/p/__test__/o.test.ts",
		"packages/p/__test__/e2e/o.e2e.test.ts",
	];
	const releaseOnly = ["packages/p/__test__/e2e/packed-install.e2e.test.ts"];
	const depthAware = ["packages/p/__test__/d.test.ts"];
	const okf = ["packages/p/__test__/o.test.ts", "packages/p/__test__/e2e/o.e2e.test.ts"];
	const input = { files, releaseOnly, depthAware, okf };

	it("with no tier, takes everything at full depth", () => {
		assert.deepStrictEqual(projectSelection({ tier: undefined, ...input }), { env: { OKFIT_TEST_DEPTH: "full" } });
	});

	it("fast excludes the e2e files, the release-only files and the okf files, at sample depth", () => {
		assert.deepStrictEqual(projectSelection({ tier: "fast", ...input }), {
			exclude: [E2E_GLOB, "packages/p/__test__/e2e/packed-install.e2e.test.ts", ...okf],
			env: { OKFIT_TEST_DEPTH: "sample" },
		});
	});

	it("e2e includes every e2e file but the release-only and okf ones, and drops a project with none", () => {
		assert.deepStrictEqual(projectSelection({ tier: "e2e", ...input }), {
			include: ["packages/p/__test__/e2e/s.e2e.test.ts", "packages/p/__test__/e2e/t.e2e.test.tsx"],
			env: { OKFIT_TEST_DEPTH: "full" },
		});
		assert.isNull(
			projectSelection({ tier: "e2e", files: ["packages/p/__test__/a.test.ts"], releaseOnly: [], depthAware, okf: [] }),
		);
		assert.isNull(projectSelection({ tier: "e2e", files: releaseOnly, releaseOnly, depthAware: [], okf: [] }));
	});

	it("release includes the release-only and depth-aware files at full depth, and drops a project with none", () => {
		assert.deepStrictEqual(projectSelection({ tier: "release", ...input }), {
			include: [...releaseOnly, ...depthAware],
			env: { OKFIT_TEST_DEPTH: "full" },
		});
		assert.isNull(projectSelection({ tier: "release", files, releaseOnly: [], depthAware: [], okf }));
	});

	it("okf includes the okf files alone, and drops a project with none", () => {
		assert.deepStrictEqual(projectSelection({ tier: "okf", ...input }), {
			include: okf,
			env: { OKFIT_TEST_DEPTH: "full" },
		});
		assert.isNull(projectSelection({ tier: "okf", files, releaseOnly, depthAware, okf: [] }));
	});
});

describe("isE2e", () => {
	it("places a file by its suffix, a .tsx file too", () => {
		assert.isTrue(isE2e("a/__test__/e2e/x.e2e.test.ts"));
		assert.isTrue(isE2e("a/__test__/e2e/x.e2e.test.tsx"));
		assert.isFalse(isE2e("a/__test__/x.int.test.ts"));
		assert.isFalse(isE2e("a/__test__/e2e/utils/e2e.ts"));
	});
});

/** The projects' real test files, each with the project that owns it. */
const real = PROJECTS.flatMap((project) => testFilesOf(ROOT, project.dir).map((file) => ({ project, file })));

/** What `tier` selects of `project`, computed once: the glob of the project's files is the slow part. */
const selections = new Map<string, ReturnType<typeof projectSelection>>();
const selectionOf = (tier: Tier | undefined, project: TestProject) => {
	const key = `${tier}:${project.dir}`;
	if (!selections.has(key)) {
		selections.set(
			key,
			projectSelection({
				tier,
				files: testFilesOf(ROOT, project.dir),
				releaseOnly: ownedBy(RELEASE_ONLY_TESTS, project.dir),
				depthAware: ownedBy(DEPTH_AWARE_TESTS, project.dir),
				okf: ownedBy(OKF_TESTS, project.dir),
			}),
		);
	}
	return selections.get(key) ?? null;
};

/** Whether `tier` runs `file` of `project`: its selection's `include` and `exclude` over the project's own include. */
const runs = (tier: Tier | undefined, project: TestProject, file: string): boolean => {
	const selection = selectionOf(tier, project);
	if (selection === null) return false;
	const includes = selection.include ?? [`${project.dir}/__test__/**/*.{test,spec}.{ts,tsx,js,jsx}`];
	const matches = (pattern: string): boolean => posix.matchesGlob(file, pattern);
	return includes.some(matches) && !(selection.exclude ?? []).some(matches);
};

describe("the real test files of the workspace", () => {
	it("finds them, so a glob that stopped matching cannot pass vacuously", () => {
		assert.isAbove(real.length, 300);
		assert.isTrue(real.some(({ file }) => file === "plugin/__test__/guard/real.e2e.test.ts"));
		for (const file of [...RELEASE_ONLY_TESTS, ...DEPTH_AWARE_TESTS, ...OKF_TESTS]) {
			assert.isTrue(
				real.some((each) => each.file === file),
				file,
			);
		}
	});

	it("runs each file in exactly one of fast, e2e, release and okf, a depth-aware file in fast and release", () => {
		const wrong = real.flatMap(({ project, file }) => {
			const tiers = TIERS.filter((tier) => runs(tier, project, file));
			const expected = DEPTH_AWARE_TESTS.includes(file) ? ["fast", "release"] : [onlyTierOf(file)];
			return JSON.stringify(tiers) === JSON.stringify(expected) ? [] : [`${file}: ${tiers.join(", ") || "none"}`];
		});
		assert.deepStrictEqual(wrong, []);
	});

	it("runs every file in a run with no tier", () => {
		assert.deepStrictEqual(
			real.filter(({ project, file }) => !runs(undefined, project, file)).map(({ file }) => file),
			[],
		);
	});

	it("runs each tier on something", () => {
		for (const tier of TIERS)
			assert.isTrue(
				real.some(({ project, file }) => runs(tier, project, file)),
				tier,
			);
	});

	// The fast tier excludes by suffix, so a test file in an e2e directory without it would run there, unbuilt.
	it("keeps every file of an e2e directory suffixed .e2e.test, and every .e2e.test file tagged e2e", () => {
		const misplaced = real.filter(({ file }) => file.includes("/e2e/") && !isE2e(file)).map(({ file }) => file);
		assert.deepStrictEqual(misplaced, []);
		const untagged = real
			.filter(({ file }) => isE2e(file))
			.filter(({ file }) => !/@module-tag e2e\b/.test(readFileSync(join(ROOT, file), "utf8").slice(0, 200)))
			.map(({ file }) => file);
		assert.deepStrictEqual(untagged, []);
	});

	// The control for the guard below: the detection sees a reader and spares a non-reader, so that guard cannot go quiet
	// by a regex that matches nothing.
	it("detects a source that reads the depth, and spares one that does not", () => {
		assert.isTrue(readsDepth('import { testDepth } from "./utils/testDepth.js";'));
		assert.isTrue(readsDepth("const depth = process.env.OKFIT_TEST_DEPTH;"));
		assert.isFalse(
			readsDepth('import { assert, it } from "@effect/vitest"; it("reads a depth of nothing", () => {});'),
		);
		assert.isFalse(readsDepth("const mytestDepthy = 1;"));
	});

	// A test that reads the depth runs at sample depth in fast; unlisted, it would never run at full depth in release.
	it("lists every test that reads the depth, and every listed file reads it", () => {
		const reads = (file: string): boolean => readsDepth(readFileSync(join(ROOT, file), "utf8"));
		assert.deepStrictEqual(
			real.map(({ file }) => file).filter((file) => file !== SELF && reads(file) && !DEPTH_AWARE_TESTS.includes(file)),
			[],
		);
		assert.deepStrictEqual(
			DEPTH_AWARE_TESTS.filter((file) => !reads(file)),
			[],
		);
	});
});

/** The one tier a file that is not depth-aware belongs to. */
const onlyTierOf = (file: string): string => {
	if (OKF_TESTS.includes(file)) return "okf";
	if (RELEASE_ONLY_TESTS.includes(file)) return "release";
	return isE2e(file) ? "e2e" : "fast";
};
