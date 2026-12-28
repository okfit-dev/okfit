import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { AppDirs, Xdg } from "@effected/xdg";
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path } from "effect";
import { Digest } from "effect/crypto";
import { configServicesLayer } from "../../src/config/services.js";
import { PluginResolver } from "../../src/plugins/resolver.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { withDir } from "../utils/git.js";

describe("configServicesLayer", () => {
	it.effect("provides every service config resolution needs", () =>
		withDir("okfit-services-", (home) =>
			Effect.gen(function* () {
				mkdirSync(join(home, "here"));
				assert.isTrue(yield* (yield* FileSystem.FileSystem).exists(join(home, "here")));
				assert.strictEqual((yield* Path.Path).join("a", "b"), join("a", "b"));
				const services = [yield* Digest.Digest, yield* Xdg, yield* AppDirs, yield* Git, yield* PluginResolver];
				for (const service of services) assert.isDefined(service);
				assert.isTrue(Option.isNone(yield* (yield* ProfileResolver).resolve("none")));
			}).pipe(
				Effect.provide(
					configServicesLayer({ builtins: [] }).pipe(
						Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home } }))),
					),
				),
			),
		),
	);
});
