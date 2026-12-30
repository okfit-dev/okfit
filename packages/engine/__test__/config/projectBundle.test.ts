// A declared checkout of a code repository gives that repository's own bundle, found through its project config: which
// config is taken, what the bundle is called, that nobody may write it from here, and what is said when there is none.

import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Result } from "effect";
import { assertWritable, readOnlyNames } from "../../src/config/access.js";
import { withDir } from "../utils/git.js";
import { firstPlugin, loadsOf, pluginModule, uniqueKey } from "../utils/plugins.js";
import { entryNamed, makeDirs, recordedSetAt, setAt, touching, writeTree } from "../utils/set.js";

const OWN = '[bundle]\npath = "okf"\n';
const checkout = (name: string, extra = "") =>
	`[checkouts.${name}]\nrepo = "acme/${name}"\npath = "../${name}"\n${extra}`;
const concept = "---\ntype: Module\ntitle: One\n---\n# One\n";
/** A code repository named `name` whose project config is at `file`. */
const repository = (name: string, file = ".config/okfit.toml", config = OWN) => ({
	[`${name}/${file}`]: config,
	[`${name}/okf/one.md`]: concept,
	[`${name}/src/main.ts`]: "export {};\n",
});
/** The calls that read, list or stat `target`: looking a link's target up (`lstat`) opens nothing. */
const opened = (calls: ReadonlyArray<string>, target: string) =>
	touching(calls, target).filter((call) => !/^(lstat|realPath|readLink) /.test(call));
const names = (set: { readonly bundles: ReadonlyArray<{ readonly name: string }> }) => set.bundles.map((b) => b.name);

describe("the config a checkout's bundle is found through", () => {
	for (const file of [".okfit.toml", "okfit.toml", ".config/okfit.toml"]) {
		it.effect(`finds it at ${file}, governed from the repository's directory`, () =>
			withDir("okfit-project-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"app/okfit.toml": `${OWN}${checkout("effected")}`,
						"app/okf/a.md": concept,
						...repository("effected", file, `${OWN}[types.Widget]\ndescription = "A widget."\n`),
					});
					const set = yield* setAt(join(dir, "app"));
					const entry = entryNamed(set, "effected");
					assert.strictEqual(entry.state, "present");
					assert.strictEqual(entry.root, join(dir, "effected", "okf"));
					assert.strictEqual(entry.projectRoot, join(dir, "effected"));
					assert.strictEqual(entry.configPath, join(dir, "effected", file));
					assert.strictEqual(entry.repositoryBundle, true);
					assert.strictEqual(entry.access, "read");
					assert.isDefined(entry.config.types?.Widget);
					assert.deepStrictEqual(entry.issues, []);
					assert.deepStrictEqual(set.issues, []);
				}),
			),
		);
	}

	it.effect("takes the first of the names, as the repository itself does", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib"),
					...repository("lib"),
					"lib/.okfit.toml": '[bundle]\nname = "first"\npath = "okf"\n',
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(names(set), ["first"]);
				assert.strictEqual(set.bundles[0]?.configPath, join(dir, "lib", ".okfit.toml"));
			}),
		),
	);

	it.effect("a root okfit.toml with [bundle_set] still makes it a knowledge repository", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib"),
					...repository("lib"),
					"lib/okfit.toml": `${OWN}[bundle_set]\ndiscover = ["*/okfit.toml"]\n`,
					"lib/kit/okfit.toml": '[bundle]\npath = "."\n',
					"lib/kit/one.md": concept,
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(names(set), ["kit"]);
				assert.isUndefined(set.bundles[0]?.repositoryBundle);
			}),
		),
	);

	for (const file of [".okfit.toml", ".config/okfit.toml"]) {
		it.effect(`${file} with [bundle_set] and [contribute] makes it a knowledge repository`, () =>
			withDir("okfit-project-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"app/okfit.toml": `${checkout("kb")}access = "read-write"\n`,
						[`kb/${file}`]: '[bundle_set]\ndiscover = ["*/okfit.toml"]\n[contribute]\nflow = "pull-request"\n',
						"kb/tooling/okfit.toml": '[bundle]\npath = "."\n',
						"kb/tooling/one.md": concept,
						"kb/website/okfit.toml": '[bundle]\npath = "."\n',
						"kb/website/one.md": concept,
					});
					const set = yield* setAt(join(dir, "app"));
					assert.deepStrictEqual(names(set), ["tooling", "website"]);
					for (const entry of set.bundles) {
						assert.strictEqual(entry.access, "read-write", entry.name);
						assert.isUndefined(entry.repositoryBundle, entry.name);
						assert.strictEqual(entry.root, join(dir, "kb", entry.name));
					}
					assert.strictEqual(
						set.checkouts[0] && Option.getOrUndefined(set.checkouts[0].contribute)?.flow,
						"pull-request",
					);
					assert.deepStrictEqual(set.issues, []);
				}),
			),
		);
	}

	it.effect("one there without [contribute], or with a [bundle] of its own, is still a code repository's", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				const discover = '[bundle_set]\ndiscover = ["*/okfit.toml"]\n';
				const contribute = '[contribute]\nflow = "pull-request"\n';
				yield* writeTree(dir, {
					"app/okfit.toml": `${checkout("quiet", 'access = "read-write"\n')}${checkout("own", 'access = "read-write"\n')}`,
					...repository("quiet", ".config/okfit.toml", discover),
					"quiet/found/okfit.toml": '[bundle]\npath = "."\n',
					...repository("own", ".config/okfit.toml", `${OWN}${discover}${contribute}`),
					"own/found/okfit.toml": '[bundle]\npath = "."\n',
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(names(set), ["own"]);
				assert.strictEqual(entryNamed(set, "own").access, "read");
				assert.isTrue(set.checkouts.every((each) => Option.isNone(each.contribute)));
			}),
		),
	);

	it.effect("bundles = [] takes nothing and says nothing", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib", "bundles = []\n"),
					...repository("lib", ".config/okfit.toml", "not toml ["),
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(names(set), []);
				assert.deepStrictEqual(set.issues, []);
				assert.isUndefined(set.checkouts[0]?.noBundles);
			}),
		),
	);

	it.effect("ignores the keys that belong at home without a word, and never reads its local file", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib"),
					...repository(
						"lib",
						".config/okfit.toml",
						`repo = "acme/lib"\n${OWN}[checkouts.deep]\nrepo = "acme/deep"\npath = "../deep"\n[profiles]\nallow_code = true\n[submit]\nsign = true\n[markdown]\nfiles = ["*.md"]\nexclude = ["x.md"]\n[references.self]\nrepo = "acme/lib"\n[references.deep]\nrepo = "acme/deep"\n`,
					),
					"lib/.config/okfit.local.toml": '[bundle]\nname = "local-name"\n',
					...repository("deep"),
				});
				const { set, calls } = yield* recordedSetAt(join(dir, "app"));
				assert.deepStrictEqual(names(set), ["lib"]);
				const [entry] = set.bundles;
				assert.deepStrictEqual(entry?.issues, []);
				assert.isUndefined(entry?.config.checkouts);
				assert.isUndefined(entry?.config.markdown?.files);
				assert.deepStrictEqual(entry?.references.get("self")?.local, Option.some(join(dir, "lib")));
				assert.deepStrictEqual(entry?.references.get("deep")?.local, Option.none());
				assert.deepStrictEqual(touching(calls, join(dir, "deep")), []);
				assert.deepStrictEqual(
					calls.filter((call) => call.includes("local.toml") && call.includes("/lib/")),
					[],
				);
			}),
		),
	);

	it.effect("a bundle with an okfit.toml of its own is governed by that, and is still the repository's", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib", 'access = "read-write"\n'),
					...repository("lib"),
					"lib/okf/okfit.toml": '[bundle]\npath = "."\n',
				});
				const set = yield* setAt(join(dir, "app"));
				const entry = entryNamed(set, "lib");
				assert.strictEqual(entry.configPath, join(dir, "lib", "okf", "okfit.toml"));
				assert.strictEqual(entry.projectRoot, join(dir, "lib", "okf"));
				assert.strictEqual(entry.repositoryBundle, true);
				assert.strictEqual(entry.access, "read");
			}),
		),
	);
});

describe("what the bundle is called", () => {
	it.effect("two repositories with an unnamed okf/ sit side by side under their checkouts' names", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": `${OWN}${checkout("lib")}${checkout("kit")}`,
					"app/okf/a.md": concept,
					...repository("lib"),
					...repository("kit"),
				});
				assert.deepStrictEqual(names(yield* setAt(join(dir, "app"))), ["okf", "lib", "kit"]);
			}),
		),
	);

	it.effect("two that call it the same: the second takes its checkout's name", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				const named = '[bundle]\nname = "docs"\npath = "okf"\n';
				yield* writeTree(dir, {
					"app/okfit.toml": `${checkout("lib")}${checkout("kit")}`,
					...repository("lib", ".config/okfit.toml", named),
					...repository("kit", ".config/okfit.toml", named),
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(names(set), ["docs", "kit"]);
				assert.deepStrictEqual(set.issues, []);
			}),
		),
	);

	it.effect("a name nobody is left to take leaves the bundle out and says why, and the project still works", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": `[bundle]\nname = "lib"\npath = "okf"\n${checkout("lib")}`,
					"app/okf/a.md": concept,
					...repository("lib"),
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(names(set), ["lib"]);
				assert.isUndefined(set.bundles[0]?.repositoryBundle);
				assert.include(set.checkouts[0]?.noBundles ?? "", 'another bundle is called "lib"');
			}),
		),
	);

	it.effect("a listed name finds it by its name or by its directory, and wins", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": `${checkout("lib", 'bundles = ["okf"]\n')}${checkout("kit", 'bundles = ["kit", "other"]\n')}`,
					...repository("lib"),
					...repository("kit"),
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(
					set.bundles.map((b) => [b.name, b.state, b.repositoryBundle ?? false]),
					[
						["okf", "present", true],
						["kit", "present", true],
						["other", "not-mounted", false],
					],
				);
			}),
		),
	);

	it.effect("a listed directory with an okfit.toml of its own is still the repository's when its config names it", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib", 'bundles = ["okf"]\naccess = "read-write"\n'),
					...repository("lib"),
					"lib/okf/okfit.toml": '[bundle]\npath = "."\n',
				});
				const entry = entryNamed(yield* setAt(join(dir, "app")), "okf");
				assert.strictEqual(entry.configPath, join(dir, "lib", "okf", "okfit.toml"));
				assert.strictEqual(entry.repositoryBundle, true);
				assert.strictEqual(entry.access, "read");
			}),
		),
	);

	it.effect("a [bundles] table at the same directory names it", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": `[bundles.mine]\npath = "../lib/okf"\n${checkout("lib")}`,
					...repository("lib"),
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(names(set), ["mine"]);
				assert.strictEqual(set.bundles[0]?.repositoryBundle, true);
				assert.strictEqual(set.bundles[0]?.configPath, join(dir, "lib", ".config", "okfit.toml"));
			}),
		),
	);

	it.effect("a [bundles] table over a directory with its own okfit.toml does not open it either", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": `[bundles.mine]\npath = "../lib/okf"\n${checkout("lib", 'access = "read-write"\n')}`,
					...repository("lib"),
					"lib/okf/okfit.toml": '[bundle]\npath = "."\n',
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(
					set.bundles.map((b) => [b.name, b.access, b.repositoryBundle ?? false]),
					[["mine", "read", true]],
				);
			}),
		),
	);

	it.effect("one that would nest with the project's own bundle is left out, not an impossible set", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": `${OWN}[checkouts.lib]\nrepo = "acme/lib"\npath = "okf/lib"\n`,
					"app/okf/a.md": concept,
					...Object.fromEntries(Object.entries(repository("lib")).map(([file, text]) => [`app/okf/${file}`, text])),
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(names(set), ["okf"]);
				assert.include(set.checkouts[0]?.noBundles ?? "", 'lies inside bundle "okf"');
			}),
		),
	);

	it.effect("a repository that is one bundle, its okfit.toml at the bundle's root, keeps the access of a table", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": `[bundles.vault]\npath = "../vault"\n${checkout("vault", 'access = "read-write"\n')}`,
					"vault/okfit.toml": '[bundle]\npath = "."\n',
					"vault/a.md": concept,
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(
					set.bundles.map((b) => [b.name, b.state, b.access, b.repositoryBundle ?? false]),
					[["vault", "present", "read-write", false]],
				);
				assert.deepStrictEqual(set.issues, []);
				assert.isUndefined(set.checkouts[0]?.codeRepository);
				assert.isUndefined(set.checkouts[0]?.noBundles);
			}),
		),
	);

	it.effect("a config that names one of the project's own bundles does not take it over", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": `[bundles.notes]\npath = "notes"\n${checkout("lib")}`,
					"app/notes/okfit.toml": '[bundle]\npath = "."\n',
					"app/notes/a.md": concept,
					...repository("lib", ".config/okfit.toml", '[bundle]\nname = "notes"\npath = "../app/notes"\n'),
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(
					set.bundles.map((b) => [b.name, b.state, b.access, b.repositoryBundle ?? false]),
					[
						["notes", "present", "read-write", false],
						["lib", "invalid", "read", true],
					],
				);
			}),
		),
	);

	for (const [what, bundles] of [
		["with no list", ""],
		["beside another listed one", 'bundles = ["docs"]\n'],
		["with bundles = []", "bundles = []\n"],
	] as const) {
		it.effect(`a [bundles] table does not open it ${what}`, () =>
			withDir("okfit-project-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"app/okfit.toml": `[bundles.mine]\npath = "../lib/okf"\n${checkout("lib", `${bundles}access = "read-write"\n`)}`,
						...repository("lib"),
						"lib/okf/okfit.toml": '[bundle]\npath = "."\n',
						"lib/docs/okfit.toml": '[bundle]\npath = "."\n',
						"lib/docs/b.md": concept,
					});
					const set = yield* setAt(join(dir, "app"));
					const mine = entryNamed(set, "mine");
					assert.deepStrictEqual([mine.state, mine.access, mine.repositoryBundle], ["present", "read", true]);
					const docs = set.bundles.find((b) => b.name === "docs");
					assert.strictEqual(docs?.access, bundles.includes("docs") ? "read-write" : undefined);
					assert.strictEqual(set.checkouts[0]?.codeRepository, docs === undefined ? true : undefined);
				}),
			),
		);
	}

	it.effect(
		"the project's own [bundle] on a code repository's bundle is read-only, and still the project's to check",
		() =>
			withDir("okfit-project-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"app/okfit.toml": `[bundle]\npath = "../lib/okf"\n${checkout("lib", 'access = "read-write"\n')}`,
						...repository("lib"),
					});
					const set = yield* setAt(join(dir, "app"));
					assert.deepStrictEqual(
						set.bundles.map((b) => [b.name, b.access, b.repositoryBundle, b.projectRoot]),
						[["okf", "read", true, join(dir, "app")]],
					);
				}),
			),
	);

	it.effect("a declared checkout's name is not another repository's to take", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": `${checkout("lib")}${checkout("kit")}`,
					...repository("lib", ".config/okfit.toml", '[bundle]\nname = "kit"\npath = "okf"\n'),
					...repository("kit"),
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(
					set.bundles.map((b) => [b.name, b.root]),
					[
						["lib", join(dir, "lib", "okf")],
						["kit", join(dir, "kit", "okf")],
					],
				);
			}),
		),
	);

	it.effect("a listed directory with a config of its own comes before the name the repository gives its bundle", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib", 'bundles = ["docs"]\n'),
					...repository("lib", ".config/okfit.toml", '[bundle]\nname = "docs"\npath = "okf"\n'),
					"lib/docs/okfit.toml": '[bundle]\npath = "."\n',
					"lib/docs/b.md": concept,
				});
				const docs = entryNamed(yield* setAt(join(dir, "app")), "docs");
				assert.strictEqual(docs.root, join(dir, "lib", "docs"));
				assert.isUndefined(docs.repositoryBundle);
			}),
		),
	);

	it.effect("a broken project config keeps the listed directories that have a config of their own, read-only", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib", 'bundles = ["docs", "okf"]\naccess = "read-write"\n'),
					...repository("lib", ".config/okfit.toml", "not toml ["),
					"lib/docs/okfit.toml": '[bundle]\npath = "."\n',
					"lib/docs/b.md": concept,
				});
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(
					set.bundles.map((b) => [b.name, b.state, b.access]),
					[["docs", "present", "read"]],
				);
				assert.isTrue(set.issues.some((issue) => issue.code === "bundle-config-invalid" && issue.severity === "error"));
			}),
		),
	);
});

describe("nobody writes it from here", () => {
	it.effect('access = "read-write" is refused, with a warning on the config that says it', () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib"),
					"app/okfit.local.toml": '[checkouts.lib]\naccess = "read-write"\n',
					...repository("lib"),
				});
				const set = yield* setAt(join(dir, "app"));
				const entry = entryNamed(set, "lib");
				assert.strictEqual(entry.access, "read");
				assert.deepStrictEqual(readOnlyNames(entry), ["code repository"]);
				assert.deepStrictEqual(
					set.issues.map((issue) => [issue.code, issue.severity, issue.file]),
					[["config-misplaced-key", "warning", join(dir, "app", "okfit.local.toml")]],
				);
				const refused = yield* Effect.result(assertWritable(entry));
				if (Result.isSuccess(refused)) return assert.fail("the write was let through");
				assert.include(refused.failure.message, "a code repository, which okfit never writes from another project");
			}),
		),
	);

	it.effect("a read checkout is named too, and gives no warning", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "app/okfit.toml": checkout("lib"), ...repository("lib") });
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(readOnlyNames(entryNamed(set, "lib")), ["lib", "code repository"]);
				assert.deepStrictEqual(set.issues, []);
			}),
		),
	);
});

describe("what a repository may not do", () => {
	it.effect("a config that links out is refused and nothing outside is opened", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib"),
					"lib/okf/one.md": concept,
					"outside/okfit.toml": OWN,
				});
				yield* Effect.promise(async () => {
					await mkdir(join(dir, "lib", ".config"));
					await symlink("../../outside/okfit.toml", join(dir, "lib", ".config", "okfit.toml"));
				});
				const { set, calls } = yield* recordedSetAt(join(dir, "app"));
				assert.deepStrictEqual(names(set), []);
				assert.deepStrictEqual(
					set.issues.map((issue) => [issue.code, issue.severity]),
					[["bundle-config-invalid", "error"]],
				);
				assert.include(set.issues[0]?.message ?? "", ".config/okfit.toml is a link that leaves the checkout");
				assert.deepStrictEqual(opened(calls, join(dir, "outside")), []);
			}),
		),
	);

	for (const [what, path] of [
		["climbs out", "../outside"],
		["is a link out", "okf"],
	] as const) {
		it.effect(`a bundle path that ${what} makes the bundle invalid and nothing outside is opened`, () =>
			withDir("okfit-project-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"app/okfit.toml": checkout("lib"),
						"lib/.config/okfit.toml": `[bundle]\npath = "${path}"\n`,
						"outside/leak.md": "leak\n",
					});
					if (path === "okf") yield* Effect.promise(() => symlink("../outside", join(dir, "lib", "okf")));
					const { set, calls } = yield* recordedSetAt(join(dir, "app"));
					const entry = entryNamed(set, "lib");
					assert.strictEqual(entry.state, "invalid");
					assert.strictEqual(entry.access, "read");
					assert.deepStrictEqual(
						entry.issues.map((issue) => [issue.code, issue.severity]),
						[["bundle-config-invalid", "error"]],
					);
					assert.deepStrictEqual(opened(calls, join(dir, "outside")), []);
				}),
			),
		);
	}

	it.effect("a config that does not parse, or is no file, is an error that names it", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": `${checkout("lib")}${checkout("kit")}`,
					...repository("lib", ".config/okfit.toml", "[bundle\n"),
					"kit/okf/one.md": concept,
				});
				yield* makeDirs(dir, ["kit/.config/okfit.toml"]);
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(names(set), []);
				assert.deepStrictEqual(
					set.issues.map((issue) => [issue.code, issue.file]),
					[
						["bundle-config-invalid", join(dir, "lib", ".config", "okfit.toml")],
						["bundle-config-invalid", join(dir, "kit", ".config", "okfit.toml")],
					],
				);
				for (const { bundlesProblem } of set.checkouts) assert.isDefined(bundlesProblem);
			}),
		),
	);

	it.effect("the plugin it declares does not run while the checkout is untrusted", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib"),
					...repository(
						"lib",
						".config/okfit.toml",
						'[bundle]\npath = "okf"\n[plugins.recipes]\npath = "tools/recipes.js"\n',
					),
					"lib/package.json": '{ "type": "module" }\n',
					"lib/tools/recipes.js": pluginModule("recipes", { key }),
				});
				const entry = entryNamed(yield* setAt(join(dir, "app")), "lib");
				assert.strictEqual(entry.state, "present");
				assert.strictEqual(loadsOf(key), 0);
				assert.include(firstPlugin(entry.composition).because, 'the checkout "lib" is not trusted');
			}),
		),
	);
});

describe("why a bundle is not there", () => {
	it.effect("each not-mounted entry says which case it is", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": `${OWN}[bundles.gone]\npath = "../gone"\n[bundles.bare]\npath = "../bare"\n[bundles.plain]\npath = "../plain"\n${checkout("knowledge", 'bundles = ["missing"]\n')}${checkout("fresh")}`,
					"plain/one.md": concept,
					"knowledge/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
					"knowledge/kit/okfit.toml": '[bundle]\npath = "."\n',
					"fresh/.config/okfit.toml": OWN,
				});
				yield* makeDirs(dir, ["bare"]);
				const set = yield* setAt(join(dir, "app"));
				assert.deepStrictEqual(
					set.bundles.map((b) => [b.name, b.state, b.absence]),
					[
						["okf", "not-mounted", "absent"],
						["gone", "not-mounted", "absent"],
						["bare", "not-mounted", "empty"],
						["plain", "not-mounted", "no-config"],
						["missing", "not-mounted", "not-discovered"],
						["fresh", "not-mounted", "absent"],
					],
				);
			}),
		),
	);

	it.effect("a present checkout that gives no bundle says so, one that is not there does not", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": `${checkout("code")}${checkout("typed")}${checkout("hollow")}${checkout("away")}`,
					"code/main.ts": "export {};\n",
					"typed/.config/okfit.toml": '[types.Widget]\ndescription = "A widget."\n',
					"hollow/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
				});
				const set = yield* setAt(join(dir, "app"));
				const said = set.checkouts.map((c) => c.noBundles);
				assert.include(said[0] ?? "", "looked for .okfit.toml, okfit.toml and .config/okfit.toml");
				assert.include(said[1] ?? "", ".config/okfit.toml has no [bundle] table");
				assert.include(said[2] ?? "", "[bundle_set] of its okfit.toml finds no bundle");
				assert.isUndefined(said[3]);
				assert.deepStrictEqual(set.issues, []);
			}),
		),
	);
});

describe("a mounted code repository's bundle with a config of its own, under a [bundles] table", () => {
	const table = '[bundles.docs]\npath = "../lib/okf"\n';
	const cases: ReadonlyArray<readonly [string, string, Record<string, string>]> = [
		[
			"whose root okfit.toml is broken",
			checkout("lib", 'access = "read-write"\n') + table,
			{ "lib/okfit.toml": "[bundle" },
		],
		[
			"whose repository leaves the path to the default",
			checkout("lib", 'access = "read-write"\n') + table,
			{ "lib/.config/okfit.toml": '[lint]\nbroken_links = "warn"\n' },
		],
		[
			"that the project's own discovery finds in a checkout it turned down",
			'[checkouts.lib]\nrepo = "acme/lib"\npath = "lib"\naccess = "read-write"\nbundles = []\n[bundle_set]\ndiscover = ["lib/*/okfit.toml"]\n',
			{ "app/lib/.config/okfit.toml": OWN, "app/lib/okf/okfit.toml": "", "app/lib/okf/one.md": concept },
		],
	];
	for (const [title, config, files] of cases) {
		it.effect(`one ${title} is read-only`, () =>
			withDir("okfit-project-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"app/okfit.toml": config,
						"lib/okf/okfit.toml": "",
						"lib/okf/one.md": concept,
						...files,
					});
					const set = yield* setAt(join(dir, "app"));
					assert.deepStrictEqual(
						set.bundles.map(({ state, access }) => [state, access]),
						[["present", "read"]],
					);
				}),
			),
		);
	}

	it.effect("a repository that leaves the path to the default gives its okf/ as at home", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib"),
					...repository("lib", ".config/okfit.toml", '[lint]\nbroken_links = "warn"\n'),
				});
				const entry = entryNamed(yield* setAt(join(dir, "app")), "lib");
				assert.deepStrictEqual([entry.root, entry.repositoryBundle], [join(dir, "lib", "okf"), true]);
			}),
		),
	);

	it.effect("a knowledge repository of one bundle keeps its access when the list says its name", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib", 'access = "read-write"\nbundles = ["vault"]\n'),
					"lib/okfit.toml": '[bundle]\nname = "vault"\npath = "."\n',
					"lib/one.md": concept,
				});
				const entry = entryNamed(yield* setAt(join(dir, "app")), "vault");
				assert.deepStrictEqual(
					[entry.state, entry.root, entry.access, entry.repositoryBundle],
					["present", join(dir, "lib"), "read-write", undefined],
				);
			}),
		),
	);
});
