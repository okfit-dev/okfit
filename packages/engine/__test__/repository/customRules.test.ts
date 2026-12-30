import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, Layer, Path } from "effect";
import { describeChecks } from "../../src/checks/status.js";
import type { BundleSet } from "../../src/config/set.js";
import { unknownFixCodes } from "../../src/fixes/codes.js";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { textLinter } from "../../src/repository/lint.js";
import { lintRepository } from "../../src/repository/run.js";
import { runSet } from "../../src/validate/runSet.js";
import { NOW } from "../utils/engine.js";
import { initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { ruleRepo, twoRules, uniqueKey } from "../utils/ruleModules.js";
import { entryNamed, resultOf, setAt, writeTree } from "../utils/set.js";

const platform = GitHistory.layer.pipe(
	Layer.provideMerge(Layer.mergeAll(Git.layer, GitFixture.layer)),
	Layer.provideMerge(TestPlatform),
);

/** The findings of a run over the project of `files`: its bundle's by the engine, and those of the files outside it. */
const run = (dir: string) =>
	Effect.gen(function* () {
		const set = yield* setAt(dir);
		const bundle = resultOf((yield* runSet({ set, bundles: set.bundles, now: NOW })).runs, "okf");
		const outside = yield* lintRepository(set);
		const shown = (list: ReadonlyArray<{ code: string; file: string; severity: string; message: string }>) =>
			list
				.filter(({ code }) => /^markdown\/|^suppression/u.test(code))
				.map(({ code, file, severity }) => `${file} ${code} ${severity}`);
		return {
			set,
			bundle: shown(bundle.report.lint),
			outside: shown(outside.diagnostics),
			messages: [...bundle.report.lint, ...outside.diagnostics].map(({ message }) => message),
		};
	}).pipe(Effect.provide(platform));

const over = (
	files: Readonly<Record<string, string>>,
	body: (
		found: {
			set: BundleSet;
			bundle: ReadonlyArray<string>;
			outside: ReadonlyArray<string>;
			messages: ReadonlyArray<string>;
		},
		dir: string,
	) => Effect.Effect<void> | void,
) =>
	withDir("okfit-custom-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, files);
			initRepo(dir);
			yield* body(yield* run(dir), dir) ?? Effect.void;
		}),
	);

/** The project of `ruleRepo` without its hand-made `.git`, which a real one replaces. */
const project = (...args: Parameters<typeof ruleRepo>) => {
	const { ".git/HEAD": _head, ...files } = ruleRepo(...args);
	return files;
};
const CONCEPT = "---\ntype: Note\ntitle: A\ndescription: A.\n---\n\n# A\n\n";

describe("a project's own markdown rules in a run", { timeout: 60_000 }, () => {
	it.effect("report under markdown/<alias>, at the configured level, in the bundle and in the files outside it", () =>
		over(project(twoRules(uniqueKey())), ({ bundle, outside }) => {
			assert.deepStrictEqual(bundle, ["a.md markdown/no-foo warning"]);
			assert.deepStrictEqual(outside, ["docs/guide.md markdown/no-bar error"]);
		}),
	);

	it.effect("judge only the files their table selects, by paths of the project", () =>
		over(
			{
				...project(twoRules(uniqueKey())),
				"okfit.toml": (project("")["okfit.toml"] ?? "").replace('files = ["**/*.md"]', 'files = ["okf/*.md"]'),
			},
			({ bundle, outside }) => {
				assert.deepStrictEqual(bundle, ["a.md markdown/no-foo warning"]);
				assert.deepStrictEqual(outside, []);
			},
		),
	);

	it.effect("take an override's level and a suppression comment as the built-in rules do", () =>
		over(
			{
				...project(twoRules(uniqueKey()), {
					config: '[overrides.docs]\nfiles = ["docs/*.md"]\n[overrides.docs.lint.markdown]\nno_bar = "info"\n',
				}),
				"okf/a.md": `${CONCEPT}<!-- okfit-disable-next-line markdown/no-foo -->\nfoo here\n`,
			},
			({ bundle, outside }) => {
				assert.deepStrictEqual(bundle, []);
				assert.deepStrictEqual(outside, ["docs/guide.md markdown/no-bar info"]);
			},
		),
	);

	it.effect("that may not run make no comment about them a mistake", () =>
		over(
			{
				...project(twoRules(uniqueKey()), { top: "load_plugins = false\n" }),
				"okf/a.md": `${CONCEPT}<!-- okfit-disable-next-line markdown/no-foo -->\nfoo here\n`,
			},
			({ bundle }) => {
				assert.isFalse(bundle.some((line) => line.includes("suppression-invalid")));
			},
		),
	);

	it.effect("that throw fail alone: one finding, and every other rule still judges the file", () =>
		over(
			project(
				`export const a = { names: ["no-foo"], description: "Throws", tags: ["project"], check: () => { throw new Error("rule broke"); } };\n${twoRules(uniqueKey()).replaceAll("no-foo", "no-other")}`,
			),
			({ bundle, outside, messages }) => {
				assert.include(bundle, "a.md markdown/no-foo warning");
				assert.include(outside, "docs/guide.md markdown/no-bar error");
				assert.isTrue(messages.some((message) => message.includes("rule broke")));
			},
		),
	);

	it.effect("are gone from a run, with every built-in rule, when the front end switches the markdown check off", () =>
		over(project(twoRules(uniqueKey())), ({ set }) =>
			Effect.gen(function* () {
				const result = yield* runSet({ set, bundles: set.bundles, now: NOW, disabledChecks: new Set(["markdown"]) });
				assert.isFalse(resultOf(result.runs, "okf").report.lint.some(({ code }) => code.startsWith("markdown/")));
			}).pipe(Effect.provide(platform), Effect.orDie),
		),
	);
});

describe("what a front end says of them", { timeout: 60_000 }, () => {
	const statusOf = (set: BundleSet) => {
		const { config, profile, ruleModules } = entryNamed(set, "okf");
		return describeChecks({ config, profile, ruleModules })
			.filter(({ id }) => id === "markdown/house")
			.map(({ status, codes, reason }) => ({ status, codes, reason }));
	};

	it.effect("the check of a module, by state, in words that are not about a profile", () =>
		over(project(twoRules(uniqueKey())), ({ set }, dir) =>
			Effect.gen(function* () {
				assert.deepStrictEqual(statusOf(set), [
					{ status: "implemented", codes: ["markdown/no-bar", "markdown/no-foo"], reason: undefined },
				]);
				const at = (files: Readonly<Record<string, string>>) =>
					Effect.gen(function* () {
						yield* writeTree(dir, files);
						return statusOf(yield* setAt(dir))[0];
					}).pipe(Effect.orDie);
				const off = yield* at(project(twoRules(uniqueKey()), { top: "load_plugins = false\n" }));
				assert.deepStrictEqual(off, { status: "rule-code-disallowed", codes: [], reason: undefined });
				const unused = yield* at(project(twoRules(uniqueKey()), { levels: "" }));
				assert.deepStrictEqual(unused, { status: "disabled-by-config", codes: [], reason: undefined });
				writeFileSync(join(dir, "rules/house.js"), "syntax error here");
				const broken = yield* at({ "okfit.toml": project("")["okfit.toml"] ?? "" });
				assert.strictEqual(broken?.status, "unavailable");
				assert.include(broken?.reason, 'markdown rules "house"');
			}),
		),
	);

	it.effect("their codes are codes --fix may be asked for, and rules that are on", () =>
		over(project(twoRules(uniqueKey())), ({ set }) =>
			Effect.gen(function* () {
				assert.deepStrictEqual(unknownFixCodes(["markdown/no-foo"], set.bundles, set.ruleModules), []);
				assert.deepStrictEqual(unknownFixCodes(["markdown/no-foo"], set.bundles), ["markdown/no-foo"]);
				const linter = textLinter(set, yield* Path.Path);
				// The two of the module, and `no-invisible-characters`, on by default.
				assert.strictEqual(linter.rulesOn("x.md", "# X\n"), 3);
			}).pipe(Effect.provide(platform), Effect.orDie),
		),
	);

	it.effect("a table of them in a bundle's own config is ignored, and said to be", () =>
		over(
			{
				...project(twoRules(uniqueKey()), { config: '[bundles.more]\npath = "more"\n' }),
				"more/index.md": "# Index\n",
				"more/b.md": `${CONCEPT}foo here\n`,
				"more/okfit.toml":
					'[bundle]\npath = "."\n[lint.markdown]\nno_foo = "warn"\n[markdown.custom_rules.theirs]\nmodule = "x.js"\nfiles = ["*.md"]\n',
			},
			({ set }) => {
				const issues = [...set.issues, ...set.bundles.flatMap((entry) => entry.issues)];
				const [issue] = issues.filter(({ code }) => code === "config-misplaced-key");
				assert.include(issue?.message, "supplies markdown rules of its own");
				assert.lengthOf(set.ruleModules ?? [], 1);
				assert.isUndefined(entryNamed(set, "more").ruleModules);
			},
		),
	);
});
