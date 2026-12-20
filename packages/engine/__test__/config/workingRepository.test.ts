import { randomUUID } from "node:crypto";
import { mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import type { ProjectConfigFile } from "../../src/config/resolve.js";
import { resolveProjectConfigFrom } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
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
const PROJECT = '[bundle]\npath = "okf"\n[bundle.profile]\npath = "prof"\n';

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
	value: { extensions: {}, bundle: { path: "okf", profile: { path: "prof" } } },
});

const resolveFrom = (cwd: string, file: string, explicit = Option.none<string>()) =>
	resolveProjectConfigFrom(
		{ pathArg: Option.none(), explicitConfigPath: explicit, cwd },
		Option.some(found(file)),
		Option.none(),
	).pipe(Effect.provide(TestPlatform));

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
					assert.isTrue(held.configOutsideRepository);
					assert.strictEqual(loadsOf(key), 0);
					// the manifest still loaded: its vocabulary applies
					assert.strictEqual(Option.getOrThrow(held.profile).name, "prof");
					// control: standing in the config's own directory, the module runs
					const ran = yield* resolveFrom(dir, join(dir, "okfit.toml"));
					assert.strictEqual(Option.getOrThrow(ran.profile).code, "ran");
					assert.isFalse(ran.configOutsideRepository);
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

	it.effect("a worktree's .git file marks a repository root as a directory does", () =>
		withDir("okfit-workrepo-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* project(dir, key, { ".git": "gitdir: /elsewhere\n", "work/keep": "" });
				const resolved = yield* resolveFrom(join(dir, "work"), join(dir, "okfit.toml"));
				assert.strictEqual(Option.getOrThrow(resolved.profile).code, "ran");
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
							checkouts: { ss: { repo: "o/n", path: "ss", kind: "path", bundles: ["aa"], trusted: true } },
						},
					};
					const resolved = yield* resolveProjectConfigFrom(
						{ pathArg: Option.none(), explicitConfigPath: Option.none(), cwd: join(dir, "work") },
						Option.some(winner),
						Option.none(),
					).pipe(Effect.provide(TestPlatform));
					const set = yield* resolveBundleSet(resolved).pipe(
						Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
					);
					for (const name of ["okf", "aa"]) {
						const entry = entryNamed(set, name);
						assert.strictEqual(Option.getOrThrow(entry.profile).code, "untrusted", name);
						const skipped = entry.issues.filter((d) => d.code === "profile-code-skipped");
						assert.strictEqual(skipped.length, 1, name);
						assert.include(skipped[0]?.message ?? "", "outside the git repository", name);
					}
					assert.strictEqual(loadsOf(key), 0);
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
				).pipe(Effect.provide(TestPlatform));
				// the project the command acts on is the one `--root` names; the profile is the config's own
				assert.strictEqual(resolved.projectRoot, hostile);
				assert.strictEqual(Option.getOrThrow(resolved.profile).code, "ran");
				assert.strictEqual(loadsOf(named), 1);
				assert.strictEqual(loadsOf(rerouted), 0);
			}),
		),
	);
});
