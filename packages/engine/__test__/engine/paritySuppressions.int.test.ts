/**
 * @module-tag int
 */

// The suppression comments over `SUPPRESSIONS_TREE`: which findings are left, spelled out here, and the whole report, which
// is the stored one (`engine-parity-suppressions.json`, rewritten by `OKFIT_WRITE_SNAPSHOT=1`).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { SUPPRESSIONS_TREE } from "../fixtures/engine/suppressions.js";
import { note } from "../fixtures/folderValidate.js";
import { realGitPlatform } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import {
	engineReport,
	engineRun,
	referenceReport,
	referenceRun,
	seedRepo,
	unsortedFindings,
	withinFiles,
	withoutRoot,
} from "../utils/parity.js";
import { writeTree } from "../utils/set.js";

const STORED = join(import.meta.dirname, "..", "fixtures", "json", "engine-parity-suppressions.json");
const OPTIONS = { now: "2026-10-01T00:00:00Z" } as const;

interface Reported {
	readonly file: string;
	readonly code: string;
	readonly message: string;
	readonly range?: { readonly line: number };
}

/** The findings of `diagnostics`, each file's own in order, as `line code` and the code a finding about a comment names. */
const byFile = (diagnostics: ReadonlyArray<Reported>): Readonly<Record<string, ReadonlyArray<string>>> => {
	const files: Record<string, Array<string>> = {};
	for (const { file, code, message, range } of diagnostics) {
		const named = code.startsWith("suppression-")
			? (/names (?:no code|"[^"]*")|^"[^"]*"/.exec(message)?.[0] ?? "?")
			: "";
		files[file] = [...(files[file] ?? []), `${(range?.line ?? -1) + 1} ${code} ${named}`.trim()];
	}
	return files;
};

describe("suppression comments over a bundle", () => {
	it.effect(
		"leave the findings no comment covers, and equal the stored report",
		() =>
			withDir("okfit-parity-suppressions-", (dir) =>
				Effect.gen(function* () {
					yield* seedRepo(dir, SUPPRESSIONS_TREE.committed, SUPPRESSIONS_TREE.uncommitted);
					const mine = yield* engineReport(dir, OPTIONS);
					const { diagnostics } = mine as { readonly diagnostics: ReadonlyArray<Reported> };
					assert.deepStrictEqual(byFile(diagnostics), {
						"next-line.md": ["18 broken-links", "18 markdown/no-bare-urls", "22 broken-links"],
						"old/silent.md": ["10 markdown/no-bare-urls"],
						"ranges.md": [
							"16 markdown/no-inline-html",
							"18 suppression-invalid names no code",
							"22 broken-links",
							"22 markdown/no-bare-urls",
							"22 markdown/no-inline-html",
						],
						"whole-file.md": ["13 broken-links"],
						"wrong.md": [
							'10 suppression-unused names "markdown/no-bare-urls"',
							'13 suppression-invalid names "frontmatter-unclosed"',
							"15 suppression-invalid names no code",
							'17 suppression-invalid names "broken_links"',
							'17 suppression-invalid names "no-bare-urls"',
							'17 suppression-invalid names "nope/*"',
							'17 suppression-invalid names "suppression-unused"',
							'19 suppression-invalid "okfit-disable-line"',
							'21 suppression-unused names "stale"',
						],
					});

					assert.deepStrictEqual(
						withinFiles(unsortedFindings(yield* referenceRun(dir, OPTIONS))),
						withinFiles(unsortedFindings(yield* engineRun(dir, OPTIONS))),
					);
					assert.deepStrictEqual(mine, yield* referenceReport(dir, OPTIONS));
					const report = withoutRoot(mine, dir);
					if (process.env.OKFIT_WRITE_SNAPSHOT === "1")
						writeFileSync(STORED, `${JSON.stringify(report, null, "\t")}\n`);
					else assert.deepStrictEqual(report, JSON.parse(readFileSync(STORED, "utf8")));
				}),
			).pipe(Effect.provide(realGitPlatform)),
		60_000,
	);

	it.effect(
		"call no comment unused for a git check where there is no repository",
		() =>
			withDir("okfit-suppressions-no-git-", (dir) =>
				Effect.gen(function* () {
					const okfit = SUPPRESSIONS_TREE.committed["okfit.toml"] ?? "";
					yield* writeTree(dir, {
						"okfit.toml": okfit,
						"notes.txt": "Text.\n",
						"okf/a.md": note(
							"resource: ../notes.txt\n",
							"<!-- okfit-disable-file resource-untracked, broken-links -->\n",
						),
					});
					const { diagnostics } = (yield* engineReport(dir, OPTIONS)) as {
						readonly diagnostics: ReadonlyArray<Reported>;
					};
					assert.deepStrictEqual(byFile(diagnostics)["a.md"], ['11 suppression-unused names "broken-links"']);
				}),
			).pipe(Effect.provide(realGitPlatform)),
		60_000,
	);
});
