import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig } from "@okfit/core";
import { Effect, FileSystem, Option } from "effect";
import { assertWritable, guardFiles } from "../../src/config/access.js";
import type { BundleEntry } from "../../src/config/set.js";
import { ceilingOver } from "../../src/config/set.js";
import { initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { entryNamed, makeDirs, setAt, writeTree } from "../utils/set.js";

// How far a bundle's own ceiling reaches: a project cannot get round it by naming a directory inside the bundle or one
// around it, by another spelling of the path, or through a link; and one config that cannot be read costs one bundle.

const OPEN = '[bundle]\npath = "."\n';
const CEILING = '[bundle]\npath = "."\naccess = "read"\n';
const BROKEN = "this = is = not toml\n";
const INDEX = "# Index\n";
const KB = '[checkouts.kb]\nrepo = "acme/kb"\npath = "kb"\naccess = "read-write"\nbundles = []\n';

const kb = (infra: string) => ({
	"kb/infra/okfit.toml": infra,
	"kb/infra/index.md": INDEX,
	"kb/infra/sub/index.md": INDEX,
	"kb/open/okfit.toml": OPEN,
	"kb/open/index.md": INDEX,
});

/** The refusal of a write of `file` into `entry`, or `undefined` when it goes ahead. */
const refusalOf = (entry: BundleEntry, file: string) =>
	guardFiles(entry, [file], false).pipe(
		Effect.as(undefined),
		Effect.catch((error) => Effect.succeed(error)),
		Effect.provide(TestPlatform),
	);

/** The project at `dir` with `kb` a repository of its own in it. */
const nested = (dir: string, config: string, infra: string) =>
	Effect.gen(function* () {
		yield* writeTree(dir, { "okfit.toml": config, ...kb(infra) });
		initRepo(dir);
		initRepo(join(dir, "kb"));
	});

const foldsCase = (dir: string) => existsSync(join(dir, "OKFIT.TOML"));

describe("a directory inside a bundle its own config makes read-only", () => {
	for (const [name, config] of [
		["the project's [bundle], in a checkout", `[bundle]\npath = "kb/infra/sub"\n${KB}`],
		["the project's [bundle], in a repository no table names", '[bundle]\npath = "kb/infra/sub"\n'],
		["a [bundles.<name>] table", '[bundles.sub]\npath = "kb/infra/sub"\n'],
	] as const) {
		it.effect(`is read-only as ${name}`, () =>
			withDir("okfit-reach-", (dir) =>
				Effect.gen(function* () {
					yield* nested(dir, config, OPEN);
					yield* writeTree(dir, { "kb/infra/sub/okfit.toml": OPEN });
					assert.strictEqual(entryNamed(yield* setAt(dir), "sub").access, "read-write");
					yield* writeTree(dir, { "kb/infra/okfit.toml": CEILING });
					const entry = entryNamed(yield* setAt(dir), "sub");
					assert.deepStrictEqual([entry.access, entry.ceiling], ["read", "declared"]);
					assert.isTrue(entry.ceilingRoot?.endsWith("/kb/infra"));
					const error = yield* Effect.flip(assertWritable(entry));
					assert.include(error.message, `The okfit.toml in ${entry.ceilingRoot} sets access = "read"`);
				}),
			),
		);
	}

	it.effect("is the owner's to write from the repository that holds it", () =>
		withDir("okfit-reach-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "infra/sub"\n', "infra/okfit.toml": CEILING });
				yield* makeDirs(dir, ["infra/sub"]);
				initRepo(dir);
				const entry = entryNamed(yield* setAt(dir), "sub");
				assert.strictEqual(entry.access, "read-write");
				assert.isUndefined(yield* refusalOf(entry, join(dir, "infra/sub/new.md")));
			}),
		),
	);

	it.effect("is held by a broken config around it, unless a config of its own lies nearer", () =>
		withDir("okfit-reach-", (dir) =>
			Effect.gen(function* () {
				yield* nested(dir, `[bundle]\npath = "kb/infra/sub"\n${KB}`, BROKEN);
				const entry = entryNamed(yield* setAt(dir), "sub");
				assert.deepStrictEqual([entry.access, entry.ceiling], ["read", "unread"]);
				yield* writeTree(dir, { "okfit.toml": '[bundles.open]\npath = "kb/open"\n', "kb/okfit.toml": BROKEN });
				assert.strictEqual(entryNamed(yield* setAt(dir), "open").access, "read-write");
			}),
		),
	);

	it.effect("is not held by a config whose bundle is at another path", () =>
		withDir("okfit-reach-", (dir) =>
			Effect.gen(function* () {
				yield* nested(dir, '[bundle]\npath = "kb/fresh"\n', OPEN);
				yield* writeTree(dir, {
					"kb/okfit.toml": '[bundle]\npath = "okf"\naccess = "read"\n',
					"kb/fresh/index.md": INDEX,
				});
				assert.strictEqual(entryNamed(yield* setAt(dir), "fresh").access, "read-write");
				// With no path the config is of the default directory where there is one, else of its own.
				yield* writeTree(dir, { "kb/okfit.toml": '[bundle]\naccess = "read"\n' });
				assert.strictEqual(entryNamed(yield* setAt(dir), "fresh").access, "read");
				yield* makeDirs(dir, ["kb/okf"]);
				assert.strictEqual(entryNamed(yield* setAt(dir), "fresh").access, "read-write");
			}),
		),
	);
});

describe("a directory that contains a bundle its own config makes read-only", () => {
	for (const [name, config] of [
		["in a checkout", `[bundle]\npath = "kb"\nname = "whole"\n${KB}`],
		["in a repository no table names", '[bundle]\npath = "kb"\nname = "whole"\n'],
	] as const) {
		it.effect(`takes a write anywhere but in that bundle, ${name}`, () =>
			withDir("okfit-reach-", (dir) =>
				Effect.gen(function* () {
					yield* nested(dir, config, CEILING);
					const entry = entryNamed(yield* setAt(dir), "whole");
					assert.strictEqual(entry.access, "read-write");
					assert.isUndefined(yield* refusalOf(entry, join(dir, "kb/log.md")));
					assert.isUndefined(yield* refusalOf(entry, join(dir, "kb/open/index.md")));
					for (const file of ["kb/infra/index.md", "kb/infra/sub/new.md", "kb/infra/none/yet/new.md"]) {
						const refused = yield* refusalOf(entry, join(dir, file));
						assert.strictEqual(refused?.place, "inside", file);
						assert.include(refused?.message ?? "", 'Bundle "whole" holds files of another bundle');
					}
				}),
			),
		);
	}

	it.effect("takes every write in the repository that holds both", () =>
		withDir("okfit-reach-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "."\n', "infra/okfit.toml": CEILING });
				initRepo(dir);
				const [entry] = (yield* setAt(dir)).bundles;
				assert.isUndefined(yield* refusalOf(entry as BundleEntry, join(dir, "infra/new.md")));
			}),
		),
	);
});

describe("a config that changes between the set's resolution and the write", () => {
	it.effect("is read again, so a key added since holds the write", () =>
		withDir("okfit-reach-", (dir) =>
			Effect.gen(function* () {
				yield* nested(dir, '[bundles.infra]\npath = "kb/infra"\n', OPEN);
				const entry = entryNamed(yield* setAt(dir), "infra");
				const file = join(dir, "kb/infra/new.md");
				assert.isUndefined(yield* refusalOf(entry, file));
				yield* writeTree(dir, { "kb/infra/okfit.toml": CEILING });
				const refused = yield* refusalOf(entry, file);
				assert.deepStrictEqual([refused?.ceiling, refused?.ceilingRoot], ["declared", undefined]);
			}),
		),
	);
});

describe("one bundle's config that cannot be read", () => {
	for (const [name, plant] of [
		["without read permission", (file: string) => chmod(file, 0)],
		["with a directory in its place", (file: string) => rm(file).then(() => mkdir(file))],
		["with a FIFO in its place", (file: string) => rm(file).then(() => void execFileSync("mkfifo", [file]))],
		["with a link to nothing in its place", (file: string) => rm(file).then(() => symlink("/none/such", file))],
	] as const) {
		it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
			`${name} is that bundle's finding, and the others keep working`,
			() =>
				withDir("okfit-reach-", (dir) =>
					Effect.gen(function* () {
						yield* nested(dir, '[bundles.infra]\npath = "kb/infra"\n[bundles.open]\npath = "kb/open"\n', OPEN);
						const file = join(dir, "kb/infra/okfit.toml");
						yield* Effect.promise(() => plant(file));
						const set = yield* setAt(dir).pipe(
							Effect.ensuring(Effect.promise(() => chmod(file, 0o755).catch(() => undefined))),
						);
						const infra = entryNamed(set, "infra");
						assert.deepStrictEqual([infra.state, infra.access, infra.ceiling], ["invalid", "read", "unread"]);
						assert.deepStrictEqual(
							infra.issues.map(({ code, file: at }) => [code, at]),
							[["bundle-config-invalid", file]],
						);
						const open = entryNamed(set, "open");
						assert.deepStrictEqual([open.state, open.access], ["present", "read-write"]);
						const { message } = yield* Effect.flip(assertWritable(infra));
						assert.include(message, "whether this project may write it is not known");
						assert.notInclude(message, "cannot raise");
					}),
				),
		);
	}
});

describe("another spelling of a path on a disk that finds a name in any case", () => {
	it.effect("does not make one directory two bundles", (context) =>
		withDir("okfit-reach-", (dir) =>
			Effect.gen(function* () {
				yield* nested(dir, '[bundle]\npath = "KB/infra"\nname = "mine"\n[bundles.infra]\npath = "kb/infra"\n', CEILING);
				if (!foldsCase(dir)) return context.skip();
				const failed = yield* Effect.flip(setAt(dir));
				assert.include(String(failed), "bundles share one directory");
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "KB/infra/sub"\n[bundles.infra]\npath = "kb/infra"\n',
				});
				assert.include(String(yield* Effect.flip(setAt(dir))), "bundles may not be nested");
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "KB/infra"\n' });
				assert.strictEqual(entryNamed(yield* setAt(dir), "infra").access, "read");
			}),
		),
	);

	it.effect("does not make the owner's repository another one", (context) =>
		withDir("okfit-reach-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"home/okfit.toml": '[bundle]\npath = "infra"\naccess = "read"\n',
					"home/infra/okfit.toml": CEILING,
				});
				initRepo(join(dir, "home"));
				if (!foldsCase(join(dir, "home"))) return context.skip();
				yield* writeTree(dir, { "home/okfit.toml": `[bundle]\npath = "${join(dir, "home/infra")}"\n` });
				const entry = entryNamed(yield* setAt(join(dir, "HOME")), "infra");
				assert.strictEqual(entry.access, "read-write");
			}),
		),
	);
});

describe("ceilingOver, which okfit init asks", () => {
	const over = (dir: string, config: Omit<OkfitConfig, "extensions">, bundle: string) =>
		ceilingOver({ projectRoot: dir, declared: { extensions: {}, ...config }, bundleRoot: join(dir, bundle) }).pipe(
			Effect.map(Option.map(({ ceiling }) => ceiling)),
			Effect.provide(TestPlatform),
		);

	it.effect("follows a link into the bundle and any spelling of its path", () =>
		withDir("okfit-reach-", (dir) =>
			Effect.gen(function* () {
				yield* nested(dir, OPEN, CEILING);
				yield* Effect.promise(() => symlink(join(dir, "kb/infra"), join(dir, "whole")));
				yield* Effect.promise(() => symlink(join(dir, "kb/infra/sub"), join(dir, "part")));
				for (const target of ["kb/infra", "kb/infra/a/b", "whole", "whole/new", "part/new"]) {
					assert.deepStrictEqual(yield* over(dir, {}, target), Option.some("declared"), target);
				}
				assert.deepStrictEqual(yield* over(dir, {}, "kb/open/new"), Option.none());
				yield* Effect.promise(() => rm(join(dir, "kb/.git"), { recursive: true }));
				const table = { bundles: { infra: { path: "kb/infra" } } };
				const targets = ["part/new", ...(foldsCase(dir) ? ["KB/infra/new"] : [])];
				for (const target of targets) {
					assert.deepStrictEqual(yield* over(dir, table, target), Option.some("declared"), target);
				}
			}),
		),
	);

	it.effect("does not obey a config whose bundle is at another path", () =>
		withDir("okfit-reach-", (dir) =>
			Effect.gen(function* () {
				yield* nested(dir, OPEN, OPEN);
				yield* writeTree(dir, { "kb/okfit.toml": '[bundle]\npath = "okf"\naccess = "read"\n' });
				assert.deepStrictEqual(yield* over(dir, {}, "kb/fresh"), Option.none());
			}),
		),
	);

	it.effect("reads no config of the project's own", () =>
		withDir("okfit-reach-", (dir) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				yield* writeTree(dir, { "okfit.toml": CEILING });
				yield* fs.makeDirectory(join(dir, "okf"));
				assert.deepStrictEqual(yield* over(dir, {}, "okf"), Option.none());
			}).pipe(Effect.provide(TestPlatform)),
		),
	);
});
