import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import house from "../../../tools/okf/style.js";
import { bookOf, foundIn, styleProblems } from "../../profiles/__test__/utils/styleRules.js";

// `tools/okf/style.ts`, the plugin with this repository's own writing-style rules. No case reads okf/.

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const book = bookOf(house);
const docs = book.resolve("house/docs");
const own = (docs?.rules ?? []).filter(({ id }) => id.startsWith("house/"));

describe("this repository's own style rules", () => {
	it("have no problem, and the style has all of them over okfit's own", () => {
		assert.deepStrictEqual(book.problems, []);
		assert.sameMembers(
			own.map(({ id }) => id),
			Object.keys(house.style_rules ?? {}).map((name) => `house/${name}`),
		);
		assert.includeMembers(
			(docs?.rules ?? []).map(({ id }) => id),
			(book.resolve("okfit/plain")?.rules ?? []).map(({ id }) => id),
		);
	});

	it("each have a group, a reason and examples that prove every spelling and pattern", () => {
		assert.deepStrictEqual(styleProblems(book, "house/docs"), []);
	});

	it("are what the config of this repository selects", () => {
		const config = readFileSync(resolve(ROOT, ".config", "okfit.toml"), "utf8");
		assert.include(config, 'style = "house/docs"');
		assert.include(config, '[plugins.house]\npath = "tools/okf/style.ts"');
	});

	it("pass over what is right: code, a path, a longer word and a name", () => {
		for (const text of [
			"A monorepo, an in-repo link, repo-local files, .repos/effect, .repos/, repo/ and src/repo.",
			"The key `repo` and the check PR Title.",
			"A symlinked file and symlink-escape.",
			"An extra worktree, written in lower case.",
			"The analysis of the organism, and a promise.",
			"An allowlist, a denylist and the project's own bundle.",
		]) {
			assert.deepStrictEqual(foundIn(own, text), [], text);
		}
	});

	it("answer a lookup of a word they replace", () => {
		for (const text of ["normalise", "colour", "folder", "blacklist", "PR", "repo", "markdown"])
			assert.isNotEmpty(book.words(text), text);
	});
});
