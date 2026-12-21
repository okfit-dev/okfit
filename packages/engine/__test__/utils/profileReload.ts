import { randomUUID } from "node:crypto";
import { realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { writeTree } from "./set.js";

/** A key a counting module counts itself under on `globalThis`, unique to one test. */
export const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;

/** How many times the counting module under `key` was evaluated: the number of times it was imported. */
export const loadsOf = (key: string): number =>
	((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;

/** The profile's code module: it counts its evaluations under `key` and registers one check that reports every Recipe. */
export const moduleText = (key: string, tail = ""): string =>
	[
		`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;`,
		"export default (api) => ({",
		"\tchecks: [",
		"\t\tapi.Check.make({",
		'\t\t\tid: "reload/photos",',
		'\t\t\tcodes: ["reload/missing-photo"],',
		'\t\t\tsource: "profile",',
		'\t\t\tscope: "document",',
		'\t\t\tstatus: "implemented",',
		'\t\t\tkind: "memoized",',
		"\t\t\treads: { document: api.Facts.Document },",
		"\t\t\trun: ({ values: { document } }) =>",
		"\t\t\t\tapi.Effect.succeed(",
		'\t\t\t\t\tdocument.concept !== undefined && document.concept.frontmatter.type === "Recipe"',
		'\t\t\t\t\t\t? [api.Diagnostic.make({ file: document.concept.path, code: "reload/missing-photo", severity: "error", message: "The recipe has no photo" })]',
		"\t\t\t\t\t\t: [],",
		"\t\t\t\t),",
		"\t\t}),",
		"\t],",
		"});",
		tail,
		"",
	].join("\n");

/** The profile's manifest; `level` is the default severity of its one code, so a test can make a valid change to it. */
export const manifestText = (level = "warn", name = "reload"): string =>
	[
		"[profile]",
		`name = ${JSON.stringify(name)}`,
		"contract = 1",
		'checks = "./checks.js"',
		"",
		"[types.Recipe]",
		'description = "One dish."',
		"",
		"[codes.missing-photo]",
		'description = "A Recipe has no photo."',
		`default = "${level}"`,
		"",
		"[checks.photos]",
		'codes = ["missing-photo"]',
		'scope = "document"',
		'kind = "memoized"',
		"",
	].join("\n");

export const RECIPE =
	"---\ntype: Recipe\ntitle: Lasagna\ndescription: Layers.\nstatus: stable\n---\n\n# Lasagna\n\nLayers.\n";

/** The project config naming the profile by path; `profiles` is its `[profiles]` text, which by default allows the profile's code (it is off otherwise). */
export const projectConfig = (profiles = "[profiles]\nallow_code = true\n"): string =>
	`[bundle]\npath = "okf"\n\n[bundle.profile]\npath = "prof"\n\n${profiles}`;

/** A project that names a path profile whose module counts under `key`, with one Recipe the profile's check reports. */
export const reloadTree = (key: string): Readonly<Record<string, string>> => ({
	"okfit.toml": projectConfig(),
	"okf/index.md": "# Index\n",
	"okf/lasagna.md": RECIPE,
	"prof/okfit-profile.toml": manifestText(),
	"prof/checks.js": moduleText(key),
});

/** The real path of `rel` under `dir` (a test's temp directory is itself reached through a link on some systems). */
export const realIn = (dir: string, rel: string) => Effect.promise(() => realpath(join(dir, rel)));

/** Replaces the file at `rel` under `dir` with `text`. */
export const overwrite = (dir: string, rel: string, text: string) => writeTree(dir, { [rel]: text });

/** Replaces the file at `rel` under `dir` with a link to `target`. */
export const relink = (dir: string, rel: string, target: string) =>
	Effect.promise(async () => {
		await rm(join(dir, rel), { force: true });
		await symlink(target, join(dir, rel));
	});

/** Writes `text` to the absolute `file`. */
export const writeAbsolute = (file: string, text: string) => Effect.promise(() => writeFile(file, text, "utf8"));
