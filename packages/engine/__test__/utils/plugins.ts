import { createHash, randomUUID } from "node:crypto";
import { realpath, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { Clock, Duration, Effect } from "effect";
import type { Composition } from "../../src/plugins/compose.js";
import { SWAP } from "../../src/plugins/moduleFile.js";
import { writeTree } from "./set.js";

/** A key a counting module counts itself under on `globalThis`, unique to one test. */
export const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;

/** How many times the counting module under `key` was evaluated: the number of times it was imported. */
export const loadsOf = (key: string): number =>
	((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;

/**
 * What `effect` answers, and how many times it waited for a copy that is being replaced. The waits are counted, not timed: a
 * clock says as much about the machine as about the code.
 */
export const countingPauses = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const clock = yield* Clock.Clock;
		let pauses = 0;
		const counting = Object.assign(Object.create(clock) as Clock.Clock, {
			sleep: (duration: Duration.Duration) => {
				if (Duration.toMillis(duration) === Duration.toMillis(SWAP.pause)) pauses += 1;
				return clock.sleep(duration);
			},
		});
		const outcome = yield* Effect.provideService(effect, Clock.Clock, counting);
		return { outcome, pauses };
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

/** What {@link pluginModule} writes beside the plugin's name. */
export interface PluginModuleOptions {
	/** The key on `globalThis` the module counts its evaluations under. */
	readonly key?: string;
	/** The concept type the plugin defines, which its check reports every concept of. */
	readonly type?: string;
	readonly level?: string;
	/** More text inside the definition. */
	readonly extra?: string;
}

/**
 * The text of a plugin's module: one type, one tag, one style, one code, a check that reports each concept of that type, and
 * the profile `home`, which brings all of it.
 */
export const pluginModule = (
	name: string,
	{ key = uniqueKey(), type = "Recipe", level = "warn", extra = "" }: PluginModuleOptions = {},
): string => `globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;
export default {
	contract: 1,
	name: ${JSON.stringify(name)},
	types: { ${type}: { description: "A ${type} of ${name}." } },
	tags: { "${name}-tag": { description: "A tag of ${name}." } },
	style_rules: { short: { title: "Short", guidance: "At most 5 words.", check: { kind: "sentence-length", max_words: 5 } } },
	styles: { plain: { rules: { short: true } } },
	codes: { found: { description: "One was found.", default: "${level}" } },
	profiles: { home: { description: "Everything of ${name}.", lint: { status_missing: "off" } } },
	checks: (okfit) => [
		okfit.Check.make({
			id: "${name}/find",
			codes: ["${name}/found"],
			source: "profile",
			scope: "document",
			status: "implemented",
			kind: "memoized",
			reads: { document: okfit.Facts.Document },
			run: ({ values: { document } }) =>
				okfit.Effect.succeed(
					document.concept !== undefined && document.concept.frontmatter.type === "${type}"
						? [okfit.Diagnostic.make({ file: document.concept.path, code: "${name}/found", severity: "error", message: "${name} found one" })]
						: [],
				),
		}),
	],
	${extra}
};
`;

/** A concept of the type `type`, `stable`, with one short paragraph. */
export const conceptText = (type: string, body = "One line."): string =>
	`---\ntype: ${type}\ntitle: A ${type}\ndescription: One.\nstatus: stable\n---\n\n# A ${type}\n\n${body}\n`;

/** The files of the installed package `name`, whose entry is `module`. */
export const installedPlugin = (name: string, module: string, version = "1.2.0"): Readonly<Record<string, string>> => ({
	[`node_modules/${name}/package.json`]: JSON.stringify({ name, version, type: "module", exports: "./index.js" }),
	[`node_modules/${name}/index.js`]: module,
});

type Tree = Readonly<Record<string, string>>;

/** The key of the plugin cache's directory for `registry`: `default` for none, else what the URL without its last slash hashes to. */
export const registryKey = (registry?: string): string =>
	registry === undefined ? "default" : createHash("sha256").update(registry).digest("hex").slice(0, 16);

/**
 * The files of a complete copy of the package `name` in a plugin cache, relative to the cache: `package.json`, `files`
 * (`index.js` when it is a module's text) and the record that lists them.
 */
export const cachedPlugin = (
	name: string,
	files: string | Tree,
	{
		version = "1.2.0",
		registry,
		manifest = {},
	}: {
		readonly version?: string;
		readonly registry?: string;
		readonly manifest?: Readonly<Record<string, unknown>>;
	} = {},
): Tree => {
	const at = `${registryKey(registry)}/${name}/${version}`;
	const all: Tree = {
		"package.json": JSON.stringify({ name, version, type: "module", exports: "./index.js", ...manifest }),
		...(typeof files === "string" ? { "index.js": files } : files),
	};
	const record = {
		package: name,
		version,
		registry: registry ?? "https://registry.npmjs.org",
		integrity: "sha512-AAAA",
		files: Object.fromEntries(Object.entries(all).map(([file, text]) => [file, Buffer.byteLength(text)])),
	};
	return Object.fromEntries(
		Object.entries({ ...all, ".okfit-plugin.json": JSON.stringify(record) }).map(([file, text]) => [
			`${at}/${file}`,
			text,
		]),
	);
};

/** The plugin `recipes` as the file `tools/recipes.js`, which counts its imports under `key`. */
const localPlugin = (key: string, under = ""): Tree => ({
	[`${under}package.json`]: '{ "type": "module" }\n',
	[`${under}tools/recipes.js`]: pluginModule("recipes", { key }),
});

/** A project whose own config declares the plugin `recipes` by path; `top` is put before the first table. */
export const pluginProject = (key: string, top = ""): Tree => ({
	"okfit.toml": `${top}[bundle]\npath = "okf"\nprofile = "none"\n\n[plugins.recipes]\npath = "tools/recipes.js"\n`,
	"okf/index.md": "# Index\n",
	...localPlugin(key),
});

/**
 * A project that mounts the bundle `aa` of the path checkout `ss`, whose own config declares the plugin; `checkout` is more
 * of the `[checkouts.ss]` table.
 */
export const mountedPluginProject = (key: string, checkout = "", top = ""): Tree => ({
	"okfit.toml": `${top}[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\n${checkout}`,
	"ss/aa/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n\n[plugins.recipes]\npath = "../tools/recipes.js"\n',
	"ss/aa/index.md": "# Index\n",
	...localPlugin(key, "ss/"),
});

/** What became of the first plugin of a composition, and why when it did not load. */
export const firstPlugin = (
	composition: Composition | undefined,
): { readonly state: string | undefined; readonly because: string } => {
	const plugin = composition?.plugins[0];
	return { state: plugin?.state, because: plugin?.refusal?.message ?? "" };
};
