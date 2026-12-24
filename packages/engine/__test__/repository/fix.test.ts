import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, PlatformError } from "effect";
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

	it.effect("refuses a file that is gone by its write, and writes the rest, in the order of the listing", () =>
		withDir("okfit-repo-fix-", (dir) =>
			Effect.gen(function* () {
				const names = Array.from({ length: 30 }, (_, at) => `f${String(at).padStart(2, "0")}.md`);
				yield* writeTree(dir, {
					"okfit.toml": CONFIG,
					"okf/index.md": "# I\n",
					...Object.fromEntries(names.map((name) => [name, DIRTY])),
				});
				const set = yield* setAt(dir);
				// The first write takes the last file away, as another program would.
				const racing = Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					return {
						...fs,
						rename: (from: string, to: string) =>
							Effect.andThen(fs.remove(join(dir, "f29.md"), { force: true }), fs.rename(from, to)),
					} satisfies FileSystem.FileSystem;
				}).pipe(Layer.effect(FileSystem.FileSystem), Layer.provideMerge(TestPlatform));
				const done = yield* fixRepository({
					set,
					listed: { files: names, unread: [] },
					dryRun: false,
				}).pipe(Effect.provide(racing));
				assert.deepStrictEqual(
					done.edits.map(({ path }) => path),
					names.slice(0, -1),
				);
				assert.deepStrictEqual(
					done.refused.map(({ file, reason }) => [file, reason]),
					[["f29.md", "f29.md is not there any more, so it is not written"]],
				);
			}),
		),
	);

	it.effect(
		"says in one short line how much was written before a write that failed, and names every file as data",
		() =>
			withDir("okfit-repo-fix-", (dir) =>
				Effect.gen(function* () {
					const names = Array.from({ length: 30 }, (_, at) => `f${String(at).padStart(2, "0")}.md`);
					yield* writeTree(dir, {
						"okfit.toml": CONFIG,
						"okf/index.md": "# I\n",
						...Object.fromEntries(names.map((name) => [name, DIRTY])),
					});
					const set = yield* setAt(dir);
					const full = Effect.gen(function* () {
						const fs = yield* FileSystem.FileSystem;
						return {
							...fs,
							rename: (from: string, to: string) =>
								to.endsWith("f20.md")
									? Effect.fail(PlatformError.systemError({ _tag: "Unknown", module: "FileSystem", method: "rename" }))
									: fs.rename(from, to),
						} satisfies FileSystem.FileSystem;
					}).pipe(Layer.effect(FileSystem.FileSystem), Layer.provideMerge(TestPlatform));
					const error = yield* Effect.flip(
						fixRepository({ set, listed: { files: names, unread: [] }, dryRun: false }).pipe(Effect.provide(full)),
					);
					assert.strictEqual(error.file, "f20.md");
					assert.deepStrictEqual(
						error.written,
						names.filter((name) => readFileSync(join(dir, name), "utf8") !== DIRTY),
					);
					assert.isAtLeast(error.written.length, 20);
					assert.include(error.message, `already written: ${error.written.length} files (f00.md, f01.md, f02.md, ...)`);
					assert.isBelow(error.message.length, 300);
				}),
			),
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
