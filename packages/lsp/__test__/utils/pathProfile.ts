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

/** The profile's manifest: one check `wp/note` that reports every Module. */
export const MANIFEST =
	'[profile]\nname = "wp"\ncontract = 1\nchecks = "./checks.js"\n\n[codes.note]\ndescription = "A note on a module."\ndefault = "error"\n\n[checks.note]\ncodes = ["note"]\nscope = "document"\nkind = "memoized"\n';

/** The profile's module: it counts its evaluations under `key` and reports every Module with `message`. */
export const moduleText = (key: string, message = "a module"): string =>
	[
		`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;`,
		"export default (api) => ({",
		"\tchecks: [",
		"\t\tapi.Check.make({",
		'\t\t\tid: "wp/note", codes: ["wp/note"], source: "profile", scope: "document", status: "implemented", kind: "memoized",',
		"\t\t\treads: { document: api.Facts.Document },",
		"\t\t\trun: ({ values: { document } }) => api.Effect.succeed(",
		'\t\t\t\tdocument.concept !== undefined && document.concept.frontmatter.type === "Module"',
		`\t\t\t\t\t? [api.Diagnostic.make({ file: document.concept.path, code: "wp/note", severity: "error", message: ${JSON.stringify(message)} })]`,
		"\t\t\t\t\t: []),",
		"\t\t}),",
		"\t],",
		"});",
		"",
	].join("\n");

/**
 * Written beside each profile module: the repository's tests run under tsx, which reads a `.js` file with no such marker as
 * CommonJS, and Node then answers every later version of it from its cache. Node alone reads the module's own syntax.
 */
const MODULE_MARKER = '{ "type": "module" }\n';

/** Makes the fixture project name a path profile `prof` whose module counts under `key`. */
export const addPathProfile = (root: string, key: string, files: { readonly module?: string } = {}) =>
	Effect.promise(async () => {
		const module = files.module ?? "checks.js";
		await mkdir(join(root, "prof"), { recursive: true });
		await writeFile(join(root, "prof", "okfit-profile.toml"), MANIFEST.replace("./checks.js", `./${module}`), "utf8");
		await writeFile(join(root, "prof", module), moduleText(key), "utf8");
		await writeFile(join(root, "prof", "package.json"), MODULE_MARKER, "utf8");
		await appendFile(
			join(root, ".okfit.toml"),
			'\n[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n\n[bundle.profile]\npath = "prof"\n',
		);
	});

/** Makes `prof` a link to a directory outside the project that holds the same profile. */
export const linkProfileOutside = (root: string, key: string, outside: string) =>
	Effect.promise(async () => {
		await mkdir(outside, { recursive: true });
		await writeFile(join(outside, "okfit-profile.toml"), MANIFEST, "utf8");
		await writeFile(join(outside, "checks.js"), moduleText(key), "utf8");
		await writeFile(join(outside, "package.json"), MODULE_MARKER, "utf8");
		await rm(join(root, "prof"), { recursive: true, force: true });
		await symlink(outside, join(root, "prof"));
		await appendFile(
			join(root, ".okfit.toml"),
			'\n[profiles]\nallow_code = true\n\n[bundle]\npath = "okf"\n\n[bundle.profile]\npath = "prof"\n',
		);
	});

/** The real path of `file`. */
export const realOf = (file: string) => Effect.promise(() => realpath(file));

/** Replaces `file` with `text`. */
export const rewrite = (file: string, text: string) => Effect.promise(() => writeFile(file, text, "utf8"));
