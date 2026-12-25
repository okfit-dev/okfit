import { assert, describe, it } from "@effect/vitest";
import type { LintCheck } from "@effected/markdown-lint";
import { LintRule } from "@effected/markdown-lint";
import { Effect, Result, Schema } from "effect";
import { Bundle } from "../src/Bundle.js";
import type { CustomMarkdownRules } from "../src/CustomMarkdownRules.js";
import { customMarkdownCheck, readCustomMarkdownRules } from "../src/CustomMarkdownRules.js";
import { OkfitConfig } from "../src/OkfitConfig.js";
import { Profile } from "../src/Profile.js";
import type { SuppressionRules } from "../src/Suppressions.js";
import { Suppressions } from "../src/Suppressions.js";
import { CHECK_NOW } from "./utils/checkRun.js";

const decode = (raw: Record<string, unknown>) => Effect.runSync(Schema.decodeUnknownEffect(OkfitConfig)(raw));
const refusal = (table: unknown, id = "own") =>
	Effect.runSync(Effect.flip(Schema.decodeUnknownEffect(OkfitConfig)({ markdown: { custom_rules: { [id]: table } } })))
		.message;

/** Reports every "TODO" of the text, with a fix that deletes it. */
const noTodo: LintCheck = ({ source, diagnostic }, report) => {
	for (const { index } of source.matchAll(/TODO/g)) {
		const at = { offset: index, length: 4 };
		report(diagnostic({ at, range: true, fix: { ...at, content: "" } }));
	}
};
const rule = (names: ReadonlyArray<string>, check: LintCheck = noTodo) => ({
	names,
	description: "No to-do is left",
	tags: ["project"],
	check,
});

const readOk = (exported: object, taken: ReadonlyArray<CustomMarkdownRules> = []) => {
	const read = readCustomMarkdownRules(exported, taken);
	if ("problem" in read) throw new Error(read.problem);
	return read.rules;
};
const problemOf = (exported: object, taken: ReadonlyArray<CustomMarkdownRules> = []) => {
	const read = readCustomMarkdownRules(exported, taken);
	return "problem" in read ? read.problem : undefined;
};

describe("[markdown.custom_rules.<id>]", () => {
	it("decodes a module and its files, and names a key it does not read", () => {
		const config = decode({
			markdown: { custom_rules: { own: { module: "lint/own.mjs", files: ["docs/*.md"], file: "x" } } },
		});
		assert.deepStrictEqual(config.markdown?.custom_rules, { own: { module: "lint/own.mjs", files: ["docs/*.md"] } });
		assert.deepStrictEqual(config.unknownPaths, { "markdown.custom_rules.own.file": true });
	});

	it("refuses a table with no module or no files, an id that is no name, and a glob that leaves the project", () => {
		assert.include(refusal({ files: ["*.md"] }), "module");
		assert.include(refusal({ module: "a.mjs" }), "files");
		assert.include(refusal({ module: "a.mjs", files: ["../*.md"] }), "inside the project root");
		assert.isNotEmpty(refusal({ module: "a.mjs", files: ["*.md"] }, "Not A Name"));
	});

	it("is refused in a profile and no key of an override: only a project's config supplies rules", () => {
		const custom_rules = { own: { module: "a.mjs", files: ["*.md"] } };
		const manifest = Profile.decodeManifest({
			profile: { name: "recipes", version: "1.0.0", contract: 1 },
			markdown: { custom_rules },
		});
		assert.isTrue(Result.isFailure(manifest));
		assert.deepStrictEqual(decode({ overrides: { a: { markdown: { custom_rules } } } }).unknownPaths, {
			"overrides.a.markdown.custom_rules": true,
		});
	});
});

describe("the rules a module exports", () => {
	it("are its rules and its lists of rules, each once, whichever copy of the kit made them", () => {
		const one = LintRule.make({
			names: ["OWN001", "no-todo"],
			description: "No to-do is left",
			tags: ["project"],
			check: noTodo,
		});
		const two = rule(["no-fixme"]);
		const rules = readOk({ default: [one, two], one, helper: () => 1, version: "1", notes: ["a"] });
		assert.deepStrictEqual(
			rules.map(({ code, alias }) => [code, alias]),
			[
				["markdown/no-todo", "no-todo"],
				["markdown/no-fixme", "no-fixme"],
			],
		);
		assert.isTrue(rules.every((each) => each.rule instanceof LintRule));
	});

	it("are refused with a name of a built-in rule, an alias or another case of one included", () => {
		for (const name of ["line-length", "MD013", "md013", "Line-Length", "no-invisible-characters"]) {
			const problem = problemOf({ default: rule(["own", name]) });
			assert.include(problem, `"${name}"`);
			assert.include(problem, "a built-in rule");
		}
	});

	it("are refused with a name another rule has, in the module or in one read before it", () => {
		assert.include(problemOf({ a: rule(["own"]), b: rule(["own-b", "OWN"]) }), "another rule of the module");
		const taken = [{ id: "first", files: ["*.md"], rules: readOk({ a: rule(["own"]) }) }];
		assert.include(problemOf({ a: rule(["own"]) }, taken), '"first"');
	});

	it("are refused when there is none, one is not usable, or no name of one can be a code", () => {
		assert.include(problemOf({ default: () => 1 }), "exports no markdown rule");
		assert.include(problemOf({ default: [rule(["own"]), 3] }), "entry 2");
		assert.include(problemOf({ default: { ...rule(["own"]), check: "x" } }), "not a usable");
		assert.include(problemOf({ default: rule(["OWN001"]) }), "no name a code can spell");
		assert.include(problemOf({ default: rule(["default"]) }), "no name a code can spell");
	});
});

const run = (
	rules: CustomMarkdownRules["rules"],
	file: string,
	text: string,
	options: { readonly prefix?: string; readonly off?: ReadonlyArray<string>; readonly settings?: object } = {},
) =>
	customMarkdownCheck(
		{ id: "own", files: ["docs/*.md"], rules },
		{ prefix: options.prefix ?? "", describe: (error) => (error instanceof Error ? error.message : "?") },
	).run({
		root: "/b",
		file,
		values: {
			markdown: { text, document: Result.getOrUndefined(Bundle.parseDocument(text)) },
			settings: new Map(Object.entries(options.settings ?? {})),
		},
		off: new Set(options.off ?? []),
		now: CHECK_NOW,
	});

describe("the check of a module's rules", () => {
	it.effect("gives a finding its code, text and range, and a fix that is a suggestion", () =>
		Effect.gen(function* () {
			const [found, ...rest] = yield* run(readOk({ a: rule(["no-todo"]) }), "docs/a.md", "# A\n\nTODO: b\n");
			assert.lengthOf(rest, 0);
			assert.strictEqual(found?.code, "markdown/no-todo");
			assert.strictEqual(found?.message, "No to-do is left");
			assert.deepStrictEqual([found?.range?.offset, found?.range?.length], [5, 4]);
			assert.isFalse(found?.fix?.safe);
		}),
	);

	it.effect("judges only the files the module names, by their path from the project root", () =>
		Effect.gen(function* () {
			const rules = readOk({ a: rule(["no-todo"]) });
			assert.lengthOf(yield* run(rules, "a.md", "TODO\n"), 0);
			assert.lengthOf(yield* run(rules, "a.md", "TODO\n", { prefix: "docs/" }), 1);
		}),
	);

	it.effect("does not run a rule that is off, and gives one its settings", () =>
		Effect.gen(function* () {
			let ran = 0;
			const seen: Array<unknown> = [];
			const rules = readOk({
				a: rule(["quiet"], () => {
					ran++;
				}),
				b: rule(["loud"], ({ config }) => {
					seen.push(config.words);
				}),
			});
			yield* run(rules, "docs/a.md", "x\n", { off: ["markdown/quiet"], settings: { loud: { words: 3 } } });
			assert.strictEqual(ran, 0);
			assert.deepStrictEqual(seen, [3]);
		}),
	);

	it.effect("says that a rule threw, under the rule's own code, and goes on with the others", () =>
		Effect.gen(function* () {
			const rules = readOk({
				a: rule(["broken"], () => {
					throw new Error("boom");
				}),
				b: rule(["no-todo"]),
			});
			const found = yield* run(rules, "docs/a.md", "TODO\n");
			assert.deepStrictEqual(
				found.map(({ code }) => code),
				["markdown/broken", "markdown/no-todo"],
			);
			assert.include(found[0]?.message, "boom");
			assert.isUndefined(found[0]?.range);
		}),
	);
});

describe("a suppression comment that names a rule of a module", () => {
	const issuesWith = (rules: Partial<SuppressionRules>) => {
		const document = Result.getOrThrow(Bundle.parseDocument("<!-- okfit-disable markdown/no-todo -->\n\nx\n"));
		return Suppressions.apply(Suppressions.of(document), [], {
			codes: new Set(["stale"]),
			isOff: () => false,
			isSettled: () => true,
			profileMissing: false,
			...rules,
		}).issues.map(({ code }) => code);
	};
	it("is no mistake while the module is not loaded, and one when no module could have it", () => {
		assert.deepStrictEqual(issuesWith({ rulesMissing: true }), []);
		assert.deepStrictEqual(issuesWith({}), ["suppression-invalid"]);
	});
});
