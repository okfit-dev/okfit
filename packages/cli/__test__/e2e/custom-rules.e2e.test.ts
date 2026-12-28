/**
 * @module-tag e2e
 */

// A project's own markdown rules through the built bin: run because the config names them, and held while
// `load_plugins = false` says so.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { Sandbox } from "./utils/fixtures.js";
import { makeSandbox } from "./utils/fixtures.js";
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
			'[bundle]\npath = "okf"\nprofile = "none"\n\n[lint.markdown]\nno_foo = "warn"\nno_bar = "error"\n\n[markdown]\nfiles = ["docs/*.md"]\n\n[markdown.custom_rules.house]\nmodule = "rules/house.mjs"\nfiles = ["**/*.md"]\n',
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
	it.effect("run because the config names them, and are held while plugins are off", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(() => seed(sandbox.cwd));

			const found = yield* lint(sandbox);
			assert.sameMembers(own(found), ["markdown/no-foo a.md", "markdown/no-bar docs/guide.md"]);

			yield* Effect.promise(() => writeFile(join(sandbox.cwd, "okfit.local.toml"), "load_plugins = false\n"));
			const held = yield* lint(sandbox);
			assert.deepStrictEqual(own(held), []);
			const skipped = held.filter(({ code }) => code === "markdown-rules-skipped");
			assert.lengthOf(skipped, 1);
			assert.include(skipped[0]?.message, "load_plugins is false in");
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
