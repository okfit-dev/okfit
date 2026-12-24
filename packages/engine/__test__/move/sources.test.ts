import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Bundle } from "@okfit/core";
import { Effect, FileSystem } from "effect";
import { readMarkdownSources } from "../../src/move/sources.js";
import type { ProjectSeed } from "../fixtures/bundles.js";
import { V03_PROJECT } from "../fixtures/bundles.js";
import { ROOT, mountProject, projectPlatform, seedPlatform } from "../utils/bundle.js";

const SEED: ProjectSeed = {
	...V03_PROJECT,
	"okf/README.md": "# Notes\n\nSee [margin](metrics/margin.md).\n",
	"okf/notes.md": "---\ntitle: only a title\n---\n\nSee [x](metrics/margin.md).\n",
	"okf/metrics/log.md": "# Log\n\n## 2026-01-01\n\n* Added [margin](margin.md).\n",
};

const sourcesIn = (seed: ProjectSeed, reserved: boolean) =>
	Effect.gen(function* () {
		const bundle = yield* Bundle.load({ root: ROOT });
		return yield* readMarkdownSources(bundle, { reserved });
	}).pipe(Effect.provide(projectPlatform(seed)));

describe("readMarkdownSources", () => {
	it.effect("reserved: false returns what okfit mv scanned before", () =>
		Effect.gen(function* () {
			const result = yield* sourcesIn(SEED, false);
			assert.deepStrictEqual(result.sources.map((s) => s.path).sort(), ["README.md", "notes.md"]);
			assert.deepStrictEqual(result.unreadable, []);
			for (const source of result.sources) assert.isUndefined(source.frontmatter.type);
		}),
	);

	it.effect("reserved: true adds index.md and log.md with raw {}", () =>
		Effect.gen(function* () {
			const result = yield* sourcesIn(SEED, true);
			const paths = result.sources.map((s) => s.path);
			for (const reserved of ["index.md", "metrics/index.md", "metrics/log.md"]) assert.include(paths, reserved);
			for (const source of result.sources.filter((s) => s.path.endsWith("index.md") || s.path.endsWith("log.md"))) {
				assert.deepStrictEqual(source.frontmatter.raw, {});
				assert.isUndefined(source.frontmatter.type);
			}
			assert.include(paths, "README.md");
			assert.deepStrictEqual(result.unreadable, []);
		}),
	);

	it.effect("an unclosed frontmatter block is unreadable, never a source", () =>
		Effect.gen(function* () {
			const result = yield* sourcesIn({ ...SEED, "okf/bad.md": "---\ntitle: never closed\n\nbody\n" }, true);
			assert.deepStrictEqual(result.unreadable, ["bad.md"]);
			assert.notInclude(
				result.sources.map((s) => s.path),
				"bad.md",
			);
		}),
	);

	it.effect("a symlink-escape file is neither a source nor unreadable", () =>
		Effect.gen(function* () {
			const bundle = yield* Bundle.load({ root: ROOT });
			assert.isTrue(bundle.diagnostics.some((d) => d.file === "escape.md" && d.code === "symlink-escape"));
			const result = yield* readMarkdownSources(bundle, { reserved: true });
			assert.notInclude(
				result.sources.map((s) => s.path),
				"escape.md",
			);
			assert.deepStrictEqual(result.unreadable, []);
		}).pipe(
			Effect.provide(
				seedPlatform({
					...mountProject(SEED),
					"/elsewhere/real.md": "# Outside\n",
					"/repo/okf/escape.md": MemoryFileSystem.symlink("/elsewhere/real.md"),
				}),
			),
		),
	);

	// The migration caller asks for neither: a changed file is still `unreadable` there, and a missing one fails the read.
	const readAfterLoad = (options: { readonly gone?: "fail" | "changed"; readonly remove: boolean }) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const bundle = yield* Bundle.load({ root: ROOT });
			if (options.remove) yield* fs.remove(`${ROOT}/README.md`);
			const { gone } = options;
			return yield* readMarkdownSources(bundle, { reserved: false, ...(gone === undefined ? {} : { gone }) });
		});

	it.effect("a file gone since the load fails the read, or is listed as changed when asked", () =>
		Effect.gen(function* () {
			for (const options of [{ remove: true }, { remove: true, gone: "fail" }] as const) {
				const error = yield* Effect.flip(readAfterLoad(options).pipe(Effect.provide(projectPlatform(SEED))));
				assert.strictEqual(error._tag === "PlatformError" ? error.reason._tag : error._tag, "NotFound");
			}
			const { sources, changed, unreadable } = yield* readAfterLoad({ remove: true, gone: "changed" }).pipe(
				Effect.provide(projectPlatform(SEED)),
			);
			assert.deepStrictEqual({ changed, unreadable }, { changed: ["README.md"], unreadable: ["README.md"] });
			assert.deepStrictEqual(
				sources.map((s) => s.path),
				["notes.md"],
			);
		}),
	);

	it.effect("a file replaced under the read is changed, and still unreadable", () =>
		Effect.gen(function* () {
			const file = `${ROOT}/README.md`;
			let opens = 0;
			const swap = MemoryFileSystem.interleave(
				(fs) => Effect.andThen(fs.remove(file), fs.writeFileString(file, "# Again\n")),
				{ path: file, at: "after", when: () => ++opens === 2 },
			);
			const { changed, unreadable } = yield* readAfterLoad({ remove: false }).pipe(
				Effect.provide(seedPlatform(mountProject(SEED), { open: swap })),
			);
			assert.strictEqual(swap.ran, 1);
			assert.deepStrictEqual({ changed, unreadable }, { changed: ["README.md"], unreadable: ["README.md"] });
		}),
	);

	it.effect("a file that became a FIFO since the load is changed, never an escape (#704)", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const bundle = yield* Bundle.load({ root: ROOT });
			yield* fs.remove(`${ROOT}/README.md`);
			yield* fs.rename("/pipe", `${ROOT}/README.md`);
			const { changed, escaped, unreadable } = yield* readMarkdownSources(bundle, { reserved: false });
			assert.deepStrictEqual(
				{ changed, escaped, unreadable },
				{ changed: ["README.md"], escaped: [], unreadable: ["README.md"] },
			);
		}).pipe(Effect.provide(seedPlatform({ ...mountProject(SEED), "/pipe": MemoryFileSystem.special("FIFO") }))),
	);
});
