import { join } from "node:path";
import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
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
import { sharedResolver, testProfiles, withResolver } from "../utils/profiles.js";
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
		const file = yield* readProjectConfigFile;
		const projectFilePath = projectFilePathOf(input, file, path);
		const local =
			projectFilePath !== undefined && input.noLocal !== true
				? yield* readLocalConfigFile(projectFilePath)
				: Option.none();
		return yield* resolveProjectConfigFrom(input, file, local);
	});

const PROJECT = 'bundle.profile = "none"\n';
const LOCAL = '[bundle]\npath = "elsewhere"\n';
const offlineLayer = Layer.mergeAll(Path.layer, MemoryFileSystem.layerDying, NodeCrypto.layerDigest, testProfiles);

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

	it.effect("resolveProjectConfigFrom reads no file", () =>
		withDir("okfit-resolve-from-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": PROJECT, "okfit.local.toml": LOCAL });
				const input = inputAt(dir);
				const path = yield* Path.Path.pipe(Effect.provide(Path.layer));
				const file = yield* withConfig(dir, readProjectConfigFile);
				assert.strictEqual(projectFilePathOf(input, file, path), join(dir, "okfit.toml"));
				const local = yield* withConfig(dir, readLocalConfigFile(join(dir, "okfit.toml")));
				assert.isTrue(Option.isSome(local));
				const real = yield* withConfig(dir, resolveProjectConfig(input));

				const offline = yield* resolveProjectConfigFrom(input, file, local).pipe(Effect.provide(offlineLayer));
				assert.deepStrictEqual(offline, real);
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
				const file = yield* withConfig(dir, readProjectConfigFile);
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
});
