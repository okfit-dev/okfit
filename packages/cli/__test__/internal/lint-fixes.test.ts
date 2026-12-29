import { assert, describe, it } from "@effect/vitest";
import { CliExit } from "@effected/cli-kit";
import { MarkdownEdit } from "@effected/markdown";
import { Diagnostic, DiagnosticFix } from "@okfit/core";
import type { BundleEntry } from "@okfit/engine";
import { DateTime, Effect, FileSystem, Option } from "effect";
import { checkCodes, fixLint } from "../../src/internal/lint-fixes.js";
import { entryOf } from "../utils/entry.js";
import { TestPlatform } from "../utils/platform.js";

/** An entry whose loaded profile `fx` declares the code `c`: all that `checkCodes` reads of one. */
const WITH_PROFILE = {
	profile: Option.some({
		name: "fx",
		plugin: { name: "fx", checks: [], definition: { codes: { c: { description: "A code." } } } },
		definition: {},
		config: { extensions: {} },
	}),
} as unknown as BundleEntry;

describe("checkCodes", () => {
	it.effect("takes a core code, a markdown code, a loaded profile's code, and the namespace of either", () =>
		Effect.gen(function* () {
			yield* checkCodes(
				["broken-links", "markdown/no-bare-urls", "markdown/no-invisible-characters", "markdown", "fx/c", "fx"],
				[WITH_PROFILE],
			);
			yield* checkCodes([], []);
		}),
	);

	it.effect("refuses any other, naming each on one line", () =>
		Effect.gen(function* () {
			for (const code of ["nope", "fx", "fx/c", "markdown/", "markdown/MD009", "", "dangling\nlink"]) {
				const error = yield* Effect.flip(checkCodes([code, "broken-links"], []));
				assert.notInclude(error.message, "\n");
				assert.notInclude(error.message, "broken-links");
			}
			assert.include((yield* Effect.flip(checkCodes(["fx/d", "nope"], [WITH_PROFILE]))).message, "--code fx/d, nope:");
		}),
	);
});

describe("fixLint", () => {
	/** `fixLint` over the bundle at `root`, whose plan was made from `a  ` in `a.md`. */
	const fixed = (root: string, dryRun: boolean) => {
		const entry = entryOf(root);
		return fixLint({
			// All that the plan and the write ask of an engine.
			engine: {
				signals: () => Effect.succeed(Option.none()),
				dispatch: () => Effect.succeed({ bundles: new Map() }),
				fixes: () =>
					Effect.succeed([
						{
							file: "a.md",
							text: "a  ",
							diagnostics: [
								Diagnostic.make({
									file: "a.md",
									code: "broken-links",
									severity: "warning",
									message: "m",
									fix: DiagnosticFix.make({
										title: "Fix it",
										edits: [MarkdownEdit.make({ offset: 1, length: 2, content: "" })],
										safe: true,
									}),
								}),
							],
						},
					]),
			} as never,
			set: { projectRoot: root, bundles: [entry] } as never,
			result: { runs: [{ entry, result: Option.some({ bundle: { root, concepts: new Map() } }) }] } as never,
			targets: [],
			codes: [],
			dryRun,
			cwd: root,
			now: DateTime.makeUnsafe("2026-10-01T00:00:00Z"),
			tier: "full",
			text: false,
		});
	};

	it.effect("asks for a new report when an edit was refused, and never after a dry run", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const root = yield* fs.makeTempDirectoryScoped({ prefix: "okfit-lint-fixes-" });
			yield* fs.writeFileString(`${root}/a.md`, "someone else's");
			const { fixes, stale } = yield* fixed(root, false);
			assert.deepStrictEqual([fixes.bundles[0]?.applied.length, fixes.bundles[0]?.refused.length], [0, 1]);
			assert.isTrue(stale);
			assert.isFalse((yield* fixed(root, true)).stale);
		}).pipe(Effect.scoped, Effect.provide([CliExit.layer, TestPlatform])),
	);
});
