import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git, GitCommandError, NotARepositoryError } from "@effected/git";
import { Effect, Layer, Option } from "effect";
import { localTrackedFindings } from "../../src/config/localTracked.js";
import { profileCodeOf } from "../utils/codeHold.js";
import { commit, git, initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { loadsOf, uniqueKey } from "../utils/profileReload.js";
import { entryNamed, resolvedAt, setAt, writeTree } from "../utils/set.js";

// A local overlay (`okfit.local.toml`) that git tracks is no longer private to the machine: a clone brings it. It can still
// refuse (`allow_code = false`, `trusted = false`), but its `allow_code = true` and `[checkouts.<n>] trusted = true` grant
// nothing, exactly as under `--no-local`.

const INDEX = "# Index\n";
const DATE = "2026-09-01T00:00:00+00:00";
const QUIET = '[profile]\nname = "prof"\ncontract = 1\nchecks = "./checks.js"\n';
const counting = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default () => ({ checks: [] });\n`;

/** A project whose own bundle `okf` is served by the path profile `prof`, committed with no local file yet. */
const ownProject = (config: string, key: string) => ({
	"okfit.toml": `${config}[bundle]\npath = "okf"\n[bundle.profile]\npath = "prof"\n`,
	"okf/index.md": INDEX,
	"prof/okfit-profile.toml": QUIET,
	"prof/checks.js": counting(key),
});

/** A project whose bundle `aa` lives in the path checkout `ss` and is served by the profile `ss/prof`. */
const mountedProject = (config: string, key: string) => ({
	"okfit.toml": `${config}[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\n`,
	"ss/aa/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../prof"\n',
	"ss/aa/index.md": INDEX,
	"ss/prof/okfit-profile.toml": QUIET,
	"ss/prof/checks.js": counting(key),
});

const repository = (dir: string, committed: Readonly<Record<string, string>>) =>
	Effect.gen(function* () {
		yield* writeTree(dir, committed);
		initRepo(dir);
		commit(dir, "seed", DATE);
	});

/** A real `Git` over the live platform, so the tracked-file question is answered by the repository itself. */
const realGit = Git.layer.pipe(Layer.provide(TestPlatform));

const setOf = (dir: string) => setAt(dir, realGit);

describe("a local file that git tracks grants nothing", { timeout: 60_000 }, () => {
	it.effect("its allow_code = true does not switch profile code on, and the control without tracking does", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* repository(dir, ownProject("", key));
				yield* writeTree(dir, { "okfit.local.toml": "[profiles]\nallow_code = true\n" });
				git(dir, ["add", "okfit.local.toml"]);
				const resolved = yield* resolvedAt(dir);
				assert.strictEqual(profileCodeOf(resolved), "disallowed");
				assert.strictEqual(Option.getOrThrow(resolved.profile).code, "disallowed");
				assert.include(resolved.codeHold?.because ?? "", "okfit.local.toml");
				assert.include(resolved.codeHold?.because ?? "", "git tracks that file");
				assert.strictEqual(loadsOf(key), 0);
				// control: the same file, no longer in the index, is the user's private switch
				git(dir, ["rm", "--cached", "-q", "okfit.local.toml"]);
				const on = yield* resolvedAt(dir);
				assert.strictEqual(profileCodeOf(on), "run");
				assert.strictEqual(Option.getOrThrow(on.profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("a true in the project file still runs the code beside a tracked local file", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* repository(dir, ownProject("[profiles]\nallow_code = true\n", key));
				yield* writeTree(dir, { "okfit.local.toml": "[profiles]\nallow_code = true\n" });
				git(dir, ["add", "okfit.local.toml"]);
				const resolved = yield* resolvedAt(dir);
				assert.strictEqual(profileCodeOf(resolved), "run");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("it can still refuse: a tracked allow_code = false holds the code the project file allows", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* repository(dir, ownProject("[profiles]\nallow_code = true\n", key));
				yield* writeTree(dir, { "okfit.local.toml": "[profiles]\nallow_code = false\n" });
				git(dir, ["add", "okfit.local.toml"]);
				const resolved = yield* resolvedAt(dir);
				assert.strictEqual(profileCodeOf(resolved), "disallowed");
				assert.include(resolved.codeHold?.because ?? "", "allow_code is false in okfit.local.toml");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("its trusted = true for a checkout grants nothing, and the control without tracking runs the code", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* repository(dir, mountedProject("[profiles]\nallow_code = true\n", key));
				yield* writeTree(dir, { "okfit.local.toml": "[checkouts.ss]\ntrusted = true\n" });
				git(dir, ["add", "okfit.local.toml"]);
				const held = yield* resolvedAt(dir);
				assert.deepStrictEqual(held.trustedCheckouts, []);
				assert.strictEqual(Option.getOrThrow(entryNamed(yield* setOf(dir), "aa").profile).code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
				git(dir, ["rm", "--cached", "-q", "okfit.local.toml"]);
				const granted = yield* resolvedAt(dir);
				assert.deepStrictEqual(granted.trustedCheckouts, ["ss"]);
				assert.strictEqual(Option.getOrThrow(entryNamed(yield* setOf(dir), "aa").profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("the rest of a tracked local file still applies: only the grants are withheld", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* repository(dir, ownProject("", key));
				yield* writeTree(dir, {
					"okfit.local.toml": '[profiles]\nallow_code = true\n[bundles.pv]\npath = "pv"\n',
					"pv/index.md": INDEX,
					"pv/okfit.toml": '[bundle]\npath = "."\nprofile = "none"\n',
				});
				git(dir, ["add", "okfit.local.toml"]);
				const set = yield* setOf(dir);
				assert.isDefined(set.bundles.find((entry) => entry.name === "pv"));
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("outside a git repository the local file is honoured, as before", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, ownProject("", key));
				yield* writeTree(dir, { "okfit.local.toml": "[profiles]\nallow_code = true\n" });
				const resolved = yield* resolvedAt(dir);
				assert.strictEqual(profileCodeOf(resolved), "run");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	// Git that cannot answer is not "not tracked": a file whose tracking is unknown is treated as tracked, so a clone's grant
	// never runs code because git was missing, broken or refused the directory. Only "not a repository" is a real "no".
	const failing = (error: GitCommandError | NotARepositoryError) =>
		Git.layerTest({ lsFiles: () => Effect.fail(error) });
	const broken = (cwd: string) =>
		failing(new GitCommandError({ kind: "failed", args: ["ls-files"], cwd, stderr: "fatal: boom", detail: "boom" }));

	it.effect("when git cannot answer, the local file's allow_code = true grants nothing and the finding says why", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* repository(dir, ownProject("", key));
				yield* writeTree(dir, { "okfit.local.toml": "[profiles]\nallow_code = true\n" });
				const resolved = yield* resolvedAt(dir, broken(dir));
				assert.strictEqual(profileCodeOf(resolved), "disallowed");
				assert.include(resolved.codeHold?.because ?? "", "okfit.local.toml");
				assert.include(resolved.codeHold?.because ?? "", "git could not say whether that file is tracked");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("when git cannot answer, a checkout's trusted = true in the local file grants nothing", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* repository(dir, mountedProject("[profiles]\nallow_code = true\n", key));
				yield* writeTree(dir, { "okfit.local.toml": "[checkouts.ss]\ntrusted = true\n" });
				const held = yield* resolvedAt(dir, broken(dir));
				assert.deepStrictEqual(held.trustedCheckouts, []);
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("when git cannot answer, a false in the local file still refuses", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* repository(dir, ownProject("[profiles]\nallow_code = true\n", key));
				yield* writeTree(dir, { "okfit.local.toml": "[profiles]\nallow_code = false\n" });
				const resolved = yield* resolvedAt(dir, broken(dir));
				assert.strictEqual(profileCodeOf(resolved), "disallowed");
				assert.include(resolved.codeHold?.because ?? "", "allow_code is false in okfit.local.toml");
			}),
		),
	);

	it.effect("'not a repository' is a real answer: the local file is honoured", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, ownProject("", key));
				yield* writeTree(dir, { "okfit.local.toml": "[profiles]\nallow_code = true\n" });
				const resolved = yield* resolvedAt(dir, failing(new NotARepositoryError({ cwd: dir })));
				assert.strictEqual(profileCodeOf(resolved), "run");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("with git not installed (the spawn fails), the local file's allow_code = true grants nothing", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, ownProject("", key));
				yield* writeTree(dir, { "okfit.local.toml": "[profiles]\nallow_code = true\n" });
				const resolved = yield* resolvedAt(
					dir,
					failing(
						new GitCommandError({
							kind: "failed",
							args: ["ls-files"],
							cwd: dir,
							stderr: "",
							detail: "spawn git ENOENT",
						}),
					),
				);
				assert.strictEqual(profileCodeOf(resolved), "disallowed");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("the config-local-tracked finding says that the file's grants count for nothing", () =>
		withDir("okfit-tracked-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* repository(dir, ownProject("", key));
				yield* writeTree(dir, { "okfit.local.toml": "[profiles]\nallow_code = true\n" });
				git(dir, ["add", "okfit.local.toml"]);
				const findings = yield* localTrackedFindings(yield* setOf(dir)).pipe(
					Effect.provide(Layer.merge(TestPlatform, realGit)),
				);
				assert.strictEqual(findings.length, 1);
				const message = findings[0]?.message ?? "";
				assert.include(message, "allow_code = true");
				assert.include(message, "trusted = true");
				assert.include(message, "grant nothing");
				assert.include(message, join("okfit.local.toml"));
			}),
		),
	);
});
