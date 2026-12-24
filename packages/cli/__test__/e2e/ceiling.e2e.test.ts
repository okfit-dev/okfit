/**
 * @module-tag e2e
 */

// A bundle whose own config says `access = "read"` is refused by every command that writes, though the project that
// mounts it says read-write everywhere. Each refusal is run against the same bundle without the key as a control.

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { commit, initRepo } from "./utils/repo.js";
import { note, setProject } from "./utils/set.js";

const TYPES =
	"\n[types.Note]\nrequire_verified = true\n\n[types.Note.scaffold]\nbody = '''\n# {{title}}\n'''\n\n[lint]\nindex_missing = \"warn\"\n\n[lint.markdown]\nno_trailing_spaces = \"error\"\n";
const kitConfig = (access: string) => `[bundle]\npath = "."\nprofile = "none"\n${access}${TYPES}`;
const CEILING = 'access = "read"\n';
const OWN_REASON = 'Its own okfit.toml sets access = "read" under [bundle]';

const scenario = (access: string) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		yield* Effect.promise(async () => {
			await writeSeedInto(sandbox.cwd, {
				...setProject({ sharedAccess: "read-write" }),
				"bundles/shared/kit/okfit.toml": kitConfig(access),
				"bundles/shared/kit/x.md": note("verified:\n  - by: human:ada\n    at: 2026-09-01T00:00:00Z\n"),
				"bundles/shared/kit/y.md": note("", "Trailing spaces.   \n\n\n\nMore.\n"),
			});
			await writeFile(
				join(sandbox.env.HOME ?? "", ".gitconfig"),
				"[user]\n\tname = Ada Lovelace\n\temail = ada@example.com\n",
				"utf8",
			);
			await initRepo(sandbox.cwd, sandbox.env);
			await commit(sandbox.cwd, { message: "seed", authoredAt: "2026-09-02T00:00:00+00:00" }, sandbox.env);
		});
		const env = { ...sandbox.env, GIT_CONFIG_SYSTEM: "/dev/null", OKFIT_NOW: "2026-10-01T00:00:00Z" };
		const run = (args: ReadonlyArray<string>, over: { readonly cwd?: string } = {}) =>
			runOkfit(args, { cwd: over.cwd ?? sandbox.cwd, env }).pipe(Effect.provide(TestPlatform));
		const kit = join(sandbox.cwd, "bundles/shared/kit");
		const tree = Effect.promise(async () => {
			const names = (await readdir(kit, { recursive: true })).sort();
			return Promise.all(
				names.map(async (name) => [name, await readFile(join(kit, name), "utf8").catch(() => "dir")] as const),
			);
		});
		return { sandbox, env, run, tree, kit };
	}).pipe(Effect.provide(TestPlatform));

const WRITERS: ReadonlyArray<readonly [name: string, args: ReadonlyArray<string>]> = [
	["sync", ["sync", "--bundle", "kit"]],
	["verify", ["verify", "y", "--bundle", "kit"]],
	["verify --all", ["verify", "--all", "--bundle", "kit"]],
	["verify --revoke", ["verify", "--revoke", "x", "--bundle", "kit"]],
	["validate --fix", ["validate", "--bundle", "kit", "--target", "0.3", "--fix"]],
	["lint --fix", ["lint", "--fix", "bundles/shared/kit/y.md"]],
	["mv", ["mv", "x", "moved", "--bundle", "kit"]],
	["new", ["new", "Note", "--set", "title=Fresh", "--set", "description=A fresh one.", "--bundle", "kit"]],
];

/** A type whose files go into `kit`, seen from the bundle around it. */
const INNER = '\n[types.Inner.scaffold]\nfile = "kit/{slug}.md"\nbody = "Text."\n';

/** The same writers over a bundle the project declares around `kit`. */
const WITHIN: ReadonlyArray<readonly [name: string, args: ReadonlyArray<string>]> = [
	["sync", ["sync"]],
	["verify", ["verify", "kit/y"]],
	["verify --all", ["verify", "--all"]],
	["verify --revoke", ["verify", "--revoke", "kit/x"]],
	["validate --fix", ["validate", "--target", "0.3", "--fix"]],
	["lint --fix", ["lint", "--fix", "bundles/shared/kit/y.md"]],
	["mv", ["mv", "kit/x", "kit/moved"]],
	["mv out of it", ["mv", "kit/x", "moved"]],
	["new", ["new", "Inner", "--set", "title=Fresh", "--set", "description=A fresh one."]],
];

describe("a ceiling set only in the bundle's own config", () => {
	for (const [name, args] of WRITERS) {
		it.effect(`refuses ${name} and changes nothing`, () =>
			Effect.gen(function* () {
				const closed = yield* scenario(CEILING);
				const before = yield* closed.tree;
				const refused = yield* closed.run(args);
				assert.strictEqual(refused.exitCode, 64, refused.stdout + refused.stderr);
				assert.match(refused.stderr, /read-only/);
				assert.deepStrictEqual(yield* closed.tree, before);

				const open = yield* scenario("");
				const original = yield* open.tree;
				const allowed = yield* open.run(args);
				assert.notStrictEqual(allowed.exitCode, 64, allowed.stderr);
				assert.notDeepEqual(yield* open.tree, original);
			}),
		);
	}

	for (const [name, args] of WITHIN) {
		it.effect(`refuses ${name} from a bundle the project declares around it, and changes nothing`, () =>
			Effect.gen(function* () {
				const around = (sandbox: { readonly cwd: string }) =>
					Effect.promise(async () => {
						// A link that resolves only from the root of the bundle around `kit`: a migration fix to apply.
						await writeFile(join(sandbox.cwd, "bundles/shared/kit/z.md"), note("", "See [z](kit/z.md).\n"));
						await writeFile(
							join(sandbox.cwd, "okfit.toml"),
							`[bundle]\npath = "bundles/shared"\nname = "whole"\nprofile = "none"\n${TYPES}${INNER}\n[checkouts.shared]\nrepo = "acme/shared"\npath = "bundles/shared"\nkind = "path"\naccess = "read-write"\nbundles = []\n`,
						);
					});
				const closed = yield* scenario(CEILING);
				yield* around(closed.sandbox);
				const before = yield* closed.tree;
				const refused = yield* closed.run(args);
				assert.strictEqual(refused.exitCode, 64, refused.stdout + refused.stderr);
				assert.include(refused.stderr, "holds files of another bundle, which is read-only");
				assert.deepStrictEqual(yield* closed.tree, before);

				const open = yield* scenario("");
				yield* around(open.sandbox);
				const original = yield* open.tree;
				const allowed = yield* open.run(args);
				assert.notStrictEqual(allowed.exitCode, 64, allowed.stderr);
				assert.notDeepEqual(yield* open.tree, original);
			}),
		);
	}

	it.effect("is what the refusal names, and the skipped note of a run over every bundle", () =>
		Effect.gen(function* () {
			const { run, tree } = yield* scenario(CEILING);
			const refused = yield* run(["sync", "--bundle", "kit"]);
			assert.include(refused.stderr, OWN_REASON);
			assert.notInclude(refused.stderr, "checkout");
			const before = yield* tree;
			const every = yield* run(["sync"]);
			assert.include(every.stderr, 'note: skipped bundle "kit": read-only (its own okfit.toml)\n');
			assert.deepStrictEqual(yield* tree, before);
		}),
	);

	it.effect("is named beside a read-only checkout", () =>
		Effect.gen(function* () {
			const { run, sandbox } = yield* scenario(CEILING);
			const file = join(sandbox.cwd, "okfit.toml");
			yield* Effect.promise(async () =>
				writeFile(file, (await readFile(file, "utf8")).replace('access = "read-write"', 'access = "read"')),
			);
			const refused = yield* run(["sync", "--bundle", "kit"]);
			assert.include(refused.stderr, `It comes from checkout "shared". ${OWN_REASON}`);
			const every = yield* run(["sync"]);
			assert.include(every.stderr, 'skipped bundle "kit": read-only (checkout "shared" and its own okfit.toml)\n');
			assert.include(every.stderr, 'skipped bundle "patterns": read-only (checkout "shared")\n');
		}),
	);

	it.effect("is told by context, as text and as JSON", () =>
		Effect.gen(function* () {
			const { run } = yield* scenario(CEILING);
			const text = yield* run(["context"]);
			assert.strictEqual(text.exitCode, 0, text.stderr);
			assert.include(text.stdout, "  kit  present  read  bundles/shared/kit\n    read-only by: its own okfit.toml\n");
			const json = JSON.parse((yield* run(["context", "--format", "json"])).stdout) as {
				readonly bundles: ReadonlyArray<{ readonly name: string; readonly read_only_by?: ReadonlyArray<string> }>;
			};
			const by = (name: string) => json.bundles.find((bundle) => bundle.name === name)?.read_only_by;
			assert.deepStrictEqual(by("kit"), ["okfit.toml"]);
			assert.isUndefined(by("patterns"));
		}),
	);

	it.effect("stops init writing into the bundle or under it, and not init of a project that is the bundle", () =>
		Effect.gen(function* () {
			const { run, tree } = yield* scenario(CEILING);
			const before = yield* tree;
			for (const bundle of ["bundles/shared/kit", "bundles/shared/kit/inner"]) {
				const refused = yield* run(["init", "--root", ".", "--bundle", bundle, "--profile", "none"]);
				assert.strictEqual(refused.exitCode, 64, refused.stderr);
				assert.include(refused.stderr, 'sets access = "read" under [bundle]');
			}
			assert.deepStrictEqual(yield* tree, before);
			const own = yield* run(["init", "--root", "bundles/shared/kit", "--profile", "none"]);
			assert.notInclude(own.stderr, "read-only");
		}),
	);

	it.effect("does not stop the repository that holds it", () =>
		Effect.gen(function* () {
			const { run, kit, sandbox } = yield* scenario(CEILING);
			for (const [root, args] of [
				[kit, ["verify", "y"]],
				[join(sandbox.cwd, "bundles/shared"), ["sync"]],
			] as const) {
				const result = yield* run(args, { cwd: root });
				assert.notStrictEqual(result.exitCode, 64, result.stderr);
				assert.notInclude(result.stderr, "read-only");
			}
			assert.include(yield* Effect.promise(() => readFile(join(kit, "y.md"), "utf8")), "human:ada");
		}),
	);

	it.effect("holds a mounted bundle whose config does not decode, as the listing says", () =>
		Effect.gen(function* () {
			const { run } = yield* scenario('access = "read-write"\n');
			const text = yield* run(["context"]);
			assert.include(text.stdout, "  kit  invalid  read  bundles/shared/kit\n    read-only by: its own okfit.toml\n");
			const refused = yield* run(["sync", "--bundle", "kit"]);
			assert.notStrictEqual(refused.exitCode, 0);
		}),
	);
});

describe("the key in a user-level config", () => {
	it.effect("holds nothing and is named", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			const dir = join(sandbox.env.XDG_CONFIG_HOME ?? "", "okfit");
			yield* Effect.promise(async () => {
				await mkdir(dir, { recursive: true });
				await writeFile(join(dir, "config.toml"), '[bundle]\nprofile = "none"\naccess = "read"\n');
				await writeSeedInto(sandbox.cwd, { "okf/index.md": "# Index\n", "okf/a.md": note() });
			});
			const run = (args: ReadonlyArray<string>) =>
				runOkfit(args, { cwd: sandbox.cwd, env: sandbox.env }).pipe(Effect.provide(TestPlatform));
			const validated = yield* run(["validate"]);
			assert.include(validated.stdout, '"bundle.access" in ');
			assert.include(validated.stdout, "config-misplaced-key");
			const synced = yield* run(["sync"]);
			assert.notInclude(synced.stderr, "read-only");
		}),
	);
});
