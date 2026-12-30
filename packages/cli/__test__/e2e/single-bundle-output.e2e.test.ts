/**
 * @module-tag e2e
 */

// Stored snapshot of what the commands printed for a single-bundle project BEFORE the bundle set reached the CLI
// (multi-bundle slice 1, task 10). A project with one bundle must keep printing exactly this: the text byte for byte,
// the JSON apart from the keys the set added (`bundles`, `config_sources`, `cross_edges`, `by_bundle` and a
// `bundle` on a diagnostic, node or edge), which `withoutSetKeys` strips before comparing. `context` also gained the
// check status after the snapshot was taken (`checks` and `config_states` in its JSON, a `checks: <n> implemented` line
// in its text), and then what the profile says of itself (see `withoutCheckStatus`); that function strips those, and
// `context.e2e.test.ts` pins them. `query` gained what a concept's cited files say (see `withoutCited`), which
// `cited-code.e2e.test.ts` pins.
//
// The snapshot is `single-bundle-output.snapshot.json` beside this file. `OKFIT_WRITE_SNAPSHOT=1` rewrites it
// from the current output; never do that to make a failing run pass.

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { copyFixtureInto, makeSandbox } from "./utils/fixtures.js";
import type { OkfitRun } from "./utils/okfit.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { commit, initRepo } from "./utils/repo.js";
import { withoutSetKeys } from "./utils/set.js";

const CORE_FIXTURES = resolve(import.meta.dirname, "..", "..", "..", "core", "__test__", "fixtures");
const PROFILES_FIXTURES = resolve(import.meta.dirname, "..", "..", "..", "profiles", "__test__", "fixtures");
const SNAPSHOT = join(import.meta.dirname, "single-bundle-output.snapshot.json");

/** One stored run: where the bundle goes in the sandbox, and the arguments. */
interface Case {
	readonly name: string;
	readonly fixture: string;
	/** Copy the fixture under `okf/` (a bundle fixture) or at the sandbox root (a whole project). */
	readonly into: "okf" | "root";
	readonly args: ReadonlyArray<string>;
	readonly git?: boolean;
}

const CLEAN = join(PROFILES_FIXTURES, "software-project");
const LINT_BAD = join(PROFILES_FIXTURES, "bad", "module-no-kind");
const PROFILE_BAD = join(PROFILES_FIXTURES, "bad", "no-project");
const CONFORMANCE_BAD = join(CORE_FIXTURES, "bad", "c-frontmatter-unclosed");

const CASES: ReadonlyArray<Case> = [
	{ name: "validate clean", fixture: CLEAN, into: "root", args: ["validate"] },
	{ name: "validate clean json", fixture: CLEAN, into: "root", args: ["validate", "--format", "json"] },
	{ name: "validate lint-bad", fixture: LINT_BAD, into: "okf", args: ["validate"] },
	{ name: "validate lint-bad json", fixture: LINT_BAD, into: "okf", args: ["validate", "--format", "json"] },
	{ name: "validate profile-bad", fixture: PROFILE_BAD, into: "okf", args: ["validate"] },
	{ name: "validate conformance-bad", fixture: CONFORMANCE_BAD, into: "okf", args: ["validate"] },
	{
		name: "validate conformance-bad json",
		fixture: CONFORMANCE_BAD,
		into: "okf",
		args: ["validate", "--format", "json"],
	},
	{ name: "validate target", fixture: LINT_BAD, into: "okf", args: ["validate", "--target", "0.3"] },
	{ name: "lint lint-bad", fixture: LINT_BAD, into: "okf", args: ["lint"] },
	{ name: "graph mermaid", fixture: CLEAN, into: "root", args: ["graph"] },
	{ name: "graph dot", fixture: CLEAN, into: "root", args: ["graph", "--format", "dot"] },
	{ name: "graph json", fixture: CLEAN, into: "root", args: ["graph", "--format", "json"] },
	{ name: "context", fixture: CLEAN, into: "root", args: ["context"] },
	{ name: "context json", fixture: CLEAN, into: "root", args: ["context", "--format", "json"] },
	{ name: "query list", fixture: CLEAN, into: "root", args: ["query", "list"] },
	{ name: "query list json", fixture: CLEAN, into: "root", args: ["query", "list", "--format", "json"] },
	{ name: "query get", fixture: CLEAN, into: "root", args: ["query", "get", "project"] },
	{ name: "query get json", fixture: CLEAN, into: "root", args: ["query", "get", "project", "--format", "json"] },
	{ name: "query neighbors", fixture: CLEAN, into: "root", args: ["query", "neighbors", "project"] },
	{ name: "stale", fixture: CLEAN, into: "root", args: ["stale"] },
	{ name: "stale json", fixture: CLEAN, into: "root", args: ["stale", "--format", "json"] },
	{ name: "sync dry-run", fixture: CLEAN, into: "root", args: ["sync", "--dry-run"], git: true },
	{
		name: "sync dry-run json",
		fixture: CLEAN,
		into: "root",
		args: ["sync", "--dry-run", "--format", "json"],
		git: true,
	},
];

/** Drops the keys `names` holds from each object of `list`. */
const withoutKeys = (list: unknown, names: ReadonlyArray<string>): unknown =>
	Array.isArray(list)
		? list.map((item) =>
				Object.fromEntries(Object.entries(item as Record<string, unknown>).filter(([key]) => !names.includes(key))),
			)
		: list;

/**
 * `context`'s additions since the snapshot, taken out. The check status: the JSON keys `checks` and `config_states` and the
 * text's count line and the lines of eight checks, `secrets` (where the scanner has no build), `shape` (the profile sets its codes `off`),
 * `hard-wrapped-paragraph`, `cited-concept-missing` and `markdown` (off until a config sets them), `style-avoid`, `style-sentence-length` and `style-paragraph-length` (off until a style is selected); any other check's line still fails. What the plugins are and what they say: `profile_plugin`, `profile_description`,
 * `plugins`, `codes`, a type's `origin`, `plugin`, `scaffold`, `scaffold_error`, `pending` and `shape`, a tag's `origin` and `plugin`,
 * and in the text the plugin on the `profile:` line, the `profile description:` line, the `plugins:` and `codes:` blocks and each type's `scaffold:` and `shape:` lines. What is checked here and what
 * is not: the JSON key `security` and the text's `security:` block. The markdown rules: the JSON key `markdown_rules`.
 */
const withoutCheckStatus = (isJson: boolean, stdout: string): unknown => {
	if (!isJson) {
		return stdout
			.replace(/^check shape: disabled-by-config\n/mu, "")
			.replace(/^check style-(?:avoid|(?:sentence|paragraph)-length): disabled-by-config\n/gmu, "")
			.replace(/^check (?:hard-wrapped-paragraph|cited-concept-missing): disabled-by-config\n/gmu, "")
			.replace(/^check markdown: disabled-by-config\n/mu, "")
			.replace(/^check secrets: unavailable \(Betterleaks has no build for this platform\)\n/mu, "")
			.replace(/^checks: \d+ implemented\n/mu, "")
			.replace(/^(profile: .*) \(plugin okfit\)$/mu, "$1")
			.replace(/^profile description: .*\n/gmu, "")
			.replace(/^(?:codes|plugins|security):\n(?: {2}.*\n)+/gmu, "")
			.replace(/^ {4}(?:scaffold|shape): .*\n/gmu, "");
	}
	const parsed = JSON.parse(stdout) as Record<string, unknown>;
	return Object.fromEntries(
		Object.entries(parsed)
			.filter(
				([key]) =>
					![
						"checks",
						"config_states",
						"profile_plugin",
						"profile_description",
						"plugins",
						"codes",
						"markdown_rules",
						"security",
					].includes(key),
			)
			.map(([key, value]) =>
				key === "types"
					? [key, withoutKeys(value, ["origin", "plugin", "scaffold", "scaffold_error", "pending", "shape"])]
					: key === "tags"
						? [key, withoutKeys(value, ["origin", "plugin"])]
						: [key, value],
			),
	);
};

/**
 * `query`'s additions since the snapshot, taken out of a parsed envelope wherever they sit: a concept's `cited` and `cited_changed`.
 * Only the values of a concept that cites no file under a verification are taken out; any other still fails.
 */
const withoutCited = (value: unknown): unknown => {
	if (Array.isArray(value)) return value.map(withoutCited);
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(
				([key, inner]) =>
					!(key === "cited" && inner === "none") &&
					!(key === "cited_changed" && Array.isArray(inner) && inner.length === 0),
			)
			.map(([key, inner]) => [key, withoutCited(inner)]),
	);
};

/** Pins the parts of an output that vary by machine or build: the sandbox path and the two version strings. */
const normalise = (text: string, cwd: string): string =>
	text
		.replaceAll(cwd, "<cwd>")
		.replace(/"okfit_version":"[^"]*"/gu, '"okfit_version":"<v>"')
		.replace(/"engine_version":"[^"]*"/gu, '"engine_version":"<v>"')
		.replace(/"cli_version":"[^"]*"/gu, '"cli_version":"<v>"');

const run = (testCase: Case) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		const target = testCase.into === "okf" ? join(sandbox.cwd, "okf") : sandbox.cwd;
		yield* Effect.promise(() => copyFixtureInto(testCase.fixture, target));
		if (testCase.git === true) {
			yield* Effect.promise(async () => {
				await initRepo(sandbox.cwd, sandbox.env);
				await commit(sandbox.cwd, { message: "seed", authoredAt: "2026-09-02T00:00:00+00:00" }, sandbox.env);
			});
		}
		const result: OkfitRun = yield* runOkfit(testCase.args, {
			cwd: sandbox.cwd,
			env: { ...sandbox.env, OKFIT_NOW: "2026-10-01T00:00:00Z" },
		});
		return {
			stdout: normalise(result.stdout, sandbox.cwd),
			stderr: normalise(result.stderr, sandbox.cwd),
			exitCode: result.exitCode,
		};
	}).pipe(Effect.provide(TestPlatform));

type Stored = Record<string, { readonly stdout: string; readonly stderr: string; readonly exitCode: number }>;

const stored: Stored =
	process.env.OKFIT_WRITE_SNAPSHOT === "1" ? {} : (JSON.parse(readFileSync(SNAPSHOT, "utf8")) as Stored);

describe("single-bundle output is unchanged by the bundle set", () => {
	for (const testCase of CASES) {
		it.effect(testCase.name, () =>
			Effect.gen(function* () {
				const actual = yield* run(testCase);
				if (process.env.OKFIT_WRITE_SNAPSHOT === "1") {
					stored[testCase.name] = actual;
					writeFileSync(SNAPSHOT, `${JSON.stringify(stored, null, "\t")}\n`);
					return;
				}
				const expected = stored[testCase.name];
				if (expected === undefined) return assert.fail(`no stored snapshot for "${testCase.name}"`);
				assert.strictEqual(actual.exitCode, expected.exitCode, "exit code");
				assert.strictEqual(actual.stderr, expected.stderr, "stderr");
				const isJson = testCase.args.includes("json");
				const isContext = testCase.args[0] === "context";
				if (isJson) {
					assert.deepStrictEqual(
						withoutSetKeys(
							isContext ? withoutCheckStatus(true, actual.stdout) : withoutCited(JSON.parse(actual.stdout)),
						),
						withoutSetKeys(JSON.parse(expected.stdout)),
						"stdout (json, set keys stripped)",
					);
				} else {
					assert.strictEqual(
						isContext ? withoutCheckStatus(false, actual.stdout) : actual.stdout,
						expected.stdout,
						"stdout",
					);
				}
			}),
		);
	}

	it("the stored snapshot covers every case and none is a blank run", () => {
		if (process.env.OKFIT_WRITE_SNAPSHOT === "1") return;
		assert.deepStrictEqual(Object.keys(stored).toSorted(), CASES.map((c) => c.name).toSorted());
		for (const [name, entry] of Object.entries(stored)) {
			assert.isTrue(entry.stdout !== "" || entry.stderr !== "", `${name} printed nothing`);
		}
	});
});
