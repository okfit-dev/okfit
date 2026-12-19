import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { findWorkspaceRootSync, getWorkspacePackagesSync } from "@effected/workspaces";
import { nodeSyncOps } from "@effected/workspaces/node-sync";
import { SourceBoundary } from "@effected/workspaces/testing";
import { Effect, FileSystem } from "effect";

const WORKSPACE = findWorkspaceRootSync(import.meta.dirname, nodeSyncOps) ?? assert.fail("no workspace root found");

/**
 * `effect/reactivity` is the business of `@effected/facts`, the kit package that runs the engine's fact graph: no
 * `src/` and no `__test__/` in the workspace may import it.
 */
const REACTIVITY_RULE = { forbidImports: ["effect/reactivity"] };

/**
 * The one member left out on purpose: `scratchpad` is the ghost probe workspace (`scratchpad/CLAUDE.md`), where
 * `effect/reactivity` experiments are allowed.
 */
const GHOST = ["scratchpad"];

/** Members with no `src/` to scan, besides the root and the ghost: the documentation site (`website`) is all pages. */
const WITHOUT_SRC = ["website"];

/** The roots a scan must cover at minimum, relative to the workspace root. */
const REQUIRED = [
	"packages/engine/src",
	"packages/engine/__test__",
	"packages/plugin/__test__",
	"plugin/src",
	"vscode/src",
];

/**
 * Every workspace member (read from the workspace's own `packages:` globs, root excluded) with its `src/` and
 * `__test__/` directories.
 */
const members = () =>
	getWorkspacePackagesSync(WORKSPACE, nodeSyncOps)
		.filter((member) => !member.isRootWorkspace)
		.map((member) => ({
			path: member.relativePath,
			src: join(member.path, "src"),
			tests: join(member.path, "__test__"),
		}));

/** The directories of one member a scan reads: the ones that exist. */
const rootsOf = (member: { readonly src: string; readonly tests: string }): ReadonlyArray<string> =>
	[member.src, member.tests].filter((root) => existsSync(root));

/** Scan each root with the rule, and label every violation with its root's path from `base`. */
const scanRoots = (base: string, roots: ReadonlyArray<string>) =>
	Effect.forEach(roots, (root) =>
		SourceBoundary.scan({ root, rules: [REACTIVITY_RULE] }).pipe(Effect.map((scan) => ({ root, scan }))),
	).pipe(
		Effect.map((scans) => ({
			files: scans.reduce((total, { scan }) => total + scan.files.length, 0),
			// Joined, so a failure prints the offending files instead of an elided array.
			violations: scans.flatMap(({ root, scan }) =>
				scan.violations.map((violation) => `${relative(base, root)}/${violation}`),
			),
		})),
	);

describe("effect/reactivity is imported by no file of the workspace", () => {
	it.effect("no src/ or __test__/ in the workspace imports effect/reactivity", () =>
		Effect.gen(function* () {
			assert.deepStrictEqual(SourceBoundary.verifyFixtures(), []);
			const all = members();
			assert.deepStrictEqual(
				all.filter((member) => GHOST.includes(member.path)).map((member) => member.path),
				GHOST,
				"the ghost workspace is no longer a member: drop it from GHOST",
			);
			// Every member is scanned unless it is the ghost workspace or one of the few with no `src/`; a new member
			// without a `src/` fails here, so leaving it out is a decision made in this file.
			assert.deepStrictEqual(
				all.filter((member) => !GHOST.includes(member.path) && !existsSync(member.src)).map((member) => member.path),
				WITHOUT_SRC,
			);
			const roots = all.filter((member) => !GHOST.includes(member.path)).flatMap(rootsOf);
			// Non-vacuity: a member list that lost the engine, the plugin or the extension would otherwise pass by
			// scanning less.
			const covered = roots.map((root) => relative(WORKSPACE, root));
			for (const required of REQUIRED) {
				assert.isTrue(
					covered.includes(required),
					`expected ${required} among the scanned roots: ${covered.join(", ")}`,
				);
			}
			const scan = yield* scanRoots(WORKSPACE, roots);
			assert.isAbove(scan.files, 0);
			assert.strictEqual(scan.violations.join("\n"), "");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	// End to end: the same roots and rule over a real directory tree that holds one import of the module. Written
	// here, not checked in, because a fixture file of this shape under `__test__/` would trip the scan above.
	it.effect("scanning a tree with one effect/reactivity import reports exactly that violation", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const tree = yield* fs.makeTempDirectoryScoped({ prefix: "okfit-reactivity-" });
			const src = join(tree, "src");
			const tests = join(tree, "__test__");
			yield* fs.makeDirectory(src);
			yield* fs.makeDirectory(tests);
			yield* fs.writeFileString(
				join(src, "clean.ts"),
				'import { Effect } from "effect";\nexport const a = Effect.void;\n',
			);
			yield* fs.writeFileString(
				join(tests, "leak.test.ts"),
				'import { Atom } from "effect/reactivity";\nexport const b = Atom.make(1);\n',
			);
			const scan = yield* scanRoots(tree, rootsOf({ src, tests }));
			assert.strictEqual(scan.files, 2);
			assert.lengthOf(scan.violations, 1);
			assert.include(scan.violations[0], "__test__/leak.test.ts");
		}).pipe(Effect.provide(NodeServices.layer)),
	);

	// Positive controls over the raw scanner, no filesystem: the rule flags every import form of the module and
	// spares the rest of `effect`, so the scan above is not clean because the rule cannot see.
	it("SourceBoundary.check flags each import form of effect/reactivity and spares effect", () => {
		const flagged = (source: string): number => SourceBoundary.check("x.ts", source, [REACTIVITY_RULE]).length;
		assert.isAbove(flagged('import { Atom } from "effect/reactivity";'), 0);
		assert.isAbove(flagged('import type { AtomRegistry } from "effect/reactivity";'), 0);
		assert.isAbove(flagged('import "effect/reactivity";'), 0);
		assert.isAbove(flagged('export { Atom } from "effect/reactivity";'), 0);
		assert.isAbove(flagged('import { Atom } from "effect/reactivity/Atom";'), 0);
		assert.strictEqual(flagged('import { Effect } from "effect";'), 0);
		assert.strictEqual(flagged('import { Graph } from "effect/Graph";'), 0);
	});
});
