import { link as hardLink, mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { GitHistory } from "@okfit/profiles";
import { DateTime, Effect, Layer, Option } from "effect";
import { buildConfigLayer } from "../../src/config/layer.js";
import type { ResolvedProjectConfig } from "../../src/config/resolve.js";
import { resolveProjectConfig } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { resolveFolderSet } from "../../src/engine/run.js";
import { machineEnv } from "../utils/configEnv.js";
import { build, folderAt } from "../utils/folders.js";
import { withDir } from "../utils/git.js";
import { grantNone } from "../utils/grants.js";
import { TestPlatform } from "../utils/platform.js";
import { loadsOf, projectConfig, reloadTree, uniqueKey } from "../utils/profileReload.js";
import { gitAnswering, writeTree } from "../utils/set.js";

// `[profiles] allow_code = true` in a user-level or system config grants nothing. When that file is not the config that
// governs, nothing else says so: the finding is reported on it, whichever way the project's config was found.

const TRUE = "[profiles]\nallow_code = true\n";
const FALSE = "[profiles]\nallow_code = false\n";
const USER = "xdg/okfit/config.toml";
const SYSTEM = "etc/okfit/config.toml";

/** `explicit` is whether `--config` names the project's config, or the path it names. */
const resolveAt = (dir: string, explicit: boolean | string, layer = machineEnv(dir), cwd = dir) => {
	const named = explicit === true ? join(dir, "okfit.toml") : explicit;
	const explicitConfigPath = named === false ? Option.none<string>() : Option.some(named);
	const systemConfigDir = join(dir, "etc");
	return resolveProjectConfig({ pathArg: Option.none(), explicitConfigPath, cwd, systemConfigDir }).pipe(
		Effect.provide(buildConfigLayer({ explicitConfigPath, discoveryCwd: cwd, systemConfigDir })),
		Effect.provide(layer),
	);
};

const misplacedIn = (resolved: ResolvedProjectConfig) =>
	resolveBundleSet(resolved).pipe(
		Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
		Effect.map((set) => set.issues.filter((issue) => issue.code === "config-misplaced-key")),
	);

for (const explicit of [false, true]) {
	describe(`below a project config ${explicit ? "named with --config" : "found by discovery"}`, {
		timeout: 60_000,
	}, () => {
		it.effect("a true in the user and the system config is reported on each file, and grants nothing", () =>
			withDir("okfit-overridden-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, { ...reloadTree(key), "okfit.toml": projectConfig(""), [USER]: TRUE, [SYSTEM]: TRUE });
					const resolved = yield* resolveAt(dir, explicit);
					assert.strictEqual(resolved.codeHold?.reason, "config-unset");
					assert.strictEqual(loadsOf(key), 0);
					const issues = yield* misplacedIn(resolved);
					assert.deepStrictEqual(
						issues.map((issue) => [issue.file, issue.severity]),
						[
							[join(dir, USER), "warning"],
							[join(dir, SYSTEM), "warning"],
						],
					);
					for (const issue of issues) {
						assert.strictEqual(
							issue.message,
							`"profiles" in ${issue.file} is ignored; only allow_code = false is honoured from a user-level or system config (it holds profile code on this machine), and allow_code = true belongs in the project's config (okfit.toml or okfit.local.toml)`,
						);
					}
				}),
			),
		);

		it.effect("it lifts no hold: a project whose own true is not granted stays ungranted", () =>
			withDir("okfit-overridden-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, { ...reloadTree(key), [USER]: TRUE });
					const resolved = yield* resolveAt(dir, explicit, Layer.provideMerge(grantNone, machineEnv(dir)));
					assert.strictEqual(resolved.codeHold?.reason, "ungranted");
					assert.strictEqual(loadsOf(key), 0);
					assert.lengthOf(yield* misplacedIn(resolved), 1);
				}),
			),
		);

		it.effect("a false in the system config holds the code and is no misplaced key, beside a true in the user's", () =>
			withDir("okfit-overridden-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, { ...reloadTree(key), [USER]: TRUE, [SYSTEM]: FALSE });
					const resolved = yield* resolveAt(dir, explicit);
					assert.strictEqual(resolved.codeHold?.reason, "config-false");
					assert.include(resolved.codeHold?.because ?? "", join(dir, SYSTEM));
					assert.strictEqual(loadsOf(key), 0);
					assert.deepStrictEqual(
						(yield* misplacedIn(resolved)).map((issue) => issue.file),
						[join(dir, USER)],
					);
				}),
			),
		);

		it.effect("the project's own [lint] level applies, and a file with no switch is not reported", () =>
			withDir("okfit-overridden-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, {
						...reloadTree(uniqueKey()),
						"okfit.toml": projectConfig('[lint]\nconfig_misplaced_key = "off"\n'),
						[USER]: TRUE,
					});
					assert.deepStrictEqual(yield* misplacedIn(yield* resolveAt(dir, explicit)), []);
					yield* writeTree(dir, { "okfit.toml": projectConfig(""), [USER]: '[bundle]\npath = "elsewhere"\n' });
					assert.deepStrictEqual(yield* misplacedIn(yield* resolveAt(dir, explicit)), []);
				}),
			),
		);

		it.effect("the folder engine reads the same system tier and reports the same file", () =>
			withDir("okfit-overridden-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { ...reloadTree(uniqueKey()), "okfit.toml": projectConfig(""), [SYSTEM]: TRUE });
					const folder = folderAt(dir, {
						explicitConfigPath: explicit ? Option.some(join(dir, "okfit.toml")) : Option.none(),
						systemConfigDir: join(dir, "etc"),
					});
					const { set } = yield* Effect.gen(function* () {
						return yield* resolveFolderSet(yield* build(), folder, {
							now: DateTime.makeUnsafe("2026-10-01T00:00:00Z"),
							tier: "edit",
						});
					}).pipe(Effect.scoped, Effect.provide(Layer.provideMerge(GitHistory.layerTest({}), machineEnv(dir))));
					assert.deepStrictEqual(
						set.issues.filter((issue) => issue.code === "config-misplaced-key").map((issue) => issue.file),
						[join(dir, SYSTEM)],
					);
				}),
			),
		);
	});
}

describe("below a user-level config that governs", { timeout: 60_000 }, () => {
	it.effect("a true in the system config is reported on it, beside the one in the config that won", () =>
		withDir("okfit-overridden-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { [USER]: TRUE, [SYSTEM]: TRUE, "okf/index.md": "# Index\n", ".git/HEAD": "x" });
				const resolved = yield* resolveAt(dir, false);
				assert.strictEqual(resolved.codeHold?.reason, "not-project");
				assert.deepStrictEqual(
					(yield* misplacedIn(resolved)).map((issue) => issue.file),
					[join(dir, USER), join(dir, SYSTEM)],
				);
			}),
		),
	);
});

/** Makes `<dir>/<from>` a symbolic link to `<dir>/<to>`. */
const link = (dir: string, from: string, to: string) =>
	Effect.promise(async () => {
		await mkdir(dirname(join(dir, from)), { recursive: true });
		await symlink(join(dir, to), join(dir, from));
	});

describe("one file reached twice", { timeout: 60_000 }, () => {
	for (const [name, tier] of [
		["user", USER],
		["system", SYSTEM],
	] as const) {
		for (const linked of [false, true]) {
			it.effect(
				`--config naming the ${name} config${linked ? " through a link" : ""}: its true takes effect and is not reported`,
				() =>
					withDir("okfit-overridden-", (dir) =>
						Effect.gen(function* () {
							const key = uniqueKey();
							const own = dirname(join(dir, tier));
							yield* writeTree(own, { ...reloadTree(key), "config.toml": projectConfig("") + TRUE });
							if (linked) yield* link(dir, "link", dirname(tier));
							const named = linked ? join(dir, "link/config.toml") : join(dir, tier);
							const resolved = yield* resolveAt(dir, named, undefined, own);
							assert.isUndefined(resolved.codeHold);
							assert.strictEqual(loadsOf(key), 1);
							assert.deepStrictEqual(yield* misplacedIn(resolved), []);
						}),
					),
			);
		}
	}

	// Two paths of one file whose real paths differ, as two letter cases of one path do on a case-insensitive disk.
	it.effect("--config naming the user config by a path whose real path differs is still that file", () =>
		withDir("okfit-overridden-", (dir) =>
			Effect.gen(function* () {
				const own = dirname(join(dir, USER));
				yield* writeTree(own, { ...reloadTree(uniqueKey()), "config.toml": projectConfig("") + TRUE });
				const named = join(own, "same.toml");
				yield* Effect.promise(() => hardLink(join(dir, USER), named));
				assert.deepStrictEqual(yield* misplacedIn(yield* resolveAt(dir, named, undefined, own)), []);
			}),
		),
	);

	it.effect("--config naming the user's config still reports the true of the system's, and its false still holds", () =>
		withDir("okfit-overridden-", (dir) =>
			Effect.gen(function* () {
				const own = dirname(join(dir, USER));
				yield* writeTree(own, { ...reloadTree(uniqueKey()), "config.toml": projectConfig("") + TRUE });
				yield* writeTree(dir, { [SYSTEM]: TRUE });
				const reported = yield* resolveAt(dir, join(dir, USER), undefined, own);
				assert.deepStrictEqual(
					(yield* misplacedIn(reported)).map((issue) => issue.file),
					[join(dir, SYSTEM)],
				);
				yield* writeTree(dir, { [SYSTEM]: FALSE });
				const held = yield* resolveAt(dir, join(dir, USER), undefined, own);
				assert.strictEqual(held.codeHold?.reason, "config-false");
			}),
		),
	);

	it.effect("a false that two tiers reach in one file is still a refusal", () =>
		withDir("okfit-overridden-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...reloadTree(uniqueKey()), [USER]: FALSE });
				yield* link(dir, SYSTEM, USER);
				const held = yield* resolveAt(dir, true);
				assert.strictEqual(held.codeHold?.reason, "config-false");
				assert.include(held.codeHold?.because ?? "", join(dir, USER));
			}),
		),
	);

	for (const explicit of [false, true]) {
		it.effect(`two tiers that are one file give one finding (${explicit ? "--config" : "discovery"})`, () =>
			withDir("okfit-overridden-", (dir) =>
				Effect.gen(function* () {
					yield* writeTree(dir, { ...reloadTree(uniqueKey()), "okfit.toml": projectConfig(""), [USER]: TRUE });
					yield* link(dir, SYSTEM, USER);
					assert.deepStrictEqual(
						(yield* misplacedIn(yield* resolveAt(dir, explicit))).map((issue) => issue.file),
						[join(dir, USER)],
					);
				}),
			),
		);
	}

	it.effect("the config that governs, reached again through a lower tier, gives one finding", () =>
		withDir("okfit-overridden-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { [USER]: TRUE, "okf/index.md": "# Index\n", ".git/HEAD": "x" });
				yield* link(dir, SYSTEM, USER);
				const resolved = yield* resolveAt(dir, false);
				assert.strictEqual(resolved.codeHold?.reason, "not-project");
				assert.deepStrictEqual(
					(yield* misplacedIn(resolved)).map((issue) => issue.file),
					[join(dir, USER)],
				);
			}),
		),
	);
});
