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
			"The PR Body check and the PR Title check.",
			"See src/colour-map.ts, https://example.com/colour-guide and @x/colour-tools.",
			"See filename-rules.md, src/filename-parser.ts and src/a-filename-parser.ts, and pass --filename-only.",
			"See docs/unrecognised-keys.md, colour-guide/index.md, whitelist-based.md and src/symlink-based/run.ts.",
			"Write repo:okfit, repo:owner/name, repo@main or repo#task.",
			"Clone it to ~/repos or work/repo, and pass repo=okfit.",
			"The File System Access API, the Network File System and Front Matter CMS.",
			"The copy was left out of date, and a retry can leave out of order entries out of sync.",
		]) {
			assert.deepStrictEqual(foundIn(own, text), [], text);
		}
	});

	it("find possessives and compounds, prefixes and every form", () => {
		for (const [text, rule] of [
			["The colour's name.", "color"],
			["A colour-coded list.", "color"],
			["A multi-colour list.", "color"],
			["It is behaviour-driven.", "behavior"],
			["The neighbour's title.", "neighbor"],
			["Our neighbours' titles.", "neighbor"],
			["The filename's end.", "file-name"],
			["A filename-based key.", "file-name"],
			["The file system's limit.", "filesystem"],
			["The symlink's target.", "symbolic-link"],
			["The repo's license.", "repository"],
			["The PR's title.", "pull-request"],
			["Every PR CI runs on.", "pull-request"],
			["It is a PR I open.", "pull-request"],
			["The file system’s limit.", "filesystem"],
			["The file-system's limit.", "filesystem"],
			["The front matter’s first key.", "frontmatter"],
			["The symlink’s target.", "symbolic-link"],
			["A symlink-based layout.", "symbolic-link"],
			["The whitelist’s entries.", "allowlist"],
			["A whitelist-based check.", "allowlist"],
			["The blacklist’s entries.", "denylist"],
			["A blacklist-based check.", "denylist"],
			["The colour’s name.", "color"],
			["It is colour-coded.", "color"],
			["The organisations differ.", "organize"],
			["Two re-initialisations.", "initialize"],
			["A re-serialised value.", "serialize"],
			["An uninitialised value.", "initialize"],
			["A non-normalised path.", "normalize"],
			["A whitelisted host.", "allowlist"],
			["The host is blacklisted.", "denylist"],
		] as const) {
			const found = foundIn(own, text);
			assert.lengthOf(found, 1, text);
			assert.include(found[0], `(house/${rule})`, text);
		}
	});

	it("answer a lookup of a word they replace, in each of its forms", () => {
		const texts = ["normalise", "normalised", "behavioural", "colouring", "blacklist", "optimisations", "markdown"];
		for (const text of texts) assert.isNotEmpty(book.words(text), text);
	});

	it("report the short forms, and call none of them advice", () => {
		for (const id of ["house/repository", "house/pull-request"]) {
			const { check } = book.rule(id) ?? {};
			assert.deepStrictEqual(check?.kind === "word" ? check.replaces : undefined, {}, id);
		}
		for (const text of ["PR", "PRs", "repo", "repos"]) assert.lengthOf(foundIn(own, text), 1, text);
	});

	it("keep deny for the access guard", () => {
		const { guidance, check } = book.rule("house/denylist") ?? {};
		const says = check?.kind === "word" ? (check.patterns ?? []).map(({ say }) => say) : [];
		assert.notInclude([guidance, ...says].join(" "), '"deny"');
		assert.include(foundIn(own, "The host is blacklisted.")[0], "refuse");
	});
});
