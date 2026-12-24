import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assert, describe, it } from "@effect/vitest";

// `lib/lint-md.mjs`, which `pnpm lint:md` and the pre-commit hook run. It runs over the real repository in both, so only
// what a clean run does not show is held here: the staged files it leaves alone. No case reads okf/.

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const lint = (...files: ReadonlyArray<string>) => {
	const run = spawnSync(process.execPath, ["lib/lint-md.mjs", "--fix", ...files], { cwd: ROOT, encoding: "utf8" });
	return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

describe("the staged Markdown files that okfit does not lint", () => {
	it("are the changesets and those the config leaves out, and a commit of them alone runs nothing", () => {
		const run = lint(
			".changeset/a-change.md",
			"packages/cli/CHANGELOG.md",
			"packages/core/__test__/fixtures/bad/a.md",
			`${ROOT}plugin/builds/claude/skills/a/SKILL.md`,
		);
		assert.deepStrictEqual(run, { status: 0, output: "" });
	});

	it("are the ones `[markdown] exclude` names: change `excluded` in the script with this list", () => {
		const config = readFileSync(`${ROOT}.config/okfit.toml`, "utf8");
		assert.strictEqual(
			/^exclude = (.*)$/m.exec(config)?.[1],
			'["**/CHANGELOG.md", "**/__test__/**/fixtures/**", "plugin/builds/**"]',
		);
	});
});
