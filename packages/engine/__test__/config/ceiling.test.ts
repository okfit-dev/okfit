import { realpathSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { OkfitConfig } from "@okfit/core";
import { Effect, Option } from "effect";
import { assertWritable, readOnlyNames, writableOf } from "../../src/config/access.js";
import { ceilingOver } from "../../src/config/set.js";
import { bundleRows } from "../../src/render/bundleRows.js";
import { initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { entryNamed, makeDirs, recordedSetAt, setAt, touching, writeTree } from "../utils/set.js";

// A bundle's own config may make it read-only (`[bundle] access = "read"` in the okfit.toml at its root). It binds every
// project that mounts the bundle and never the repository that holds it, and a config that cannot be read counts as one.

const OPEN = '[bundle]\npath = "."\n';
const CEILING = '[bundle]\npath = "."\naccess = "read"\n';
const BROKEN = "this = is = not toml\n";
const INDEX = "# Index\n";
const checkout = (access: string, rest = 'bundles = ["infra"]\n') =>
	`[checkouts.kb]\nrepo = "acme/kb"\npath = "mounts/kb"\naccess = "${access}"\n${rest}`;

const mounted = (config: string, bundle: string) => ({
	"okfit.toml": config,
	"mounts/kb/infra/okfit.toml": bundle,
	"mounts/kb/infra/index.md": INDEX,
});

describe("a mounted bundle's own ceiling", () => {
	for (const [name, config] of [
		["a read-write checkout", checkout("read-write")],
		[
			"a read-write checkout and table",
			`${checkout("read-write")}[bundles.infra]\npath = "mounts/kb/infra"\naccess = "read-write"\n`,
		],
		["a table alone", '[bundles.infra]\npath = "mounts/kb/infra"\naccess = "read-write"\n'],
	] as const) {
		it.effect(`narrows ${name}, and the refusal names the bundle's own config alone`, () =>
			withDir("okfit-ceiling-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, mounted(config, OPEN));
					const control = entryNamed(yield* setAt(dir), "infra");
					assert.strictEqual(control.access, "read-write");
					assert.isUndefined(control.ceiling);

					yield* writeTree(dir, mounted(config, CEILING));
					const entry = entryNamed(yield* setAt(dir), "infra");
					assert.strictEqual(entry.state, "present");
					assert.strictEqual(entry.access, "read");
					assert.strictEqual(entry.ceiling, "declared");
					assert.deepStrictEqual(readOnlyNames(entry), ["okfit.toml"]);
					assert.deepStrictEqual(writableOf([entry]).writable, []);
					const error = yield* Effect.flip(assertWritable(entry));
					assert.strictEqual(
						error.message,
						'Bundle "infra" is read-only in this repository. Its own okfit.toml sets access = "read" under [bundle], which a project that mounts it cannot raise.',
					);
				}),
			),
		);
	}

	it.effect("and a read checkout are both named, and so are a table and the ceiling", () =>
		withDir("okfit-ceiling-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, mounted(checkout("read"), CEILING));
				const both = entryNamed(yield* setAt(dir), "infra");
				assert.deepStrictEqual(readOnlyNames(both), ["kb", "okfit.toml"]);
				const error = yield* Effect.flip(assertWritable(both));
				assert.include(error.message, 'It comes from checkout "kb".');
				assert.include(error.message, "Its own okfit.toml sets");

				const table = '[bundles.infra]\npath = "mounts/kb/infra"\naccess = "read"\n';
				yield* writeTree(dir, mounted(table, CEILING));
				const narrowed = entryNamed(yield* setAt(dir), "infra");
				assert.deepStrictEqual(readOnlyNames(narrowed), ["[bundles.infra]", "okfit.toml"]);
				const refused = yield* Effect.flip(assertWritable(narrowed));
				assert.include(refused.message, "under [bundles.infra] in the config.");
				assert.include(refused.message, "Its own okfit.toml sets");
			}),
		),
	);

	it.effect("is told in the rows a front end lists, from the config already read", () =>
		withDir("okfit-ceiling-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "mounts/kb/infra/okfit.toml");
				yield* writeTree(dir, mounted(checkout("read-write"), OPEN));
				const control = touching((yield* recordedSetAt(dir)).calls, file);
				yield* writeTree(dir, mounted(checkout("read-write"), CEILING));
				const { set, calls } = yield* recordedSetAt(dir);
				assert.isAbove(control.length, 0);
				assert.deepStrictEqual(touching(calls, file), control);
				const [row] = yield* bundleRows(set).pipe(Effect.provide(TestPlatform));
				assert.strictEqual(row?.access, "read");
				assert.deepStrictEqual(row?.read_only_by, ["okfit.toml"]);
			}),
		),
	);

	it.effect("is its own file's word, so another value is a config that does not decode", () =>
		withDir("okfit-ceiling-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, mounted(checkout("read-write"), '[bundle]\npath = "."\naccess = "read-write"\n'));
				const entry = entryNamed(yield* setAt(dir), "infra");
				assert.strictEqual(entry.state, "invalid");
				assert.include(entry.issues[0]?.message ?? "", "access");
				assert.strictEqual(entry.access, "read");
			}),
		),
	);
});

describe("a mounted bundle whose own config cannot be read is held read-only", () => {
	it.effect("one that does not decode", () =>
		withDir("okfit-ceiling-", (dir) =>
			Effect.gen(function* () {
				for (const config of [checkout("read-write"), '[bundles.infra]\npath = "mounts/kb/infra"\n']) {
					yield* writeTree(dir, mounted(config, BROKEN));
					const entry = entryNamed(yield* setAt(dir), "infra");
					assert.strictEqual(entry.state, "invalid");
					assert.strictEqual(entry.access, "read");
					assert.strictEqual(entry.ceiling, "unread");
					const error = yield* Effect.flip(assertWritable(entry));
					assert.include(error.message, "Its own okfit.toml could not be read");
				}
			}),
		),
	);

	it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)("one without read permission", () =>
		withDir("okfit-ceiling-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, mounted(checkout("read-write"), OPEN));
				const file = join(dir, "mounts/kb/infra/okfit.toml");
				yield* Effect.promise(() => chmod(file, 0));
				const entry = entryNamed(
					yield* setAt(dir).pipe(Effect.ensuring(Effect.promise(() => chmod(file, 0o644)))),
					"infra",
				);
				assert.strictEqual(entry.state, "invalid");
				assert.deepStrictEqual([entry.access, entry.ceiling], ["read", "unread"]);
			}),
		),
	);

	it.effect("one that is not there says nothing, so its declared access stands", () =>
		withDir("okfit-ceiling-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": checkout("read-write"), "mounts/kb/infra/index.md": INDEX });
				const entry = entryNamed(yield* setAt(dir), "infra");
				assert.strictEqual(entry.state, "not-mounted");
				assert.strictEqual(entry.access, "read-write");
			}),
		),
	);
});

describe("the repository that holds the bundle", () => {
	it.effect("writes its own [bundle], whichever of its config files says the key", () =>
		withDir("okfit-ceiling-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": CEILING, "index.md": INDEX });
				const root = yield* setAt(dir);
				assert.strictEqual(root.bundles[0]?.access, "read-write");
				assert.isUndefined(root.bundles[0]?.ceiling);
				assert.deepStrictEqual(root.issues, []);

				// A repository that governs its bundle from its root and gives it an okfit.toml for those that mount it.
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n',
					"okf/okfit.toml": CEILING,
					"okf/index.md": INDEX,
				});
				assert.strictEqual(entryNamed(yield* setAt(dir), "okf").access, "read-write");
			}),
		),
	);

	it.effect("writes a bundle it discovers, one with a broken config included", () =>
		withDir("okfit-ceiling-", (dir) =>
			Effect.gen(function* () {
				initRepo(dir);
				yield* writeTree(dir, {
					"okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
					"infra/okfit.toml": CEILING,
					"broken/okfit.toml": BROKEN,
				});
				const set = yield* setAt(dir);
				assert.strictEqual(entryNamed(set, "infra").access, "read-write");
				assert.strictEqual(entryNamed(set, "broken").state, "invalid");
				assert.strictEqual(entryNamed(set, "broken").access, "read-write");
			}),
		),
	);

	it.effect(
		"writes from a root inside the checkout, where the same bundle is read-only from the project around it",
		() =>
			withDir("okfit-ceiling-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						...mounted(checkout("read-write", ""), CEILING),
						"mounts/kb/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
					});
					assert.strictEqual(entryNamed(yield* setAt(dir), "infra").access, "read");
					assert.strictEqual(entryNamed(yield* setAt(join(dir, "mounts/kb")), "infra").access, "read-write");
					assert.strictEqual((yield* setAt(join(dir, "mounts/kb/infra"))).bundles[0]?.access, "read-write");
				}),
			),
	);
});

describe("a project cannot get round the ceiling by calling another repository's bundle its own", () => {
	it.effect("[bundle] path into a checkout", () =>
		withDir("okfit-ceiling-", (dir) =>
			Effect.gen(function* () {
				const config = `[bundle]\npath = "mounts/kb/infra"\n${checkout("read-write", "bundles = []\n")}`;
				yield* writeTree(dir, mounted(config, OPEN));
				assert.strictEqual(entryNamed(yield* setAt(dir), "infra").access, "read-write");
				yield* writeTree(dir, mounted(config, CEILING));
				const own = entryNamed(yield* setAt(dir), "infra");
				assert.deepStrictEqual([own.access, own.ceiling], ["read", "declared"]);
				yield* writeTree(dir, mounted(config, BROKEN));
				const unread = entryNamed(yield* setAt(dir), "infra");
				assert.deepStrictEqual([unread.access, unread.ceiling], ["read", "unread"]);
			}),
		),
	);

	it.effect("[bundle] and [bundle_set] into a repository nested in the project's", () =>
		withDir("okfit-ceiling-", (dir) =>
			Effect.gen(function* () {
				yield* makeDirs(dir, ["clones/kb"]);
				initRepo(dir);
				initRepo(join(dir, "clones/kb"));
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "clones/kb/infra"\n',
					"clones/kb/infra/okfit.toml": CEILING,
				});
				assert.strictEqual(entryNamed(yield* setAt(dir), "infra").access, "read");
				yield* writeTree(dir, { "okfit.toml": '[bundle_set]\ndiscover = ["clones/*/*/okfit.toml"]\n' });
				assert.strictEqual(entryNamed(yield* setAt(dir), "infra").access, "read");
			}),
		),
	);
});

describe("the key where no project that mounts the bundle reads it", () => {
	it.effect("is named with the file it belongs in, and changes nothing", () =>
		withDir("okfit-ceiling-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "okf"\naccess = "read"\n', "okf/index.md": INDEX });
				const set = yield* setAt(dir);
				assert.strictEqual(entryNamed(set, "okf").access, "read-write");
				assert.deepStrictEqual(
					set.issues.map((issue) => [issue.code, issue.severity, issue.file]),
					[["config-misplaced-key", "warning", join(dir, "okfit.toml")]],
				);
				assert.include(set.issues[0]?.message ?? "", join(dir, "okf/okfit.toml"));

				yield* writeTree(dir, { "okfit.toml": OPEN, "okfit.local.toml": '[bundle]\naccess = "read"\n' });
				const local = yield* setAt(dir);
				assert.strictEqual(local.bundles[0]?.access, "read-write");
				assert.deepStrictEqual(
					local.issues.map((issue) => issue.file),
					[join(dir, "okfit.local.toml")],
				);
			}),
		),
	);
});

describe("ceilingOver, for a writer that builds no set", () => {
	const over = (dir: string, config: OkfitConfig, bundle: string) =>
		ceilingOver({ projectRoot: dir, declared: config, bundleRoot: join(dir, bundle) }).pipe(
			Effect.provide(TestPlatform),
		);

	it.effect("holds a bundle the project mounts and what lies under it, and not one of its own", () =>
		withDir("okfit-ceiling-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "kb/infra/okfit.toml": CEILING, "own/okfit.toml": CEILING, "own/index.md": INDEX });
				const table: OkfitConfig = { extensions: {}, bundles: { infra: { path: "kb/infra" } } };
				const root = realpathSync(join(dir, "kb/infra"));
				assert.deepStrictEqual(
					yield* over(dir, table, "kb/infra"),
					Option.some({ root, ceiling: "declared" as const }),
				);
				assert.deepStrictEqual(
					yield* over(dir, table, "kb/infra/new"),
					Option.some({ root, ceiling: "declared" as const }),
				);
				assert.deepStrictEqual(yield* over(dir, table, "own"), Option.none());
				const checkouts: OkfitConfig = {
					extensions: {},
					checkouts: { kb: { repo: "acme/kb", path: "kb", access: "read-write" } },
				};
				assert.isTrue(Option.isSome(yield* over(dir, checkouts, "kb/infra")));
				assert.isTrue(Option.isNone(yield* over(join(dir, "kb/infra"), { extensions: {} }, "")));
				yield* writeTree(dir, { "kb/infra/okfit.toml": BROKEN });
				assert.deepStrictEqual(yield* over(dir, table, "kb/infra"), Option.some({ root, ceiling: "unread" as const }));
			}),
		),
	);
});
