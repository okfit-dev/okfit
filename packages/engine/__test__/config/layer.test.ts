import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { AppDirs as AppDirsType, Xdg as XdgType } from "@effected/xdg";
import { AppDirs, CurrentPlatform, Xdg, XdgPaths } from "@effected/xdg";
import { OkfitConfigFile } from "@okfit/core";
import { ConfigMalformedError, ConfigPathNotFoundError, machineConfigPaths } from "@okfit/engine";
import type { FileSystem, Path, Scope } from "effect";
import { Effect, Layer, Option } from "effect";
import { buildConfigLayer, machineConfigLayer, provideConfig } from "../../src/config/layer.js";

// Xdg's own doc comment: "the test layer, and the escape hatch for an
// application that resolves its environment some other way. It needs no
// filesystem" (XDG/index.d.ts:106-125). Never touches process.env (decision 2).
const HOME = "/nonexistent/home";
const testXdg = (): Layer.Layer<XdgType> =>
	Xdg.layerFrom(
		XdgPaths.make({
			home: HOME,
			configHome: `${HOME}/.config`,
			dataHome: `${HOME}/.local/share`,
			cacheHome: `${HOME}/.cache`,
			stateHome: `${HOME}/.local/state`,
			configDirs: [],
			dataDirs: [],
		}),
	);

// AppDirs.layer's own R (Xdg | FileSystem | Path) is folded in with
// provideMerge, never mergeAll, per Judge notes 4 (decision 2).
//
// Deviation from the brief's literal snippet: `provideMerge` folds BOTH
// layers' outputs (`effect/Layer.ts`'s own signature,
// `Layer<ROut | ROut2, E | E2, RIn | Exclude<RIn2, ROut>>`), so
// `NodeServices.layer`'s `FileSystem | Path` (and the rest of
// `NodeServices`) end up in this layer's real `ROut` too — the brief's
// `Layer.Layer<AppDirsType | XdgType>` annotation understates it and left
// `FileSystem | Path` stranded in `R` at every call site below under
// `exactOptionalPropertyTypes`. Widened to the type `provideMerge` actually
// infers.
const testEnv: Layer.Layer<AppDirsType | XdgType | FileSystem.FileSystem | Path.Path> = AppDirs.layer({
	namespace: "okfit",
}).pipe(Layer.provideMerge(testXdg()), Layer.provideMerge(NodeServices.layer));

const makeTempDir = async (): Promise<string> => mkdtemp(join(tmpdir(), "okfit-cli-layer-"));

// F-8: acquire/release the temp dir through a Scope so it is removed even
// when an assertion throws mid-test, not only on the happy path.
const acquireTempDir = (): Effect.Effect<string, never, Scope.Scope> =>
	Effect.acquireRelease(Effect.promise(makeTempDir), (dir) =>
		Effect.promise(() => rm(dir, { recursive: true, force: true })),
	);

// A sandbox-scoped environment: XDG at <root>/xdg, native ("darwin") at
// <root>/home/Library/Application Support/okfit, so both tiers are writable
// temp directories rather than host paths (K-43's discipline).
const testEnvAt = (root: string): Layer.Layer<AppDirsType | XdgType | FileSystem.FileSystem | Path.Path> =>
	AppDirs.layer({ namespace: "okfit" }).pipe(
		Layer.provideMerge(
			Xdg.layerFrom(
				XdgPaths.make({
					home: join(root, "home"),
					configHome: join(root, "xdg"),
					dataHome: join(root, "data"),
					cacheHome: join(root, "cache"),
					stateHome: join(root, "state"),
					configDirs: [],
					dataDirs: [],
				}),
			),
		),
		Layer.provideMerge(Layer.succeed(CurrentPlatform, "darwin")),
		Layer.provideMerge(NodeServices.layer),
	);

const discoverIn = (root: string, options: { readonly discoveryCwd: string; readonly systemConfigDir?: string }) =>
	Effect.gen(function* () {
		const configFile = yield* OkfitConfigFile;
		return yield* configFile.discover;
	}).pipe(
		Effect.provide(buildConfigLayer({ explicitConfigPath: Option.none(), ...options })),
		Effect.provide(testEnvAt(root)),
	);

describe("buildConfigLayer", () => {
	it.effect('the explicit branch discovers exactly the named path, resolver "explicit"', () =>
		Effect.gen(function* () {
			const dir = yield* acquireTempDir();
			const configPath = join(dir, "config.toml");
			yield* Effect.promise(() => writeFile(configPath, 'bundle.path = "docs"\n', "utf8"));
			const layer = buildConfigLayer({ explicitConfigPath: Option.some(configPath), discoveryCwd: dir });
			const program = Effect.gen(function* () {
				const configFile = yield* OkfitConfigFile;
				return yield* configFile.discover;
			});
			const sources = yield* program.pipe(Effect.provide(layer), Effect.provide(testEnv));
			assert.strictEqual(sources.length, 1);
			assert.strictEqual(sources[0]?.path, configPath);
			assert.strictEqual(sources[0]?.resolver, "explicit");
			assert.strictEqual(sources[0]?.value.bundle?.path, "docs");
		}).pipe(Effect.scoped),
	);

	it.effect("discovers the project tier before xdg", () =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const cwd = join(root, "project");
			yield* Effect.promise(() => mkdir(cwd, { recursive: true }));
			const winner = join(cwd, "okfit.toml");
			yield* Effect.promise(() => writeFile(winner, 'bundle.path = "project"\n', "utf8"));
			yield* Effect.promise(() => mkdir(join(root, "xdg", "okfit"), { recursive: true }));
			yield* Effect.promise(() =>
				writeFile(join(root, "xdg", "okfit", "config.toml"), 'bundle.path = "xdg"\n', "utf8"),
			);

			const sources = yield* discoverIn(root, { discoveryCwd: cwd });

			assert.strictEqual(sources[0]?.path, winner);
			assert.strictEqual(sources[0]?.resolver, "project");
			assert.strictEqual(sources[0]?.match?.dir, cwd);
			assert.strictEqual(sources[0]?.value.bundle?.path, "project");
		}).pipe(Effect.scoped),
	);

	it.effect("in one directory, .okfit.toml beats okfit.toml beats .config/okfit.toml", () =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const cwd = join(root, "project");
			yield* Effect.promise(() => mkdir(join(cwd, ".config"), { recursive: true }));
			const winner = join(cwd, ".okfit.toml");
			yield* Effect.promise(() => writeFile(winner, 'bundle.path = "dot"\n', "utf8"));
			yield* Effect.promise(() => writeFile(join(cwd, "okfit.toml"), 'bundle.path = "plain"\n', "utf8"));
			yield* Effect.promise(() => writeFile(join(cwd, ".config", "okfit.toml"), 'bundle.path = "cfg"\n', "utf8"));

			const sources = yield* discoverIn(root, { discoveryCwd: cwd });

			assert.strictEqual(sources[0]?.path, winner);
			assert.strictEqual(sources[0]?.resolver, "project");
			assert.strictEqual(sources[0]?.match?.dir, cwd);
			assert.strictEqual(sources[0]?.value.bundle?.path, "dot");
		}).pipe(Effect.scoped),
	);

	it.effect("okfit.toml beats .config/okfit.toml in one directory when no dotfile is present", () =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const cwd = join(root, "project");
			yield* Effect.promise(() => mkdir(join(cwd, ".config"), { recursive: true }));
			const winner = join(cwd, "okfit.toml");
			yield* Effect.promise(() => writeFile(winner, 'bundle.path = "plain"\n', "utf8"));
			yield* Effect.promise(() => writeFile(join(cwd, ".config", "okfit.toml"), 'bundle.path = "cfg"\n', "utf8"));

			const sources = yield* discoverIn(root, { discoveryCwd: cwd });

			assert.strictEqual(sources[0]?.path, winner);
			assert.strictEqual(sources[0]?.match?.dir, cwd);
		}).pipe(Effect.scoped),
	);

	it.effect(".config/okfit.toml anchors its match.dir at the PARENT of .config", () =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const cwd = join(root, "project");
			yield* Effect.promise(() => mkdir(join(cwd, ".config"), { recursive: true }));
			const winner = join(cwd, ".config", "okfit.toml");
			yield* Effect.promise(() => writeFile(winner, 'bundle.path = "cfg"\n', "utf8"));

			const sources = yield* discoverIn(root, { discoveryCwd: cwd });

			assert.strictEqual(sources[0]?.path, winner);
			assert.strictEqual(sources[0]?.resolver, "project");
			assert.strictEqual(sources[0]?.match?.dir, cwd);
		}).pipe(Effect.scoped),
	);

	it.effect("a child's okfit.toml beats a parent's .okfit.toml (directory-major precedence)", () =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const parent = join(root, "project");
			const child = join(parent, "child");
			yield* Effect.promise(() => mkdir(child, { recursive: true }));
			yield* Effect.promise(() => writeFile(join(parent, ".okfit.toml"), 'bundle.path = "parent"\n', "utf8"));
			const winner = join(child, "okfit.toml");
			yield* Effect.promise(() => writeFile(winner, 'bundle.path = "child"\n', "utf8"));

			const sources = yield* discoverIn(root, { discoveryCwd: child });

			assert.strictEqual(sources[0]?.path, winner);
			assert.strictEqual(sources[0]?.match?.dir, child);
			assert.strictEqual(sources[0]?.value.bundle?.path, "child");
		}).pipe(Effect.scoped),
	);

	/** A project `outer` with a config, a directory `outer/repo/deep`, and `mark` run on `outer/repo`. */
	const nestedRepository = (mark: (repo: string) => Promise<unknown>) =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const outer = join(root, "outer");
			const repo = join(outer, "repo");
			const deep = join(repo, "deep");
			yield* Effect.promise(async () => {
				await mkdir(deep, { recursive: true });
				await writeFile(join(outer, "okfit.toml"), 'bundle.path = "outer"\n', "utf8");
				await mark(repo);
			});
			return { root, outer, repo, deep };
		});
	const REPOSITORY_FORMS = [
		{ form: "directory", mark: (repo: string) => mkdir(join(repo, ".git")) },
		{ form: "file", mark: (repo: string) => writeFile(join(repo, ".git"), "gitdir: /elsewhere\n", "utf8") },
	] as const;

	for (const { form, mark } of REPOSITORY_FORMS) {
		it.effect(`stops at the repository root (.git as a ${form}): a config above it is not found`, () =>
			Effect.gen(function* () {
				const { root, repo, deep } = yield* nestedRepository(mark);
				assert.deepStrictEqual(yield* discoverIn(root, { discoveryCwd: deep, systemConfigDir: join(root, "etc") }), []);
				assert.deepStrictEqual(yield* discoverIn(root, { discoveryCwd: repo, systemConfigDir: join(root, "etc") }), []);
			}).pipe(Effect.scoped),
		);

		it.effect(`finds a config at the repository root itself (.git as a ${form})`, () =>
			Effect.gen(function* () {
				const { root, repo, deep } = yield* nestedRepository(mark);
				yield* Effect.promise(() => mkdir(join(repo, ".config")));
				const winner = join(repo, ".config", "okfit.toml");
				yield* Effect.promise(() => writeFile(winner, 'bundle.path = "repo"\n', "utf8"));
				const sources = yield* discoverIn(root, { discoveryCwd: deep });
				assert.strictEqual(sources[0]?.path, winner);
				assert.strictEqual(sources[0]?.match?.dir, repo);
			}).pipe(Effect.scoped),
		);
	}

	it.effect("still reaches the user's own config from inside a repository that has none", () =>
		Effect.gen(function* () {
			const { root, deep } = yield* nestedRepository((repo) => mkdir(join(repo, ".git")));
			yield* Effect.promise(() => mkdir(join(root, "xdg", "okfit"), { recursive: true }));
			const winner = join(root, "xdg", "okfit", "config.toml");
			yield* Effect.promise(() => writeFile(winner, 'bundle.path = "xdg"\n', "utf8"));
			const sources = yield* discoverIn(root, { discoveryCwd: deep });
			assert.strictEqual(sources[0]?.path, winner);
			assert.strictEqual(sources[0]?.resolver, "xdg");
		}).pipe(Effect.scoped),
	);

	it.effect("outside any repository the walk goes on past the start, as before", () =>
		Effect.gen(function* () {
			const { root, outer, deep } = yield* nestedRepository(() => Promise.resolve());
			const sources = yield* discoverIn(root, { discoveryCwd: deep });
			assert.strictEqual(sources[0]?.path, join(outer, "okfit.toml"));
		}).pipe(Effect.scoped),
	);

	// K-63/C-1: `Walker.findUpward`'s own test proved this for the deleted
	// hand-rolled `projectResolver`; `ConfigResolver.upwardWalk`'s error
	// channel is `never` by the interface's own contract
	// (`ConfigResolver<R>.resolve: Effect.Effect<Option.Option<string>, never, R>`),
	// so if the underlying walk does not absorb an ENOTDIR the same way,
	// this fails as a DEFECT rather than a typed error and the `it.effect`
	// itself throws — that would be a finding against the brief's stated
	// semantics, not a bug in this test. Left in (not deleted) per the brief;
	// unskip once confirmed either way.
	it.effect("absorbs an unreadable directory on the way up rather than failing", () =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const cwd = join(root, "project");
			yield* Effect.promise(() => mkdir(cwd, { recursive: true }));
			// A regular FILE where a directory is expected: every `exists` under it
			// fails with ENOTDIR, deterministic on every platform and uid, unlike a
			// chmod-000 directory which a root-owned CI container ignores.
			const blocked = join(root, "blocked");
			yield* Effect.promise(() => writeFile(blocked, "not a directory\n", "utf8"));
			const winner = join(root, "okfit.toml");
			yield* Effect.promise(() => writeFile(winner, 'bundle.path = "root"\n', "utf8"));

			const sources = yield* discoverIn(root, { discoveryCwd: join(blocked, "unreachable") });

			assert.strictEqual(sources[0]?.path, winner);
		}).pipe(Effect.scoped),
	);

	it.effect("discovers xdg before the native directory", () =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const cwd = join(root, "project");
			yield* Effect.promise(() => mkdir(cwd, { recursive: true }));
			yield* Effect.promise(() => mkdir(join(root, "xdg", "okfit"), { recursive: true }));
			const winner = join(root, "xdg", "okfit", "config.toml");
			yield* Effect.promise(() => writeFile(winner, 'bundle.path = "xdg"\n', "utf8"));
			const nativeDir = join(root, "home", "Library", "Application Support", "okfit");
			yield* Effect.promise(() => mkdir(nativeDir, { recursive: true }));
			yield* Effect.promise(() => writeFile(join(nativeDir, "config.toml"), 'bundle.path = "native"\n', "utf8"));

			const sources = yield* discoverIn(root, { discoveryCwd: cwd });

			assert.strictEqual(sources[0]?.path, winner);
			assert.strictEqual(sources[0]?.resolver, "xdg");
		}).pipe(Effect.scoped),
	);

	it.effect("discovers /etc/okfit/config.toml last", () =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const cwd = join(root, "project");
			yield* Effect.promise(() => mkdir(cwd, { recursive: true }));
			const etc = join(root, "etc");
			yield* Effect.promise(() => mkdir(join(etc, "okfit"), { recursive: true }));
			const winner = join(etc, "okfit", "config.toml");
			yield* Effect.promise(() => writeFile(winner, 'bundle.path = "system"\n', "utf8"));

			const sources = yield* discoverIn(root, { discoveryCwd: cwd, systemConfigDir: etc });

			assert.strictEqual(sources[0]?.path, winner);
			assert.strictEqual(sources[0]?.resolver, "system");
			assert.strictEqual(sources[0]?.value.bundle?.path, "system");
		}).pipe(Effect.scoped),
	);

	it.effect("uses only the explicit path when --config is given", () =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const cwd = join(root, "project");
			yield* Effect.promise(() => mkdir(cwd, { recursive: true }));
			yield* Effect.promise(() => writeFile(join(cwd, "okfit.toml"), 'bundle.path = "project"\n', "utf8"));
			const explicit = join(root, "elsewhere.toml");
			yield* Effect.promise(() => writeFile(explicit, 'bundle.path = "explicit"\n', "utf8"));

			const sources = yield* Effect.gen(function* () {
				const configFile = yield* OkfitConfigFile;
				return yield* configFile.discover;
			}).pipe(
				Effect.provide(buildConfigLayer({ explicitConfigPath: Option.some(explicit), discoveryCwd: cwd })),
				Effect.provide(testEnvAt(root)),
			);

			assert.strictEqual(sources.length, 1);
			assert.strictEqual(sources[0]?.path, explicit);
			assert.strictEqual(sources[0]?.resolver, "explicit");
		}).pipe(Effect.scoped),
	);

	it.effect("the explicit branch probes no XDG file even when one exists (xdg: false)", () =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const cwd = join(root, "project");
			yield* Effect.promise(() => mkdir(cwd, { recursive: true }));
			yield* Effect.promise(() => mkdir(join(root, "xdg", "okfit"), { recursive: true }));
			yield* Effect.promise(() =>
				writeFile(join(root, "xdg", "okfit", "config.toml"), 'bundle.path = "xdg"\n', "utf8"),
			);
			const explicit = join(root, "elsewhere.toml");
			yield* Effect.promise(() => writeFile(explicit, 'bundle.path = "explicit"\n', "utf8"));

			const sources = yield* Effect.gen(function* () {
				const configFile = yield* OkfitConfigFile;
				return yield* configFile.discover;
			}).pipe(
				Effect.provide(buildConfigLayer({ explicitConfigPath: Option.some(explicit), discoveryCwd: cwd })),
				Effect.provide(testEnvAt(root)),
			);

			assert.strictEqual(sources.length, 1);
			assert.strictEqual(sources[0]?.path, explicit);
			assert.strictEqual(sources[0]?.resolver, "explicit");
		}).pipe(Effect.scoped),
	);

	it.effect("resolves the xdg tier at $XDG_CONFIG_HOME/okfit/config.toml", () =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const cwd = join(root, "project");
			yield* Effect.promise(() => mkdir(cwd, { recursive: true }));
			yield* Effect.promise(() => mkdir(join(root, "xdg", "okfit"), { recursive: true }));
			// C-4/J-1: the filename inside the namespaced directory is config.toml,
			// NOT okfit.toml. A regression here silently orphans every existing
			// personal-defaults file.
			yield* Effect.promise(() =>
				writeFile(join(root, "xdg", "okfit", "okfit.toml"), 'bundle.path = "wrong"\n', "utf8"),
			);
			const winner = join(root, "xdg", "okfit", "config.toml");
			yield* Effect.promise(() => writeFile(winner, 'bundle.path = "right"\n', "utf8"));

			const sources = yield* discoverIn(root, { discoveryCwd: cwd });

			assert.strictEqual(sources[0]?.path, winner);
			assert.strictEqual(sources[0]?.value.bundle?.path, "right");
		}).pipe(Effect.scoped),
	);
});

describe("machineConfigPaths", () => {
	it.effect("names the files discovery reads below a project's config, in its order, there or not", () =>
		Effect.gen(function* () {
			const root = yield* acquireTempDir();
			const options = { systemConfigDir: join(root, "etc") };
			const named = yield* machineConfigPaths(options).pipe(Effect.provide(testEnvAt(root)));
			assert.deepStrictEqual(named, [
				join(root, "xdg", "okfit", "config.toml"),
				join(root, "home", "Library", "Application Support", "okfit", "config.toml"),
				join(root, "etc", "okfit", "config.toml"),
			]);
			for (const file of named) {
				yield* Effect.promise(() => mkdir(dirname(file), { recursive: true }));
				yield* Effect.promise(() => writeFile(file, "[profiles]\nallow_code = false\n", "utf8"));
			}
			const sources = yield* OkfitConfigFile.use((machine) => machine.discover).pipe(
				Effect.provide(machineConfigLayer(options)),
				Effect.provide(testEnvAt(root)),
			);
			assert.deepStrictEqual(
				sources.map((source) => source.path),
				named,
			);
		}).pipe(Effect.scoped),
	);

	it.effect("asks the system tier below /etc, and not on Windows", () =>
		Effect.gen(function* () {
			const named = yield* machineConfigPaths().pipe(
				Effect.provideService(CurrentPlatform, "linux"),
				Effect.provide(testEnv),
			);
			assert.deepStrictEqual(named, [`${HOME}/.config/okfit/config.toml`, "/etc/okfit/config.toml"]);
			const windows = yield* machineConfigPaths().pipe(
				Effect.provideService(CurrentPlatform, "win32"),
				Effect.provide(testEnv),
			);
			assert.notInclude(windows, "/etc/okfit/config.toml");
		}),
	);
});

describe("provideConfig", () => {
	it.effect("fails with ConfigPathNotFoundError before building any layer when --config is missing", () =>
		Effect.gen(function* () {
			const dir = yield* acquireTempDir();
			const missing = join(dir, "nope.toml");
			const program = Effect.gen(function* () {
				const configFile = yield* OkfitConfigFile;
				return yield* configFile.discover;
			});
			const result = yield* program
				.pipe(provideConfig({ explicitConfigPath: Option.some(missing), discoveryCwd: dir }))
				.pipe(Effect.provide(testEnv), Effect.flip);
			assert.isTrue(result instanceof ConfigPathNotFoundError);
			assert.strictEqual((result as ConfigPathNotFoundError).path, missing);
		}).pipe(Effect.scoped),
	);

	it.effect(
		"wraps a ConfigCodecError from an explicit --config into ConfigMalformedError with that path (K-46 fix round 1)",
		() =>
			Effect.gen(function* () {
				const dir = yield* acquireTempDir();
				const badConfigPath = join(dir, "bad.toml");
				yield* Effect.promise(() => writeFile(badConfigPath, `[bundle\npath = "okf"\n`, "utf8"));
				const program = Effect.gen(function* () {
					const configFile = yield* OkfitConfigFile;
					return yield* configFile.discover;
				});
				const result = yield* program
					.pipe(provideConfig({ explicitConfigPath: Option.some(badConfigPath), discoveryCwd: dir }))
					.pipe(Effect.provide(testEnv), Effect.flip);
				assert.isTrue(result instanceof ConfigMalformedError);
				assert.strictEqual((result as ConfigMalformedError).path, badConfigPath);
				assert.strictEqual(
					(result as ConfigMalformedError).message,
					`malformed config ${badConfigPath}: toml parse failed: ExpectedTableHeaderClose at 1:8`,
				);
			}).pipe(Effect.scoped),
	);

	it.effect(
		"wraps a ConfigCodecError from a DISCOVERED file (no --config) into ConfigMalformedError with its path (K-63)",
		() =>
			Effect.gen(function* () {
				const dir = yield* acquireTempDir();
				const badConfigPath = join(dir, "okfit.toml");
				yield* Effect.promise(() => writeFile(badConfigPath, `[bundle\npath = "okf"\n`, "utf8"));
				const program = Effect.gen(function* () {
					const configFile = yield* OkfitConfigFile;
					return yield* configFile.discover;
				});
				const result = yield* program
					.pipe(provideConfig({ explicitConfigPath: Option.none(), discoveryCwd: dir }))
					.pipe(Effect.provide(testEnv), Effect.flip);
				assert.isTrue(result instanceof ConfigMalformedError);
				assert.strictEqual((result as ConfigMalformedError).path, badConfigPath);
				assert.strictEqual(
					(result as ConfigMalformedError).message,
					`malformed config ${badConfigPath}: toml parse failed: ExpectedTableHeaderClose at 1:8`,
				);
			}).pipe(Effect.scoped),
	);

	it.effect("a config with three invalid values reports all three keys (#501)", () =>
		Effect.gen(function* () {
			const dir = yield* acquireTempDir();
			const path = join(dir, "bad.toml");
			yield* Effect.promise(() =>
				writeFile(
					path,
					'[lint]\nmissing_index = "loud"\n\n[bundle]\npath = 3\n\n[lifecycle]\ndefault_stale_after = "soon"\n',
					"utf8",
				),
			);
			const program = Effect.gen(function* () {
				const configFile = yield* OkfitConfigFile;
				return yield* configFile.discover;
			});
			const result = yield* program
				.pipe(provideConfig({ explicitConfigPath: Option.some(path), discoveryCwd: dir }))
				.pipe(Effect.provide(testEnv), Effect.flip);
			assert.isTrue(result instanceof ConfigMalformedError);
			const message = (result as ConfigMalformedError).message;
			for (const key of ["lint.missing_index", "bundle.path", "lifecycle.default_stale_after"]) {
				assert.include(message, key);
			}
		}).pipe(Effect.scoped),
	);

	it.effect("a TOML syntax error reads as before", () =>
		Effect.gen(function* () {
			const dir = yield* acquireTempDir();
			const path = join(dir, "syntax.toml");
			yield* Effect.promise(() => writeFile(path, "[bundle\npath = 'okf'\n", "utf8"));
			const program = Effect.gen(function* () {
				const configFile = yield* OkfitConfigFile;
				return yield* configFile.discover;
			});
			const result = yield* program
				.pipe(provideConfig({ explicitConfigPath: Option.some(path), discoveryCwd: dir }))
				.pipe(Effect.provide(testEnv), Effect.flip);
			assert.strictEqual(
				(result as ConfigMalformedError).message,
				`malformed config ${path}: toml parse failed: ExpectedTableHeaderClose at 1:8`,
			);
		}).pipe(Effect.scoped),
	);

	it.effect("provides OkfitConfigFile and succeeds when --config exists", () =>
		Effect.gen(function* () {
			const dir = yield* acquireTempDir();
			const configPath = join(dir, "config.toml");
			yield* Effect.promise(() => writeFile(configPath, 'bundle.path = "docs"\n', "utf8"));
			const program = Effect.gen(function* () {
				const configFile = yield* OkfitConfigFile;
				return yield* configFile.discover;
			});
			const sources = yield* program
				.pipe(provideConfig({ explicitConfigPath: Option.some(configPath), discoveryCwd: dir }))
				.pipe(Effect.provide(testEnv));
			assert.strictEqual(sources.length, 1);
			assert.strictEqual(sources[0]?.value.bundle?.path, "docs");
		}).pipe(Effect.scoped),
	);

	it.effect("provides OkfitConfigFile over the discovery branch when no --config is given", () =>
		Effect.gen(function* () {
			const dir = yield* acquireTempDir();
			const flatPath = join(dir, "okfit.toml");
			yield* Effect.promise(() => writeFile(flatPath, 'bundle.path = "flat"\n', "utf8"));
			const program = Effect.gen(function* () {
				const configFile = yield* OkfitConfigFile;
				return yield* configFile.discover;
			});
			const sources = yield* program
				.pipe(provideConfig({ explicitConfigPath: Option.none(), discoveryCwd: dir }))
				.pipe(Effect.provide(testEnv));
			assert.strictEqual(sources.length, 1);
			assert.strictEqual(sources[0]?.value.bundle?.path, "flat");
		}).pipe(Effect.scoped),
	);
});
