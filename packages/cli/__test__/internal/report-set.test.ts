import { assert, describe, it } from "@effect/vitest";
import { Bundle, Diagnostic } from "@okfit/core";
import type { SetRunResult } from "@okfit/engine";
import { Effect, Option } from "effect";
import { reportOf } from "../../src/internal/report-set.js";
import { entryOf } from "../utils/entry.js";
import { withBundle } from "../utils/picker.js";
import { TestPlatform } from "../utils/platform.js";

const module = (title: string): string => `---\ntype: Module\ntitle: ${title}\n---\n\n# ${title}\n`;
const FILES = ["a.md", "b.md", "c.md"].map((file) => [file, module(file)] as const);

const failed = (file: string, text: string) =>
	Diagnostic.make({
		file,
		code: "footnote-undefined",
		severity: "error",
		message: `check "git-down" failed: ${text}`,
	});

/** A run of one bundle whose lint holds `lint`, as the engine reports a check that failed on every document. */
const runOf = (root: string, lint: ReadonlyArray<Diagnostic>) =>
	Effect.gen(function* () {
		const bundle = yield* Bundle.load({ root });
		const result: SetRunResult = {
			projectRoot: root,
			issues: [],
			runs: [
				{
					entry: entryOf(root),
					result: Option.some({
						bundle,
						report: { conformance: [], lint },
						profileDiagnostics: [],
						signals: new Map(),
						migration: [],
						legacyKeys: [],
					}),
				},
			],
		};
		return result;
	});

const reported = (root: string, lint: ReadonlyArray<Diagnostic>, targets: ReadonlyArray<string>) =>
	Effect.gen(function* () {
		const result = yield* runOf(root, lint);
		const report = yield* reportOf({ result, named: false, targets, cwd: root });
		return report.diagnostics.map(({ file, message }) => `${file}: ${message}`);
	});

describe("reportOf folds a failure every document of a check shares, after the targets are applied", () => {
	const SHARED = ["a.md", "b.md", "c.md"].map((file) => failed(file, "git could not be reached"));
	const SAID = 'check "git-down" failed: git could not be reached';

	it.effect("an unnarrowed run says it once, with the count", () =>
		withBundle(FILES, (root) =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* reported(root, SHARED, []), [`a.md: ${SAID} (and 2 more documents)`]);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a run narrowed to a document that is not the first still shows it the failure", () =>
		withBundle(FILES, (root) =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* reported(root, SHARED, ["b.md"]), [`b.md: ${SAID}`]);
				assert.deepStrictEqual(yield* reported(root, SHARED, ["b.md", "c.md"]), [
					`b.md: ${SAID} (and 1 more document)`,
				]);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("failures that differ by document each keep their own", () =>
		withBundle(FILES, (root) =>
			Effect.gen(function* () {
				const lint = ["a.md", "b.md"].map((file) => failed(file, `cannot read ${file}`));
				assert.deepStrictEqual(yield* reported(root, lint, []), [
					'a.md: check "git-down" failed: cannot read a.md',
					'b.md: check "git-down" failed: cannot read b.md',
				]);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);
});
