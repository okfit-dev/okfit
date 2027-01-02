import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, assert, describe, it } from "@effect/vitest";

// `lib/lint-md.mjs`, which `pnpm lint:md` and the pre-commit hook run, over small projects of their own: a copy of the
// script beside the workspace's own okfit bin, and a mounted bundle. No case reads this repository's Markdown.

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CONFIG = `[checkouts.shared]
repo = "someone/pages"
path = "bundles/shared"
kind = "path"
access = "read-write"
[lint.markdown]
default = "off"
no_trailing_spaces = "error"
[markdown]
files = ["**/*.md", "**/*.mdx"]
exclude = ["bundles/**", "**/CHANGELOG.md"]
`;
const WRONG = "# T\n\ntext \n";
const RIGHT = "# T\n\ntext\n";
/** A page of the mounted bundle, with an error that a lint of the bundle would find and fix. */
const CONCEPT = "---\ntype: Idea\ntitle: A\n---\n\n# A\n\ntext \n";

const made: Array<string> = [];
afterEach(() => {
	for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** `annotate` is a run on GitHub Actions, where the script prints annotations; set either way, so a test never takes it from CI. */
const project = (files: Readonly<Record<string, string>>, annotate = false) => {
	const root = mkdtempSync(join(tmpdir(), "okfit-lint-md-"));
	made.push(root);
	const all = {
		".config/okfit.toml": CONFIG,
		"bundles/shared/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
		"bundles/shared/kit/okfit.toml": '[bundle]\npath = "."\n[lint.markdown]\nno_trailing_spaces = "error"\n',
		"bundles/shared/kit/index.md": '---\nokf_version: "0.3"\n---\n\n# Ideas\n\n* [A](a.md)\n',
		"bundles/shared/kit/a.md": CONCEPT,
		"README.md": RIGHT,
		...files,
	};
	for (const [file, text] of Object.entries(all)) {
		mkdirSync(dirname(join(root, file)), { recursive: true });
		writeFileSync(join(root, file), text);
	}
	mkdirSync(join(root, "lib"));
	copyFileSync(join(ROOT, "lib/lint-md.mjs"), join(root, "lib/lint-md.mjs"));
	symlinkSync(join(ROOT, "node_modules"), join(root, "node_modules"));
	return {
		read: (file: string) => readFileSync(join(root, file), "utf8"),
		lint: (...args: ReadonlyArray<string>) => {
			const run = spawnSync(process.execPath, ["lib/lint-md.mjs", ...args], {
				cwd: root,
				encoding: "utf8",
				env: { ...process.env, GITHUB_ACTIONS: String(annotate) },
			});
			return { status: run.status, output: `${run.stdout}${run.stderr}` };
		},
	};
};

describe("lint:md over the whole project", { timeout: 60_000 }, () => {
	it("says how many files it linted, and fails on an error in one", () => {
		assert.deepStrictEqual(project({}).lint(), {
			status: 0,
			output: "lint:md: no errors in 1 files\n",
		});
		const wrong = project({ "docs/b.md": WRONG }).lint();
		assert.strictEqual(wrong.status, 1, wrong.output);
		assert.include(wrong.output, "docs/b.md:3 error markdown/no-trailing-spaces");
	});

	it("prints an error as an annotation on GitHub Actions", () => {
		const wrong = project({ "docs/b.md": WRONG }, true).lint();
		assert.strictEqual(wrong.status, 1, wrong.output);
		assert.include(wrong.output, "::error file=docs/b.md,line=3::markdown/no-trailing-spaces");
	});

	it("reads and fixes no page of a mounted bundle", () => {
		const held = project({ "docs/b.md": WRONG });
		const run = held.lint("--fix");
		assert.deepStrictEqual(run, { status: 0, output: "lint:md: no errors in 2 files\n" });
		assert.strictEqual(held.read("docs/b.md"), RIGHT);
		assert.strictEqual(held.read("bundles/shared/kit/a.md"), CONCEPT);
	});

	it("fails when it linted nothing", () => {
		for (const config of [
			CONFIG.replace('"**/*.md", "**/*.mdx"', '"nothing/**"'),
			CONFIG.replace("[markdown]", "[markdwon]"),
		]) {
			const run = project({ ".config/okfit.toml": config }).lint();
			assert.strictEqual(run.status, 1, run.output);
		}
	});
});

describe("lint:md over the staged files", { timeout: 60_000 }, () => {
	it("leaves alone what a run over everything does not lint", () => {
		const left = [
			"CHANGELOG.md",
			".changeset/a.md",
			".claude/agents/x.md",
			".github/a.mdx",
			"bundles/shared/kit/b.mdx",
			"bundles/shared/kit/a.md",
		];
		const held = project(Object.fromEntries(left.map((file) => [file, WRONG])));
		assert.strictEqual(held.lint().status, 0);
		const alone = held.lint("--fix", ...left);
		assert.deepStrictEqual(alone, { status: 0, output: "lint:md: no file to lint among those named\n" });
		const beside = held.lint("--fix", ...left, "README.md");
		assert.deepStrictEqual(beside, {
			status: 0,
			output: "lint:md: no errors in 1 files\n",
		});
		for (const file of left) assert.strictEqual(held.read(file), WRONG);
	});

	it("does the same before the bundles are mounted, and still fails on a config it cannot read", () => {
		const unmounted = CONFIG.replace('path = "bundles/shared"', 'path = "bundles/absent"');
		const held = project({ ".config/okfit.toml": unmounted, ".changeset/a.md": WRONG });
		assert.deepStrictEqual(held.lint("--fix", ".changeset/a.md"), {
			status: 0,
			output: "lint:md: no file to lint among those named\n",
		});
		assert.strictEqual(held.read(".changeset/a.md"), WRONG);
		const broken = project({ ".config/okfit.toml": `${unmounted}[` });
		assert.strictEqual(broken.lint("--fix", ".changeset/a.md").status, 1);
	});

	it("fixes the named files and no other, whatever their names", () => {
		const names = ["--fix.md", "a b.md", "a{b,c}.md", "[x].md", "it's (one).md", "a!*.mdx", "docs/a.md", "a.md"];
		const held = project(Object.fromEntries([...names, "ab.md", "x.md"].map((file) => [file, WRONG])));
		const run = held.lint("--fix", ...names, ".claude/x.md");
		assert.strictEqual(run.status, 0, run.output);
		assert.include(run.output, `${names.length} files`);
		for (const file of names) assert.strictEqual(held.read(file), RIGHT, file);
		for (const file of ["ab.md", "x.md"]) assert.strictEqual(held.read(file), WRONG, file);
	});

	it("fixes a file named alone, though a concept has its name", () => {
		const held = project({ "a.md": WRONG });
		const run = held.lint("--fix", "a.md");
		assert.deepStrictEqual(run, {
			status: 0,
			output: "lint:md: no errors in 1 files\n",
		});
		assert.strictEqual(held.read("a.md"), RIGHT);
		assert.strictEqual(held.read("bundles/shared/kit/a.md"), CONCEPT);
	});

	it("takes a commit of a great many files", () => {
		const names = Array.from({ length: 700 }, (_, index) => `docs/some-directory/page-${index}.md`);
		const run = project(Object.fromEntries(names.map((file) => [file, RIGHT]))).lint("--fix", ...names);
		assert.strictEqual(run.status, 0, run.output);
		assert.include(run.output, "700 files");
	});
});
