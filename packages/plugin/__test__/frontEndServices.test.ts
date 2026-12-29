import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { findWorkspaceRootSync } from "@effected/workspaces";
import { nodeSyncOps } from "@effected/workspaces/node-sync";
import { SourceBoundary } from "@effected/workspaces/testing";
import { Effect, FileSystem, Path } from "effect";

const WORKSPACE = findWorkspaceRootSync(import.meta.dirname, nodeSyncOps) ?? assert.fail("no workspace root found");

const FRONT_ENDS = ["cli", "mcp", "lsp"] as const;

/**
 * What every front end's `main.ts` holds exactly once: the one layer of services, built from the built-in profiles. The
 * command line passes `onPluginCode` besides, which is told of a load and changes no service.
 */
const SERVICES = /\bconfigServicesLayer\(\{\s*builtins:\s*BUILTIN_PLUGINS,?\s*(?:onPluginCode,?\s*)?\}\)/g;

/** A piece the layer puts together: a front end that names it wires its services by hand again. */
const PIECE = /\bOkfitPlatform\b/;

const servicesIn = (source: string): number => [...SourceBoundary.stripComments(source).matchAll(SERVICES)].length;

const wiresByHand = (source: string): boolean => PIECE.test(SourceBoundary.stripComments(source));

// `configServicesLayer` has one set of services whoever calls it (`packages/engine/__test__/config/services.test.ts`
// holds what is in it), so three front ends that build it from the same profiles run on the same services.
describe("the three front ends run on the same services", () => {
	it.effect("each main.ts builds the one layer", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			for (const name of FRONT_ENDS) {
				const source = yield* fs.readFileString(`${WORKSPACE}/packages/${name}/src/main.ts`);
				assert.strictEqual(servicesIn(source), 1, name);
			}
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it.effect("no front end puts the pieces together itself", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const files = yield* fs.glob(`packages/{${FRONT_ENDS.join(",")}}/src/**/*.{ts,tsx}`, { root: WORKSPACE });
			assert.isAbove(files.length, 60, "the glob found too few source files to prove anything");
			const found: Array<string> = [];
			for (const file of files) {
				if (wiresByHand(yield* fs.readFileString(path.join(WORKSPACE, file)))) found.push(file);
			}
			assert.deepStrictEqual(found, []);
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it("a layer with no built-in profiles and a piece in code are each seen", () => {
		assert.strictEqual(servicesIn("configServicesLayer({ builtins: [] })"), 0);
		assert.strictEqual(servicesIn("configServicesLayer({ builtins: BUILTIN_PLUGINS })"), 1);
		assert.strictEqual(servicesIn("configServicesLayer({ builtins: BUILTIN_PLUGINS, onPluginCode })"), 1);
		assert.isTrue(wiresByHand("Layer.provide(OkfitPlatform)"));
		assert.isFalse(wiresByHand("// provides OkfitPlatform"));
	});
});
