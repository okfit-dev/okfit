// A declared checkout of a code repository gives that repository's own bundle, found through its project config: which
// config is taken, what the bundle is called, that nobody may write it from here, and what is said when there is none.

import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Result } from "effect";
import { assertWritable, readOnlyNames } from "../../src/config/access.js";
import { withDir } from "../utils/git.js";
import { loadsOf, manifestText, moduleText, uniqueKey } from "../utils/profileReload.js";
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

	it.effect("a listed directory with an okfit.toml of its own keeps its access, as before", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"app/okfit.toml": checkout("lib", 'bundles = ["okf"]\naccess = "read-write"\n'),
					...repository("lib"),
					"lib/okf/okfit.toml": '[bundle]\npath = "."\n',
				});
				const entry = entryNamed(yield* setAt(join(dir, "app")), "okf");
				assert.isUndefined(entry.repositoryBundle);
				assert.strictEqual(entry.access, "read-write");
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

	it.effect("a [bundles] table over a directory with its own okfit.toml keeps what it said before", () =>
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
					[["mine", "read-write", false]],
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

	it.effect("the code of its profile does not run while the checkout is untrusted", () =>
		withDir("okfit-project-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, {
					"app/okfit.toml": `${checkout("lib")}[profiles]\nallow_code = true\n`,
					...repository("lib", ".config/okfit.toml", '[bundle]\npath = "okf"\nprofile = { path = "profile" }\n'),
					"lib/profile/okfit-profile.toml": manifestText(),
					"lib/profile/checks.js": moduleText(key),
				});
				const entry = entryNamed(yield* setAt(join(dir, "app")), "lib");
				assert.strictEqual(entry.state, "present");
				assert.strictEqual(loadsOf(key), 0);
				assert.strictEqual(entry.held?.reason, "checkout", JSON.stringify(entry.issues));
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
