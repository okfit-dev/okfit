/**
 * @module-tag int
 */

// The engine's validate report against `runSet`'s: for the same project, the envelope `okfit validate --format json`
// prints (minus the keys that name the program) built from the engine's events (one to add the folder, one to validate
// the selected bundles, then `setRun`) must equal the one built from `runSet`. A difference is an engine defect, never a
// reason to loosen the comparison.
//
// The smoke tests over this repository's own mounted bundle are in parityRepository.int.test.ts, which only the okf tier runs.
//
// Git runs isolated from the machine's configuration (`GitFixture.layerIsolated`), so the untracked and tracked-local findings of the
// stored reports do not depend on a global ignore file.
//
// The stored reports are `fixtures/json/engine-parity-{single,set}.json` (one report each), `engine-parity-codes.json`
// (the reports of the every-code projects of `fixtures/engine/codes.ts`, each by name, and beside each the findings in the
// order the producers ran in, as `<name>-order`), and `engine-parity-interleaved.json`, `engine-parity-shapes.json` and
// `engine-parity-overrides.json` (a report and its unsorted order each), and `engine-parity-style.json` (a report).
// `OKFIT_WRITE_SNAPSHOT=1` rewrites all of them from the engine's current report; never do that to make a failing run pass.

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { LintCode } from "@okfit/core";
import { Effect } from "effect";
import type { CodesProject } from "../fixtures/engine/codes.js";
import {
	BUNDLE_TREE,
	INTERLEAVED_TREE,
	OVERRIDES_TREE,
	PRIVATE_TREE,
	PUBLICATIONS_TREE,
	REFERENCES_TREE,
	SHAPES_TREE,
	STATE_TREE,
	STYLE_TREE,
	UNCOVERED_CODES,
} from "../fixtures/engine/codes.js";
import { PLUGINS_TREE } from "../fixtures/engine/plugins.js";
import { PARITY_SET_FILES, PARITY_SET_LOCAL_FILE } from "../fixtures/engine/set.js";
import { CLEAN_TREE, SINGLE_TREE } from "../fixtures/engine/single.js";
import { BROKEN, COLLIDING, COLLIDING_TREE } from "../fixtures/folders.js";
import { realGitPlatform } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import {
	engineReport,
	engineRun,
	failureOf,
	referenceReport,
	referenceRun,
	seedLinks,
	seedRepo,
	unsortedFindings,
	withinFiles,
	withoutRoot,
} from "../utils/parity.js";
import { writeTree } from "../utils/set.js";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..", "..");
const NOW = "2026-10-01T00:00:00Z";
/** A test over a real repository it seeds, runs git in and reads twice: more than the `int` tag's default allows on a slow disk. */
const FIXTURE_TIMEOUT = 60_000;
const WRITE = process.env.OKFIT_WRITE_SNAPSHOT === "1";
const STORED_SINGLE = join(import.meta.dirname, "..", "fixtures", "json", "engine-parity-single.json");
const STORED_SET = join(import.meta.dirname, "..", "fixtures", "json", "engine-parity-set.json");
const STORED_DIR = join(import.meta.dirname, "..", "fixtures", "json");
const STORED_CODES = join(STORED_DIR, "engine-parity-codes.json");
const STORED_INTERLEAVED = join(STORED_DIR, "engine-parity-interleaved.json");
const STORED_SHAPES = join(STORED_DIR, "engine-parity-shapes.json");
const STORED_STYLE = join(STORED_DIR, "engine-parity-style.json");
const STORED_OVERRIDES = join(STORED_DIR, "engine-parity-overrides.json");
const STORED_PLUGINS = join(STORED_DIR, "engine-parity-plugins.json");

/** The stored report at `path`, or `undefined` while the stored files are being written. */
const storedAt = (path: string): unknown => (WRITE ? undefined : JSON.parse(readFileSync(path, "utf8")));

/** Writes `report` to `path` when the stored files are being rewritten; otherwise nothing. */
const rewrite = (path: string, report: unknown): void => {
	if (WRITE) writeFileSync(path, `${JSON.stringify(report, null, "\t")}\n`);
};

/** The stored reports of {@link STORED_CODES}, by project name: read when comparing, written key by key when rewriting. */
const storedCode = (name: string): unknown => {
	const all: unknown = JSON.parse(readFileSync(STORED_CODES, "utf8"));
	if (typeof all !== "object" || all === null || !Object.hasOwn(all, name)) throw new Error(`no stored report ${name}`);
	return Reflect.get(all, name);
};

/** `findings` with the project root replaced, as a list again. */
const withoutRootList = (
	findings: ReadonlyArray<Readonly<Record<string, unknown>>>,
	root: string,
): ReadonlyArray<Readonly<Record<string, unknown>>> => {
	const out = withoutRoot(findings, root);
	if (!Array.isArray(out)) throw new Error("not a list");
	return out;
};

/** The stored findings under `name` in {@link STORED_CODES}, in the order they were stored. */
const storedList = (name: string): ReadonlyArray<Readonly<Record<string, unknown>>> => {
	const found = storedCode(name);
	if (!Array.isArray(found)) throw new Error(`stored ${name} is not a list`);
	return found;
};

/** Sets `name` in {@link STORED_CODES} to `report` when the stored files are being rewritten; otherwise nothing. */
const rewriteCode = (name: string, report: unknown): void => {
	if (!WRITE) return;
	const found: unknown = existsSync(STORED_CODES) ? JSON.parse(readFileSync(STORED_CODES, "utf8")) : {};
	const all = typeof found === "object" && found !== null ? Object.fromEntries(Object.entries(found)) : {};
	writeFileSync(STORED_CODES, `${JSON.stringify({ ...all, [name]: report }, null, "\t")}\n`);
};

/** `exit_code` of a report. */
const exitCodeOf = (report: unknown): unknown =>
	typeof report === "object" && report !== null ? Reflect.get(report, "exit_code") : undefined;

/** Both reports for one project and one set of options, which must be equal; the engine's is returned. */
const bothFor = (projectRoot: string, options: Parameters<typeof engineReport>[1]) =>
	Effect.gen(function* () {
		const engine = yield* engineReport(projectRoot, options);
		const reference = yield* referenceReport(projectRoot, options);
		assert.deepStrictEqual(engine, reference);
		return engine;
	});

describe("the engine's validate report equals runSet's", () => {
	it.effect(
		"a single bundle: equal, and equal to the stored report",
		() =>
			withDir("okfit-parity-single-", (dir) =>
				Effect.gen(function* () {
					yield* seedRepo(dir, SINGLE_TREE);
					const report = withoutRoot(yield* bothFor(dir, { now: NOW }), dir);
					rewrite(STORED_SINGLE, report);
					if (!WRITE) assert.deepStrictEqual(report, storedAt(STORED_SINGLE));
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);

	it.effect(
		"a set with mounted bundles: equal, and equal to the stored report",
		() =>
			withDir("okfit-parity-set-", (dir) =>
				Effect.gen(function* () {
					// The local file is tracked, so the set's own `config-local-tracked` finding is in both reports.
					yield* seedRepo(dir, { ...PARITY_SET_FILES, ...PARITY_SET_LOCAL_FILE });
					const report = withoutRoot(yield* bothFor(dir, { now: NOW }), dir);
					assert.include(JSON.stringify(report), "config-local-tracked");
					rewrite(STORED_SET, report);
					if (!WRITE) assert.deepStrictEqual(report, storedAt(STORED_SET));
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);

	it.effect(
		"a set whose local file is not tracked: equal, and without the tracked-local finding",
		() =>
			withDir("okfit-parity-local-", (dir) =>
				Effect.gen(function* () {
					yield* seedRepo(dir, PARITY_SET_FILES, PARITY_SET_LOCAL_FILE);
					const report = yield* bothFor(dir, { now: NOW });
					assert.notInclude(JSON.stringify(report), "config-local-tracked");
					// Non-vacuity: the local file's bundle is in the set.
					assert.include(JSON.stringify(report), "extra");
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);

	it.effect(
		"a set: one bundle named, and read against a target",
		() =>
			withDir("okfit-parity-options-", (dir) =>
				Effect.gen(function* () {
					yield* seedRepo(dir, { ...PARITY_SET_FILES, ...PARITY_SET_LOCAL_FILE });
					yield* bothFor(dir, { now: NOW, bundle: "aa" });
					yield* bothFor(dir, { now: NOW, target: "0.3" });
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);

	it.effect(
		"a set with the git-backed lints skipped: equal, and the references are still linted",
		() =>
			withDir("okfit-parity-skip-", (dir) =>
				Effect.gen(function* () {
					yield* seedRepo(dir, { ...PARITY_SET_FILES, ...PARITY_SET_LOCAL_FILE });
					const options = { now: NOW, skipProvenance: true } as const;
					const mine = yield* engineReport(dir, options);
					const theirs = yield* referenceReport(dir, options);
					assert.deepStrictEqual(mine, theirs);
					// Non-vacuity: `runSet` loads the set under `skipProvenance` and lints the reference whose target is not there,
					// so the engine's first edit-tier event must too; the tracked-local check is off on both sides.
					assert.include(JSON.stringify(theirs), "reference-missing");
					assert.include(JSON.stringify(mine), "reference-missing");
					assert.notInclude(JSON.stringify(mine), "config-local-tracked");
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);

	it.effect(
		"the exit code is equal",
		() =>
			withDir("okfit-parity-exit-", (dir) =>
				Effect.gen(function* () {
					yield* seedRepo(dir, SINGLE_TREE);
					assert.strictEqual(exitCodeOf(yield* bothFor(dir, { now: NOW })), 2);
					const clean = join(dir, "clean");
					yield* seedRepo(clean, CLEAN_TREE);
					assert.strictEqual(exitCodeOf(yield* bothFor(clean, { now: NOW })), 0);
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);

	it.effect(
		"with no previous state a malformed config is today's failure",
		() =>
			withDir("okfit-parity-malformed-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "okfit.toml": "[lint\n" });
					const mine = failureOf(yield* Effect.flip(engineReport(dir, { now: NOW })));
					const theirs = failureOf(yield* Effect.flip(referenceReport(dir, { now: NOW })));
					assert.deepStrictEqual(mine, theirs);
					assert.strictEqual(theirs.tag, "ConfigMalformedError");
					assert.strictEqual(theirs.exitCode, 3);
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);

	it.effect(
		"with no previous state a malformed local file is today's failure",
		() =>
			withDir("okfit-parity-local-malformed-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { ...CLEAN_TREE, "okfit.local.toml": BROKEN });
					const mine = failureOf(yield* Effect.flip(engineReport(dir, { now: NOW })));
					const theirs = failureOf(yield* Effect.flip(referenceReport(dir, { now: NOW })));
					assert.deepStrictEqual(mine, theirs);
					assert.strictEqual(theirs.tag, "ConfigMalformedError");
					assert.include(String(theirs.message), "okfit.local.toml");
					assert.strictEqual(theirs.exitCode, 3);
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);

	it.effect(
		"with no previous state a local file that makes a set that cannot exist is today's failure",
		() =>
			withDir("okfit-parity-local-collide-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						...COLLIDING_TREE,
						"okfit.toml": '[bundle]\npath = "okf"\nname = "dup"\n',
						"okfit.local.toml": '[bundles.dup]\npath = "other"\n',
					});
					const mine = failureOf(yield* Effect.flip(engineReport(dir, { now: NOW })));
					const theirs = failureOf(yield* Effect.flip(referenceReport(dir, { now: NOW })));
					assert.deepStrictEqual(mine, theirs);
					assert.strictEqual(theirs.tag, "BundleSetConfigError");
					assert.strictEqual(theirs.exitCode, 64);
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);

	it.effect(
		"with no previous state a set that cannot exist is today's failure",
		() =>
			withDir("okfit-parity-collide-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "okfit.toml": COLLIDING, ...COLLIDING_TREE });
					const mine = failureOf(yield* Effect.flip(engineReport(dir, { now: NOW })));
					const theirs = failureOf(yield* Effect.flip(referenceReport(dir, { now: NOW })));
					assert.deepStrictEqual(mine, theirs);
					assert.strictEqual(theirs.tag, "BundleSetConfigError");
					assert.strictEqual(theirs.exitCode, 64);
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);
});

/** The `code` of every diagnostic in a stored report, however many reports the file holds. */
const codesIn = (value: unknown): ReadonlyArray<string> => {
	if (Array.isArray(value)) return value.flatMap(codesIn);
	if (typeof value !== "object" || value === null) return [];
	return Object.entries(value).flatMap(([key, item]) =>
		key === "diagnostics" && Array.isArray(item)
			? item.flatMap((entry) => {
					const code = typeof entry === "object" && entry !== null ? Reflect.get(entry, "code") : undefined;
					return typeof code === "string" ? [code] : [];
				})
			: codesIn(item),
	);
};

/** The tree of the stored set report: its local file is tracked. */
const SET_TRACKED_LOCAL: CodesProject = { committed: { ...PARITY_SET_FILES, ...PARITY_SET_LOCAL_FILE } };

/** Seeds `project` as a repository at `dir`: committed, then the untracked files and the links. */
const seedProject = (dir: string, project: CodesProject) =>
	Effect.gen(function* () {
		yield* seedRepo(dir, project.committed, project.uncommitted);
		yield* seedLinks(dir, project.links ?? {});
	});

describe("the engine's validate report equals runSet's for every code", () => {
	/** One project: both paths agree, and the engine's report is the stored one under `name`. */
	const stored = (name: string, project: CodesProject, options: Omit<Parameters<typeof engineReport>[1], "now"> = {}) =>
		it.effect(
			`${name}: equal, and equal to the stored report`,
			() =>
				withDir(`okfit-parity-${name}-`, (dir) =>
					Effect.gen(function* () {
						yield* seedProject(dir, project);
						const run = { now: NOW, ...options };
						const report = withoutRoot(yield* bothFor(dir, run), dir);
						rewriteCode(name, report);
						if (!WRITE) assert.deepStrictEqual(report, storedCode(name));
						// The envelope sorts by file, range and code, which hides the order the producers ran in (load time, the core
						// rules, provenance, trust, resources, untracked, publications, surfaces, references): pin it unsorted.
						const mine = unsortedFindings(yield* engineRun(dir, run));
						const theirs = unsortedFindings(yield* referenceRun(dir, run));
						// Cross-file order is not binding (see `withinFiles`); the order inside each file is.
						assert.deepStrictEqual(withinFiles(mine), withinFiles(theirs));
						const order = withoutRootList(theirs, dir);
						rewriteCode(`${name}-order`, order);
						if (!WRITE) assert.deepStrictEqual(withinFiles(order), withinFiles(storedList(`${name}-order`)));
					}),
				).pipe(Effect.provide(realGitPlatform)),
			FIXTURE_TIMEOUT,
		);

	stored("bundle", BUNDLE_TREE);
	stored("state", STATE_TREE);
	stored("state-edit", STATE_TREE, { skipProvenance: true });
	stored("publications", PUBLICATIONS_TREE);
	stored("references", REFERENCES_TREE);
	// A public file that names a private concept: on the full tier only.
	stored("private", PRIVATE_TREE);
	// The existing set's tracked local file: the full tier reports `config-local-tracked`, the edit tier does not.
	stored("set-edit", SET_TRACKED_LOCAL, { skipProvenance: true });

	it.effect(
		"the projects without git-backed codes report the same on the edit tier",
		() =>
			Effect.gen(function* () {
				for (const [name, project] of [
					["bundle", BUNDLE_TREE],
					["publications", PUBLICATIONS_TREE],
					["references", REFERENCES_TREE],
				] as const) {
					yield* withDir(`okfit-parity-edit-${name}-`, (dir) =>
						Effect.gen(function* () {
							yield* seedProject(dir, project);
							const full = yield* bothFor(dir, { now: NOW });
							const edit = yield* bothFor(dir, { now: NOW, skipProvenance: true });
							assert.deepStrictEqual(edit, full);
						}),
					);
				}
			}).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);

	it("the edit tier leaves out what needs git, and the tracked-local finding", () => {
		// Stored reports are written in order, so a rewrite run has no edit report to read yet.
		if (WRITE) return;
		const has = (name: string, code: string) => codesIn(storedCode(name)).includes(code);
		for (const code of ["resource-ignored", "resource-untracked"]) {
			assert.isTrue(has("state", code), `the full tier raises ${code}`);
			assert.isFalse(has("state-edit", code), `the edit tier does not raise ${code}`);
		}
		const drift = (name: string) => codesIn(storedCode(name)).filter((code) => code === "generated-at-drift").length;
		// Tier 1 (the recorded digest) stays on the edit tier; tier 2 (the git date) goes.
		assert.strictEqual(drift("state"), 5);
		assert.strictEqual(drift("state-edit"), 1);
		assert.isTrue(has("set-edit", "reference-missing"));
		assert.isFalse(has("set-edit", "config-local-tracked"));
	});

	it.effect(
		"interleaved load-time findings: equal in the order inside each file, and equal to the stored report",
		() =>
			withDir("okfit-parity-interleaved-", (dir) =>
				Effect.gen(function* () {
					yield* seedProject(dir, INTERLEAVED_TREE);
					const options = { now: NOW } as const;
					const mine = yield* engineRun(dir, options);
					const theirs = yield* referenceRun(dir, options);
					const order = unsortedFindings(theirs);
					// Cross-file order is not binding: the envelope and the CLI sort by file and the language server publishes per
					// file, so only the order inside a file is compared; the raw list is stored as `runSet` produced it.
					assert.deepStrictEqual(withinFiles(unsortedFindings(mine)), withinFiles(order));
					const report = withoutRoot(yield* bothFor(dir, options), dir);
					const stored = withoutRootList(order, dir);
					if (WRITE) writeFileSync(STORED_INTERLEAVED, `${JSON.stringify({ report, order: stored }, null, "\t")}\n`);
					else {
						const kept: { readonly report: unknown; readonly order: ReadonlyArray<Readonly<Record<string, unknown>>> } =
							JSON.parse(readFileSync(STORED_INTERLEAVED, "utf8"));
						assert.deepStrictEqual(report, kept.report);
						assert.deepStrictEqual(withinFiles(stored), withinFiles(kept.order));
					}
					// Non-vacuity, about which findings exist and their order inside a file: each file has one load-time finding of
					// the code its neighbour in the walk does not (`value-unknown`, `legacy-timestamp`, `value-unknown`), and two
					// `required-key-missing` that tie at one range and so keep the config's key order.
					const inFile = (file: string, code: string) =>
						order.filter((entry) => entry.file === file && entry.code === code).map((entry) => entry.message);
					assert.lengthOf(inFile("a-b.md", "value-unknown"), 1);
					assert.lengthOf(inFile("a.b.md", "legacy-timestamp"), 1);
					assert.lengthOf(inFile("a.md", "value-unknown"), 1);
					for (const file of ["a-b.md", "a.b.md", "a.md"]) {
						assert.deepStrictEqual(inFile(file, "required-key-missing"), [
							'Required key "owner" is missing',
							'Required key "team" is missing',
						]);
					}
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);
});

describe("the shape check over a project that declares shapes", () => {
	it.effect(
		"shapes: equal in value and in the order inside each file, and equal to the stored report (its own file)",
		() =>
			withDir("okfit-parity-shapes-", (dir) =>
				Effect.gen(function* () {
					yield* seedProject(dir, SHAPES_TREE);
					const options = { now: NOW } as const;
					const mine = yield* engineRun(dir, options);
					const theirs = yield* referenceRun(dir, options);
					const order = unsortedFindings(theirs);
					assert.deepStrictEqual(withinFiles(unsortedFindings(mine)), withinFiles(order));
					const report = withoutRoot(yield* bothFor(dir, options), dir);
					const stored = withoutRootList(order, dir);
					if (WRITE) writeFileSync(STORED_SHAPES, `${JSON.stringify({ report, order: stored }, null, "\t")}\n`);
					else {
						const kept: { readonly report: unknown; readonly order: ReadonlyArray<Readonly<Record<string, unknown>>> } =
							JSON.parse(readFileSync(STORED_SHAPES, "utf8"));
						assert.deepStrictEqual(report, kept.report);
						assert.deepStrictEqual(withinFiles(stored), withinFiles(kept.order));
					}
					// Non-vacuity: every implemented shape code is raised, and the mounted bundle was judged by its own shapes.
					const raised = new Set(codesIn(report));
					for (const code of [
						"shape-section-missing",
						"shape-section-order",
						"shape-section-content",
						"shape-section-unexpected",
						"shape-section-duplicate",
						"shape-lead-missing",
					])
						assert.isTrue(raised.has(code), code);
					const inAa = order.filter((entry) => entry.bundle === "aa" && String(entry.code).startsWith("shape-"));
					assert.deepStrictEqual(
						inAa.map((entry) => entry.message),
						['Type "Runbook" requires a section "Rollback"'],
					);
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);
});

describe("a writing style over a set of bundles", () => {
	it.effect(
		"style: equal, equal to the stored report, and each bundle judged by the style its own config selects",
		() =>
			withDir("okfit-parity-style-", (dir) =>
				Effect.gen(function* () {
					yield* seedProject(dir, STYLE_TREE);
					const report = withoutRoot(yield* bothFor(dir, { now: NOW }), dir);
					const found = unsortedFindings(yield* engineRun(dir, { now: NOW }))
						.filter((entry) => /^style-|-words$/.test(String(entry.code)))
						.map(({ bundle, file, code, severity, message }) => [bundle, file, code, severity, message].join(" | "))
						.sort();
					assert.deepStrictEqual(found, [
						'bb | a.md | style-avoid | info | "ends": write "stops" (house/ends)',
						'bb | a.md | style-avoid | warning | "in order to": write "to" (house/order)',
						"bb | a.md | style-paragraph-length | info | Paragraph has 3 sentences; the limit is 1 (house/short)",
						'okf | a.md | shape-section-words | warning | Section "Why" holds 2 words; its shape asks for at least 5',
						'okf | a.md | style-avoid | warning | "in order to": write "to" (okfit/to)',
						"okf | a.md | style-sentence-length | info | Sentence has 50 words; the limit is 40 (okfit/sentence-length)",
					]);
					rewrite(STORED_STYLE, report);
					if (!WRITE) assert.deepStrictEqual(report, storedAt(STORED_STYLE));
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);
});

describe("severities by path over a project that declares overrides", () => {
	it.effect(
		"overrides: equal in value and in the order inside each file, and equal to the stored report (its own file)",
		() =>
			withDir("okfit-parity-overrides-", (dir) =>
				Effect.gen(function* () {
					yield* seedProject(dir, OVERRIDES_TREE);
					const options = { now: NOW } as const;
					const mine = yield* engineRun(dir, options);
					const theirs = yield* referenceRun(dir, options);
					const order = unsortedFindings(theirs);
					assert.deepStrictEqual(withinFiles(unsortedFindings(mine)), withinFiles(order));
					const report = withoutRoot(yield* bothFor(dir, options), dir);
					const stored = withoutRootList(order, dir);
					// Non-vacuity, and what may be stored: each severity is the one the tree's config asks for at that file.
					const found = (code: string) =>
						order
							.filter((entry) => entry.code === code)
							.map((entry) => `${entry.bundle} ${entry.file} ${entry.severity}`)
							.sort();
					assert.deepStrictEqual(found("broken-links"), [
						"aa ideas/x.md info",
						"okf a.md warning",
						"okf strict/c.md error",
					]);
					assert.deepStrictEqual(found("missing-index"), ["okf strict/index.md error"]);
					assert.deepStrictEqual(found("override-unmatched"), ["aa  warning", "okf  warning"]);
					if (WRITE) writeFileSync(STORED_OVERRIDES, `${JSON.stringify({ report, order: stored }, null, "\t")}\n`);
					else {
						const kept: { readonly report: unknown; readonly order: ReadonlyArray<Readonly<Record<string, unknown>>> } =
							JSON.parse(readFileSync(STORED_OVERRIDES, "utf8"));
						assert.deepStrictEqual(report, kept.report);
						assert.deepStrictEqual(withinFiles(stored), withinFiles(kept.order));
					}
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);
});

describe("a project that declares plugins", () => {
	it.effect(
		"plugins: equal, equal to the stored report, and one finding for each thing that is wrong",
		() =>
			withDir("okfit-parity-plugins-", (dir) =>
				Effect.gen(function* () {
					yield* seedProject(dir, PLUGINS_TREE);
					const report = withoutRoot(yield* bothFor(dir, { now: NOW }), dir);
					assert.deepStrictEqual(
						codesIn(report)
							.filter((code) => code.startsWith("plugin-"))
							.sort(),
						[
							"plugin-contract-unsupported",
							"plugin-definition-clash",
							"plugin-not-loaded",
							"plugin-style-invalid",
							"plugin-unloadable",
						],
					);
					rewrite(STORED_PLUGINS, report);
					if (!WRITE) assert.deepStrictEqual(report, storedAt(STORED_PLUGINS));
				}),
			).pipe(Effect.provide(realGitPlatform)),
		FIXTURE_TIMEOUT,
	);
});

describe("the stored reports cover the lint codes", () => {
	it("the stored reports raise every lint code", () => {
		const raised = new Set(
			readdirSync(STORED_DIR)
				.filter((name) => /^engine-parity-.*\.json$/.test(name))
				.flatMap((name) => codesIn(JSON.parse(readFileSync(join(STORED_DIR, name), "utf8")))),
		);
		const uncovered = new Set<string>(UNCOVERED_CODES.map((entry) => entry.code));
		const expected = LintCode.literals.filter((code) => !uncovered.has(code));
		assert.deepStrictEqual(
			expected.filter((code) => !raised.has(code)),
			[],
			"codes no stored report raises",
		);
		// The list stays honest: a code in it is one no report raises, and each is pinned by a test file that is there.
		assert.deepStrictEqual(
			UNCOVERED_CODES.map((entry) => entry.code).filter((code) => raised.has(code)),
			[],
			"codes listed as uncovered that a report raises",
		);
		for (const entry of UNCOVERED_CODES) {
			assert.isTrue(existsSync(join(REPO_ROOT, entry.test)), `${entry.test} pins ${entry.code}`);
			assert.include(readFileSync(join(REPO_ROOT, entry.test), "utf8"), entry.code);
		}
	});
});
