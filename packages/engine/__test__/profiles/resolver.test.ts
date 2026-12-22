import { assert, describe, it } from "@effect/vitest";
import { OkfitConfig } from "@okfit/core";
import { BUILTIN_PROFILES } from "@okfit/profiles/builtin";
import { Effect, Layer, Option } from "effect";
import { TestConsole } from "effect/testing";
import { mergeWithProfile } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { loadProfile } from "../../src/profiles/load.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { withDir } from "../utils/git.js";
import { PlainPlatform, TestPlatform } from "../utils/platform.js";
import { fixtureBuiltin, probe, resolverOver, testProfiles } from "../utils/profiles.js";
import { entryNamed, gitAnswering, resolvedAt, writeTree } from "../utils/set.js";

describe("ProfileResolver", { timeout: 60_000 }, () => {
	it.effect('a built-in named fixture resolves [bundle] profile = "fixture"', () =>
		Effect.gen(function* () {
			const merged = yield* mergeWithProfile({ extensions: {}, bundle: { profile: "fixture" } }).pipe(
				Effect.provide(resolverOver([fixtureBuiltin("fixture")])),
				Effect.provide(PlainPlatform),
			);
			assert.strictEqual(merged.profileName, "fixture");
			assert.isTrue(Option.isSome(merged.profile));
			assert.strictEqual(Option.getOrThrow(merged.profile).name, "fixture");
			assert.deepStrictEqual(merged.config.types?.["fixture-type"], { description: "A fixture concept." });
			assert.strictEqual(merged.config.lint?.status_missing, "warn");
			// A value the profile does not set stays the default.
			assert.strictEqual(merged.config.okf_version, OkfitConfig.DEFAULTS.okf_version);
		}),
	);

	it.effect("an unknown profile name warns exactly as before, resolves no profile and keeps the defaults", () =>
		Effect.gen(function* () {
			const merged = yield* mergeWithProfile({ extensions: {}, bundle: { profile: "made-up" } }).pipe(
				Effect.provide(resolverOver([fixtureBuiltin("fixture")])),
				Effect.provide(PlainPlatform),
			);
			assert.strictEqual(merged.profileName, "made-up");
			assert.isTrue(Option.isNone(merged.profile));
			assert.deepStrictEqual(merged.config.types, OkfitConfig.DEFAULTS.types);
			assert.deepStrictEqual(yield* TestConsole.errorLines, [
				'warning: unknown profile "made-up"; continuing with defaults',
			]);
			// control: a known name says nothing
			yield* mergeWithProfile({ extensions: {}, bundle: { profile: "fixture" } }).pipe(
				Effect.provide(resolverOver([fixtureBuiltin("fixture")])),
				Effect.provide(PlainPlatform),
			);
			assert.lengthOf(yield* TestConsole.errorLines, 1);
		}),
	);

	it.effect(
		"an unknown profile name is shown through the cleaning of any untrusted name: no raw ESC reaches stderr",
		() =>
			Effect.gen(function* () {
				const esc = String.fromCodePoint(0x1b);
				yield* mergeWithProfile({ extensions: {}, bundle: { profile: `made${esc}[31m-up` } }).pipe(
					Effect.provide(resolverOver([fixtureBuiltin("fixture")])),
					Effect.provide(PlainPlatform),
				);
				const lines = yield* TestConsole.errorLines;
				assert.lengthOf(lines, 1);
				assert.notInclude(String(lines[0]), esc);
				assert.include(String(lines[0]), "warning: unknown profile");
			}),
	);

	it.effect('"none" is a profile no built-in has, and says nothing', () =>
		Effect.gen(function* () {
			const merged = yield* mergeWithProfile({ extensions: {}, bundle: { profile: "none" } }).pipe(
				Effect.provide(resolverOver([fixtureBuiltin("fixture")])),
				Effect.provide(PlainPlatform),
			);
			assert.isTrue(Option.isNone(merged.profile));
			assert.deepStrictEqual(yield* TestConsole.errorLines, []);
		}),
	);

	it.effect("two bundles of one set each get the profile their own file names", () =>
		withDir("okfit-profiles-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundles.aa]\npath = "aa"\n[bundles.bb]\npath = "bb"\n',
					"aa/okfit.toml": '[bundle]\npath = "."\nprofile = "fixture"\n',
					"bb/okfit.toml": '[bundle]\npath = "."\nprofile = "other"\n',
				});
				const set = yield* resolveBundleSet(yield* resolvedAt(dir)).pipe(
					Effect.provide(resolverOver([fixtureBuiltin("fixture"), fixtureBuiltin("other")])),
					Effect.provide(PlainPlatform),
					Effect.provide(Layer.merge(TestPlatform, gitAnswering(undefined))),
				);
				const aa = entryNamed(set, "aa");
				const bb = entryNamed(set, "bb");
				assert.deepStrictEqual([aa.profileName, bb.profileName], ["fixture", "other"]);
				assert.strictEqual(Option.getOrThrow(aa.profile).name, "fixture");
				assert.strictEqual(Option.getOrThrow(bb.profile).name, "other");
				assert.isDefined(aa.config.types?.["fixture-type"]);
				assert.isUndefined(aa.config.types?.["other-type"]);
				assert.isDefined(bb.config.types?.["other-type"]);
				assert.isUndefined(bb.config.types?.["fixture-type"]);
			}),
		),
	);

	it.effect("resolving the same name twice, one after the other or together, loads it once", () =>
		Effect.gen(function* () {
			const counted = probe();
			let registered = 0;
			const resolver = ProfileResolver.layer({
				builtins: [
					{
						manifest: counted.manifest,
						register: (api) => {
							registered += 1;
							return counted.register(api);
						},
					},
				],
			});
			yield* Effect.gen(function* () {
				const profiles = yield* ProfileResolver;
				const first = yield* profiles.resolve("probe");
				const second = yield* profiles.resolve("probe");
				const together = yield* Effect.all([profiles.resolve("probe"), profiles.resolve("probe")], {
					concurrency: "unbounded",
				});
				assert.strictEqual(Option.getOrThrow(first), Option.getOrThrow(second));
				assert.strictEqual(Option.getOrThrow(first), Option.getOrThrow(together[0]));
				assert.strictEqual(Option.getOrThrow(first), Option.getOrThrow(together[1]));
			}).pipe(Effect.provide(resolver));
			assert.strictEqual(registered, 1);
		}),
	);
});

describe("loadProfile", { timeout: 60_000 }, () => {
	const fixture = fixtureBuiltin("fixture").manifest;
	const reason = (source: Parameters<typeof loadProfile>[0]) =>
		Effect.map(Effect.flip(loadProfile(source)), (rejected) => [rejected.reason, rejected.problems] as const);

	it.effect(
		"refuses a contract this okfit does not support, naming the supported range, before the rest is judged",
		() =>
			Effect.gen(function* () {
				const [why, problems] = yield* reason({
					origin: "builtin",
					manifest: { profile: { name: "future", contract: 2 }, nonsense: true },
				});
				assert.strictEqual(why, "contract-unsupported");
				assert.deepStrictEqual(problems, ["the profile was written for contract 2; this okfit supports 1"]);
			}),
	);

	it.effect(
		"refuses a newer contract as contract-unsupported even when its [profile] table uses keys and shapes this okfit does not know",
		() =>
			Effect.gen(function* () {
				for (const profile of [
					{ name: "future", contract: 2, checks: ["./a.js", "./b.js"], version: 3, okfit: ">=9" },
					{ name: "Future Name With Spaces", contract: 7 },
				]) {
					const [why, problems] = yield* reason({
						origin: "builtin",
						manifest: { profile, tables_from_the_future: { anything: true } },
					});
					assert.strictEqual(why, "contract-unsupported");
					assert.deepStrictEqual(problems, [
						`the profile was written for contract ${profile.contract}; this okfit supports 1`,
					]);
				}
			}),
	);

	it.effect("refuses a manifest that does not decode, one problem per line", () =>
		Effect.gen(function* () {
			const [why, problems] = yield* reason({
				origin: "builtin",
				manifest: { profile: { name: "bad", contract: 1 }, nonsense: true },
			});
			assert.strictEqual(why, "manifest-invalid");
			assert.isAbove(problems.length, 0);
		}),
	);

	it.effect("refuses a manifest that declares checks when there is no code module", () =>
		Effect.gen(function* () {
			const [why] = yield* reason({
				origin: "builtin",
				manifest: {
					...fixture,
					checks: { late: { codes: ["late"], scope: "document", kind: "memoized" } },
					codes: { late: { description: "x", default: "warn" } },
				},
			});
			assert.strictEqual(why, "checks-mismatch");
		}),
	);

	it.effect("refuses a module that throws", () =>
		Effect.gen(function* () {
			const [why, problems] = yield* reason({
				origin: "builtin",
				manifest: fixture,
				register: () => {
					throw new Error("boom");
				},
			});
			assert.strictEqual(why, "code-failed");
			assert.deepStrictEqual(problems, ["register threw: boom"]);
		}),
	);

	it.effect(
		"matches a module's checks to the manifest: a check the manifest does not declare refuses the profile",
		() =>
			Effect.gen(function* () {
				const counted = probe();
				const [why, problems] = yield* reason({
					origin: "builtin",
					manifest: { profile: { name: "probe", contract: 1 }, codes: counted.manifest.codes },
					register: counted.register,
				});
				assert.strictEqual(why, "checks-mismatch");
				assert.deepStrictEqual(problems, [
					'check "probe/late" is registered by the module but not declared in [checks]',
				]);
			}),
	);

	it.effect(
		"matches a module's checks to the manifest: a declared check the module did not register refuses the profile",
		() =>
			Effect.gen(function* () {
				const counted = probe();
				const [why, problems] = yield* reason({
					origin: "builtin",
					manifest: counted.manifest,
					register: () => ({ checks: [] }),
				});
				assert.strictEqual(why, "checks-mismatch");
				assert.deepStrictEqual(problems, [
					'check "probe/late" is declared in [checks] but the module did not register it',
				]);
			}),
	);

	describe("a module whose checks differ from its manifest", () => {
		/** The probe profile whose one registered check is `patch` over what the manifest declares. */
		const patched = (patch: Record<string, unknown>, copies = 1) => {
			const counted = probe();
			const register: typeof counted.register = (api) => {
				const [check] = counted.register(api).checks;
				return { checks: Array.from({ length: copies }, () => ({ ...check, ...patch }) as NonNullable<typeof check>) };
			};
			return { origin: "builtin" as const, manifest: counted.manifest, register };
		};

		it.effect("refuses codes, scope, kind and requires that differ, each naming the check and both sides", () =>
			Effect.gen(function* () {
				const cases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
					[{ codes: ["probe/other"] }, 'check "probe/late" emits [probe/other] but declares [probe/late]'],
					[{ scope: "bundle" }, 'check "probe/late" has scope "bundle" but declares "document"'],
					[{ kind: "opaque" }, 'check "probe/late" is opaque but declares memoized'],
					[{ requires: ["git"] }, 'check "probe/late" requires [git] but declares []'],
				];
				for (const [patch, problem] of cases) {
					const [why, problems] = yield* reason(patched(patch));
					assert.strictEqual(why, "checks-mismatch", problem);
					assert.deepStrictEqual(problems, [problem]);
				}
			}),
		);

		it.effect("refuses a check registered twice", () =>
			Effect.gen(function* () {
				const [why, problems] = yield* reason(patched({}, 2));
				assert.strictEqual(why, "checks-mismatch");
				assert.deepStrictEqual(problems, ['check "probe/late" is registered twice']);
			}),
		);

		it.effect("refuses a check that is planned, or claims core's source: a manifest declares neither", () =>
			Effect.gen(function* () {
				for (const [patch, problem] of [
					[{ status: "planned" }, 'check "probe/late" has status "planned" but a profile\'s check is "implemented"'],
					[
						{ status: { unavailable: "x" } },
						'check "probe/late" has status "unavailable" but a profile\'s check is "implemented"',
					],
					[{ source: "core.lint" }, 'check "probe/late" has source "core.lint" but a profile\'s check is "profile"'],
				] as const) {
					const [why, problems] = yield* reason(patched(patch));
					assert.strictEqual(why, "checks-mismatch", problem);
					assert.deepStrictEqual(problems, [problem]);
				}
			}),
		);

		it.effect("compares codes as a set: another order and a repeat are the same declaration", () =>
			Effect.gen(function* () {
				const two = {
					profile: { name: "two", contract: 1 },
					codes: {
						a: { description: "A.", default: "error" as const },
						b: { description: "B.", default: "error" as const },
					},
					checks: { c: { codes: ["a", "b"], scope: "bundle" as const, kind: "memoized" as const } },
				};
				const registering = (codes: ReadonlyArray<string>) => ({
					origin: "builtin" as const,
					manifest: two,
					register: (api: Parameters<ReturnType<typeof probe>["register"]>[0]) => ({
						checks: [
							api.Check.make({
								id: "two/c",
								codes,
								source: "profile",
								scope: "bundle",
								status: "implemented",
								kind: "memoized",
								reads: {},
								run: () => Effect.succeed([]),
							}) as never,
						],
					}),
				});
				assert.strictEqual((yield* loadProfile(registering(["two/b", "two/a"]))).code, "ran");
				assert.strictEqual((yield* loadProfile(registering(["two/a", "two/b", "two/a"]))).code, "ran");
				const [why] = yield* reason(registering(["two/a"]));
				assert.strictEqual(why, "checks-mismatch");
			}),
		);
	});

	describe("a module that does not return what it promises", () => {
		it.effect("is refused with code-failed, never a defect", () =>
			Effect.gen(function* () {
				const returns: ReadonlyArray<readonly [string, unknown]> = [
					["undefined", undefined],
					["{}", {}],
					["a string", "checks"],
					["checks that is not an array", { checks: 3 }],
					["[null]", { checks: [null] }],
					["a check with no id", { checks: [{ codes: [] }] }],
					["a check whose id is not a string", { checks: [{ id: 7, codes: [] }] }],
					["a check with no codes", { checks: [{ id: "fixture/x" }] }],
				];
				for (const [label, value] of returns) {
					const [why, problems] = yield* reason({
						origin: "builtin",
						manifest: fixture,
						register: (() => value) as never,
					});
					assert.strictEqual(why, "code-failed", label);
					assert.strictEqual(problems.length, 1, label);
				}
			}),
		);

		it.effect("is refused even when what it throws has no text form", () =>
			Effect.gen(function* () {
				const [why] = yield* reason({
					origin: "builtin",
					manifest: fixture,
					register: () => {
						throw Object.create(null);
					},
				});
				assert.strictEqual(why, "code-failed");
			}),
		);
	});

	it.effect("loads a module whose checks match, under the id qualified with the profile's name", () =>
		Effect.gen(function* () {
			const counted = probe();
			const loaded = yield* loadProfile({ origin: "builtin", manifest: counted.manifest, register: counted.register });
			assert.deepStrictEqual(
				loaded.checks.map((check) => [check.id, check.codes]),
				[["probe/late", ["probe/late"]]],
			);
			assert.strictEqual(loaded.code, "ran");
		}),
	);
});

describe("the software-project built-in", { timeout: 60_000 }, () => {
	const [builtin] = BUILTIN_PROFILES;

	it.effect("loads through the one loader: its manifest, its two checks and the tables as its config", () =>
		Effect.gen(function* () {
			assert.isDefined(builtin);
			const loaded = yield* loadProfile({ origin: "builtin", ...builtin! });
			assert.strictEqual(loaded.name, "software-project");
			assert.strictEqual(loaded.code, "ran");
			assert.deepStrictEqual(
				loaded.checks.map((check) => check.id),
				["software-project/project", "software-project/publications"],
			);
			assert.deepStrictEqual(loaded.config.types, builtin!.manifest.types);
			assert.deepStrictEqual(loaded.config.tags, builtin!.manifest.tags);
			assert.deepStrictEqual(loaded.config.concepts, builtin!.manifest.concepts);
			assert.deepStrictEqual(loaded.config.bundle, builtin!.manifest.bundle);
			assert.deepStrictEqual(loaded.config.lint, builtin!.manifest.lint);
		}),
	);

	it.effect("is a name the resolver lists, and no legacy bare code is declared", () =>
		Effect.gen(function* () {
			const resolver = yield* ProfileResolver;
			assert.deepStrictEqual(resolver.names, ["software-project"]);
			const loaded = Option.getOrThrow(yield* resolver.resolve("software-project"));
			for (const code of Object.keys(loaded.manifest.codes ?? {})) {
				assert.isFalse(Object.hasOwn(loaded.manifest.codes?.[code] ?? {}, "legacy"), code);
			}
			assert.deepStrictEqual(
				loaded.checks.flatMap((check) => check.codes),
				[
					"software-project/project-missing",
					"software-project/project-multiple",
					"software-project/project-not-at-root",
					"software-project/publication-drift",
					"software-project/publication-orphan",
				],
			);
		}).pipe(Effect.provide(testProfiles)),
	);
});
