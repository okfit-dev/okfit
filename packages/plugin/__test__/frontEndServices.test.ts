import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { findWorkspaceRootSync } from "@effected/workspaces";
import { nodeSyncOps } from "@effected/workspaces/node-sync";
import { SourceBoundary } from "@effected/workspaces/testing";
import { Effect, FileSystem, Path } from "effect";

const WORKSPACE = findWorkspaceRootSync(import.meta.dirname, nodeSyncOps) ?? assert.fail("no workspace root found");

const FRONT_ENDS = ["cli", "mcp", "lsp"] as const;

/**
 * What every front end's `main.ts` holds exactly once: the gate built from the whole of what the engine asks for, the
 * one layer built from that gate, and the note about ignored entries on its way to stderr.
 */
const WIRING = {
	gate: /\bprofileCodeTrust\(\{\s*trustedRoots:\s*process\.env\.OKFIT_TRUSTED_ROOTS,\s*uid:\s*process\.getuid\?\.\(\),\s*delimiter,\s*isAbsolute,?\s*\}\)/g,
	services: /\bconfigServicesLayer\(\{\s*builtins:\s*BUILTIN_PROFILES,\s*trust,?\s*\}\)/g,
	note: /\bif \(trust\.note !== undefined\) (?:yield\* Effect\.logWarning\(trust\.note\)|process\.stderr\.write\(`\$\{trust\.note\}\\n`\));/g,
};

/** The pieces the two helpers put together: a front end that names one of them wires the gate by hand again. */
const PIECES = [
	"ProcessOwner",
	"processOwnerOf",
	"profileGrantsLayer",
	"parseTrustedRoots",
	"ignoredRootsNote",
	"OkfitPlatform",
];

const countsIn = (source: string) => {
	const code = SourceBoundary.stripComments(source);
	return Object.fromEntries(
		Object.entries(WIRING).map(([name, pattern]) => [name, [...code.matchAll(pattern)].length]),
	);
};

const piecesIn = (source: string): ReadonlyArray<string> => {
	const code = SourceBoundary.stripComments(source);
	return PIECES.filter((name) => new RegExp(`\\b${name}\\b`).test(code));
};

// `configServicesLayer` has one set of services whoever calls it (`packages/engine/__test__/config/services.test.ts`
// holds what is in it), so three front ends that build it from the same gate run on the same services.
describe("the three front ends run on the same services", () => {
	it.effect("each main.ts builds the one gate, the one layer and shows the note", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			for (const name of FRONT_ENDS) {
				const source = yield* fs.readFileString(`${WORKSPACE}/packages/${name}/src/main.ts`);
				assert.deepStrictEqual(countsIn(source), { gate: 1, services: 1, note: 1 }, name);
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
				for (const piece of piecesIn(yield* fs.readFileString(path.join(WORKSPACE, file))))
					found.push(`${file}: ${piece}`);
			}
			assert.strictEqual(found.join("\n"), "");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	it("a call that leaves a value out, a layer without the gate and a piece in code are each seen", () => {
		const gate = "profileCodeTrust({ trustedRoots: process.env.OKFIT_TRUSTED_ROOTS, delimiter, isAbsolute })";
		const bare = "configServicesLayer({ builtins: BUILTIN_PROFILES })";
		assert.deepStrictEqual(countsIn(`${gate}; ${bare}; trust.note;`), { gate: 0, services: 0, note: 0 });
		assert.deepStrictEqual(piecesIn("Layer.succeed(ProcessOwner, { uid: 0 })"), ["ProcessOwner"]);
		assert.deepStrictEqual(piecesIn("// provides ProcessOwner"), []);
	});
});
