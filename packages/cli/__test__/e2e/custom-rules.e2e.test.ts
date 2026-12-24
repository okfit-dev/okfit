/**
 * @module-tag e2e
 */

// A project's own markdown rules through the built bin: held before the user's grant, run by `lint` and `validate` after it,
// held again once the module is edited. The grant is a file in the sandbox's own data directory.

import { appendFile, mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { Sandbox } from "./utils/fixtures.js";
import { makeSandbox } from "./utils/fixtures.js";
import { grantsFileOf } from "./utils/grants.js";
import { runOkfit } from "./utils/okfit.js";

interface Report {
	readonly diagnostics: ReadonlyArray<{ readonly code: string; readonly file: string; readonly message: string }>;
}

const RULES = `const rule = (name, word) => ({
	names: [name],
	description: "No " + word,
	tags: ["project"],
	check: ({ source, diagnostic }, report) => {
		for (const { index } of source.matchAll(new RegExp(word, "g"))) report(diagnostic({ at: { offset: index, length: word.length }, range: true }));
	},
});
export const foo = rule("no-foo", "foo");
export const bar = rule("no-bar", "bar");
`;

const seed = async (cwd: string): Promise<void> => {
	const files: Readonly<Record<string, string>> = {
		".git/HEAD": "ref: refs/heads/main\n",
		"okfit.toml":
			'[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\nprofile = "none"\n\n[lint.markdown]\nno_foo = "warn"\nno_bar = "error"\n\n[markdown]\nfiles = ["docs/*.md"]\n\n[markdown.custom_rules.house]\nmodule = "rules/house.mjs"\nfiles = ["**/*.md"]\n',
		"okf/index.md": '---\nokf_version: "0.3"\n---\n\n# Index\n',
		"okf/a.md": "---\ntype: Note\ntitle: A\ndescription: A.\n---\n\nfoo\n",
		"docs/guide.md": "# Guide\n\nbar\n",
		"rules/house.mjs": RULES,
	};
	for (const [file, text] of Object.entries(files)) {
		await mkdir(dirname(join(cwd, file)), { recursive: true });
		await writeFile(join(cwd, file), text, "utf8");
	}
};

const lint = (sandbox: Sandbox) =>
	runOkfit(["lint", "--format", "json"], sandbox).pipe(
		Effect.map((result) => (JSON.parse(result.stdout) as Report).diagnostics),
	);
/** The findings of the project's rules: a file of the bundle by its path in it, another by its path in the project. */
const own = (found: Report["diagnostics"]) =>
	found.filter(({ code }) => code.startsWith("markdown/")).map(({ code, file }) => `${code} ${file}`);

describe("a project's own markdown rules, through the built bin", () => {
	it.effect("are held, listed and pinned, run, and held again after an edit", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => seed(sandbox.cwd));

			const before = yield* lint(sandbox);
			assert.deepStrictEqual(own(before), []);
			assert.include(before.find(({ code }) => code === "markdown-rules-skipped")?.message, "to review and allow it");

			const dry = yield* runOkfit(["trust", "--dry-run"], sandbox);
			assert.strictEqual(dry.exitCode, 0, dry.stderr);
			assert.include(dry.stdout, 'markdown rules "house"');
			assert.include(dry.stdout, "code module: rules/house.mjs");
			const written = yield* Effect.promise(() =>
				stat(grantsFileOf(sandbox)).then(
					() => true,
					() => false,
				),
			);
			assert.isFalse(written);

			assert.strictEqual((yield* runOkfit(["trust", "--yes"], sandbox)).exitCode, 0);
			const list = yield* runOkfit(["trust", "--list"], sandbox);
			assert.include(list.stdout, "rules/house.mjs");

			const after = yield* lint(sandbox);
			assert.notInclude(
				after.map(({ code }) => code),
				"markdown-rules-skipped",
			);
			assert.sameMembers(own(after), ["markdown/no-foo a.md", "markdown/no-bar docs/guide.md"]);

			yield* Effect.promise(() => appendFile(join(sandbox.cwd, "rules", "house.mjs"), "// edited\n"));
			const edited = yield* lint(sandbox);
			assert.deepStrictEqual(own(edited), []);
			assert.include(
				edited.find(({ code }) => code === "markdown-rules-skipped")?.message,
				'markdown rules "house" changed since you granted it',
			);
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
