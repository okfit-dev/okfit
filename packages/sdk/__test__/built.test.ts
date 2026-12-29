import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

/** The built package, as it is published. The `fast` tier and `pnpm test` build it first. */
const BUILT = join(import.meta.dirname, "..", "dist", "prod", "npm", "pkg");

const read = (file: string): string => readFileSync(join(BUILT, file), "utf8");

/** Every module `text` imports, by any form of import. A documented example is a comment, so it is not one. */
const importsOf = (text: string): ReadonlyArray<string> => [
	...new Set(
		[
			...text
				.replace(/\/\*[\s\S]*?\*\//gu, "")
				.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/gu),
		].map((match) => match[1] ?? ""),
	),
];

/** A directory with no `node_modules` above it, holding the built entry alone. */
const alone = Effect.acquireRelease(
	Effect.sync(() => {
		const directory = mkdtempSync(join(tmpdir(), "okfit-sdk-"));
		copyFileSync(join(BUILT, "index.js"), join(directory, "index.mjs"));
		return directory;
	}),
	(directory) => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
);

describe("the built @okfit/sdk", () => {
	it("the search for imports sees each form", () => {
		assert.deepStrictEqual(
			importsOf(
				'/** import "no"; */ import type { A } from "a"; import "b"; export * from "c"; import("d"); require("e"); type F = import("f").F;',
			),
			["a", "b", "c", "d", "e", "f"],
		);
	});

	it.effect("imports nothing at run time, so it loads alone", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(importsOf(read("index.js")), []);
			const directory = yield* alone;
			const sdk = yield* Effect.promise(
				() => import(pathToFileURL(join(directory, "index.mjs")).href) as Promise<typeof import("../src/index.js")>,
			);
			assert.deepStrictEqual<unknown>(sdk.definePlugin({ name: "tiny" }), { name: "tiny", contract: 1 });
		}),
	);

	it("declares its types with @okfit/core's alone, which it installs", () => {
		assert.deepStrictEqual(importsOf(read("index.d.ts")), ["@okfit/core"]);
		const manifest = JSON.parse(read("package.json")) as Record<string, Record<string, string> | undefined>;
		assert.deepStrictEqual(Object.keys(manifest.dependencies ?? {}), ["@okfit/core"]);
		assert.isUndefined(manifest.peerDependencies);
	});
});
