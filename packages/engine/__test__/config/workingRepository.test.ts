import { randomUUID } from "node:crypto";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import type { ProcessOwnerValue } from "../../src/config/owner.js";
import { ProcessOwner, processOwnerOf } from "../../src/config/owner.js";
import type { ProjectConfigFile } from "../../src/config/resolve.js";
import { resolveProjectConfigFrom } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { withDir } from "../utils/git.js";
import { entryNamed as namedEntry, ownedByAnother } from "../utils/owner.js";
import { ResolvingPlatform, TestPlatform } from "../utils/platform.js";
import { testProfiles } from "../utils/profiles.js";
import { entryNamed, gitAnswering, writeTree } from "../utils/set.js";

// A profile's code runs only when the config that names it lies inside the git repository that holds the working
// directory, or in the working directory itself when no repository holds it. A config found by walking up to an ancestor
// (`/tmp/okfit.toml`) is none of those, and it must not run code for whoever stands below it.

const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;
const loadsOf = (key: string): number => ((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;
const counting = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default () => ({ checks: [] });\n`;
const MANIFEST = '[profile]\nname = "prof"\ncontract = 1\nchecks = "./checks.js"\n';
const PROJECT = '[bundle]\npath = "okf"\n[bundle.profile]\npath = "prof"\n[profiles]\nallow_code = true\n';

/** A project at `dir` whose config names the profile `prof` beside it. */
const project = (dir: string, key: string, extra: Readonly<Record<string, string>> = {}) =>
	writeTree(dir, {
		"okfit.toml": PROJECT,
		"okf/index.md": "# Index\n",
		"prof/okfit-profile.toml": MANIFEST,
		"prof/checks.js": counting(key),
		...extra,
	});

/** The config discovery would hand back: the project file at `file`, found from `cwd`. */
const found = (file: string): ProjectConfigFile => ({
	path: file,
	resolver: "project",
	dir: dirname(file),
	value: { extensions: {}, bundle: { path: "okf", profile: { path: "prof" } }, profiles: { allow_code: true } },
});

const resolveFrom = (
	cwd: string,
	file: string,
	explicit = Option.none<string>(),
	foreign: (path: string) => boolean = () => false,
) =>
	resolveProjectConfigFrom(
		{ pathArg: Option.none(), explicitConfigPath: explicit, cwd },
		Option.some(found(file)),
		Option.none(),
	).pipe(ownedByAnother(foreign), Effect.provide(ResolvingPlatform));

describe("a config found above the working directory", () => {
	it.effect(
		"with no repository, a config in an ancestor holds the profile's code; one in the working directory runs it",
		() =>
			withDir("okfit-workrepo-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* project(dir, key);
					yield* Effect.promise(() => mkdir(join(dir, "work"), { recursive: true }));
					const held = yield* resolveFrom(join(dir, "work"), join(dir, "okfit.toml"));
					assert.strictEqual(Option.getOrThrow(held.profile).code, "untrusted");
					assert.strictEqual(held.codeHold?.reason, "outside-repository");
					assert.strictEqual(loadsOf(key), 0);
					// the manifest still loaded: its vocabulary applies
					assert.strictEqual(Option.getOrThrow(held.profile).name, "prof");
					// control: standing in the config's own directory, the module runs
					const ran = yield* resolveFrom(dir, join(dir, "okfit.toml"));
					assert.strictEqual(Option.getOrThrow(ran.profile).code, "ran");
					assert.isUndefined(ran.codeHold);
					assert.strictEqual(loadsOf(key), 1);
				}),
			),
	);

	it.effect("inside the repository that holds the working directory, an ancestor config runs the code", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* project(dir, key, { ".git/HEAD": "ref: refs/heads/main\n", "work/sub/keep": "" });
				const resolved = yield* resolveFrom(join(dir, "work", "sub"), join(dir, "okfit.toml"));
				assert.strictEqual(Option.getOrThrow(resolved.profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("a repository below the config leaves the config outside it", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* project(dir, key, { "work/.git/HEAD": "ref: refs/heads/main\n", "work/sub/keep": "" });
				const resolved = yield* resolveFrom(join(dir, "work", "sub"), join(dir, "okfit.toml"));
				assert.strictEqual(Option.getOrThrow(resolved.profile).code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect(
		"a config above a repository another user owns is outside it, with no --foreign-owner remedy (outside before owner)",
		() =>
			withDir("okfit-workrepo-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* project(dir, key, { "work/.git/HEAD": "ref: refs/heads/main\n", "work/sub/keep": "" });
					const resolved = yield* resolveFrom(
						join(dir, "work", "sub"),
						join(dir, "okfit.toml"),
						Option.none(),
						namedEntry(".git"),
					);
					assert.strictEqual(resolved.codeHold?.reason, "outside-repository");
					assert.notInclude(resolved.codeHold?.because ?? "", "--foreign-owner");
					assert.strictEqual(
						resolved.codeHold?.remedy,
						"run okfit from the repository that holds the config, or use a config inside it",
					);
					assert.strictEqual(loadsOf(key), 0);
				}),
			),
	);

	it.effect(
		"a worktree's .git file marks a repository root when the user owns it, and no marker another owns does",
		() =>
			withDir("okfit-workrepo-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					// ownership is what is judged: a dangling gitdir line is still a marker, a validity check is not made
					yield* project(dir, key, { ".git": "gitdir: /elsewhere\n", "work/keep": "" });
					const own = yield* resolveFrom(join(dir, "work"), join(dir, "okfit.toml"));
					assert.strictEqual(Option.getOrThrow(own.profile).code, "ran");
					assert.strictEqual(loadsOf(key), 1);
					const planted = yield* resolveFrom(
						join(dir, "work"),
						join(dir, "okfit.toml"),
						Option.none(),
						namedEntry(".git"),
					);
					assert.strictEqual(Option.getOrThrow(planted.profile).code, "untrusted");
					assert.strictEqual(loadsOf(key), 1);
				}),
			),
	);

	it.effect("an explicit --config outside the repository is held too", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* project(dir, key, { "work/keep": "" });
				const explicit = join(dir, "okfit.toml");
				const resolved = yield* resolveFrom(join(dir, "work"), explicit, Option.some(explicit));
				assert.strictEqual(Option.getOrThrow(resolved.profile).code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("decides by real paths: a working directory and a config reached through links", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				// the repository, and a directory outside it that a link inside it leads to
				yield* project(join(dir, "outside"), key);
				yield* writeTree(dir, { "repo/.git/HEAD": "ref: refs/heads/main\n", "repo/keep": "" });
				yield* Effect.promise(() => symlink(join(dir, "outside"), join(dir, "repo", "escape")));
				// the config's spelling lies inside the repository; its real place does not
				const viaLink = yield* resolveFrom(join(dir, "repo"), join(dir, "repo", "escape", "okfit.toml"));
				assert.strictEqual(Option.getOrThrow(viaLink.profile).code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
				// a working directory reached through a link is judged where it really is
				yield* Effect.promise(() => symlink(join(dir, "repo"), join(dir, "alias")));
				yield* project(join(dir, "repo"), key);
				const aliased = yield* resolveFrom(join(dir, "alias"), join(dir, "alias", "okfit.toml"));
				assert.strictEqual(Option.getOrThrow(aliased.profile).code, "ran");
			}),
		),
	);
});

describe("what the held code state does to the set", () => {
	it.effect(
		"one profile-code-skipped finding says the config is outside the working repository, and trust cannot undo it",
		() =>
			withDir("okfit-workrepo-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, {
						"okfit.toml": `${PROJECT}\n[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\ntrusted = true\n`,
						"okf/index.md": "# Index\n",
						"prof/okfit-profile.toml": MANIFEST,
						"prof/checks.js": counting(key),
						"ss/aa/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../prof"\n',
						"ss/aa/index.md": "# Index\n",
						"ss/prof/okfit-profile.toml": MANIFEST,
						"ss/prof/checks.js": counting(key),
						"work/keep": "",
					});
					const winner: ProjectConfigFile = {
						path: join(dir, "okfit.toml"),
						resolver: "project",
						dir,
						value: {
							extensions: {},
							bundle: { path: "okf", profile: { path: "prof" } },
							profiles: { allow_code: true },
							checkouts: { ss: { repo: "o/n", path: "ss", kind: "path", bundles: ["aa"], trusted: true } },
						},
					};
					const resolved = yield* resolveProjectConfigFrom(
						{ pathArg: Option.none(), explicitConfigPath: Option.none(), cwd: join(dir, "work") },
						Option.some(winner),
						Option.none(),
					).pipe(Effect.provide(ResolvingPlatform));
					const set = yield* resolveBundleSet(resolved).pipe(
						Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
					);
					for (const name of ["okf", "aa"]) {
						const entry = entryNamed(set, name);
						assert.strictEqual(Option.getOrThrow(entry.profile).code, "untrusted", name);
						const skipped = entry.issues.filter((d) => d.code === "profile-code-skipped");
						assert.strictEqual(skipped.length, 1, name);
						assert.include(skipped[0]?.message ?? "", "no git repository holds the working directory", name);
					}
					assert.strictEqual(loadsOf(key), 0);
				}).pipe(Effect.provide(testProfiles)),
			),
	);
});

describe("who owns what runs", () => {
	it.effect("a .git directory another user owns is no repository root: the code is held and the message says so", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* project(dir, key, { ".git/HEAD": "ref: refs/heads/main\n", "work/keep": "" });
				const cwd = join(dir, "work");
				const planted = yield* resolveFrom(cwd, join(dir, "okfit.toml"), Option.none(), namedEntry(".git"));
				assert.strictEqual(Option.getOrThrow(planted.profile).code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
				assert.include(planted.codeHold?.because ?? "", "repository marker");
				assert.include(planted.codeHold?.because ?? "", "owned by another user");
				// control: the user's own marker runs it
				const own = yield* resolveFrom(cwd, join(dir, "okfit.toml"));
				assert.strictEqual(Option.getOrThrow(own.profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("a .git that is a symlink is no repository root, whoever owns what it points at", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				// the user's own directory, reached through a link a planter could have put in a shared directory
				yield* project(dir, key, { "elsewhere/HEAD": "ref: refs/heads/main\n", "work/keep": "" });
				yield* Effect.promise(() => symlink(join(dir, "elsewhere"), join(dir, ".git")));
				const cwd = join(dir, "work");
				const linked = yield* resolveFrom(cwd, join(dir, "okfit.toml"));
				assert.strictEqual(Option.getOrThrow(linked.profile).code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
				assert.include(linked.codeHold?.because ?? "", "repository marker");
				assert.include(linked.codeHold?.because ?? "", "link");
				// control: the same tree with a real directory, which the user owns, runs the code
				yield* Effect.promise(async () => {
					await rm(join(dir, ".git"));
					await mkdir(join(dir, ".git"));
					await writeFile(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
				});
				const real = yield* resolveFrom(cwd, join(dir, "okfit.toml"));
				assert.strictEqual(Option.getOrThrow(real.profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("a .git file, as a linked worktree and a submodule have, is a repository root the user owns", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* project(dir, key, { ".git": "gitdir: /elsewhere/.git/worktrees/w\n", "work/keep": "" });
				const cwd = join(dir, "work");
				const planted = yield* resolveFrom(cwd, join(dir, "okfit.toml"), Option.none(), namedEntry(".git"));
				assert.strictEqual(Option.getOrThrow(planted.profile).code, "untrusted");
				assert.include(planted.codeHold?.because ?? "", "owned by another user");
				assert.strictEqual(loadsOf(key), 0);
				const own = yield* resolveFrom(cwd, join(dir, "okfit.toml"));
				assert.strictEqual(Option.getOrThrow(own.profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("a config file another user owns holds the code, whatever repository holds it", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* project(dir, key, { ".git/HEAD": "ref: refs/heads/main\n" });
				const held = yield* resolveFrom(dir, join(dir, "okfit.toml"), Option.none(), namedEntry("okfit.toml"));
				assert.strictEqual(Option.getOrThrow(held.profile).code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
				assert.include(held.codeHold?.because ?? "", "okfit.toml is owned by another user");
				const control = yield* resolveFrom(dir, join(dir, "okfit.toml"));
				assert.strictEqual(Option.getOrThrow(control.profile).code, "ran");
			}),
		),
	);

	it.effect("a local config file another user owns holds the code, and the finding names it", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* project(dir, key, {
					".git/HEAD": "ref: refs/heads/main\n",
					"okfit.local.toml": '[bundle]\npath = "okf"\n',
				});
				const local = { path: join(dir, "okfit.local.toml"), value: { extensions: {}, bundle: { path: "okf" } } };
				const resolveWithLocal = (foreign: (path: string) => boolean) =>
					resolveProjectConfigFrom(
						{ pathArg: Option.none(), explicitConfigPath: Option.none(), cwd: dir },
						Option.some(found(join(dir, "okfit.toml"))),
						Option.some(local),
					).pipe(ownedByAnother(foreign), Effect.provide(ResolvingPlatform));
				const held = yield* resolveWithLocal(namedEntry("okfit.local.toml"));
				assert.strictEqual(Option.getOrThrow(held.profile).code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
				assert.include(held.codeHold?.because ?? "", "okfit.local.toml is owned by another user");
				// control: the same two files, both the user's, run the module
				const control = yield* resolveWithLocal(() => false);
				assert.strictEqual(Option.getOrThrow(control.profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("a manifest or a code module another user owns is never imported, and the manifest still loads", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* project(dir, key, { ".git/HEAD": "ref: refs/heads/main\n" });
				for (const file of ["okfit-profile.toml", "checks.js"]) {
					const held = yield* resolveFrom(dir, join(dir, "okfit.toml"), Option.none(), namedEntry(file));
					const profile = Option.getOrThrow(held.profile);
					assert.strictEqual(profile.code, "untrusted", file);
					assert.strictEqual(profile.name, "prof", file);
					assert.strictEqual(loadsOf(key), 0, file);
					assert.include(
						held.codeHold?.because ?? "",
						`${file === "checks.js" ? "code module" : "manifest"} is owned by another user`,
						file,
					);
				}
				const control = yield* resolveFrom(dir, join(dir, "okfit.toml"));
				assert.strictEqual(Option.getOrThrow(control.profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("with no repository, a working directory another user owns holds the code; the user's own runs it", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* project(dir, key);
				const held = yield* resolveFrom(dir, join(dir, "okfit.toml"), Option.none(), (path) => path === dir).pipe(
					Effect.provideService(ProcessOwner, { uid: process.getuid?.() }),
				);
				assert.strictEqual(Option.getOrThrow(held.profile).code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
				assert.include(held.codeHold?.because ?? "", "working directory is owned by another user");
				const own = yield* resolveFrom(dir, join(dir, "okfit.toml"));
				assert.strictEqual(Option.getOrThrow(own.profile).code, "ran");
			}),
		),
	);

	/** The project at `dir` resolved the way `okfit` does, with `owner` as what the front end provided. */
	const resolveWith = (dir: string, owner: ProcessOwnerValue, foreign: (path: string) => boolean = () => false) =>
		resolveProjectConfigFrom(
			{ pathArg: Option.none(), explicitConfigPath: Option.none(), cwd: dir },
			Option.some(found(join(dir, "okfit.toml"))),
			Option.none(),
		).pipe(ownedByAnother(foreign), Effect.provideService(ProcessOwner, owner), Effect.provide(ResolvingPlatform));

	it.effect("the uid a front end provides is the one every file is compared with", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* project(dir, key, { ".git/HEAD": "ref: refs/heads/main\n" });
				const real = process.getuid?.() ?? 0;
				const wrong = yield* resolveWith(dir, processOwnerOf(real + 1));
				assert.strictEqual(Option.getOrThrow(wrong.profile).code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
				const right = yield* resolveWith(dir, processOwnerOf(real));
				assert.strictEqual(Option.getOrThrow(right.profile).code, "ran");
				assert.isUndefined(right.codeOwnerNote);
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect(
		"a consumer that provides no process owner holds all profile code, and the finding says the owner is not known",
		() =>
			withDir("okfit-workrepo-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* project(dir, key, { ".git/HEAD": "ref: refs/heads/main\n" });
					// the default of the reference is "not known"
					assert.deepStrictEqual(yield* ProcessOwner.pipe(Effect.provide(Layer.empty)), { uid: undefined });
					const held = yield* resolveWith(dir, { uid: undefined });
					assert.strictEqual(Option.getOrThrow(held.profile).code, "untrusted");
					assert.include(held.codeHold?.because ?? "", "process owner is not known");
					assert.isUndefined(held.codeOwner);
					assert.isUndefined(held.codeOwnerNote);
					assert.strictEqual(loadsOf(key), 0);
					// control: the same project with the real uid runs the module
					const control = yield* resolveWith(dir, processOwnerOf(process.getuid?.()));
					assert.strictEqual(Option.getOrThrow(control.profile).code, "ran");
					assert.strictEqual(loadsOf(key), 1);
				}),
			),
	);

	it.effect("the working directory's owner stands in only when asked for, and a hold for ownership says so", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* project(dir, key, { ".git/HEAD": "ref: refs/heads/main\n" });
				// asked for: the owner of the real working directory stands in, the files match it, and the state says so
				const ran = yield* resolveWith(dir, { uid: undefined, workingDirectory: true });
				assert.strictEqual(Option.getOrThrow(ran.profile).code, "ran");
				assert.include(ran.codeOwnerNote ?? "", "owner of the working directory");
				assert.isDefined(ran.codeOwner);
				assert.strictEqual(loadsOf(key), 1);
				// a file that owner does not hold is held, and the finding names the fallback that decided
				const held = yield* resolveWith(dir, { uid: undefined, workingDirectory: true }, namedEntry("okfit.toml"));
				assert.strictEqual(Option.getOrThrow(held.profile).code, "untrusted");
				assert.include(held.codeHold?.because ?? "", "owned by another user");
				assert.include(held.codeHold?.because ?? "", "owner of the working directory");
				// the helper a front end calls builds exactly these two values
				assert.deepStrictEqual(processOwnerOf(7), { uid: 7 });
				assert.deepStrictEqual(processOwnerOf(undefined), { uid: undefined, workingDirectory: true });
			}),
		),
	);
});

describe("a mounted bundle's own config", () => {
	it.effect("owned by another user holds the code of the profile it names; the user's own config runs it", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const own = uniqueKey();
				const mounted = uniqueKey();
				yield* writeTree(dir, {
					".git/HEAD": "ref: refs/heads/main\n",
					"okfit.toml": `${PROJECT}\n[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\ntrusted = true\n`,
					"okf/index.md": "# Index\n",
					"prof/okfit-profile.toml": MANIFEST,
					"prof/checks.js": counting(own),
					"ss/aa/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../prof"\n',
					"ss/aa/index.md": "# Index\n",
					"ss/prof/okfit-profile.toml": MANIFEST,
					"ss/prof/checks.js": counting(mounted),
				});
				const winner: ProjectConfigFile = {
					path: join(dir, "okfit.toml"),
					resolver: "project",
					dir,
					value: {
						extensions: {},
						bundle: { path: "okf", profile: { path: "prof" } },
						profiles: { allow_code: true },
						checkouts: { ss: { repo: "o/n", path: "ss", kind: "path", bundles: ["aa"], trusted: true } },
					},
				};
				const setWith = (foreign: (path: string) => boolean) =>
					Effect.gen(function* () {
						const resolved = yield* resolveProjectConfigFrom(
							{ pathArg: Option.none(), explicitConfigPath: Option.none(), cwd: dir },
							Option.some(winner),
							Option.none(),
						).pipe(Effect.provide(ResolvingPlatform));
						return yield* resolveBundleSet(resolved).pipe(
							ownedByAnother(foreign),
							Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
						);
					});
				const held = yield* setWith((path) => path.endsWith("/ss/aa/okfit.toml"));
				const entry = entryNamed(held, "aa");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "untrusted");
				assert.strictEqual(loadsOf(mounted), 0);
				assert.include(
					entry.issues.find((issue) => issue.code === "profile-code-skipped")?.message ?? "",
					"owned by another user",
				);
				// the project's own bundle is another file, the user's, and still runs
				assert.strictEqual(Option.getOrThrow(entryNamed(held, "okf").profile).code, "ran");
				assert.strictEqual(loadsOf(own), 1);
				// control: with the mounted config the user's own, the mounted profile runs too
				const ran = yield* setWith(() => false);
				assert.strictEqual(Option.getOrThrow(entryNamed(ran, "aa").profile).code, "ran");
				assert.strictEqual(loadsOf(mounted), 1);
			}).pipe(Effect.provide(testProfiles)),
		),
	);
});

describe("where a table profile's path is anchored", () => {
	it.effect("at the directory of the config that names it, whatever --root says", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const named = uniqueKey();
				const rerouted = uniqueKey();
				yield* project(dir, named, { ".git/HEAD": "ref: refs/heads/main\n" });
				// the clone `--root` points at holds a profile of the same name
				yield* writeTree(dir, {
					"hostile/prof/okfit-profile.toml": MANIFEST,
					"hostile/prof/checks.js": counting(rerouted),
				});
				const hostile = join(dir, "hostile");
				const resolved = yield* resolveProjectConfigFrom(
					{ pathArg: Option.some(hostile), explicitConfigPath: Option.none(), cwd: hostile },
					Option.some(found(join(dir, "okfit.toml"))),
					Option.none(),
				).pipe(Effect.provide(ResolvingPlatform));
				// the project the command acts on is the one `--root` names; the profile is the config's own
				assert.strictEqual(resolved.projectRoot, hostile);
				assert.strictEqual(Option.getOrThrow(resolved.profile).code, "ran");
				assert.strictEqual(loadsOf(named), 1);
				assert.strictEqual(loadsOf(rerouted), 0);
			}),
		),
	);
});
