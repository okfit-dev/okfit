import { randomUUID } from "node:crypto";
import { appendFile, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import type { ClientCapabilities } from "../../src/protocol/types.js";

/** What a client that can register file watchers by relative pattern declares. */
export const WATCHING_CLIENT: ClientCapabilities = {
	workspace: { didChangeWatchedFiles: { dynamicRegistration: true, relativePatternSupport: true } },
};

/** A key a counting module counts itself under on `globalThis`, unique to one test. */
export const uniqueKey = (): string => `__okfit_lsp_${randomUUID().replaceAll("-", "")}`;

/** How many times the counting module under `key` was evaluated: the number of times it was imported. */
export const loadsOf = (key: string): number =>
	((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;

/** The module of the plugin `wp`: it counts its evaluations under `key` and reports every concept of the type `type` with `message`. */
export const moduleText = (key: string, message = "a module", type = "Module"): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;
export default {
	contract: 1,
	name: "wp",
	codes: { note: { description: "A note on a module.", default: "error" } },
	checks: (okfit) => [
		okfit.Check.make({
			id: "wp/note", codes: ["wp/note"], source: "profile", scope: "document", status: "implemented", kind: "memoized",
			reads: { document: okfit.Facts.Document },
			run: ({ values: { document } }) => okfit.Effect.succeed(
				document.concept !== undefined && document.concept.frontmatter.type === ${JSON.stringify(type)}
					? [okfit.Diagnostic.make({ file: document.concept.path, code: "wp/note", severity: "error", message: ${JSON.stringify(message)} })]
					: []),
		}),
	],
};
`;

/**
 * Written beside each module: the repository's tests run under tsx, which reads a `.js` file with no such marker as
 * CommonJS, and Node then answers every later version of it from its cache. Node alone reads the module's own syntax.
 */
export const MODULE_MARKER = '{ "type": "module" }\n';

const declare = (root: string, module: string) =>
	appendFile(
		join(root, ".okfit.toml"),
		`\n[bundle]\npath = "okf"\nprofile = "none"\n\n[plugins.wp]\npath = "plug/${module}"\n`,
	);

/** Makes the fixture project declare the plugin `wp`, the file `plug/wp.js`, whose module counts under `key`. */
export const addPathPlugin = (root: string, key: string, files: { readonly module?: string } = {}) =>
	Effect.promise(async () => {
		const module = files.module ?? "wp.js";
		await mkdir(join(root, "plug"), { recursive: true });
		await writeFile(join(root, "plug", module), moduleText(key), "utf8");
		await writeFile(join(root, "plug", "package.json"), MODULE_MARKER, "utf8");
		await declare(root, module);
	});

/**
 * Installs the package `@acme/<name>` as pnpm does, a link in `node_modules` to its files in the virtual store, with `text` as
 * its module.
 */
export const installPackage = (root: string, name: string, text: string) =>
	Effect.promise(async () => {
		const store = `.pnpm/@acme+${name}@1.0.0/node_modules/@acme/${name}`;
		const modules = join(root, "node_modules");
		await mkdir(join(modules, store), { recursive: true });
		await mkdir(join(modules, "@acme"), { recursive: true });
		await writeFile(
			join(modules, store, "package.json"),
			JSON.stringify({ name: `@acme/${name}`, version: "1.0.0", type: "module", exports: "./index.js" }),
			"utf8",
		);
		await writeFile(join(modules, store, "index.js"), text, "utf8");
		await symlink(join("..", store), join(modules, "@acme", name));
	});

/** {@link installPackage}, and makes the fixture project declare the package as the plugin `name`. */
export const addPackagePlugin = (root: string, name: string, text: string) =>
	Effect.andThen(
		installPackage(root, name, text),
		Effect.promise(() =>
			appendFile(join(root, ".okfit.toml"), `\n[plugins.${name}]\npackage = "@acme/${name}"\n`, "utf8"),
		),
	);

/** As {@link addPathPlugin}, with `plug` a link to `outside`, a directory that is not the project's. */
export const linkPluginOutside = (root: string, key: string, outside: string) =>
	Effect.promise(async () => {
		await mkdir(outside, { recursive: true });
		await writeFile(join(outside, "wp.js"), moduleText(key), "utf8");
		await writeFile(join(outside, "package.json"), MODULE_MARKER, "utf8");
		await rm(join(root, "plug"), { recursive: true, force: true });
		await symlink(outside, join(root, "plug"));
		await declare(root, "wp.js");
	});

/** The real path of `file`. */
export const realOf = (file: string) => Effect.promise(() => realpath(file));

/** Replaces `file` with `text`. */
export const rewrite = (file: string, text: string) => Effect.promise(() => writeFile(file, text, "utf8"));

/**
 * Puts a complete copy of the package `@acme/<name>` in the plugin cache `cache`, as `okfit plugins install` leaves one, with
 * `text` as its module. Answers the directory.
 */
export const cachePackage = (cache: string, name: string, text: string) =>
	Effect.promise(async () => {
		const dir = join(cache, "default", "@acme", name, "1.0.0");
		const files = {
			"package.json": JSON.stringify({
				name: `@acme/${name}`,
				version: "1.0.0",
				type: "module",
				exports: "./index.js",
			}),
			"index.js": text,
		};
		const record = {
			package: `@acme/${name}`,
			version: "1.0.0",
			registry: "https://registry.npmjs.org",
			integrity: "sha512-AAAA",
			files: Object.fromEntries(Object.entries(files).map(([file, body]) => [file, Buffer.byteLength(body)])),
		};
		await mkdir(dir, { recursive: true });
		for (const [file, body] of Object.entries({ ...files, ".okfit-plugin.json": JSON.stringify(record) })) {
			await writeFile(join(dir, file), body, "utf8");
		}
		return dir;
	});
