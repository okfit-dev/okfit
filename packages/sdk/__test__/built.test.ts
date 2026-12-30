import { execFile } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

/** The TypeScript examples of the README that are whole plugins and hold `having`. */
const readmePlugins = (having: string): ReadonlyArray<string> =>
	[...readFileSync(join(import.meta.dirname, "..", "README.md"), "utf8").matchAll(/^```ts\n([\s\S]*?)^```$/gmu)]
		.map((match) => match[1] ?? "")
		.filter((source) => source.includes("export default definePlugin(") && source.includes(having));

const TSC = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "lib", "tsc.js");

/**
 * What the compiler says of `source`, a plugin in a project of its own that has the built package installed and no other, with
 * `declaration` on, and the declarations it writes.
 */
const declared = (source: string) =>
	Effect.acquireUseRelease(
		Effect.sync(() => mkdtempSync(join(tmpdir(), "okfit-sdk-types-"))),
		(directory) =>
			Effect.promise(async () => {
				mkdirSync(join(directory, "node_modules", "@okfit"), { recursive: true });
				symlinkSync(BUILT, join(directory, "node_modules", "@okfit", "sdk"), "junction");
				writeFileSync(join(directory, "package.json"), '{ "type": "module" }');
				writeFileSync(join(directory, "plugin.ts"), source);
				const flags = ["--declaration", "--emitDeclarationOnly", "--strict", "--skipLibCheck", "--types", ""];
				const options = [...flags, "--target", "esnext", "--module", "nodenext", "--outDir", "out"];
				// The runner's own Node options name modules that this directory does not have.
				const { NODE_OPTIONS: _, ...env } = process.env;
				const said = await new Promise<string>((resolve) => {
					execFile(
						process.execPath,
						[TSC, ...options, "plugin.ts"],
						{ cwd: directory, env },
						(_error, stdout, stderr) => resolve(stdout + stderr),
					);
				});
				const written = join(directory, "out", "plugin.d.ts");
				return { said, types: existsSync(written) ? readFileSync(written, "utf8") : "" };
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

	for (const [key, type] of [
		["checks", "PluginChecks"],
		["style_graph", "PluginStyleGraph"],
	] as const) {
		it.effect(`the README's plugin with ${key} compiles with declaration on, and its type is written out`, () =>
			Effect.gen(function* () {
				const [source = "", ...more] = readmePlugins(`${key}:`);
				assert.deepStrictEqual([source !== "", more.length], [true, 0]);
				const { said, types } = yield* declared(source);
				assert.strictEqual(said, "");
				assert.match(types, new RegExp(`readonly ${key}: import\\("@okfit/sdk"\\)\\.${type};`, "u"));
				assert.match(types, /readonly name: "(?:recipes|house)"/u);
			}),
		);
	}

	it.effect("a misspelled key still does not compile", () =>
		Effect.gen(function* () {
			const [source = ""] = readmePlugins("checks:");
			const { said } = yield* declared(source.replace("  checks:", "  check:"));
			assert.include(said, 'UnknownKey<"check">');
		}),
	);
});
