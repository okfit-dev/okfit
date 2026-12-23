import { join } from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { AppDirs, Xdg, XdgPaths } from "@effected/xdg";
import { OkfitConfigFile } from "@okfit/core";
import { Effect, Layer, Option } from "effect";
import { buildConfigLayer, machineConfigLayer } from "../../src/config/layer.js";
import { HostRestriction } from "../../src/config/owner.js";
import type { ProjectConfigFile } from "../../src/config/resolve.js";
import { resolveProjectConfig, resolveProjectConfigFrom } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { profileCodeOf } from "../utils/codeHold.js";
import { withDir } from "../utils/git.js";
import { grantAll } from "../utils/grants.js";
import { testProcessOwner } from "../utils/owner.js";
import { ResolvingPlatform, TestPlatform } from "../utils/platform.js";
import { loadsOf, uniqueKey } from "../utils/profileReload.js";
import { testProfiles } from "../utils/profiles.js";
import { entryNamed, gitAnswering, writeTree } from "../utils/set.js";

// Profile code is off unless the project's own config says `[profiles] allow_code = true`; `false` wins from any tier, and
// a user-level or system config can only withhold.

const counting = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default () => ({ checks: [] });\n`;
const MANIFEST = '[profile]\nname = "prof"\ncontract = 1\nchecks = "./checks.js"\n';
const MANIFEST_ONLY = '[profile]\nname = "prof"\ncontract = 1\n\n[types.Recipe]\ndescription = "One dish."\n';

const project = (key: string, config: string, extra: Readonly<Record<string, string>> = {}) => ({
	"okfit.toml": `[bundle]\npath = "okf"\n[bundle.profile]\npath = "prof"\n${config}`,
	"okf/index.md": "# Index\n",
	"prof/okfit-profile.toml": MANIFEST,
	"prof/checks.js": counting(key),
	...extra,
});

/** The environment with the user-level config in `configHome` and the system config in `etc`, as `resolve.test.ts` builds it. */
const envWith = (dir: string) =>
	AppDirs.layer({ namespace: "okfit" }).pipe(
		Layer.provideMerge(
			Xdg.layerFrom(
				XdgPaths.make({
					home: join(dir, "home"),
					configHome: join(dir, "xdg"),
					dataHome: join(dir, "data"),
					cacheHome: join(dir, "cache"),
					stateHome: join(dir, "state"),
					configDirs: [],
					dataDirs: [],
				}),
			),
		),
		Layer.provideMerge(Git.layer),
		Layer.provideMerge(NodeServices.layer),
		Layer.provideMerge(NodeCrypto.layerDigest),
		Layer.provideMerge(testProfiles),
		Layer.provideMerge(testProcessOwner),
		Layer.provideMerge(grantAll),
	);

/** Resolves the project at `dir` the way a command does: discovery over the project, the user tier and the system tier. */
const resolveAt = (dir: string, noLocal = false) =>
	resolveProjectConfig({ pathArg: Option.none(), explicitConfigPath: Option.none(), cwd: dir, noLocal }).pipe(
		Effect.provide(
			buildConfigLayer({ explicitConfigPath: Option.none(), discoveryCwd: dir, systemConfigDir: join(dir, "etc") }),
		),
		Effect.provide(envWith(dir)),
	);

const skippedOf = (dir: string) =>
	Effect.gen(function* () {
		const resolved = yield* resolveAt(dir);
		const set = yield* resolveBundleSet(resolved).pipe(
			Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
		);
		return {
			resolved,
			skipped: entryNamed(set, "okf").issues.filter((d) => d.code === "profile-code-skipped"),
		};
	});

describe("profile code is off by default", { timeout: 60_000 }, () => {
	it.effect("a path profile whose project config says nothing is held, and the finding says how to turn it on", () =>
		withDir("okfit-codedefault-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, project(key, ""));
				const { resolved, skipped } = yield* skippedOf(dir);
				assert.strictEqual(profileCodeOf(resolved), "disallowed");
				assert.strictEqual(Option.getOrThrow(resolved.profile).code, "disallowed");
				assert.strictEqual(Option.getOrThrow(resolved.profile).name, "prof");
				assert.strictEqual(loadsOf(key), 0);
				assert.strictEqual(skipped.length, 1);
				assert.include(skipped[0]?.message ?? "", "[profiles] allow_code = true");
				assert.include(skipped[0]?.message ?? "", "not set");
				// control: the same tree with the switch on runs the module
				yield* writeTree(dir, project(key, "[profiles]\nallow_code = true\n"));
				const on = yield* resolveAt(dir);
				assert.strictEqual(Option.getOrThrow(on.profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect(
		"a local allow_code = true turns it on without the project file; --no-local does not read it as a grant",
		() =>
			withDir("okfit-codedefault-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, project(key, "", { "okfit.local.toml": "[profiles]\nallow_code = true\n" }));
					const held = yield* resolveAt(dir, true);
					assert.strictEqual(profileCodeOf(held), "disallowed");
					assert.strictEqual(loadsOf(key), 0);
					const on = yield* resolveAt(dir);
					assert.strictEqual(profileCodeOf(on), "run");
					assert.strictEqual(loadsOf(key), 1);
				}),
			),
	);

	it.effect("a profile with no code module is unaffected, and so is a built-in one", () =>
		withDir("okfit-codedefault-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, project(key, "", { "prof/okfit-profile.toml": MANIFEST_ONLY }));
				const { resolved, skipped } = yield* skippedOf(dir);
				assert.strictEqual(Option.getOrThrow(resolved.profile).code, "none");
				assert.deepStrictEqual(skipped, []);
				assert.isDefined(Option.getOrThrow(resolved.profile).config.types?.Recipe);
				const builtin: ProjectConfigFile = {
					path: join(dir, "okfit.toml"),
					resolver: "project",
					dir,
					value: { extensions: {}, bundle: { profile: "software-project" } },
				};
				const named = yield* resolveProjectConfigFrom(
					{ pathArg: Option.none(), explicitConfigPath: Option.none(), cwd: dir },
					Option.some(builtin),
					Option.none(),
				).pipe(Effect.provide(ResolvingPlatform));
				assert.strictEqual(Option.getOrThrow(named.profile).name, "software-project");
				assert.deepStrictEqual(named.profileFindings, []);
			}),
		),
	);
});

describe("a user-level or system config can only withhold", { timeout: 60_000 }, () => {
	it.effect(
		"a user-level allow_code = false holds the code of a project that allows it, and the finding names the file",
		() =>
			withDir("okfit-codedefault-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, project(key, "[profiles]\nallow_code = true\n"));
					const user = join(dir, "xdg", "okfit", "config.toml");
					yield* writeTree(dir, { "xdg/okfit/config.toml": "[profiles]\nallow_code = false\n" });
					const { resolved, skipped } = yield* skippedOf(dir);
					assert.strictEqual(profileCodeOf(resolved), "disallowed");
					assert.strictEqual(Option.getOrThrow(resolved.profile).code, "disallowed");
					assert.strictEqual(loadsOf(key), 0);
					assert.strictEqual(skipped.length, 1);
					assert.include(skipped[0]?.message ?? "", user);
					assert.include(skipped[0]?.message ?? "", "allow_code is false");
					// control: without the user's refusal the same project runs
					yield* writeTree(dir, { "xdg/okfit/config.toml": "# nothing\n" });
					const on = yield* resolveAt(dir);
					assert.strictEqual(Option.getOrThrow(on.profile).code, "ran");
					assert.strictEqual(loadsOf(key), 1);
				}),
			),
	);

	it.effect("a system-level allow_code = false holds it too, and a user-level true grants nothing", () =>
		withDir("okfit-codedefault-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, project(key, "[profiles]\nallow_code = true\n"));
				yield* writeTree(dir, { "etc/okfit/config.toml": "[profiles]\nallow_code = false\n" });
				const held = yield* resolveAt(dir);
				assert.strictEqual(profileCodeOf(held), "disallowed");
				assert.include(held.codeHold?.because ?? "", join(dir, "etc", "okfit", "config.toml"));
				assert.strictEqual(loadsOf(key), 0);
				// a true in the user tier is no grant: the project says nothing, so the code stays off
				const other = uniqueKey();
				yield* writeTree(dir, project(other, ""));
				yield* writeTree(dir, {
					"etc/okfit/config.toml": "# nothing\n",
					"xdg/okfit/config.toml": "[profiles]\nallow_code = true\n",
				});
				const stays = yield* resolveAt(dir);
				assert.strictEqual(profileCodeOf(stays), "disallowed");
				assert.strictEqual(loadsOf(other), 0);
			}),
		),
	);

	it.effect("a malformed allow_code in the user tier fails the load naming that file, and nothing is imported", () =>
		withDir("okfit-codedefault-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, project(key, "[profiles]\nallow_code = true\n"));
				yield* writeTree(dir, { "xdg/okfit/config.toml": '[profiles]\nallow_code = "no"\n' });
				const failure = yield* Effect.flip(resolveAt(dir));
				// the engine's own `provideConfig` words this as a ConfigMalformedError naming the file, which exits 3
				assert.strictEqual(failure._tag, "ConfigValidationError");
				assert.include(JSON.stringify(failure), "xdg/okfit/config.toml");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("as the winning config, a user-level false is honoured silently and a true is reported as misplaced", () =>
		withDir("okfit-codedefault-", (dir) =>
			Effect.gen(function* () {
				const file = join(dir, "xdg", "okfit", "config.toml");
				const issuesOf = (allow: boolean) =>
					Effect.gen(function* () {
						const winner: ProjectConfigFile = {
							path: file,
							resolver: "xdg",
							value: { extensions: {}, profiles: { allow_code: allow } },
						};
						const resolved = yield* resolveProjectConfigFrom(
							{ pathArg: Option.some(dir), explicitConfigPath: Option.none(), cwd: dir },
							Option.some(winner),
							Option.none(),
						).pipe(Effect.provide(ResolvingPlatform));
						const set = yield* resolveBundleSet(resolved).pipe(
							Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
						);
						return set.issues.filter((d) => d.code === "config-misplaced-key");
					});
				assert.deepStrictEqual(yield* issuesOf(false), []);
				const misplaced = yield* issuesOf(true);
				assert.strictEqual(misplaced.length, 1);
				assert.include(misplaced[0]?.message ?? "", "only allow_code = false is honoured");
			}).pipe(Effect.provide(testProfiles)),
		),
	);
});

/** Resolves with `--config <file>`: the explicit path is the only project config, and the user and system tiers are not read for content. */
const resolveExplicit = (dir: string, file: string) =>
	resolveProjectConfig({
		pathArg: Option.none(),
		explicitConfigPath: Option.some(file),
		cwd: dir,
		systemConfigDir: join(dir, "etc"),
	}).pipe(
		Effect.provide(
			buildConfigLayer({
				explicitConfigPath: Option.some(file),
				discoveryCwd: dir,
				systemConfigDir: join(dir, "etc"),
			}),
		),
		Effect.provide(envWith(dir)),
	);

describe("a user-level config's allow_code = false under --config", { timeout: 60_000 }, () => {
	it.effect("holds the code of the explicit file, names the refusing file, and the control without it runs", () =>
		withDir("okfit-codedefault-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, project(key, "[profiles]\nallow_code = true\n"));
				const explicit = join(dir, "okfit.toml");
				const user = join(dir, "xdg", "okfit", "config.toml");
				yield* writeTree(dir, { "xdg/okfit/config.toml": "[profiles]\nallow_code = false\n" });
				const held = yield* resolveExplicit(dir, explicit);
				assert.strictEqual(profileCodeOf(held), "disallowed");
				assert.strictEqual(Option.getOrThrow(held.profile).code, "disallowed");
				assert.include(held.codeHold?.because ?? "", user);
				assert.strictEqual(loadsOf(key), 0);
				// control: the same explicit file with no refusal runs the module
				yield* writeTree(dir, { "xdg/okfit/config.toml": "# nothing\n" });
				const on = yield* resolveExplicit(dir, explicit);
				assert.strictEqual(profileCodeOf(on), "run");
				assert.strictEqual(Option.getOrThrow(on.profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
			}),
		),
	);

	it.effect("reads nothing but the refusal: the user tier's other keys and a true grant nothing", () =>
		withDir("okfit-codedefault-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, project(key, ""));
				yield* writeTree(dir, {
					"xdg/okfit/config.toml": '[bundle]\npath = "elsewhere"\n[profiles]\nallow_code = true\n',
				});
				const resolved = yield* resolveExplicit(dir, join(dir, "okfit.toml"));
				assert.strictEqual(profileCodeOf(resolved), "disallowed");
				assert.strictEqual(loadsOf(key), 0);
				assert.strictEqual(resolved.config.bundle?.path, "okf");
				assert.deepStrictEqual(
					resolved.sources.map((source) => source.tier),
					["project"],
				);
			}),
		),
	);

	it.effect("a malformed allow_code in the user tier fails the load naming that file, and nothing is imported", () =>
		withDir("okfit-codedefault-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, project(key, "[profiles]\nallow_code = true\n"));
				yield* writeTree(dir, { "xdg/okfit/config.toml": '[profiles]\nallow_code = "no"\n' });
				const failure = yield* Effect.flip(resolveExplicit(dir, join(dir, "okfit.toml")));
				assert.strictEqual(failure._tag, "ConfigValidationError");
				assert.include(JSON.stringify(failure), "xdg/okfit/config.toml");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("a system-tier allow_code = false is probed by the same layer", () =>
		withDir("okfit-codedefault-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "etc/okfit/config.toml": "[profiles]\nallow_code = false\n" });
				const sources = yield* Effect.gen(function* () {
					return yield* (yield* OkfitConfigFile).discover;
				}).pipe(
					Effect.provide(machineConfigLayer({ systemConfigDir: join(dir, "etc") })),
					Effect.provide(envWith(dir)),
				);
				assert.deepStrictEqual(
					sources.map((source) => [source.path, source.resolver]),
					[[join(dir, "etc", "okfit", "config.toml"), "system"]],
				);
			}),
		),
	);
});

describe("a host that holds profile code", { timeout: 60_000 }, () => {
	const RESTRICTED = "VS Code is in restricted mode (the workspace is not trusted)";

	it.effect(
		"holds the code of a project that allows it, names the host in the finding, and holds nothing back by default",
		() =>
			withDir("okfit-codedefault-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(dir, project(key, "[profiles]\nallow_code = true\n"));
					const held = yield* skippedOf(dir).pipe(Effect.provideService(HostRestriction, { reason: () => RESTRICTED }));
					assert.strictEqual(profileCodeOf(held.resolved), "disallowed");
					assert.strictEqual(Option.getOrThrow(held.resolved.profile).code, "disallowed");
					assert.strictEqual(loadsOf(key), 0);
					assert.strictEqual(held.skipped.length, 1);
					assert.include(held.skipped[0]?.message ?? "", "restricted mode");
					// the host's answer is read when the project is resolved: lifting it runs the code, with the same config
					let restricted: string | undefined = RESTRICTED;
					const host = { reason: () => restricted };
					const still = yield* resolveAt(dir).pipe(Effect.provideService(HostRestriction, host));
					assert.strictEqual(profileCodeOf(still), "disallowed");
					restricted = undefined;
					const lifted = yield* resolveAt(dir).pipe(Effect.provideService(HostRestriction, host));
					assert.strictEqual(profileCodeOf(lifted), "run");
					assert.strictEqual(loadsOf(key), 1);
					// control: with no host restriction provided at all, the same tree runs the code
					assert.strictEqual(profileCodeOf(yield* resolveAt(dir)), "run");
				}),
			),
	);

	it.effect("leaves a built-in profile alone", () =>
		withDir("okfit-codedefault-", (dir) =>
			Effect.gen(function* () {
				const builtin: ProjectConfigFile = {
					path: join(dir, "okfit.toml"),
					resolver: "project",
					dir,
					value: { extensions: {}, bundle: { profile: "software-project" } },
				};
				const resolved = yield* resolveProjectConfigFrom(
					{ pathArg: Option.none(), explicitConfigPath: Option.none(), cwd: dir },
					Option.some(builtin),
					Option.none(),
				).pipe(Effect.provide(ResolvingPlatform), Effect.provideService(HostRestriction, { reason: () => RESTRICTED }));
				assert.strictEqual(Option.getOrThrow(resolved.profile).name, "software-project");
				assert.deepStrictEqual(resolved.profileFindings, []);
			}),
		),
	);
});
