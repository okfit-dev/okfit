import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { describeChecks } from "../../src/checks/status.js";
import type { ProjectConfigFile } from "../../src/config/resolve.js";
import { resolveProjectConfigFrom } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { describeProfile } from "../../src/render/context.js";
import { profileCodeOf } from "../utils/codeHold.js";
import { withDir } from "../utils/git.js";
import { ResolvingPlatform, TestPlatform } from "../utils/platform.js";
import { testProfiles } from "../utils/profiles.js";
import { entryNamed, gitAnswering, setAt, writeTree } from "../utils/set.js";

// The switch (`[profiles] allow_code`) and the checkout grant (`[checkouts.<name>] trusted`): both are read from the
// consumer's own config files and nowhere else, and a profile built in is never subject to either.

const INDEX = "# Index\n";
const uniqueKey = (): string => `__okfit_${randomUUID().replaceAll("-", "")}`;
const loadsOf = (key: string): number => ((globalThis as Record<string, unknown>)[key] as number | undefined) ?? 0;

/** A manifest that declares one check and a module that fails the moment it is imported, after counting itself. */
const DECLARING = `[profile]
name = "prof"
contract = 1
checks = "./checks.js"

[codes.photo]
description = "A photo is missing."
default = "warn"

[checks.photos]
codes = ["photo"]
scope = "document"
kind = "memoized"
`;
const throwing = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nthrow new Error("the module was imported");\n`;

/** A manifest that declares no check, and a module that counts itself and registers nothing. */
const QUIET = '[profile]\nname = "prof"\ncontract = 1\nchecks = "./checks.js"\n';
const counting = (key: string): string =>
	`globalThis[${JSON.stringify(key)}] = (globalThis[${JSON.stringify(key)}] ?? 0) + 1;\nexport default () => ({ checks: [] });\n`;

/** Profile code is off unless the project says so: a test that wants it to run opts in, one that sets `[profiles]` itself is left alone. */
const allowing = (config: string): string => (config.includes("[profiles]") ? "" : "[profiles]\nallow_code = true\n");

/** The own bundle of a project whose config is `config` and whose profile `profiles/prof` is `manifest` and `module`. */
const own = (config: string, manifest: string, module: string, extra: Readonly<Record<string, string>> = {}) => ({
	"okfit.toml": `${allowing(config)}[bundle]\npath = "okf"\n[bundle.profile]\npath = "profiles/prof"\n${config}`,
	"okf/index.md": INDEX,
	"profiles/prof/okfit-profile.toml": manifest,
	"profiles/prof/checks.js": module,
	...extra,
});

/** A project whose `okf` is served by a profile in a checkout `ss` (a path checkout) that holds the bundle `aa` and the profile. */
const mounted = (
	config: string,
	manifest: string,
	module: string,
	bundleConfig = "",
	extra: Readonly<Record<string, string>> = {},
) => ({
	"okfit.toml": `${allowing(config)}[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\n${config}`,
	"ss/aa/okfit.toml": `[bundle]\npath = "."\n[bundle.profile]\npath = "../prof"\n${bundleConfig}`,
	"ss/aa/index.md": INDEX,
	"ss/prof/okfit-profile.toml": manifest,
	"ss/prof/checks.js": module,
	...extra,
});

describe("[profiles] allow_code in the project's own config", { timeout: 60_000 }, () => {
	it.effect(
		"false in the local file beats true in the project file: the module is never imported, its checks are listed",
		() =>
			withDir("okfit-trust-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(
						dir,
						own("\n[profiles]\nallow_code = true\n", DECLARING, throwing(key), {
							"okfit.local.toml": "[profiles]\nallow_code = false\n",
						}),
					);
					const set = yield* setAt(dir);
					const entry = entryNamed(set, "okf");
					const profile = Option.getOrThrow(entry.profile);
					assert.strictEqual(profile.code, "disallowed");
					assert.strictEqual(profile.name, "prof");
					assert.strictEqual(loadsOf(key), 0);
					assert.deepStrictEqual(profile.checks, []);
					const listed = describeChecks({ config: entry.config, profile: entry.profile }).filter((c) =>
						c.id.startsWith("prof/"),
					);
					assert.deepStrictEqual(
						listed.map((c) => [c.id, c.status]),
						[["prof/photos", "profile-code-disallowed"]],
					);
					const skipped = entry.issues.filter((d) => d.code === "profile-code-skipped");
					assert.strictEqual(skipped.length, 1);
					assert.strictEqual(skipped[0]?.severity, "info");
					assert.strictEqual(skipped[0]?.file, join(dir, "okfit.toml"));
					assert.include(skipped[0]?.message ?? "", "allow_code is false");
					assert.include(skipped[0]?.message ?? "", "1 declared check does not run");
					assert.strictEqual(
						describeProfile({ config: entry.config, profile: entry.profile, profileProse: entry.profileProse }).source
							?.code_state,
						"disallowed",
					);
				}),
			),
	);

	it.effect("false in the project file beats true in the local file", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(
					dir,
					own("\n[profiles]\nallow_code = false\n", DECLARING, throwing(key), {
						"okfit.local.toml": "[profiles]\nallow_code = true\n",
					}),
				);
				const entry = entryNamed(yield* setAt(dir), "okf");
				assert.strictEqual(Option.getOrThrow(entry.profile).code, "disallowed");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);

	it.effect("true in the project file, the local file or both, the code runs", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				const projectOnly = uniqueKey();
				// `own` switches the code on in the project file unless the config sets `[profiles]` itself
				yield* writeTree(dir, own("", QUIET, counting(projectOnly)));
				const first = entryNamed(yield* setAt(dir), "okf");
				assert.strictEqual(Option.getOrThrow(first.profile).code, "ran");
				assert.strictEqual(loadsOf(projectOnly), 1);
				assert.deepStrictEqual(
					first.issues.filter((d) => d.code === "profile-code-skipped"),
					[],
				);
				const both = uniqueKey();
				yield* writeTree(
					dir,
					own("\n[profiles]\nallow_code = true\n", QUIET, counting(both), {
						"okfit.local.toml": "[profiles]\nallow_code = true\n",
					}),
				);
				const second = entryNamed(yield* setAt(dir), "okf");
				assert.strictEqual(Option.getOrThrow(second.profile).code, "ran");
				assert.strictEqual(loadsOf(both), 1);
			}),
		),
	);

	it.effect(
		"profile-code-skipped follows [lint]: off hides it, warn raises it, and it is on the file that names the profile",
		() =>
			withDir("okfit-trust-", (dir) =>
				Effect.gen(function* () {
					for (const [level, expected] of [
						["off", [] as Array<string>],
						["warn", ["warning"]],
					] as const) {
						yield* writeTree(
							dir,
							own(
								`\n[profiles]\nallow_code = false\n[lint]\nprofile_code_skipped = "${level}"\n`,
								DECLARING,
								throwing(uniqueKey()),
							),
						);
						const entry = entryNamed(yield* setAt(dir), "okf");
						assert.deepStrictEqual(
							entry.issues.filter((d) => d.code === "profile-code-skipped").map((d) => d.severity),
							expected,
							level,
						);
					}
					// the local overlay names the profile: the finding is on it
					yield* writeTree(dir, {
						"okfit.toml": '[bundle]\npath = "okf"\n[profiles]\nallow_code = false\n',
						"okfit.local.toml": '[bundle.profile]\npath = "profiles/prof"\n',
					});
					const entry = entryNamed(yield* setAt(dir), "okf");
					assert.strictEqual(
						entry.issues.find((d) => d.code === "profile-code-skipped")?.file,
						join(dir, "okfit.local.toml"),
					);
				}),
			),
	);

	it.effect("a profile that ships with okfit is not subject to the switch", () =>
		Effect.gen(function* () {
			const winner: ProjectConfigFile = {
				path: "/repo/okfit.toml",
				resolver: "project",
				value: { extensions: {}, bundle: { profile: "software-project" }, profiles: { allow_code: false } },
			};
			const resolved = yield* resolveProjectConfigFrom(
				{ pathArg: Option.none(), explicitConfigPath: Option.none(), cwd: "/repo" },
				Option.some(winner),
				Option.none(),
			).pipe(Effect.provide(ResolvingPlatform));
			assert.strictEqual(profileCodeOf(resolved), "disallowed");
			const profile = Option.getOrThrow(resolved.profile);
			assert.strictEqual(profile.name, "software-project");
			assert.notStrictEqual(profile.code, "disallowed");
			assert.isAbove(profile.checks.length, 0);
		}).pipe(Effect.provide(testProfiles)),
	);
});

describe("[profiles] outside the project's own config", { timeout: 60_000 }, () => {
	it.effect("a user-level config's allow_code is ignored and reported, and its trust grant counts for nothing", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, mounted("", QUIET, counting(key)));
				const file = join(dir, "xdg", "okfit", "config.toml");
				const winner: ProjectConfigFile = {
					path: file,
					resolver: "xdg",
					value: {
						extensions: {},
						profiles: { allow_code: true },
						checkouts: { ss: { repo: "o/n", path: join(dir, "ss"), kind: "path", bundles: ["aa"], trusted: true } },
					},
				};
				const resolved = yield* resolveProjectConfigFrom(
					{ pathArg: Option.some(dir), explicitConfigPath: Option.none(), cwd: dir },
					Option.some(winner),
					Option.none(),
				).pipe(Effect.provide(ResolvingPlatform));
				assert.strictEqual(resolved.codeHold?.reason, "not-project");
				assert.strictEqual(profileCodeOf(resolved), "disallowed");
				assert.isUndefined(resolved.config.profiles);
				const set = yield* resolveBundleSet(resolved).pipe(
					Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
				);
				assert.strictEqual(loadsOf(key), 0);
				const reported = set.issues.filter((d) => d.code === "config-misplaced-key");
				assert.strictEqual(reported.length, 2);
				assert.isTrue(reported.every((d) => d.file === file));
				assert.isTrue(reported.some((d) => d.message.includes('"profiles"')));
				assert.isTrue(reported.some((d) => d.message.includes('"trusted" of checkout "ss"')));
			}).pipe(Effect.provide(testProfiles)),
		),
	);

	it.effect(
		"a user-level config's allow_code = false stays out of the merged config: it holds code through refusedBy, and only the project's config switches it on",
		() =>
			Effect.gen(function* () {
				const winner: ProjectConfigFile = {
					path: "/home/u/.config/okfit/config.toml",
					resolver: "xdg",
					value: { extensions: {}, profiles: { allow_code: false } },
				};
				const resolved = yield* resolveProjectConfigFrom(
					{ pathArg: Option.none(), explicitConfigPath: Option.none(), cwd: "/repo" },
					Option.some(winner),
					Option.none(),
				).pipe(Effect.provide(ResolvingPlatform));
				assert.isUndefined(resolved.config.profiles);
				assert.strictEqual(resolved.codeHold?.reason, "not-project");
			}).pipe(Effect.provide(testProfiles)),
	);

	it.effect(
		"[profiles] in a mounted bundle's own config is misplaced: ignored, and it cannot allow what the consumer forbade",
		() =>
			withDir("okfit-trust-", (dir) =>
				Effect.gen(function* () {
					const key = uniqueKey();
					yield* writeTree(
						dir,
						mounted(
							"",
							QUIET,
							counting(key),
							'[profiles]\nallow_code = true\n[checkouts.ss]\nrepo = "o/n"\npath = "ss"\ntrusted = true\n',
						),
					);
					const aa = entryNamed(yield* setAt(dir), "aa");
					assert.strictEqual(Option.getOrThrow(aa.profile).code, "untrusted");
					assert.strictEqual(loadsOf(key), 0);
					const misplaced = aa.issues.filter((d) => d.code === "config-misplaced-key").map((d) => d.message);
					assert.strictEqual(misplaced.length, 2);
					assert.isTrue(misplaced.some((m) => m.includes('"profiles"')));
					assert.isTrue(misplaced.some((m) => m.includes('"checkouts"')));
				}),
			),
	);
});

describe("a bundle in a declared checkout", { timeout: 60_000 }, () => {
	it.effect("runs its profile's code only when the checkout is trusted in the consumer's config", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(dir, mounted("", DECLARING, throwing(key)));
				const untrusted = entryNamed(yield* setAt(dir), "aa");
				assert.strictEqual(Option.getOrThrow(untrusted.profile).code, "untrusted");
				assert.strictEqual(loadsOf(key), 0);
				const skipped = untrusted.issues.filter((d) => d.code === "profile-code-skipped");
				assert.strictEqual(skipped.length, 1);
				assert.strictEqual(skipped[0]?.file, join(dir, "ss", "aa", "okfit.toml"));
				assert.include(skipped[0]?.message ?? "", 'checkout "ss" is not trusted');
				assert.deepStrictEqual(
					describeChecks({ config: untrusted.config, profile: untrusted.profile })
						.filter((c) => c.id.startsWith("prof/"))
						.map((c) => [c.id, c.status]),
					[["prof/photos", "checkout-untrusted"]],
				);

				const ran = uniqueKey();
				yield* writeTree(dir, mounted("trusted = true\n", QUIET, counting(ran)));
				const trusted = entryNamed(yield* setAt(dir), "aa");
				assert.strictEqual(Option.getOrThrow(trusted.profile).code, "ran");
				assert.strictEqual(loadsOf(ran), 1);
				assert.deepStrictEqual(
					trusted.issues.filter((d) => d.code === "profile-code-skipped"),
					[],
				);
			}),
		),
	);

	it.effect("takes the grant from the local file as well, and the local file can withdraw it", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(
					dir,
					mounted("", QUIET, counting(key), "", {
						"okfit.local.toml": "[checkouts.ss]\ntrusted = true\n",
					}),
				);
				assert.strictEqual(Option.getOrThrow(entryNamed(yield* setAt(dir), "aa").profile).code, "ran");
				assert.strictEqual(loadsOf(key), 1);
				const withdrawn = uniqueKey();
				yield* writeTree(
					dir,
					mounted("trusted = true\n", QUIET, counting(withdrawn), "", {
						"okfit.local.toml": "[checkouts.ss]\ntrusted = false\n",
					}),
				);
				assert.strictEqual(Option.getOrThrow(entryNamed(yield* setAt(dir), "aa").profile).code, "untrusted");
				assert.strictEqual(loadsOf(withdrawn), 0);
			}),
		),
	);

	it.effect("never runs it when allow_code is false, trusted or not", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(
					dir,
					mounted("trusted = true\n", DECLARING, throwing(key), "", {
						"okfit.local.toml": "[profiles]\nallow_code = false\n",
					}),
				);
				const aa = entryNamed(yield* setAt(dir), "aa");
				assert.strictEqual(Option.getOrThrow(aa.profile).code, "disallowed");
				assert.strictEqual(loadsOf(key), 0);
				assert.include(aa.issues.find((d) => d.code === "profile-code-skipped")?.message ?? "", "allow_code is false");
			}),
		),
	);

	it.effect("a trusted checkout's profile still stays inside that checkout", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				const key = uniqueKey();
				yield* writeTree(
					dir,
					mounted("trusted = true\n", QUIET, counting(key), "", {
						"ss/aa/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../../profiles/out"\n',
						"profiles/out/okfit-profile.toml": QUIET,
						"profiles/out/checks.js": counting(key),
					}),
				);
				const aa = entryNamed(yield* setAt(dir), "aa");
				assert.isTrue(Option.isNone(aa.profile));
				assert.strictEqual(aa.issues[0]?.code, "profile-unloadable");
				assert.strictEqual(loadsOf(key), 0);
			}),
		),
	);
});

describe("what a profile's own manifest may say", { timeout: 60_000 }, () => {
	it.effect(
		"a manifest cannot carry [profiles] or a checkout's trust: it is refused whole and its module never imported",
		() =>
			withDir("okfit-trust-", (dir) =>
				Effect.gen(function* () {
					for (const extra of [
						"\n[profiles]\nallow_code = true\n",
						'\n[checkouts.ss]\nrepo = "o/n"\npath = "ss"\ntrusted = true\n',
					]) {
						const key = uniqueKey();
						yield* writeTree(dir, own("", `${QUIET}${extra}`, counting(key)));
						const entry = entryNamed(yield* setAt(dir), "okf");
						assert.isTrue(Option.isNone(entry.profile));
						assert.strictEqual(entry.issues[0]?.code, "profile-unloadable");
						assert.strictEqual(loadsOf(key), 0);
					}
				}),
			),
	);
});

describe("nested checkouts", { timeout: 60_000 }, () => {
	/** `outer` at `a` and `inner` at `a/b` (holding the bundle `aa` and its profile), each trusted or not. */
	const nested = (outer: boolean, inner: boolean, key: string) => ({
		"okfit.toml": [
			"[profiles]\nallow_code = true\n",
			`[checkouts.outer]\nrepo = "o/outer"\npath = "a"\nkind = "path"\ntrusted = ${outer}\n`,
			`[checkouts.inner]\nrepo = "o/inner"\npath = "a/b"\nkind = "path"\nbundles = ["aa"]\ntrusted = ${inner}\n`,
		].join("\n"),
		"a/b/aa/okfit.toml": '[bundle]\npath = "."\n[bundle.profile]\npath = "../prof"\n',
		"a/b/aa/index.md": INDEX,
		"a/b/prof/okfit-profile.toml": QUIET,
		"a/b/prof/checks.js": counting(key),
	});

	it.effect("code in a bundle runs only when every checkout that holds it is trusted", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				for (const [outer, inner, expected] of [
					[false, true, "untrusted"],
					[true, false, "untrusted"],
					[true, true, "ran"],
				] as const) {
					const key = uniqueKey();
					yield* writeTree(dir, nested(outer, inner, key));
					const aa = entryNamed(yield* setAt(dir), "aa");
					assert.strictEqual(Option.getOrThrow(aa.profile).code, expected, `outer=${outer} inner=${inner}`);
					assert.strictEqual(loadsOf(key), expected === "ran" ? 1 : 0, `outer=${outer} inner=${inner}`);
				}
			}),
		),
	);

	it.effect("the finding names the checkout that is not trusted", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, nested(false, true, uniqueKey()));
				const aa = entryNamed(yield* setAt(dir), "aa");
				assert.include(aa.issues.find((d) => d.code === "profile-code-skipped")?.message ?? "", 'checkout "outer"');
			}),
		),
	);
});

describe("a checkout cannot quiet the findings about its own profile", { timeout: 60_000 }, () => {
	it.effect("profile-code-skipped takes its severity from the consumer's config, not the bundle's own [lint]", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, mounted("", DECLARING, throwing(uniqueKey()), '[lint]\nprofile_code_skipped = "off"\n'));
				const quiet = entryNamed(yield* setAt(dir), "aa");
				assert.deepStrictEqual(
					quiet.issues.filter((d) => d.code === "profile-code-skipped").map((d) => d.severity),
					["info"],
				);
				// the consumer can turn it off, or raise it
				for (const [level, expected] of [
					["off", [] as Array<string>],
					["warn", ["warning"]],
				] as const) {
					yield* writeTree(
						dir,
						mounted("", DECLARING, throwing(uniqueKey()), "", {
							"okfit.toml": `[lint]\nprofile_code_skipped = "${level}"\n[checkouts.ss]\nrepo = "o/n"\npath = "ss"\nkind = "path"\nbundles = ["aa"]\n`,
						}),
					);
					assert.deepStrictEqual(
						entryNamed(yield* setAt(dir), "aa")
							.issues.filter((d) => d.code === "profile-code-skipped")
							.map((d) => d.severity),
						expected,
						level,
					);
				}
			}),
		),
	);

	it.effect("profile-unloadable and profile-contract-unsupported follow the consumer's config too", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(
					dir,
					mounted(
						"",
						QUIET.replace("contract = 1", "contract = 7"),
						counting(uniqueKey()),
						'[lint]\nprofile_contract_unsupported = "off"\n',
					),
				);
				const unsupported = entryNamed(yield* setAt(dir), "aa").issues.filter(
					(d) => d.code === "profile-contract-unsupported",
				);
				assert.strictEqual(unsupported.length, 1);
				yield* writeTree(
					dir,
					mounted("", QUIET, counting(uniqueKey()), '[lint]\nprofile_unloadable = "off"\n', {
						"ss/prof/okfit-profile.toml": "[profile\n",
					}),
				);
				const unloadable = entryNamed(yield* setAt(dir), "aa").issues.filter((d) => d.code === "profile-unloadable");
				assert.strictEqual(unloadable.length, 1);
			}),
		),
	);
});

describe("the skip message names the file that said false", { timeout: 60_000 }, () => {
	it.effect("the project's file, its local overlay, and the local file even under --no-local", () =>
		withDir("okfit-trust-", (dir) =>
			Effect.gen(function* () {
				const message = (entry: ReturnType<typeof entryNamed>) =>
					entry.issues.find((d) => d.code === "profile-code-skipped")?.message ?? "";
				yield* writeTree(dir, own("[profiles]\nallow_code = false\n", DECLARING, throwing(uniqueKey())));
				assert.include(message(entryNamed(yield* setAt(dir), "okf")), "allow_code is false in okfit.toml");
				yield* writeTree(
					dir,
					own("", DECLARING, throwing(uniqueKey()), { "okfit.local.toml": "[profiles]\nallow_code = false\n" }),
				);
				assert.include(message(entryNamed(yield* setAt(dir), "okf")), "allow_code is false in okfit.local.toml");
			}),
		),
	);
});
