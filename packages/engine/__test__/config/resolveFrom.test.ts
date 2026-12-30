import { join } from "node:path";
import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { MemoryFileSystem } from "@effected/memfs";
import { Effect, Layer, Option, Path } from "effect";
import { buildConfigLayer } from "../../src/config/layer.js";
import type { ResolveProjectConfigInput } from "../../src/config/resolve.js";
import {
	projectFilePathOf,
	readLocalConfigFile,
	readProjectConfigFile,
	resolveProjectConfig,
	resolveProjectConfigFrom,
} from "../../src/config/resolve.js";
import { testEnv } from "../utils/configEnv.js";
import { withDir } from "../utils/git.js";
import { firstPlugin, loadsOf, pluginModule, pluginProject, uniqueKey } from "../utils/plugins.js";
import { sharedResolver, testPlugins, withResolver } from "../utils/profiles.js";
import { writeTree } from "../utils/set.js";

const inputAt = (dir: string, extra: Partial<ResolveProjectConfigInput> = {}): ResolveProjectConfigInput => ({
	pathArg: Option.none(),
	explicitConfigPath: Option.none(),
	cwd: dir,
	...extra,
});

const withConfig = <A, E, R>(dir: string, program: Effect.Effect<A, E, R>) =>
	program.pipe(
		Effect.provide(buildConfigLayer({ explicitConfigPath: Option.none(), discoveryCwd: dir })),
		Effect.provide(testEnv),
	);

/** `resolveProjectConfig`, spelled out as the pieces it is made of. */
const byHand = (input: ResolveProjectConfigInput) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const file = yield* readProjectConfigFile();
		const projectFilePath = projectFilePathOf(input, file, path);
		const local =
			projectFilePath !== undefined && input.noLocal !== true
				? yield* readLocalConfigFile(projectFilePath)
				: Option.none();
		return yield* resolveProjectConfigFrom(input, file, local);
	});

const PROJECT = 'bundle.profile = "none"\n';
const LOCAL = '[bundle]\npath = "elsewhere"\n';
const offlineLayer = Layer.mergeAll(
	Path.layer,
	MemoryFileSystem.layerDying,
	NodeCrypto.layerDigest,
	testPlugins,
	Git.layerTest(),
);

/**
 * The live file system with every read of a file's content or a directory's entries dying: resolving from what was read
 * still asks for the real path of the project, which the module of a plugin is confined to, and nothing more.
 */
const contentDying = Layer.mergeAll(
	MemoryFileSystem.layerFaulty({
		readFile: () => Effect.die("resolveProjectConfigFrom read a file"),
		readFileString: () => Effect.die("resolveProjectConfigFrom read a file"),
		readDirectory: () => Effect.die("resolveProjectConfigFrom listed a directory"),
	}).pipe(Layer.provide(NodeServices.layer)),
	Path.layer,
	NodeCrypto.layerDigest,
	testPlugins,
	Git.layerTest(),
);

describe("resolveProjectConfig is a composition", () => {
	it.effect("the composition equals resolveProjectConfig", () =>
		Effect.gen(function* () {
			const trees: ReadonlyArray<Readonly<Record<string, string>>> = [
				{},
				{ "okfit.toml": PROJECT },
				{ "okfit.toml": PROJECT, "okfit.local.toml": LOCAL },
			];
			// One resolver, so the profile the default config names is one loaded object on both sides.
			const resolver = yield* sharedResolver;
			for (const tree of trees) {
				yield* withDir("okfit-resolve-from-", (dir) =>
					Effect.gen(function* () {
						yield* writeTree(dir, tree);
						const input = inputAt(dir);
						const whole = yield* withConfig(dir, resolveProjectConfig(input).pipe(withResolver(resolver)));
						const pieces = yield* withConfig(dir, byHand(input).pipe(withResolver(resolver)));
						assert.deepStrictEqual(pieces, whole);
						assert.strictEqual(Option.isSome(whole.localConfig), "okfit.local.toml" in tree);
						assert.strictEqual(Option.isSome(whole.discovered), "okfit.toml" in tree);
					}),
				);
			}
		}),
	);

	it.effect("resolveProjectConfigFrom reads no config file", () =>
		withDir("okfit-resolve-from-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": PROJECT, "okfit.local.toml": LOCAL });
				const input = inputAt(dir);
				const path = yield* Path.Path.pipe(Effect.provide(Path.layer));
				const file = yield* withConfig(dir, readProjectConfigFile());
				assert.strictEqual(projectFilePathOf(input, file, path), join(dir, "okfit.toml"));
				const local = yield* withConfig(dir, readLocalConfigFile(join(dir, "okfit.toml")));
				assert.isTrue(Option.isSome(local));
				const real = yield* withConfig(dir, resolveProjectConfig(input));

				const offline = yield* resolveProjectConfigFrom(input, file, local).pipe(Effect.provide(contentDying));
				// Each has a resolver of its own, so the styles okfit ships are the same in two books.
				const { styles } = real.composition;
				assert.deepStrictEqual(offline.composition.styles.resolve("okfit/plain"), styles.resolve("okfit/plain"));
				assert.deepStrictEqual({ ...offline, composition: { ...offline.composition, styles } }, real);
			}),
		),
	);

	it.effect("the dying filesystem is a real control: reading through it dies", () =>
		withDir("okfit-resolve-from-", (dir) =>
			Effect.gen(function* () {
				const exit = yield* Effect.exit(
					readLocalConfigFile(join(dir, "okfit.toml")).pipe(Effect.provide(offlineLayer)),
				);
				assert.strictEqual(exit._tag, "Failure");
				assert.isTrue(exit._tag === "Failure" && exit.cause.reasons.some((reason) => reason._tag === "Die"));
			}),
		),
	);

	it.effect("noLocal skips the local read", () =>
		withDir("okfit-resolve-from-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": PROJECT, "okfit.local.toml": LOCAL });
				const path = yield* Path.Path.pipe(Effect.provide(Path.layer));
				const skipped = inputAt(dir, { noLocal: true });
				const file = yield* withConfig(dir, readProjectConfigFile());
				assert.isDefined(projectFilePathOf(skipped, file, path));
				const without = yield* withConfig(dir, resolveProjectConfig(skipped));
				assert.isTrue(Option.isNone(without.localConfig));
				assert.deepStrictEqual(
					without.sources.map((source) => source.tier),
					["project"],
				);
				const withLocal = yield* withConfig(dir, resolveProjectConfig(inputAt(dir)));
				assert.isTrue(Option.isSome(withLocal.localConfig));
			}),
		),
	);

	it.effect("takes a plugin's path from the directory of the config that declares it, whatever --root says", () =>
		withDir("okfit-resolve-from-", (dir) =>
			Effect.gen(function* () {
				const [named, rerouted] = [uniqueKey(), uniqueKey()];
				yield* writeTree(dir, {
					...pluginProject(named),
					".git/HEAD": "ref: refs/heads/main\n",
					"other/package.json": '{ "type": "module" }\n',
					"other/tools/recipes.js": pluginModule("recipes", { key: rerouted }),
				});
				const other = join(dir, "other");
				const input = inputAt(other, { pathArg: Option.some(other) });
				const resolved = yield* withConfig(other, resolveProjectConfig(input));
				assert.strictEqual(resolved.projectRoot, other);
				assert.strictEqual(firstPlugin(resolved.composition).state, "loaded");
				assert.strictEqual(loadsOf(named), 1);
				assert.strictEqual(loadsOf(rerouted), 0);
			}),
		),
	);
});
