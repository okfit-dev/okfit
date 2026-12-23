/**
 * @module-tag int
 */

// The markdown check over `MARKDOWN_TREE`, against markdownlint: the findings of the engine's report are the ones
// markdownlint-cli2 gave for the same files (`fixtures/json/markdownlint-findings.json`; how it was made is in
// `fixtures/engine/markdown.ts`), and the whole report is the stored one (`engine-parity-markdown.json`, rewritten by
// `OKFIT_WRITE_SNAPSHOT=1`).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { MARKDOWN_TREE, SEEDED_RULES } from "../fixtures/engine/markdown.js";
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

const STORED_DIR = join(import.meta.dirname, "..", "fixtures", "json");
const STORED = join(STORED_DIR, "engine-parity-markdown.json");
const OPTIONS = { now: "2026-10-01T00:00:00Z" } as const;

/** One finding of markdownlint: `column` is absent when the rule names a line only. */
interface Finding {
	readonly file: string;
	readonly line: number;
	readonly column?: number;
	readonly names: string;
	readonly message: string;
}

/** One finding of the report, as far as this test reads it. */
interface Reported {
	readonly source: string;
	readonly file: string;
	readonly code: string;
	readonly severity: string;
	readonly message: string;
	readonly range: { readonly line: number; readonly character: number };
}

/** A finding as `file:line names message`, the names in markdownlint's order. */
const spelled = ({ file, line, names, message }: Finding): string => `${file}:${line} ${names} ${message}`;

const parsed = (path: string) => JSON.parse(readFileSync(path, "utf8"));

describe("the markdown check over a bundle with seeded violations", () => {
	it.effect(
		"reports what markdownlint reports, and equals the stored report",
		() =>
			withDir("okfit-parity-markdown-", (dir) =>
				Effect.gen(function* () {
					yield* seedRepo(dir, MARKDOWN_TREE.committed);
					const theirs: ReadonlyArray<Finding> = parsed(join(STORED_DIR, "markdownlint-findings.json"));
					const mine = yield* engineReport(dir, OPTIONS);
					const { diagnostics } = mine as { readonly diagnostics: ReadonlyArray<Reported> };
					const found = diagnostics.filter(({ source }) => source === "markdown");
					const ours = found.map(({ file, code, message, range }): Finding => {
						const [, text = "", others = ""] = /^(.*) \(([^()]*)\)$/su.exec(message) ?? [];
						const [number = "", ...aliases] = others.split(", ");
						const names = [number, code.slice("markdown/".length), ...aliases].join("/");
						return { file, line: range.line + 1, column: range.character + 1, names, message: text };
					});
					assert.deepStrictEqual(ours.map(spelled).toSorted(), theirs.map(spelled).toSorted());
					// The columns markdownlint gives are the ranges' own starts.
					const at = (finding: Finding) => `${spelled(finding)} @${finding.column}`;
					const columns = new Set(ours.map(at));
					assert.deepStrictEqual(
						theirs.filter((one) => one.column !== undefined && !columns.has(at(one))),
						[],
					);

					assert.deepStrictEqual([...new Set(found.map(({ code }) => code))].toSorted(), SEEDED_RULES);
					for (const { code, severity } of found)
						assert.strictEqual(severity, code === "markdown/line-length" ? "error" : "warning", code);

					assert.deepStrictEqual(
						withinFiles(unsortedFindings(yield* referenceRun(dir, OPTIONS))),
						withinFiles(unsortedFindings(yield* engineRun(dir, OPTIONS))),
					);
					assert.deepStrictEqual(mine, yield* referenceReport(dir, OPTIONS));
					const report = withoutRoot(mine, dir);
					if (process.env.OKFIT_WRITE_SNAPSHOT === "1")
						writeFileSync(STORED, `${JSON.stringify(report, null, "\t")}\n`);
					else assert.deepStrictEqual(report, parsed(STORED));
				}),
			).pipe(Effect.provide(realGitPlatform)),
		60_000,
	);
});
