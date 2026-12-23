import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { FixRepositoryOptions } from "../../src/repository/fix.js";
import { fixRepository } from "../../src/repository/fix.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { setAt, writeTree } from "../utils/set.js";

const DIRTY = "# T\n\nText. \n\n\n\nMore.\n";
const CONFIG =
	'[bundle]\npath = "okf"\nprofile = "none"\n[lint.markdown]\nno_trailing_spaces = "warn"\nno_multiple_blanks = "warn"\n[markdown]\nfiles = ["**/*.md"]\n';

const fixed = (
	files: Readonly<Record<string, string | Uint8Array>>,
	options: Partial<FixRepositoryOptions> & { readonly prepare?: (dir: string) => void } = {},
) =>
	withDir("okfit-repo-fix-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, { "okfit.toml": CONFIG, "okf/index.md": "# I\n" });
			for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
			const set = yield* setAt(dir);
			options.prepare?.(dir);
			const { prepare: _, ...rest } = options;
			const done = yield* fixRepository({
				set,
				listed: { files: Object.keys(files), unread: [] },
				dryRun: false,
				...rest,
			}).pipe(Effect.provide(TestPlatform));
			return { done, read: (file: string) => readFileSync(join(dir, file), "utf8") };
		}).pipe(
			// The directory goes with the scope, so the files are read inside it.
			Effect.map(({ done, read }) => ({ done, after: Object.keys(files).map((file) => read(file)) })),
		),
	);

describe("fixRepository", () => {
	it.effect("applies every safe fix, keeps a byte order mark, and leaves a clean file alone", () =>
		Effect.gen(function* () {
			const { done, after } = yield* fixed({ "README.md": `\uFEFF${DIRTY}`, "clean.md": "# T\n" });
			assert.deepStrictEqual(after, ["\uFEFF# T\n\nText.\n\nMore.\n", "# T\n"]);
			assert.deepStrictEqual(
				done.edits.map(({ path, codes }) => [path, codes]),
				[["README.md", ["markdown/no-multiple-blanks", "markdown/no-trailing-spaces"]]],
			);
			assert.isTrue(done.settled);
		}),
	);

	it.effect("writes nothing on a dry run, and only the codes asked for otherwise", () =>
		Effect.gen(function* () {
			const dry = yield* fixed({ "README.md": DIRTY }, { dryRun: true });
			assert.deepStrictEqual([dry.after, dry.done.edits.length], [[DIRTY], 1]);
			const one = yield* fixed({ "README.md": DIRTY }, { codes: ["markdown/no-trailing-spaces"] });
			assert.deepStrictEqual(one.after, ["# T\n\nText.\n\n\n\nMore.\n"]);
			const none = yield* fixed({ "README.md": DIRTY }, { codes: ["broken-links"] });
			assert.deepStrictEqual(none.after, [DIRTY]);
		}),
	);

	it.effect("refuses a file that is not UTF-8", () =>
		Effect.gen(function* () {
			const { done } = yield* fixed({ "README.md": Buffer.concat([Buffer.from(DIRTY), Buffer.from([0xff, 0x0a])]) });
			assert.deepStrictEqual(done.edits, []);
			assert.include(done.refused[0]?.reason, "is not UTF-8 text");
		}),
	);

	it.effect("never reads or writes through a link that took the place of a listed file", () =>
		withDir("okfit-repo-out-", (outside) =>
			Effect.gen(function* () {
				const target = join(outside, "x.md");
				writeFileSync(target, DIRTY);
				const { done } = yield* fixed(
					{ "README.md": DIRTY },
					{
						prepare: (dir) => {
							rmSync(join(dir, "README.md"));
							symlinkSync(target, join(dir, "README.md"));
						},
					},
				);
				assert.deepStrictEqual(done.edits, []);
				assert.strictEqual(readFileSync(target, "utf8"), DIRTY);
			}),
		),
	);
});
