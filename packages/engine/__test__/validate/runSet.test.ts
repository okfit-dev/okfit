import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { Diagnostic } from "@okfit/core";
import { DateTime, Effect, Layer, Option } from "effect";
import { selectBundles } from "../../src/config/set.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { run } from "../../src/validate/run.js";
import type { SetRunResult } from "../../src/validate/runSet.js";
import { diagnosticsOf, runSet } from "../../src/validate/runSet.js";
import { initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { getEntry, makeDirs, resolvedAt, resultOf, setAt, writeTree } from "../utils/set.js";

const platform = Layer.mergeAll(Git.layer, GitFixture.layer, GitHistory.layer).pipe(Layer.provideMerge(TestPlatform));
const now = DateTime.makeUnsafe("2026-09-05T00:00:00Z");
const SKIP = { tier: "edit" } as const;

const CONCEPT = "---\ntype: Note\ntitle: Idea\ndescription: An idea.\nstatus: stable\n---\n\n# Idea\n\nAn idea.\n";
const INDEX = "# Index\n";
const OWN = (extra: string): string => `[bundle]\npath = "."\n${extra}`;

/** Runs the whole set of the project at `dir`. */
const runAll = (dir: string) =>
	Effect.gen(function* () {
		const set = yield* setAt(dir);
		const bundles = yield* selectBundles(set, Option.none());
		return yield* runSet({ set, bundles, now, ...SKIP });
	}).pipe(Effect.provide(platform));

const lintCodes = (codes: ReadonlyArray<Diagnostic>): ReadonlyArray<string> => codes.map((d) => d.code);

describe("runSet", () => {
	it.effect("a single [bundle] config gives the same RunResult as run()", () =>
		withDir("okfit-runset-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n',
					"okf/index.md": INDEX,
					"okf/notes/idea.md": CONCEPT,
				});
				const resolved = yield* resolvedAt(dir);
				const direct = yield* run({
					root: resolved.bundleRoot,
					projectRoot: resolved.projectRoot,
					config: resolved.config,
					profile: resolved.profile,
					configPath: resolved.configPath,
					now,
					...SKIP,
				});
				const viaSet = yield* runAll(dir);
				assert.strictEqual(viaSet.runs.length, 1);
				const result = Option.getOrThrow(viaSet.runs[0]?.result ?? Option.none());
				assert.deepStrictEqual(result.report, direct.report);
				assert.deepStrictEqual(result.profileDiagnostics, direct.profileDiagnostics);
				assert.deepStrictEqual(result.legacyKeys, direct.legacyKeys);
				assert.strictEqual(result.bundle.root, direct.bundle.root);
				// the control: this fixture reports something, so the comparison is not vacuous
				assert.isAbove(direct.report.lint.length + direct.report.conformance.length, 0);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("each bundle validates by its own config", () =>
		withDir("okfit-runset-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.bb]\npath = "bb"\n',
					"aa/okfit.toml": OWN('profile = "none"\n[lint]\nmissing_index = "error"\n'),
					"bb/okfit.toml": OWN('profile = "none"\n[lint]\nmissing_index = "off"\n'),
					"aa/index.md": INDEX,
					"bb/index.md": INDEX,
					"aa/notes/idea.md": CONCEPT,
					"bb/notes/idea.md": CONCEPT,
				});
				const out = yield* runAll(dir);
				const lintOf = (name: string) => {
					return resultOf(out.runs, name).report.lint.filter((d) => d.code === "missing-index");
				};
				assert.deepStrictEqual(
					lintOf("aa").map((d) => d.severity),
					["error"],
				);
				assert.deepStrictEqual(lintOf("bb"), []);
			}),
		),
	);

	it.effect("each bundle uses its own profile", () =>
		withDir("okfit-runset-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.bb]\npath = "bb"\n',
					"aa/okfit.toml": OWN('profile = "software-project"\n'),
					"bb/okfit.toml": OWN('profile = "none"\n'),
					"aa/index.md": INDEX,
					"bb/index.md": INDEX,
				});
				const out = yield* runAll(dir);
				const profileOf = (name: string) => resultOf(out.runs, name).profileDiagnostics.map((d) => d.code);
				assert.deepStrictEqual(profileOf("aa"), ["okfit/project-missing"]);
				assert.deepStrictEqual(profileOf("bb"), []);
			}),
		),
	);

	it.effect("a mounted bundle's ../ resource is resource-outside-project, in a set run and in a standalone run", () =>
		withDir("okfit-runset-", (dir) =>
			Effect.gen(function* () {
				const widget =
					"---\ntype: Module\ntitle: Widget\ndescription: A widget.\nstatus: stable\nresource: ../../outside/file.ts\n---\n\n# Widget\n\nA widget.\n";
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.mm]\npath = "mm"\n',
					"mm/okfit.toml": OWN('profile = "none"\n'),
					"mm/index.md": INDEX,
					"mm/mod/widget.md": widget,
					"outside/file.ts": "export {};\n",
				});
				const out = yield* runAll(dir);
				const inSet = Option.getOrThrow(out.runs[0]?.result ?? Option.none()).report.lint;
				assert.include(lintCodes(inSet), "resource-outside-project");

				const standaloneRoot = join(dir, "mm");
				const resolved = yield* resolvedAt(standaloneRoot);
				const standalone = yield* run({
					root: resolved.bundleRoot,
					projectRoot: resolved.projectRoot,
					config: resolved.config,
					profile: resolved.profile,
					configPath: resolved.configPath,
					now,
					...SKIP,
				});
				assert.include(lintCodes(standalone.report.lint), "resource-outside-project");
				assert.deepStrictEqual(inSet, standalone.report.lint);
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("a not-mounted bundle has no result and no findings", () =>
		withDir("okfit-runset-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n[bundles.gone]\npath = "gone"\n',
					"okf/index.md": INDEX,
				});
				yield* makeDirs(dir, ["gone"]);
				const out = yield* runAll(dir);
				const gone = getEntry(out.runs, "gone");
				assert.strictEqual(gone.entry.state, "not-mounted");
				assert.isTrue(Option.isNone(gone.result));
				assert.deepStrictEqual(diagnosticsOf(gone), []);
				// the present bundle still ran
				assert.isTrue(Option.isSome(getEntry(out.runs, "okf").result));
			}),
		),
	);

	it.effect("an invalid bundle config is one error finding and the others still run", () =>
		withDir("okfit-runset-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n[bundles.bad]\npath = "bad"\n',
					"okf/index.md": INDEX,
					"bad/okfit.toml": "this is = not [ valid toml",
					"bad/index.md": INDEX,
				});
				const out = yield* runAll(dir);
				const bad = getEntry(out.runs, "bad");
				assert.strictEqual(bad.entry.state, "invalid");
				assert.isTrue(Option.isNone(bad.result));
				const found = diagnosticsOf(bad);
				assert.deepStrictEqual(lintCodes(found), ["bundle-config-invalid"]);
				assert.strictEqual(found[0]?.severity, "error");
				assert.strictEqual(found[0]?.file, join(dir, "bad", "okfit.toml"));
				assert.isTrue(Option.isSome(getEntry(out.runs, "okf").result));
			}),
		),
	);

	it.effect("misplaced keys in a bundle config are reported in that bundle, once", () =>
		withDir("okfit-runset-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.mm]\npath = "mm"\n[bundles.nn]\npath = "nn"\n',
					"mm/okfit.toml": `repo = "o/n"\n${OWN('profile = "none"\n')}`,
					"nn/okfit.toml": OWN('profile = "none"\n'),
					"mm/index.md": INDEX,
					"nn/index.md": INDEX,
				});
				const out = yield* runAll(dir);
				const lintOf = (name: string) => lintCodes(resultOf(out.runs, name).report.lint);
				assert.deepStrictEqual(
					lintOf("mm").filter((c) => c === "config-misplaced-key"),
					["config-misplaced-key"],
				);
				assert.deepStrictEqual(
					lintOf("nn").filter((c) => c === "config-misplaced-key"),
					[],
				);
				// diagnosticsOf does not count them twice for an entry that has a result
				assert.deepStrictEqual(diagnosticsOf(getEntry(out.runs, "mm")), []);
			}),
		),
	);

	it.effect("passes the set's own issues through unchanged", () =>
		withDir("okfit-runset-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
					"okf/index.md": INDEX,
					"Bad_Name/okfit.toml": OWN(""),
				});
				const set = yield* setAt(dir);
				assert.isAbove(set.issues.length, 0);
				const out = yield* runSet({ set, bundles: set.bundles, now, ...SKIP }).pipe(Effect.provide(platform));
				// no local file, so nothing is added to them
				assert.deepStrictEqual(out.issues, set.issues);
			}),
		),
	);

	/** Two mounted bundles, each a git repository's subdirectory, each with a concept naming an untracked file. */
	const untrackedFixture = (dir: string) =>
		Effect.gen(function* () {
			const widget =
				"---\ntype: Module\ntitle: Widget\ndescription: A widget.\nstatus: stable\nresource: ../src/x.ts\n---\n\n# Widget\n\nA widget.\n";
			yield* writeTree(dir, {
				"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.bb]\npath = "bb"\n',
				"aa/okfit.toml": OWN('profile = "none"\n'),
				"bb/okfit.toml": OWN('profile = "none"\n'),
				"aa/index.md": INDEX,
				"bb/index.md": INDEX,
				"aa/mod/widget.md": widget,
				"bb/mod/widget.md": widget,
				"aa/src/x.ts": "export {};\n",
				"bb/src/x.ts": "export {};\n",
			});
			yield* Effect.sync(() => initRepo(dir));
		});

	it.effect("the tier and the disabled checks reach every bundle's run", () =>
		withDir("okfit-runset-", (dir) =>
			Effect.gen(function* () {
				yield* untrackedFixture(dir);
				const set = yield* setAt(dir);
				const bundles = yield* selectBundles(set, Option.none());
				const codesOf = (out: SetRunResult, name: string) => lintCodes(resultOf(out.runs, name).report.lint);
				// control: with the full tier and nothing disabled the lint fires in both bundles
				const open = yield* runSet({ set, bundles, now });
				for (const name of ["aa", "bb"]) assert.include(codesOf(open, name), "resource-untracked");
				const disabled = yield* runSet({ set, bundles, now, disabledChecks: new Set(["untracked"]) });
				const edit = yield* runSet({ set, bundles, now, tier: "edit" });
				for (const name of ["aa", "bb"]) {
					assert.notInclude(codesOf(disabled, name), "resource-untracked");
					assert.notInclude(codesOf(edit, name), "resource-untracked");
				}
			}).pipe(Effect.provide(platform)),
		),
	);

	it.effect("target reaches every bundle's run", () =>
		withDir("okfit-runset-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.bb]\npath = "bb"\n',
					"aa/okfit.toml": OWN('profile = "none"\n'),
					"bb/okfit.toml": OWN('profile = "none"\n'),
					"aa/index.md": INDEX,
					"bb/index.md": INDEX,
				});
				const set = yield* setAt(dir);
				const bundles = yield* selectBundles(set, Option.none());
				const without = yield* runSet({ set, bundles, now, ...SKIP });
				const withTarget = yield* runSet({ set, bundles, now, target: "0.3", ...SKIP });
				for (const name of ["aa", "bb"]) {
					assert.deepStrictEqual(resultOf(without.runs, name).migration, []);
					assert.isAbove(resultOf(withTarget.runs, name).migration.length, 0);
				}
			}).pipe(Effect.provide(platform)),
		),
	);
});
