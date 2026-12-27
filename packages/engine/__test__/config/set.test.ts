import { chmod, rm, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, Layer, Option } from "effect";
import { TestConsole } from "effect/testing";
import { chooseBundle } from "../../src/config/choose.js";
import { describeConfigCause } from "../../src/config/issues.js";
import type { BundleSetConfigError } from "../../src/config/set.js";
import { describesOwnBundle, resolveBundleSet, selectBundles } from "../../src/config/set.js";
import { commit, git, initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import {
	entryNamed,
	gitAnswering,
	makeDirs,
	recordedSetAt,
	resolvedAt,
	setAt,
	touching,
	tryResolvedAt,
	writeTree,
} from "../utils/set.js";

const OWN = '[bundle]\npath = "."\n';

describe("resolveBundleSet: the [bundle] entry", () => {
	it.effect("this repository's own shape yields exactly one entry named okf, present and read-write", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "okf"\n', "okf/index.md": "# x\n" });
				const set = yield* setAt(dir);
				assert.strictEqual(set.bundles.length, 1);
				const [entry] = set.bundles;
				assert.strictEqual(entry?.name, "okf");
				assert.strictEqual(entry?.state, "present");
				assert.strictEqual(entry?.access, "read-write");
				assert.strictEqual(entry?.declaredIn, "project");
				assert.strictEqual(entry?.root, join(dir, "okf"));
				assert.strictEqual(entry?.projectRoot, dir);
				assert.strictEqual(entry?.configPath, join(dir, "okfit.toml"));
				assert.deepStrictEqual(set.checkouts, []);
				assert.strictEqual(set.projectRoot, dir);
				assert.deepStrictEqual(
					set.sources.map((s) => s.path),
					[join(dir, "okfit.toml")],
				);
			}),
		),
	);

	it.effect("its name is bundle.name, else the base name of its path", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "docs/kb"\nname = "kb-main"\n',
					"docs/kb/index.md": "x",
				});
				assert.strictEqual((yield* setAt(dir)).bundles[0]?.name, "kb-main");
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "docs/kb"\n' });
				assert.strictEqual((yield* setAt(dir)).bundles[0]?.name, "kb");
			}),
		),
	);

	it.effect("is absent when bundles, checkouts or bundle_set is declared without a [bundle] table", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				for (const toml of [
					'[checkouts.cc]\nrepo = "o/n"\npath = "cc"\n',
					'[bundles.bb]\npath = "bb"\n',
					'[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
				]) {
					yield* writeTree(dir, { "okfit.toml": toml });
					assert.deepStrictEqual(
						(yield* setAt(dir)).bundles.map((b) => b.name).filter((n) => n === "okf"),
						[],
					);
				}
				// with a [bundle] table beside them it stays
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "okf"\n[bundles.bb]\npath = "bb"\n' });
				assert.deepStrictEqual(
					(yield* setAt(dir)).bundles.map((b) => b.name),
					["okf", "bb"],
				);
			}),
		),
	);

	it.effect("is not-mounted when its directory does not exist", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "okf"\n' });
				const set = yield* setAt(dir);
				assert.strictEqual(set.bundles[0]?.state, "not-mounted");
			}),
		),
	);
});

describe("describesOwnBundle", () => {
	it.effect("agrees with resolveBundleSet on every shape, the local overlay included", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				const cases: ReadonlyArray<readonly [Readonly<Record<string, string>>, boolean]> = [
					[{ "okfit.toml": '[bundle]\npath = "okf"\n' }, true],
					[{ "okfit.toml": '[bundle]\npath = "okf"\n[bundles.bb]\npath = "bb"\n' }, true],
					[{ "okfit.toml": '[bundles.bb]\npath = "bb"\n' }, false],
					[{ "okfit.toml": '[checkouts.cc]\nrepo = "o/n"\npath = "cc"\n' }, false],
					[{ "okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n' }, false],
					// a set declared only in the local overlay still describes no bundle of its own
					[{ "okfit.toml": 'profile = "none"\n', "okfit.local.toml": '[bundles.bb]\npath = "bb"\n' }, false],
					[{ "okfit.toml": '[bundles.bb]\npath = "bb"\n', "okfit.local.toml": '[bundle]\npath = "okf"\n' }, true],
				];
				for (const [tree, expected] of cases) {
					yield* writeTree(dir, { "okfit.local.toml": "", ...tree });
					assert.strictEqual(describesOwnBundle(yield* resolvedAt(dir)), expected, JSON.stringify(tree));
					const names = (yield* setAt(dir)).bundles.map((b) => b.name);
					assert.strictEqual(names.includes("okf"), expected, `set: ${JSON.stringify(tree)}`);
				}
			}),
		),
	);
});

describe("resolveBundleSet: declared bundles and discovery", () => {
	it.effect("[bundles.<n>] roots against the project root, with its own project root and governing config", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.shared]\npath = "../x/shared"\n[bundles.local]\npath = "loc"\n',
					"loc/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n[lint]\nmissing_index = "off"\n',
					"loc/index.md": "x",
				});
				const set = yield* setAt(dir);
				const loc = entryNamed(set, "local");
				assert.strictEqual(loc.root, join(dir, "loc"));
				assert.strictEqual(loc.projectRoot, join(dir, "loc"));
				assert.strictEqual(loc.state, "present");
				assert.strictEqual(loc.access, "read-write");
				assert.strictEqual(loc.profileName, "none");
				assert.strictEqual(loc.config.lint?.missing_index, "off");
				assert.strictEqual(loc.configPath, join(dir, "loc", "okfit.toml"));
				assert.strictEqual(entryNamed(set, "shared").root, join(dirname(dir), "x", "shared"));
			}),
		),
	);

	it.effect(
		"bundle_set.discover yields one entry per matching okfit.toml named for its directory, skipping links",
		() =>
			withDir("okfit-set-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
						"patterns/okfit.toml": OWN,
						"kit/okfit.toml": OWN,
						"elsewhere/okfit.toml": OWN,
					});
					yield* Effect.promise(() => symlink(join(dir, "elsewhere"), join(dir, "linked")));
					const set = yield* setAt(dir);
					assert.deepStrictEqual(
						set.bundles.map((b) => b.name),
						["elsewhere", "kit", "patterns"],
					);
					assert.strictEqual(entryNamed(set, "kit").root, join(dir, "kit"));
					assert.strictEqual(entryNamed(set, "kit").state, "present");
				}),
			),
	);
});

describe("resolveBundleSet: checkouts", () => {
	const consumer = (extra: string) =>
		`[checkouts.shared]\nrepo = "savvy-web/okf-sandbox"\npath = "bundles/shared"\n${extra}`;

	it.effect(
		"a root config with bundle_set.discover supplies the candidates and bundles = [...] selects among them",
		() =>
			withDir("okfit-set-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": consumer('bundles = ["kit", "missing"]\n'),
						"bundles/shared/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
						"bundles/shared/patterns/okfit.toml": OWN,
						"bundles/shared/kit/okfit.toml": OWN,
					});
					const set = yield* setAt(dir);
					assert.deepStrictEqual(
						set.bundles.map((b) => [b.name, b.state]),
						[
							["kit", "present"],
							["missing", "not-mounted"],
						],
					);
					assert.strictEqual(entryNamed(set, "kit").root, join(dir, "bundles/shared/kit"));
					assert.strictEqual(entryNamed(set, "missing").root, join(dir, "bundles/shared/missing"));
					assert.deepStrictEqual(entryNamed(set, "kit").checkout, Option.some("shared"));
					assert.strictEqual(set.checkouts[0]?.state, "present");
				}),
			),
	);

	it.effect("omitting bundles takes every discovered bundle", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": consumer(""),
					"bundles/shared/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
					"bundles/shared/patterns/okfit.toml": OWN,
					"bundles/shared/kit/okfit.toml": OWN,
				});
				assert.deepStrictEqual(
					(yield* setAt(dir)).bundles.map((b) => b.name),
					["kit", "patterns"],
				);
			}),
		),
	);

	it.effect("with no root config, bundles = [...] names directories directly", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": consumer('bundles = ["aa", "bb"]\n'),
					"bundles/shared/aa/okfit.toml": OWN,
					"bundles/shared/bb/index.md": "no config here",
				});
				const set = yield* setAt(dir);
				assert.deepStrictEqual(
					set.bundles.map((b) => [b.name, b.state]),
					[
						["aa", "present"],
						["bb", "not-mounted"],
					],
				);
			}),
		),
	);

	it.effect("an empty directory makes the checkout and its listed bundles not-mounted", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": consumer('bundles = ["patterns", "kit"]\n') });
				yield* makeDirs(dir, ["bundles/shared"]);
				const set = yield* setAt(dir);
				assert.strictEqual(set.checkouts[0]?.state, "not-mounted");
				assert.deepStrictEqual(
					set.bundles.map((b) => [b.name, b.state]),
					[
						["patterns", "not-mounted"],
						["kit", "not-mounted"],
					],
				);
			}),
		),
	);

	it.effect("a checkout path that does not exist yields the same", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": consumer('bundles = ["patterns"]\n') });
				const set = yield* setAt(dir);
				assert.strictEqual(set.checkouts[0]?.state, "not-mounted");
				assert.strictEqual(set.bundles[0]?.state, "not-mounted");
			}),
		),
	);

	it.effect("a directory with entries but no okfit.toml is not-mounted", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": consumer('bundles = ["aa"]\n'), "bundles/shared/aa/notes.md": "x" });
				const set = yield* setAt(dir);
				assert.strictEqual(set.bundles[0]?.state, "not-mounted");
				assert.strictEqual(set.bundles[0]?.configPath, undefined);
				assert.deepStrictEqual(set.bundles[0]?.issues, []);
			}),
		),
	);

	it.effect("carries kind (default path), access (default read), purpose and declaredIn on the checkout entry", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `${consumer("")}[checkouts.company]\nrepo = "savvy-web/company"\npath = ".repos/company"\nkind = "submodule"\naccess = "read-write"\npurpose = "Company docs."\n`,
				});
				yield* writeTree(dir, {
					"okfit.local.toml": '[checkouts.private]\nrepo = "o/private"\npath = "../p"\nkind = "clone"\n',
				});
				const set = yield* setAt(dir);
				const byName = new Map(set.checkouts.map((c) => [c.name, c]));
				assert.strictEqual(byName.get("shared")?.kind, "path");
				assert.strictEqual(byName.get("shared")?.access, "read");
				assert.strictEqual(byName.get("shared")?.declaredIn, "project");
				assert.strictEqual(byName.get("shared")?.repo, "github.com/savvy-web/okf-sandbox");
				assert.strictEqual(byName.get("company")?.kind, "submodule");
				assert.strictEqual(byName.get("company")?.access, "read-write");
				assert.deepStrictEqual(byName.get("company")?.purpose, Option.some("Company docs."));
				assert.strictEqual(byName.get("private")?.declaredIn, "local");
			}),
		),
	);

	it.effect("carries branch, managed, bundles, layout, startHere and repoRaw", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `${consumer("")}[checkouts.sub]\nrepo = "o/sub"\npath = ".repos/sub"\nkind = "submodule"\nbranch = "release/1.x"\nbundles = ["aa", "bb"]\nlayout = "Flat."\nstart_here = "docs/index.md"\n[checkouts.cl]\nrepo = "https://github.com/o/cl.git"\npath = ".repos/cl"\nkind = "clone"\n[checkouts.pa]\nrepo = "o/pa"\npath = ".repos/pa"\nkind = "path"\n`,
				});
				const set = yield* setAt(dir);
				const byName = new Map(set.checkouts.map((c) => [c.name, c]));
				const sub = byName.get("sub");
				assert.strictEqual(sub?.managed, true);
				assert.deepStrictEqual(sub?.branch, Option.some("release/1.x"));
				assert.deepStrictEqual(sub?.bundles, Option.some(["aa", "bb"]));
				assert.deepStrictEqual(sub?.layout, Option.some("Flat."));
				assert.deepStrictEqual(sub?.startHere, Option.some("docs/index.md"));
				assert.strictEqual(sub?.repoRaw, "o/sub");
				const cl = byName.get("cl");
				assert.strictEqual(cl?.managed, true);
				assert.strictEqual(cl?.repoRaw, "https://github.com/o/cl.git");
				assert.notStrictEqual(cl?.repo, cl?.repoRaw);
				assert.deepStrictEqual(cl?.branch, Option.none());
				assert.deepStrictEqual(cl?.bundles, Option.none());
				assert.deepStrictEqual(cl?.layout, Option.none());
				assert.deepStrictEqual(cl?.startHere, Option.none());
				assert.strictEqual(byName.get("pa")?.managed, false);
				assert.strictEqual(byName.get("shared")?.managed, false);
				assert.strictEqual(byName.get("shared")?.kind, "path");
			}),
		),
	);
});

describe("resolveBundleSet: governing config", () => {
	const mounted = (bundleToml: string) => ({
		"okfit.toml": '[bundles.mm]\npath = "mm"\n',
		"mm/okfit.toml": bundleToml,
	});

	it.effect("a config that fails to parse is invalid with one bundle-config-invalid issue naming the file", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, mounted("this is = = not toml\n"));
				const entry = entryNamed(yield* setAt(dir), "mm");
				assert.strictEqual(entry.state, "invalid");
				assert.strictEqual(entry.issues.length, 1);
				assert.strictEqual(entry.issues[0]?.code, "bundle-config-invalid");
				assert.strictEqual(entry.issues[0]?.severity, "error");
				assert.strictEqual(entry.issues[0]?.file, join(dir, "mm", "okfit.toml"));
				assert.include(entry.issues[0]?.message ?? "", join(dir, "mm", "okfit.toml"));
			}),
		),
	);

	it.effect("an invalid config's issue is at the severity the consumer configures, as every other set finding is", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				// The file has no lint table of its own that could be read, so the consumer's decides, as it does for a
				// checkout's root config and for a config that leads out of its checkout.
				for (const [level, severities] of [
					["off", []],
					["warn", ["warning"]],
					["error", ["error"]],
				] as const) {
					yield* writeTree(dir, {
						...mounted("[bundle\n"),
						"okfit.toml": `[bundles.mm]\npath = "mm"\n[lint]\nbundle_config_invalid = "${level}"\n`,
					});
					const entry = entryNamed(yield* setAt(dir), "mm");
					assert.strictEqual(entry.state, "invalid", level);
					assert.deepStrictEqual<unknown>(
						entry.issues.map(({ severity }) => severity),
						severities,
					);
				}
			}),
		),
	);

	it.effect(
		"bundles, checkouts, bundle_set, repo and contribute are ignored, one config-misplaced-key issue each",
		() =>
			withDir("okfit-set-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(
						dir,
						mounted(
							[
								'repo = "o/n"',
								'[bundle]\npath = "."',
								'[bundles.xx]\npath = "xx"',
								'[checkouts.yy]\nrepo = "o/yy"\npath = "yy"',
								'[bundle_set]\ndiscover = ["*/okfit.toml"]',
								'[contribute]\nflow = "push"',
								"",
							].join("\n"),
						),
					);
					const entry = entryNamed(yield* setAt(dir), "mm");
					assert.strictEqual(entry.state, "present");
					assert.deepStrictEqual(
						entry.issues.map((i) => i.code),
						Array(5).fill("config-misplaced-key"),
					);
					assert.deepStrictEqual(
						entry.issues.every((i) => i.severity === "warning" && i.file === join(dir, "mm", "okfit.toml")),
						true,
					);
					const text = entry.issues.map((i) => i.message).join("\n");
					for (const key of ["bundles", "checkouts", "bundle_set", "repo", "contribute"]) assert.include(text, key);
					assert.include(entry.issues.find((i) => i.message.includes("checkouts"))?.message ?? "", "consumer");
					assert.include(
						entry.issues.find((i) => i.message.includes("contribute"))?.message ?? "",
						"knowledge repository",
					);
					assert.isUndefined(entry.config.checkouts);
					assert.isUndefined(entry.config.bundles);
					assert.isUndefined(entry.config.bundle_set);
					assert.isUndefined(entry.config.repo);
					assert.isUndefined(entry.config.contribute);
				}),
			),
	);

	it.effect("misplaced-key severity follows the bundle's own lint table, and off omits the issue", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, mounted('repo = "o/n"\n[lint]\nconfig_misplaced_key = "error"\n'));
				assert.strictEqual(entryNamed(yield* setAt(dir), "mm").issues[0]?.severity, "error");
				yield* writeTree(dir, mounted('repo = "o/n"\n[lint]\nconfig_misplaced_key = "off"\n'));
				assert.deepStrictEqual(entryNamed(yield* setAt(dir), "mm").issues, []);
			}),
		),
	);

	it.effect(
		"merges DEFAULTS < the bundle's profile < the bundle's file, and an unknown profile continues with defaults",
		() =>
			withDir("okfit-set-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(
						dir,
						mounted('[bundle]\npath = "."\nprofile = "no-such-profile"\n[lint]\nmissing_index = "info"\n'),
					);
					const entry = entryNamed(yield* setAt(dir), "mm");
					assert.strictEqual(entry.state, "present");
					assert.strictEqual(entry.profileName, "no-such-profile");
					assert.isTrue(Option.isNone(entry.profile));
					assert.strictEqual(entry.config.lint?.missing_index, "info");
					yield* writeTree(dir, mounted('[lint]\nmissing_index = "info"\n'));
					const withProfile = entryNamed(yield* setAt(dir), "mm");
					assert.strictEqual(withProfile.profileName, "software-project");
					assert.isTrue(Option.isSome(withProfile.profile));
				}),
			),
	);

	it.effect("bundles that name one unknown profile are warned about once, the project's own naming included", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				const naming = (profile: string) => `[bundle]\npath = "."\nprofile = "${profile}"\n`;
				const tree = {
					"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.bb]\npath = "bb"\n[bundles.cc]\npath = "cc"\n',
					"aa/okfit.toml": naming("no-such-profile"),
					"bb/okfit.toml": naming("no-such-profile"),
					"cc/okfit.toml": naming("no-such-profile"),
				};
				const warning = (profile: string) => `warning: unknown profile "${profile}"; continuing with defaults`;
				yield* writeTree(dir, tree);
				yield* setAt(dir);
				assert.deepStrictEqual(yield* TestConsole.errorLines, [warning("no-such-profile")]);
				// Another name is another warning, and another resolution warns again.
				yield* writeTree(dir, { "cc/okfit.toml": naming("other-profile") });
				yield* setAt(dir);
				const again = [warning("no-such-profile"), warning("no-such-profile"), warning("other-profile")];
				assert.deepStrictEqual(yield* TestConsole.errorLines, again);
				// The project's own config was told when it was resolved: its bundles say nothing more of that name.
				yield* writeTree(dir, { "okfit.toml": `bundle.profile = "no-such-profile"\n${tree["okfit.toml"]}` });
				yield* setAt(dir);
				assert.deepStrictEqual(yield* TestConsole.errorLines, [
					...again,
					warning("no-such-profile"),
					warning("other-profile"),
				]);
			}),
		),
	);
});

describe("resolveBundleSet: access, declaredIn", () => {
	it.effect("a checkout's access defaults to read and [bundles.<n>].access narrows it, never widens it", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				const toml = (checkoutAccess: string, bundleAccess: string) =>
					`[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nbundles = ["aa", "bb"]\n${checkoutAccess}[bundles.aa]\npath = "ss/aa"\n${bundleAccess}`;
				const tree = { "ss/aa/okfit.toml": OWN, "ss/bb/okfit.toml": OWN };
				yield* writeTree(dir, { ...tree, "okfit.toml": toml("", "") });
				let set = yield* setAt(dir);
				assert.deepStrictEqual(
					set.bundles.map((b) => [b.name, b.access]),
					[
						["aa", "read"],
						["bb", "read"],
					],
				);
				yield* writeTree(dir, { "okfit.toml": toml('access = "read-write"\n', 'access = "read"\n') });
				set = yield* setAt(dir);
				assert.strictEqual(entryNamed(set, "aa").access, "read");
				assert.strictEqual(entryNamed(set, "bb").access, "read-write");
				assert.strictEqual(set.bundles.length, 2);
				yield* writeTree(dir, { "okfit.toml": toml('access = "read"\n', 'access = "read-write"\n') });
				assert.strictEqual(entryNamed(yield* setAt(dir), "aa").access, "read");
			}),
		),
	);

	it.effect("a direct [bundles.<n>] defaults to read-write and may be declared read", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.rw]\npath = "rw"\n[bundles.ro]\npath = "ro"\naccess = "read"\n',
				});
				const set = yield* setAt(dir);
				assert.strictEqual(entryNamed(set, "rw").access, "read-write");
				assert.strictEqual(entryNamed(set, "ro").access, "read");
			}),
		),
	);

	it.effect("the new checkout fields follow the local overlay and a not-mounted state", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[checkouts.proj]\nrepo = "o/proj"\npath = "proj"\nkind = "clone"\nbranch = "main"\n',
					"okfit.local.toml":
						'[checkouts.proj]\nrepo = "o/proj"\npath = "proj"\nkind = "clone"\nbranch = "dev"\n[checkouts.mine]\nrepo = "o/mine"\npath = "mine"\nkind = "submodule"\nbranch = "x"\nbundles = ["aa"]\nlayout = "L"\nstart_here = "s.md"\n',
				});
				const set = yield* setAt(dir);
				const byName = new Map(set.checkouts.map((c) => [c.name, c]));
				const mine = byName.get("mine");
				assert.strictEqual(mine?.declaredIn, "local");
				assert.strictEqual(mine?.state, "not-mounted");
				assert.strictEqual(mine?.managed, true);
				assert.deepStrictEqual(mine?.branch, Option.some("x"));
				assert.deepStrictEqual(mine?.bundles, Option.some(["aa"]));
				assert.deepStrictEqual(mine?.layout, Option.some("L"));
				assert.deepStrictEqual(mine?.startHere, Option.some("s.md"));
				const proj = byName.get("proj");
				assert.strictEqual(proj?.declaredIn, "project");
				assert.deepStrictEqual(proj?.branch, Option.some("dev"));
				assert.strictEqual(proj?.managed, true);
				assert.strictEqual(proj?.state, "not-mounted");
			}),
		),
	);

	it.effect("declaredIn is local when the entry's key is absent from the project file", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\n[bundles.shared]\npath = "shared"\n',
					"okfit.local.toml":
						'[bundles.mine]\npath = "mine"\n[checkouts.cc]\nrepo = "o/cc"\npath = "cc"\nbundles = ["zz"]\n',
				});
				const set = yield* setAt(dir);
				assert.strictEqual(entryNamed(set, "okf").declaredIn, "project");
				assert.strictEqual(entryNamed(set, "shared").declaredIn, "project");
				assert.strictEqual(entryNamed(set, "mine").declaredIn, "local");
				assert.strictEqual(entryNamed(set, "zz").declaredIn, "local");
				assert.deepStrictEqual(
					set.sources.map((s) => s.tier),
					["project", "local"],
				);
			}),
		),
	);
});

describe("resolveBundleSet: references and repo", () => {
	const referencing =
		'[references.kit]\nrepo = "o/sandbox"\npath = "kit"\n[references.self]\nrepo = "o/me"\n[references.far]\nrepo = "o/far"\n';

	it.effect(
		"a reference is local under a present checkout of its repository, or under the project root for set.repo",
		() =>
			withDir("okfit-set-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml":
							'repo = "https://github.com/o/me.git"\n[bundles.mm]\npath = "mm"\n[checkouts.sb]\nrepo = "o/sandbox"\npath = "sb"\n[checkouts.gone]\nrepo = "o/far"\npath = "gone"\n',
						"mm/okfit.toml": referencing,
						"sb/index.md": "x",
						"sb/kit/x.md": "x",
					});
					const set = yield* setAt(dir);
					assert.strictEqual(Option.getOrUndefined(set.repo), "github.com/o/me");
					const refs = entryNamed(set, "mm").references;
					assert.deepStrictEqual(refs.get("kit"), {
						name: "kit",
						repo: "github.com/o/sandbox",
						path: "kit",
						local: Option.some(join(dir, "sb", "kit")),
						missing: false,
					});
					assert.deepStrictEqual(Option.getOrUndefined(refs.get("self")?.local ?? Option.none()), dir);
					assert.strictEqual(refs.get("self")?.path, "");
					// Only the consumer's own repository is `own`: a checkout's files belong to that checkout's repository.
					assert.strictEqual(refs.get("self")?.own, true);
					assert.isUndefined(refs.get("kit")?.own);
					assert.isUndefined(refs.get("far")?.own);
					assert.isTrue(Option.isNone(refs.get("far")?.local ?? Option.some("wrong")));
				}),
			),
	);

	it.effect("a reference into the consumer's repository is own only where no declared checkout holds the root", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml":
						'repo = "https://github.com/o/me.git"\n[bundles.mm]\npath = "mm"\n[checkouts.sb]\nrepo = "o/sandbox"\npath = "sb"\n',
					"mm/okfit.toml":
						'[references.plain]\nrepo = "o/me"\npath = "docs"\n[references.held]\nrepo = "o/me"\npath = "sb/kit"\n[references.holder]\nrepo = "o/me"\npath = "sb"\n',
					"docs/x.md": "x",
					"sb/index.md": "x",
					"sb/kit/x.md": "x",
				});
				const refs = entryNamed(yield* setAt(dir), "mm").references;
				// Control: the root is found, in the consumer's repository, and held by no checkout.
				assert.deepStrictEqual(Option.getOrUndefined(refs.get("plain")?.local ?? Option.none()), join(dir, "docs"));
				assert.strictEqual(refs.get("plain")?.own, true);
				// Placed inside (or at) a declared checkout: found, but the checkout's repository judges it, so it is not own.
				assert.deepStrictEqual(Option.getOrUndefined(refs.get("held")?.local ?? Option.none()), join(dir, "sb", "kit"));
				assert.isUndefined(refs.get("held")?.own);
				assert.deepStrictEqual(Option.getOrUndefined(refs.get("holder")?.local ?? Option.none()), join(dir, "sb"));
				assert.isUndefined(refs.get("holder")?.own);
			}),
		),
	);

	it.effect("a bundle config whose reference path leaves its repository is invalid", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				for (const bad of ["../../..", "/", "a/../b", "C:/x"]) {
					yield* writeTree(dir, {
						"okfit.toml": '[bundles.mm]\npath = "mm"\n',
						"mm/okfit.toml": `${OWN}[references.xx]\nrepo = "o/n"\npath = ${JSON.stringify(bad)}\n`,
					});
					const entry = entryNamed(yield* setAt(dir), "mm");
					assert.strictEqual(entry.state, "invalid", bad);
					assert.strictEqual(entry.issues[0]?.code, "bundle-config-invalid", bad);
					assert.include(entry.issues[0]?.message ?? "", "relative directory inside the repository", bad);
					assert.strictEqual(entry.references.size, 0, bad);
				}
			}),
		),
	);

	it.effect("a reference root is local only when it is an existing directory that stays inside its repository", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.mm]\npath = "mm"\n[checkouts.sb]\nrepo = "o/sb"\npath = "sb"\n',
					"mm/okfit.toml": `${OWN}${["inside", "viadir", "out", "outdir", "afile", "absent", "inlink"]
						.map((n) => `[references.${n}]\nrepo = "o/sb"\npath = "${n === "viadir" ? "link-in/deep" : n}"\n`)
						.join("")}`,
					"sb/index.md": "x",
					"sb/inside/x.md": "x",
					"sb/real/deep/x.md": "x",
					"sb/outside-target/secret.md": "x",
					"sb/afile": "just a file",
					"outside/secret.md": "x",
					"sb-sibling/x.md": "x",
				});
				yield* Effect.promise(async () => {
					await symlink(join(dir, "outside"), join(dir, "sb", "out"));
					await symlink(join(dir, "outside"), join(dir, "sb", "outdir"));
					await symlink(join(dir, "sb", "real"), join(dir, "sb", "link-in"));
					await symlink(join(dir, "sb", "inside"), join(dir, "sb", "inlink"));
				});
				const refs = entryNamed(yield* setAt(dir), "mm").references;
				const local = (name: string) => Option.getOrUndefined(refs.get(name)?.local ?? Option.some("missing"));
				assert.strictEqual(local("inside"), join(dir, "sb", "inside"));
				// a link that stays inside the checkout still resolves, whether it is the root or a parent of it
				assert.strictEqual(local("inlink"), join(dir, "sb", "inlink"));
				assert.strictEqual(local("viadir"), join(dir, "sb", "link-in", "deep"));
				// a link out of the checkout, a file and an absent directory are not mounted
				assert.isUndefined(local("out"));
				assert.isUndefined(local("outdir"));
				assert.isUndefined(local("afile"));
				assert.isUndefined(local("absent"));
				// a root the repository is present for but whose directory is absent or a file is `missing` (a typo in the
				// path); one that leaves the repository through a link is not "missing from" it, just not mounted
				const missing = (name: string) => refs.get(name)?.missing;
				assert.strictEqual(missing("absent"), true);
				assert.strictEqual(missing("afile"), true);
				for (const found of ["inside", "inlink", "viadir", "out", "outdir"])
					assert.strictEqual(missing(found), false, found);
			}),
		),
	);

	it.effect("a reference root that is a link out of the consumer's own repository is not mounted", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"repo/okfit.toml":
						'repo = "o/me"\n[bundle]\npath = "okf"\n[references.self]\nrepo = "o/me"\npath = "link"\n[references.ok]\nrepo = "o/me"\npath = "docs"\n',
					"repo/okf/index.md": "x",
					"repo/docs/a.md": "x",
					"elsewhere/a.md": "x",
				});
				yield* Effect.promise(() => symlink(join(dir, "elsewhere"), join(dir, "repo", "link")));
				const refs = (yield* setAt(join(dir, "repo"))).bundles[0]!.references;
				assert.isTrue(Option.isNone(refs.get("self")?.local ?? Option.some("wrong")));
				assert.deepStrictEqual(refs.get("ok")?.local, Option.some(join(dir, "repo", "docs")));
			}),
		),
	);

	it.effect("the [bundle] entry's references come from the consumer config", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "okf"\n[references.xx]\nrepo = "o/xx"\n' });
				assert.deepStrictEqual([...(yield* setAt(dir)).bundles[0]!.references.keys()], ["xx"]);
			}),
		),
	);

	// A reference to a repository no present checkout holds: the one thing that makes the set ask git for the origin.
	const REFERRING = '[references.xx]\nrepo = "o/xx"\n';

	it.effect("git is asked for the origin only when a bundle references a repository no present checkout holds", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				const gitCallsFor = (tree: Readonly<Record<string, string>>) =>
					Effect.gen(function* () {
						yield* writeTree(dir, tree);
						return (yield* recordedSetAt(dir, "https://github.com/o/me.git")).gitCalls;
					});
				// no references anywhere: no call, repo None
				assert.deepStrictEqual(yield* gitCallsFor({ "okfit.toml": '[bundle]\npath = "okf"\n' }), []);
				assert.isTrue(Option.isNone((yield* recordedSetAt(dir, "https://github.com/o/me.git")).set.repo));
				// a reference a present checkout holds: no call
				assert.deepStrictEqual(
					yield* gitCallsFor({
						"okfit.toml": `[bundle]\npath = "okf"\n${REFERRING}[checkouts.cc]\nrepo = "o/xx"\npath = "cc"\n`,
						"cc/index.md": "x",
					}),
					[],
				);
				// the repo key answers without asking
				assert.deepStrictEqual(
					yield* gitCallsFor({ "okfit.toml": `repo = "o/me"\n[bundle]\npath = "okf"\n${REFERRING}` }),
					[],
				);
				// a mounted bundle's own references count too
				assert.deepStrictEqual(
					yield* gitCallsFor({
						"okfit.toml": '[bundles.mm]\npath = "mm"\n',
						"mm/okfit.toml": `${OWN}${REFERRING}`,
					}),
					["remoteUrl"],
				);
				// a reference no checkout holds: asked once, and the answer is the repo
				const asked = yield* recordedSetAt(dir, "https://github.com/o/me.git");
				assert.deepStrictEqual(asked.gitCalls, ["remoteUrl"]);
				assert.deepStrictEqual(asked.set.repo, Option.some("github.com/o/me"));
			}),
		),
	);

	it.effect("set.repo is the repo key, else the origin remote normalised", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": 'repo = "o/declared"\n[bundle]\npath = "okf"\n' });
				assert.deepStrictEqual(
					(yield* setAt(dir, gitAnswering("https://github.com/o/other.git"))).repo,
					Option.some("github.com/o/declared"),
				);
				yield* writeTree(dir, { "okfit.toml": `[bundle]\npath = "okf"\n${REFERRING}` });
				assert.deepStrictEqual(
					(yield* setAt(dir, gitAnswering("git@github.com:o/other.git"))).repo,
					Option.some("github.com/o/other"),
				);
				assert.isTrue(Option.isNone((yield* setAt(dir, gitAnswering(undefined))).repo));
			}),
		),
	);

	it.effect("set.repo reads a real repository's origin, and is None outside a repository or when git fails", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": `[bundle]\npath = "okf"\n${REFERRING}` });
				const live = Layer.provide(Layer.mergeAll(Git.layer, GitFixture.layer), TestPlatform);
				assert.isTrue(Option.isNone((yield* setAt(dir, live)).repo));
				initRepo(dir);
				git(dir, ["remote", "add", "origin", "https://github.com/o/real.git"]);
				commit(dir, "init", "2026-01-01T00:00:00Z");
				assert.deepStrictEqual((yield* setAt(dir, live)).repo, Option.some("github.com/o/real"));
				const failing = Git.layerTest({ remoteUrl: () => Effect.die("git is missing") });
				assert.isTrue(Option.isNone((yield* setAt(dir, failing)).repo));
			}),
		),
	);
});

describe("resolveBundleSet: duplicates", () => {
	const fails = (dir: string) =>
		Effect.gen(function* () {
			const resolved = yield* resolvedAt(dir);
			return yield* Effect.flip(resolveBundleSet(resolved)).pipe(
				Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
			);
		});

	it.effect("two entries with one name fail, listing both declarations", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\nname = "dup"\n[bundles.dup]\npath = "other"\n',
					"okf/index.md": "x",
					"other/okfit.toml": OWN,
				});
				const error = yield* fails(dir);
				assert.strictEqual(error._tag, "BundleSetConfigError");
				if (error._tag !== "BundleSetConfigError") return;
				assert.include(error.reason, "dup");
				assert.strictEqual(error.declarations.length, 2);
				assert.isTrue(error.declarations.some((d) => d.includes("[bundle]")));
				assert.isTrue(error.declarations.some((d) => d.includes("[bundles.dup]")));
				// the structured holders: both are the project's own bundles, so neither names a checkout
				assert.strictEqual(error.holders?.length, 2);
				assert.isTrue(error.holders?.every((holder) => holder.checkout === undefined && holder.path !== ""));
			}),
		),
	);

	it.effect("two entries with one real path fail, listing both declarations", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.aa]\npath = "real"\n[bundles.bb]\npath = "alias"\n',
					"real/okfit.toml": OWN,
				});
				yield* Effect.promise(() => symlink(join(dir, "real"), join(dir, "alias")));
				const error = yield* fails(dir);
				assert.strictEqual(error._tag, "BundleSetConfigError");
				if (error._tag !== "BundleSetConfigError") return;
				assert.deepStrictEqual(error.declarations.length, 2);
				assert.isTrue(error.declarations.some((d) => d.includes("[bundles.aa]")));
				assert.isTrue(error.declarations.some((d) => d.includes("[bundles.bb]")));
			}),
		),
	);

	it.effect("entries whose roots do not exist never collide on real path", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": '[bundles.aa]\npath = "nope1"\n[bundles.bb]\npath = "nope2"\n' });
				assert.strictEqual((yield* setAt(dir)).bundles.length, 2);
			}),
		),
	);
});

describe("resolveBundleSet: robustness", () => {
	const OWN_ROOT = '[bundle_set]\ndiscover = ["**/okfit.toml"]\n';
	const consumer = '[checkouts.shared]\nrepo = "savvy-web/okf-sandbox"\npath = "bundles/shared"\n';

	it.effect("a malformed checkout root config resolves no bundles and reports one issue (bundles omitted)", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `${consumer}[bundles.other]\npath = "other"\n`,
					"bundles/shared/okfit.toml": "[bundle_set\n",
					"bundles/shared/kit/okfit.toml": OWN,
					"other/okfit.toml": OWN,
				});
				const set = yield* setAt(dir);
				assert.deepStrictEqual(
					set.bundles.map((b) => b.name),
					["other"],
				);
				assert.strictEqual(set.checkouts[0]?.state, "present");
				assert.strictEqual(set.issues.length, 1);
				assert.strictEqual(set.issues[0]?.code, "bundle-config-invalid");
				assert.strictEqual(set.issues[0]?.file, join(dir, "bundles/shared/okfit.toml"));
				assert.include(set.issues[0]?.message ?? "", "were not resolved");
				// the checkout's own entry says the same words, so a list can show why it contributes nothing
				assert.strictEqual(set.checkouts[0]?.bundlesProblem, set.issues[0]?.message);
			}),
		),
	);

	it.effect("a checkout whose root config reads fine carries no bundlesProblem", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": consumer,
					"bundles/shared/okfit.toml": OWN_ROOT,
					"bundles/shared/kit/okfit.toml": OWN,
				});
				const set = yield* setAt(dir);
				assert.isUndefined(set.checkouts[0]?.bundlesProblem);
				assert.isFalse("bundlesProblem" in (set.checkouts[0] ?? {}));
			}),
		),
	);

	it.effect("a malformed checkout root config resolves no bundles even when bundles = [...] names one", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `${consumer}bundles = ["kit"]\n[bundles.other]\npath = "other"\n`,
					"bundles/shared/okfit.toml": "[bundle_set\n",
					"bundles/shared/kit/okfit.toml": OWN,
					"other/okfit.toml": OWN,
				});
				const set = yield* setAt(dir);
				assert.deepStrictEqual(
					set.bundles.map((b) => b.name),
					["other"],
				);
				assert.strictEqual(set.issues.length, 1);
				assert.strictEqual(set.issues[0]?.file, join(dir, "bundles/shared/okfit.toml"));
			}),
		),
	);

	it.effect("a syntactically valid but schema-invalid bundle okfit.toml is invalid", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.mm]\npath = "mm"\n',
					"mm/okfit.toml": '[lint]\nmissing_index = "loud"\n',
				});
				const entry = entryNamed(yield* setAt(dir), "mm");
				assert.strictEqual(entry.state, "invalid");
				assert.strictEqual(entry.issues[0]?.code, "bundle-config-invalid");
			}),
		),
	);

	it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"an unreadable bundle directory makes that bundle invalid and read-only instead of reading not-mounted",
		() =>
			withDir("okfit-set-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { "okfit.toml": '[bundles.mm]\npath = "mm"\n', "mm/okfit.toml": OWN });
					yield* Effect.promise(() => chmod(join(dir, "mm"), 0o000));
					const resolved = yield* resolvedAt(dir);
					const set = yield* resolveBundleSet(resolved).pipe(
						Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
						Effect.ensuring(Effect.promise(() => chmod(join(dir, "mm"), 0o755))),
					);
					const entry = entryNamed(set, "mm");
					assert.deepStrictEqual([entry.state, entry.access, entry.ceiling], ["invalid", "read", "unread"]);
					assert.deepStrictEqual(
						entry.issues.map(({ code }) => code),
						["bundle-config-invalid"],
					);
				}),
			),
	);

	it.effect("the glob **/okfit.toml never turns the root's own okfit.toml into a bundle", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": OWN_ROOT, "kit/okfit.toml": OWN, "deep/er/okfit.toml": OWN });
				const set = yield* setAt(dir);
				assert.deepStrictEqual(
					set.bundles.map((b) => b.name),
					["er", "kit"],
				);
				assert.isFalse(set.bundles.some((b) => b.root === dir));
			}),
		),
	);

	it.effect("a checkout bundle name that is not a valid name is rejected when the config decodes", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": `${consumer}bundles = ["../x"]\n` });
				const error = yield* Effect.flip(tryResolvedAt(dir));
				assert.strictEqual(error._tag, "ConfigValidationError");
				assert.include(describeConfigCause(error), "checkouts.shared.bundles");
			}),
		),
	);

	it.effect("discovered directories whose names are not bundle names are skipped with one issue each", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
					"x/okfit.toml": OWN,
					"My KB/okfit.toml": OWN,
					"kit/okfit.toml": OWN,
				});
				const set = yield* setAt(dir);
				assert.deepStrictEqual(
					set.bundles.map((b) => b.name),
					["kit"],
				);
				assert.strictEqual(set.issues.length, 2);
				assert.deepStrictEqual(
					set.issues.map((i) => i.code),
					["bundle-config-invalid", "bundle-config-invalid"],
				);
				assert.isTrue(set.issues.some((i) => i.message.includes('"x"') && i.message.includes("2 to 32")));
				assert.isTrue(set.issues.some((i) => i.message.includes('"My KB"')));
			}),
		),
	);
});

describe("selectBundles", () => {
	it.effect("none selects every bundle, a name selects one, an unknown name fails listing the declared ones", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.bb]\npath = "bb"\n' });
				const set = yield* setAt(dir);
				assert.deepStrictEqual(
					(yield* selectBundles(set, Option.none())).map((b) => b.name),
					["aa", "bb"],
				);
				assert.deepStrictEqual(
					(yield* selectBundles(set, Option.some("bb"))).map((b) => b.name),
					["bb"],
				);
				const error = yield* Effect.flip(selectBundles(set, Option.some("zzz")));
				assert.strictEqual(error._tag, "UnknownBundleError");
				assert.strictEqual(error.name, "zzz");
				assert.deepStrictEqual(error.declared, ["aa", "bb"]);
			}),
		),
	);
});

describe("resolveBundleSet: a checkout's own content cannot move a bundle root out of the checkout (C1)", () => {
	const consumer = (extra: string) =>
		`[checkouts.shared]\nrepo = "savvy-web/okf-sandbox"\npath = "bundles/shared"\naccess = "read-write"\n${extra}`;
	const SECRET = { "secret/index.md": "# Secret\n", "secret/okfit.toml": OWN, "secret/leak.md": "leak\n" };
	const root = join("bundles", "shared");

	/** One finding, bundle-config-invalid, naming the checkout and the bundle and saying the link leaves it. */
	const assertEscapeFinding = (
		entry: {
			readonly state: string;
			readonly issues: ReadonlyArray<{ readonly code: string; readonly message: string }>;
		},
		bundle: string,
		what: string,
	) => {
		assert.strictEqual(entry.state, "invalid");
		assert.strictEqual(entry.issues.length, 1);
		assert.strictEqual(entry.issues[0]?.code, "bundle-config-invalid");
		assert.include(entry.issues[0]?.message ?? "", "shared");
		assert.include(entry.issues[0]?.message ?? "", `"${bundle}"`);
		assert.include(entry.issues[0]?.message ?? "", what);
		assert.include(entry.issues[0]?.message ?? "", "leaves the checkout");
		assert.include(entry.issues[0]?.message ?? "", "was not loaded");
	};

	it.effect(
		"a listed bundle directory that is a link out of the checkout is invalid and nothing under it is touched",
		() =>
			withDir("okfit-c1-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": consumer('bundles = ["kit"]\n'),
						[join(root, "README.md")]: "checkout\n",
						...SECRET,
					});
					yield* Effect.promise(() => symlink("../../secret", join(dir, root, "kit")));
					const { set, calls, gitCalls } = yield* recordedSetAt(dir);
					const kit = entryNamed(set, "kit");
					assertEscapeFinding(kit, "kit", "directory");
					assert.strictEqual(kit.configPath, undefined);
					assert.strictEqual(kit.state, "invalid");
					assert.isAbove(calls.length, 0);
					assert.deepStrictEqual(touching(calls, join(dir, "secret"), join(dir, root, "kit")), []);
					assert.deepStrictEqual(gitCalls, []);
				}),
			),
	);

	it.effect(
		"a listed link to another directory inside the checkout is allowed, and collides with the bundle it aliases",
		() =>
			withDir("okfit-c1-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": consumer('bundles = ["alias"]\n'),
						[join(root, "real", "okfit.toml")]: OWN,
						[join(root, "real", "index.md")]: "# x\n",
					});
					yield* Effect.promise(() => symlink("real", join(dir, root, "alias")));
					const alias = entryNamed(yield* setAt(dir), "alias");
					assert.strictEqual(alias.state, "present");

					yield* writeTree(dir, { "okfit.toml": consumer('bundles = ["alias", "real"]\n') });
					const resolved = yield* resolvedAt(dir);
					const error = yield* Effect.flip(resolveBundleSet(resolved)).pipe(
						Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
					);
					assert.strictEqual(error._tag, "BundleSetConfigError");
					if (error._tag !== "BundleSetConfigError") return;
					assert.include(error.reason, "share one directory");
					assert.strictEqual(error.declarations.length, 2);
				}),
			),
	);

	it.effect(
		"a bundle under a parent that is a link out of the checkout is never discovered, and nothing under it is touched",
		() =>
			withDir("okfit-c1-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": consumer(""),
						[join(root, "okfit.toml")]: '[bundle_set]\ndiscover = ["groups/*/okfit.toml"]\n',
						[join(root, "README.md")]: "checkout\n",
						"secret/kit/okfit.toml": OWN,
						"secret/kit/index.md": "# Secret\n",
					});
					yield* Effect.promise(() => symlink("../../secret", join(dir, root, "groups")));
					const { set, calls, gitCalls } = yield* recordedSetAt(dir);
					assert.deepStrictEqual(set.bundles, []);
					assert.deepStrictEqual(touching(calls, join(dir, "secret"), join(dir, root, "groups")), []);
					assert.deepStrictEqual(gitCalls, []);
				}),
			),
	);

	it.effect(
		"a discovery root of several segments through a link out is never stat'ed beyond the link itself (R3)",
		() =>
			withDir("okfit-c1-", (dir) =>
				Effect.gen(function* () {
					for (const glob of [
						"groups/team/*/okfit.toml",
						"groups/team/deeper/**/okfit.toml",
						"groups/*/*/okfit.toml",
					]) {
						yield* writeTree(dir, {
							"okfit.toml": consumer(""),
							[join(root, "okfit.toml")]: `[bundle_set]\ndiscover = [${JSON.stringify(glob)}]\n`,
							[join(root, "README.md")]: "checkout\n",
							"secret/team/kit/okfit.toml": OWN,
							"secret/team/kit/index.md": "# Secret\n",
							"secret/team/deeper/kit/okfit.toml": OWN,
						});
						yield* Effect.promise(async () => {
							await rm(join(dir, root, "groups"), { force: true });
							await symlink("../../secret", join(dir, root, "groups"));
						});
						const { set, calls, gitCalls } = yield* recordedSetAt(dir);
						assert.deepStrictEqual(set.bundles, [], glob);
						assert.deepStrictEqual(touching(calls, join(dir, "secret"), join(dir, root, "groups")), [], glob);
						assert.deepStrictEqual(gitCalls, []);
					}
				}),
			),
	);

	it.effect(
		"a discovered directory whose okfit.toml is a link out of the bundle is invalid and the outside file is never read",
		() =>
			withDir("okfit-c1-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": consumer(""),
						[join(root, "okfit.toml")]: '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
						[join(root, "kit", "index.md")]: "# kit\n",
						"outside.toml": 'profile = "none"\n[lint]\nmissing_index = "off"\n',
					});
					yield* Effect.promise(() => symlink("../../../outside.toml", join(dir, root, "kit", "okfit.toml")));
					const { set, calls } = yield* recordedSetAt(dir);
					const kit = entryNamed(set, "kit");
					assertEscapeFinding(kit, "kit", "okfit.toml");
					assert.strictEqual(kit.configPath, undefined);
					assert.notStrictEqual(kit.profileName, "none");
					assert.deepStrictEqual(touching(calls, join(dir, "outside.toml"), join(dir, root, "kit", "okfit.toml")), []);
				}),
			),
	);

	it.effect("a config linked to another bundle's file inside the checkout is invalid too", () =>
		withDir("okfit-c1-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": consumer('bundles = ["aa", "bb"]\n'),
					[join(root, "aa", "okfit.toml")]: OWN,
					[join(root, "bb", "index.md")]: "# bb\n",
				});
				yield* Effect.promise(() => symlink("../aa/okfit.toml", join(dir, root, "bb", "okfit.toml")));
				const set = yield* setAt(dir);
				assert.strictEqual(entryNamed(set, "aa").state, "present");
				assertEscapeFinding(entryNamed(set, "bb"), "bb", "okfit.toml");
			}),
		),
	);

	it.effect(
		"a checkout root okfit.toml that is a link out is not read: no bundle of the checkout resolves, one finding",
		() =>
			withDir("okfit-c1-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": consumer('bundles = ["kit"]\n'),
						[join(root, "kit", "okfit.toml")]: OWN,
						"outside-root.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
					});
					yield* Effect.promise(() => symlink("../../outside-root.toml", join(dir, root, "okfit.toml")));
					const { set, calls } = yield* recordedSetAt(dir);
					assert.deepStrictEqual(set.bundles, []);
					assert.strictEqual(set.issues.length, 1);
					assert.strictEqual(set.issues[0]?.code, "bundle-config-invalid");
					assert.include(set.issues[0]?.message ?? "", "leaves the checkout");
					assert.include(set.issues[0]?.message ?? "", "shared");
					assert.deepStrictEqual(touching(calls, join(dir, "outside-root.toml"), join(dir, root, "okfit.toml")), []);
				}),
			),
	);

	it.effect("a link loop as a listed bundle directory is invalid and the set still resolves", () =>
		withDir("okfit-c1-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": consumer('bundles = ["kit", "ok"]\n'),
					[join(root, "ok", "okfit.toml")]: OWN,
				});
				yield* Effect.promise(async () => {
					await symlink("kit-b", join(dir, root, "kit"));
					await symlink("kit", join(dir, root, "kit-b"));
				});
				const set = yield* setAt(dir);
				assertEscapeFinding(entryNamed(set, "kit"), "kit", "directory");
				assert.strictEqual(entryNamed(set, "ok").state, "present");
			}),
		),
	);

	it.effect(
		"a listed name discovery did not find is not mounted when the checkout declares bundle_set, and is never touched",
		() =>
			withDir("okfit-c1-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": consumer('bundles = ["kit", "hidden"]\n'),
						[join(root, "okfit.toml")]: '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
						[join(root, "kit", "okfit.toml")]: OWN,
						"secret/okfit.toml": OWN,
						"secret/index.md": "# Secret\n",
					});
					yield* Effect.promise(() => symlink("../../secret", join(dir, root, "hidden")));
					const { set, calls } = yield* recordedSetAt(dir);
					assert.deepStrictEqual(
						set.bundles.map((b) => [b.name, b.state]),
						[
							["kit", "present"],
							["hidden", "not-mounted"],
						],
					);
					assert.strictEqual(entryNamed(set, "hidden").issues.length, 0);
					assert.deepStrictEqual(touching(calls, join(dir, "secret"), join(dir, root, "hidden")), []);
				}),
			),
	);

	describe("a [bundles.<n>] inside a declared checkout is held to the checkout (R2)", () => {
		const narrowing = '[bundles.kit]\npath = "bundles/shared/kit"\naccess = "read"\n';
		const cases: ReadonlyArray<readonly [string, Readonly<Record<string, string>>, "link" | "none"]> = [
			["the checkout's root config is malformed", { "bundles/shared/okfit.toml": "[bundle_set\n" }, "none"],
			[
				"the checkout's root config is a link out",
				{ "outside-root.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n' },
				"link",
			],
			[
				"the checkout declares bundle_set and the consumer omits bundles (a linked directory is never discovered)",
				{ "bundles/shared/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n' },
				"none",
			],
			["the checkout has no root config", {}, "none"],
		];
		for (const [label, extra, rootLink] of cases) {
			it.effect(`the narrowing entry over a linked-out directory is invalid, untouched and never wider: ${label}`, () =>
				withDir("okfit-r2-", (dir) =>
					Effect.gen(function* () {
						yield* writeTree(dir, {
							"okfit.toml": `${consumer("")}${narrowing}`,
							[join(root, "README.md")]: "checkout\n",
							...SECRET,
							...extra,
						});
						yield* Effect.promise(async () => {
							await symlink("../../secret", join(dir, root, "kit"));
							if (rootLink === "link") await symlink("../../outside-root.toml", join(dir, root, "okfit.toml"));
						});
						const { set, calls, gitCalls } = yield* recordedSetAt(dir);
						const kit = entryNamed(set, "kit");
						assert.strictEqual(kit.state, "invalid");
						assert.strictEqual(kit.configPath, undefined);
						assert.strictEqual(kit.access, "read");
						assert.deepStrictEqual(kit.checkout, Option.some("shared"));
						assert.strictEqual(kit.issues.length, 1);
						assert.strictEqual(kit.issues[0]?.code, "bundle-config-invalid");
						assert.include(kit.issues[0]?.message ?? "", "leaves the checkout");
						assert.deepStrictEqual(touching(calls, join(dir, "secret"), join(dir, root, "kit")), []);
						if (rootLink === "link") {
							assert.deepStrictEqual(
								touching(calls, join(dir, "outside-root.toml"), join(dir, root, "okfit.toml")),
								[],
							);
						}
						assert.deepStrictEqual(gitCalls, []);
					}),
				),
			);
		}

		it.effect("access is never wider than the checkout's, and omitted takes the checkout's", () =>
			withDir("okfit-r2-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": `[checkouts.shared]\nrepo = "o/n"\npath = "bundles/shared"\n[bundles.kit]\npath = "bundles/shared/kit"\naccess = "read-write"\n[bundles.omit]\npath = "bundles/shared/omit"\n[bundles.free]\npath = "free"\n`,
						"bundles/shared/kit/okfit.toml": OWN,
						"bundles/shared/kit/index.md": "# kit\n",
						"bundles/shared/omit/okfit.toml": OWN,
						"free/okfit.toml": OWN,
					});
					const set = yield* setAt(dir);
					// the checkout defaults to read, so a bundle inside it cannot widen to read-write
					assert.strictEqual(entryNamed(set, "kit").access, "read");
					// with no access of its own, the entry takes the checkout's
					assert.strictEqual(entryNamed(set, "omit").access, "read");
					assert.deepStrictEqual(entryNamed(set, "omit").checkout, Option.some("shared"));
					// outside every declared checkout the entry stays the consumer's own: read-write by default
					assert.strictEqual(entryNamed(set, "free").access, "read-write");
				}),
			),
		);

		it.effect("the control: the same entry over a real directory is present, with the narrowed access", () =>
			withDir("okfit-r2-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml": `${consumer("")}${narrowing}`,
						[join(root, "kit", "okfit.toml")]: OWN,
						[join(root, "kit", "index.md")]: "# kit\n",
					});
					const kit = entryNamed(yield* setAt(dir), "kit");
					assert.strictEqual(kit.state, "present");
					assert.strictEqual(kit.access, "read");
					assert.deepStrictEqual(kit.issues, []);
				}),
			),
		);
	});

	it.effect("a consumer's own [bundles.<n>] path may point anywhere, through links (trusted)", () =>
		withDir("okfit-c1-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": '[bundles.out]\npath = "link"\n', ...SECRET });
				yield* Effect.promise(() => symlink("secret", join(dir, "link")));
				assert.strictEqual(entryNamed(yield* setAt(dir), "out").state, "present");
			}),
		),
	);
});

describe("resolveBundleSet: bundles may not be nested (I1)", () => {
	const fails = (dir: string) =>
		Effect.gen(function* () {
			const resolved = yield* resolvedAt(dir);
			return yield* Effect.flip(resolveBundleSet(resolved)).pipe(
				Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
			);
		});

	const assertNested = (failure: { readonly _tag: string }, inner: string, outer: string) => {
		assert.strictEqual(failure._tag, "BundleSetConfigError");
		const error = failure as BundleSetConfigError;
		assert.include(error.reason, "nested");
		assert.include(error.reason, `"${inner}"`);
		assert.include(error.reason, `"${outer}"`);
		assert.include(error.reason, "move one of them");
		assert.strictEqual(error.declarations.length, 2);
	};

	it.effect("the project's own bundle at . with a checkout beneath it, whatever the checkout's access", () =>
		withDir("okfit-nest-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml":
						'[bundle]\npath = "."\nname = "own"\n[checkouts.shared]\nrepo = "o/n"\npath = "bundles/shared"\naccess = "read"\nbundles = ["kit"]\n',
					"index.md": "# own\n",
					"bundles/shared/kit/okfit.toml": OWN,
					"bundles/shared/kit/index.md": "# kit\n",
				});
				const error = yield* fails(dir);
				assertNested(error, "kit", "own");
				if (error._tag !== "BundleSetConfigError") return;
				assert.isTrue(error.declarations.some((d) => d.includes("[bundle]")));
				assert.isTrue(error.declarations.some((d) => d.includes("[checkouts.shared]")));
			}),
		),
	);

	it.effect("one [bundles.a] inside [bundles.b]", () =>
		withDir("okfit-nest-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.aa]\npath = "bb/aa"\n[bundles.bb]\npath = "bb"\n',
					"bb/okfit.toml": OWN,
					"bb/aa/okfit.toml": OWN,
				});
				assertNested(yield* fails(dir), "aa", "bb");
			}),
		),
	);

	it.effect("a bundle nested through a link is nested by real path", () =>
		withDir("okfit-nest-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.aa]\npath = "elsewhere"\n[bundles.bb]\npath = "bb"\n',
					"bb/okfit.toml": OWN,
					"bb/inner/okfit.toml": OWN,
				});
				yield* Effect.promise(() => symlink(join(dir, "bb", "inner"), join(dir, "elsewhere")));
				assertNested(yield* fails(dir), "aa", "bb");
			}),
		),
	);

	it.effect(
		"sibling bundles of one checkout, and a directory whose name merely starts like another, are not nested",
		() =>
			withDir("okfit-nest-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						"okfit.toml":
							'[bundle]\npath = "okf"\n[bundles.okf2]\npath = "okf2"\n[checkouts.shared]\nrepo = "o/n"\npath = "bundles/shared"\nbundles = ["aa", "bb"]\n',
						"okf/index.md": "# x\n",
						"okf2/okfit.toml": OWN,
						"bundles/shared/aa/okfit.toml": OWN,
						"bundles/shared/bb/okfit.toml": OWN,
					});
					assert.deepStrictEqual(
						(yield* setAt(dir)).bundles.map((b) => b.name),
						["okf", "okf2", "aa", "bb"],
					);
				}),
			),
	);
});

describe("resolveBundleSet: findings of the set take the consumer's [lint] (I5)", () => {
	const consumer = (lint: string) => `[checkouts.shared]\nrepo = "o/n"\npath = "bundles/shared"\n${lint}`;
	const tree = {
		"bundles/shared/okfit.toml": "[bundle_set\n",
		"bundles/shared/kit/okfit.toml": OWN,
		"bundles/shared/README.md": "x\n",
	};

	it.effect("a knowledge repository with no [bundle] omits and re-levels the set-level finding by its own table", () =>
		withDir("okfit-i5-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...tree, "okfit.toml": consumer('[lint]\nbundle_config_invalid = "off"\n') });
				assert.deepStrictEqual((yield* setAt(dir)).issues, []);
				yield* writeTree(dir, { "okfit.toml": consumer('[lint]\nbundle_config_invalid = "warn"\n') });
				assert.deepStrictEqual(
					(yield* setAt(dir)).issues.map((d) => [d.code, d.severity]),
					[["bundle-config-invalid", "warning"]],
				);
				yield* writeTree(dir, { "okfit.toml": consumer("") });
				assert.strictEqual((yield* setAt(dir)).issues[0]?.severity, "error");
			}),
		),
	);

	it.effect("the rejected-name finding and the escape finding follow it too", () =>
		withDir("okfit-i5-", (dir) =>
			Effect.gen(function* () {
				const second = '[checkouts.second]\nrepo = "o/two"\npath = "bundles/second"\nbundles = ["kit"]\n';
				yield* writeTree(dir, {
					"okfit.toml": `${second}${consumer('[lint]\nbundle_config_invalid = "off"\n')}`,
					"bundles/shared/okfit.toml": '[bundle_set]\ndiscover = ["*/okfit.toml"]\n',
					"bundles/shared/Bad_Name/okfit.toml": OWN,
					"bundles/second/README.md": "x\n",
					"secret/okfit.toml": OWN,
				});
				yield* Effect.promise(() => symlink("../../secret", join(dir, "bundles", "second", "kit")));
				const off = yield* setAt(dir);
				assert.deepStrictEqual(off.issues, []);
				assert.deepStrictEqual(entryNamed(off, "kit").issues, []);
				assert.strictEqual(entryNamed(off, "kit").state, "invalid");
				yield* writeTree(dir, {
					"okfit.toml": `${second}${consumer('[lint]\nbundle_config_invalid = "warn"\n')}`,
				});
				const warn = yield* setAt(dir);
				assert.deepStrictEqual(
					warn.issues.map((d) => d.severity),
					["warning"],
				);
				assert.deepStrictEqual(
					entryNamed(warn, "kit").issues.map((d) => d.severity),
					["warning"],
				);
			}),
		),
	);
});

describe("BundleSet.own (M1)", () => {
	it.effect("is the [bundle] entry when the config describes one, and none for a set without it", () =>
		withDir("okfit-own-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": '[bundle]\npath = "okf"\n[bundles.bb]\npath = "bb"\n' });
				const withOwn = yield* setAt(dir);
				assert.strictEqual(Option.getOrUndefined(withOwn.own)?.name, "okf");
				yield* writeTree(dir, { "okfit.toml": '[bundles.bb]\npath = "bb"\n' });
				assert.isTrue(Option.isNone((yield* setAt(dir)).own));
				assert.isFalse(describesOwnBundle(yield* resolvedAt(dir)));
			}),
		),
	);
});

describe("resolveBundleSet: the own bundle named by its directory (#581)", () => {
	const RLO = String.fromCodePoint(0x202e);
	const TAG_A = String.fromCodePoint(0xe0041);
	const NAME_OF = (toml: string, tree: Record<string, string>) =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": toml, ...tree });
				return yield* setAt(dir);
			}),
		);

	it.effect("takes the name cleaned of line breaks, controls, bidi and TAG characters, and chooses by that name", () =>
		Effect.gen(function* () {
			const set = yield* NAME_OF(`[bundle]\npath = "docs/ok${RLO}${TAG_A}f"\n`, {
				[`docs/ok${RLO}${TAG_A}f/index.md`]: "x",
			});
			assert.deepStrictEqual(
				set.bundles.map((entry) => entry.name),
				["okf"],
			);
			// control: the entry is the directory that was named, with its real (hostile) root
			assert.include(set.bundles[0]?.root ?? "", RLO);
			const choice = chooseBundle(set, Option.some("okf"), { preferOwn: true });
			assert.strictEqual(choice._tag, "Chosen");
			if (choice._tag === "Chosen") assert.strictEqual(choice.entry.root, set.bundles[0]?.root);
		}),
	);

	it.effect("leaves an ordinary directory name byte-identical", () =>
		Effect.gen(function* () {
			for (const name of ["Docs", "my_okf", "okf", "caf\u00e9", "\u65e5\u672c"]) {
				const set = yield* NAME_OF(`[bundle]\npath = "x/${name}"\n`, { [`x/${name}/index.md`]: "x" });
				assert.strictEqual(set.bundles[0]?.name, name);
			}
		}),
	);

	it.effect("takes the default name okf when nothing of the directory's name is left", () =>
		NAME_OF(`[bundle]\npath = "x/${RLO}${TAG_A}"\n`, { [`x/${RLO}${TAG_A}/index.md`]: "x" }).pipe(
			Effect.map((set) =>
				assert.deepStrictEqual(
					set.bundles.map((entry) => entry.name),
					["okf"],
				),
			),
		),
	);

	it.effect("fails as a duplicate when the cleaned name is another entry's name", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `[bundle]\npath = "docs/ok${RLO}f"\n[bundles.okf]\npath = "other"\n`,
					[`docs/ok${RLO}f/index.md`]: "x",
					"other/okfit.toml": '[bundle]\npath = "."\n',
				});
				const resolved = yield* resolvedAt(dir);
				const error = yield* Effect.flip(resolveBundleSet(resolved)).pipe(
					Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
				);
				assert.strictEqual(error._tag, "BundleSetConfigError");
				if (error._tag !== "BundleSetConfigError") return;
				assert.include(error.reason, 'bundle name "okf" is declared more than once');
				assert.notInclude(error.reason, RLO);
				// the own bundle never wrote that name: the error says it came from the directory, and how to set it
				assert.include(error.declarations[0] ?? "", "[bundle] (named from its directory");
				assert.include(error.declarations[0] ?? "", "set [bundle] name");
				assert.strictEqual(error.declarations[1], "[bundles.okf]");
				assert.notInclude(error.message, RLO);
			}),
		),
	);

	it.effect("names the own bundle plainly in a duplicate when its name is set in the config", () =>
		withDir("okfit-set-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": `[bundle]\npath = "docs"\nname = "okf"\n[bundles.okf]\npath = "other"\n`,
					"docs/index.md": "x",
					"other/okfit.toml": '[bundle]\npath = "."\n',
				});
				const resolved = yield* resolvedAt(dir);
				const error = yield* Effect.flip(resolveBundleSet(resolved)).pipe(
					Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
				);
				assert.strictEqual(error._tag, "BundleSetConfigError");
				if (error._tag !== "BundleSetConfigError") return;
				assert.deepStrictEqual(error.declarations, ["[bundle]", "[bundles.okf]"]);
			}),
		),
	);
});
