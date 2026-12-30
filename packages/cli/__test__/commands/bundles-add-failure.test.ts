import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { CliExit } from "@effected/cli-kit";
import { CliUiTest } from "@effected/cli-kit/ui/testing";
import { ConfigProvider, Effect, Exit, Layer, Option, Schema } from "effect";
import { BundlesAddEnvelope, handleAdd } from "../../src/commands/bundles.js";
import { afterRemove } from "../utils/afterRemove.js";
import { cliPlatform } from "../utils/cliPlatform.js";
import { hermeticEnv, makeInitProject, removeInitProject } from "../utils/initHarness.js";

describe("bundles add, when the mount step fails", () => {
	// The config breaks as the declaration releases its lock, so the mount's own first resolve is what fails.
	it.live(
		"a typed mount failure after `bundles add --format json` prints one document that says the table was written (#543)",
		() =>
			Effect.acquireUseRelease(
				Effect.promise(makeInitProject),
				(project) =>
					Effect.gen(function* () {
						const config = join(project.cwd, "okfit.toml");
						yield* Effect.promise(async () => {
							await mkdir(join(project.cwd, "okf"));
							await writeFile(join(project.cwd, "okf", "index.md"), "# Index\n");
							await writeFile(config, '[bundle]\npath = "okf"\nprofile = "none"\n');
						});
						let declared = "";
						const breaking = afterRemove(`${config}.okfit-lock`, async () => {
							declared = await readFile(config, "utf8");
							await writeFile(config, "not [ toml\n");
						});
						const session = yield* CliUiTest.session({ interactive: false });
						const exit = yield* handleAdd({
							repo: "acme/kit",
							root: Option.some(project.cwd),
							config: Option.none(),
							name: Option.none(),
							path: Option.none(),
							kind: Option.some("clone"),
							url: Option.some("file:///nowhere/kit"),
							branch: Option.none(),
							bundles: Option.none(),
							sparse: Option.none(),
							access: Option.none(),
							purpose: Option.none(),
							local: false,
							noMount: false,
							format: "json",
						}).pipe(
							Effect.provide(session.layer),
							Effect.provide(breaking.layer.pipe(Layer.provideMerge(cliPlatform))),
							Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: hermeticEnv(project) }))),
							Effect.provide(CliExit.layer),
							Effect.exit,
						);
						assert.isTrue(Exit.isFailure(exit));
						assert.strictEqual(breaking.ran(), 1, "the config must have been broken after the declaration");
						assert.include(declared, "[checkouts.kit]");
						// Parsing the whole of stdout is what asserts there is exactly one document.
						const stdout = yield* session.stdout;
						const document = Schema.decodeUnknownSync(BundlesAddEnvelope)(JSON.parse(stdout));
						assert.strictEqual(document.added.name, "kit");
						assert.isNull(document.mount);
						assert.strictEqual(document.error?.tag, "ConfigMalformedError");
						assert.strictEqual(document.exit_code, 3);
					}).pipe(Effect.scoped),
				(project) => Effect.promise(() => removeInitProject(project)),
			),
	);
});
