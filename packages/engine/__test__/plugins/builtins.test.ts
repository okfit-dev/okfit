import { assert, describe, it } from "@effect/vitest";
import { OkfitConfig } from "@okfit/core";
import { Effect, Exit, Layer, Option } from "effect";
import { TestConsole } from "effect/testing";
import { mergeWithProfile } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { PluginResolver, withoutPluginCode } from "../../src/plugins/resolver.js";
import { withDir } from "../utils/git.js";
import { PlainPlatform, TestPlatform } from "../utils/platform.js";
import { pluginModule } from "../utils/plugins.js";
import { fixtureBuiltin, probe, resolvedProfile, resolverOver, testPlugins } from "../utils/profiles.js";
import { entryNamed, gitAnswering, resolvedAt, setAt, writeTree } from "../utils/set.js";

describe("the plugins okfit ships", { timeout: 60_000 }, () => {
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
		"an unknown profile name warns when no plugin code runs too: a name with no plugin before it is a built-in's",
		() =>
			Effect.gen(function* () {
				yield* withoutPluginCode(mergeWithProfile({ extensions: {}, bundle: { profile: "made-up-unrun" } })).pipe(
					Effect.provide(resolverOver([fixtureBuiltin("fixture")])),
					Effect.provide(PlainPlatform),
				);
				assert.deepStrictEqual(yield* TestConsole.errorLines, [
					'warning: unknown profile "made-up-unrun"; continuing with defaults',
				]);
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

	it.effect("a bare name that a declared plugin has a profile of is the finding alone, with no warning beside it", () =>
		withDir("okfit-builtins-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml": '[bundle]\npath = "okf"\nprofile = "home"\n\n[plugins.local]\npath = "local.js"\n',
					"okf/index.md": "# Index\n",
					"package.json": '{ "type": "module" }\n',
					"local.js": pluginModule("local"),
				});
				const set = yield* setAt(dir);
				const findings = set.issues.concat(entryNamed(set, "okf").issues).map(({ message }) => message);
				assert.lengthOf(
					findings.filter((message) => message.includes('write "local/home"')),
					1,
				);
				assert.deepStrictEqual(yield* TestConsole.errorLines, []);
			}),
		).pipe(Effect.provide(TestPlatform)),
	);

	it.effect("a bundle with no such plugin is still warned about the name that was only a finding for the project", () =>
		withDir("okfit-builtins-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					"okfit.toml":
						'[bundle]\npath = "okf"\nprofile = "home"\n\n[plugins.local]\npath = "local.js"\n\n[bundles.other]\npath = "other"\n',
					"okf/index.md": "# Index\n",
					"package.json": '{ "type": "module" }\n',
					"local.js": pluginModule("local"),
					"other/okfit.toml": '[bundle]\npath = "."\nprofile = "home"\n',
				});
				yield* setAt(dir);
				assert.deepStrictEqual(yield* TestConsole.errorLines, [
					'warning: unknown profile "home"; continuing with defaults',
				]);
			}),
		).pipe(Effect.provide(TestPlatform)),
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

	it.effect("load once for the life of the layer, whoever asks and however often", () =>
		Effect.gen(function* () {
			let asked = 0;
			const { checks, ...plugin } = probe();
			const counted = {
				...plugin,
				checks: (okfit: Parameters<NonNullable<typeof checks>>[0]) => {
					asked += 1;
					return checks?.(okfit) ?? [];
				},
			};
			yield* Effect.gen(function* () {
				const { builtins } = yield* PluginResolver;
				assert.strictEqual(asked, 0, "a layer nobody asked loads nothing");
				const first = yield* builtins;
				const together = yield* Effect.all([builtins, builtins], { concurrency: "unbounded" });
				for (const other of together) assert.strictEqual(other, first);
				assert.strictEqual(
					yield* resolvedProfile("probe").pipe(Effect.map(Option.getOrThrow)),
					yield* resolvedProfile("probe").pipe(Effect.map(Option.getOrThrow)),
				);
			}).pipe(Effect.provide(resolverOver([counted])));
			assert.strictEqual(asked, 1);
		}),
	);

	it.effect("are a defect when one does not load, or two share a name or a profile's", () =>
		Effect.gen(function* () {
			const { name: _, ...rest } = fixtureBuiltin("other");
			for (const [builtins, why] of [
				[[{ ...rest, name: "core" }], '"core" is reserved'],
				[[fixtureBuiltin("one"), fixtureBuiltin("one")], 'two built-in plugins are named "one"'],
				[
					[fixtureBuiltin("one"), { contract: 1, name: "two", profiles: { one: {} } }],
					'two built-in profiles are named "one"',
				],
			] as const) {
				const exit = yield* Effect.exit(
					PluginResolver.use((resolver) => resolver.builtins).pipe(Effect.provide(resolverOver(builtins))),
				);
				assert.isTrue(Exit.isFailure(exit), why);
				assert.include(String(Exit.isFailure(exit) ? exit.cause : ""), why);
			}
		}),
	);
});

describe("the plugin okfit", { timeout: 60_000 }, () => {
	it.effect("loads through the one loader: its profile, its two checks and the tables as its config", () =>
		Effect.gen(function* () {
			const [plugin, ...others] = yield* (yield* PluginResolver).builtins;
			assert.deepStrictEqual(others, []);
			assert.strictEqual(plugin?.name, "okfit");
			assert.strictEqual(plugin?.origin, "builtin");
			const profile = Option.getOrThrow(yield* resolvedProfile("software-project"));
			assert.strictEqual(profile.plugin, plugin);
			assert.strictEqual(Option.getOrThrow(yield* resolvedProfile("okfit/software-project")), profile);
			assert.deepStrictEqual(
				plugin?.checks.map((check) => check.id),
				["okfit/project", "okfit/publications"],
			);
			assert.deepStrictEqual(
				plugin?.checks.flatMap((check) => check.codes),
				[
					"okfit/project-missing",
					"okfit/project-multiple",
					"okfit/project-not-at-root",
					"okfit/publication-drift",
					"okfit/publication-orphan",
				],
			);
			const { types, tags } = plugin?.definition ?? {};
			const { concepts, bundle, lint } = profile.definition;
			assert.deepStrictEqual<unknown>(profile.config, {
				types,
				tags,
				concepts,
				bundle,
				lint,
				extensions: {},
			});
		}).pipe(Effect.provide(testPlugins)),
	);
});
