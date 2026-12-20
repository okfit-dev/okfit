import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { findWorkspaceRootSync, getWorkspacePackagesSync } from "@effected/workspaces";
import { nodeSyncOps } from "@effected/workspaces/node-sync";
import { SourceBoundary } from "@effected/workspaces/testing";
import { Effect } from "effect";

const WORKSPACE = findWorkspaceRootSync(import.meta.dirname, nodeSyncOps) ?? assert.fail("no workspace root found");

/** `effect/reactivity` is the fact graph's own business: no other `src/` in the workspace may import it. */
const REACTIVITY_RULE = { forbidImports: ["effect/reactivity"] };

/** The two files of the fact graph that may import it, relative to the engine's `src`. */
const WAIVED = ["facts/FactGraph.ts", "facts/snapshot.ts"];

/**
 * The one member left out on purpose: `scratchpad` is the ghost probe workspace (`scratchpad/CLAUDE.md`), where
 * `effect/reactivity` experiments are allowed.
 */
const GHOST = ["scratchpad"];

/** Members with no `src/` to scan, besides the root and the ghost: none today. */
const WITHOUT_SRC: ReadonlyArray<string> = [];

/** The roots a scan must cover at minimum, relative to the workspace root. */
const REQUIRED = ["packages/engine/src", "plugin/src", "vscode/src"];

/** Every workspace member (read from the workspace's own `packages:` globs, root excluded) with its `src/` directory. */
const members = () =>
	getWorkspacePackagesSync(WORKSPACE, nodeSyncOps)
		.filter((member) => !member.isRootWorkspace)
		.map((member) => ({ path: member.relativePath, src: join(member.path, "src") }));

describe("effect/reactivity is confined to the fact graph", () => {
	it.effect("no src/ in the workspace imports effect/reactivity, except the two fact graph files", () =>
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
			const roots = all
				.filter((member) => !GHOST.includes(member.path) && existsSync(member.src))
				.map((member) => member.src);
			// Non-vacuity: a member list that lost the engine, the plugin or the extension would otherwise pass by
			// scanning less, and the waiver below could match nothing.
			const covered = roots.map((root) => relative(WORKSPACE, root));
			for (const required of REQUIRED) {
				assert.isTrue(
					covered.includes(required),
					`expected ${required} among the scanned roots: ${covered.join(", ")}`,
				);
			}
			const engineRoot = join(WORKSPACE, "packages/engine/src");
			const scans = yield* Effect.forEach(roots, (root) =>
				SourceBoundary.scan({
					root,
					rules: [REACTIVITY_RULE],
					allowRules: { forbidImports: WAIVED },
				}).pipe(Effect.map((scan) => ({ root, scan }))),
			);
			assert.isAbove(
				scans.reduce((total, { scan }) => total + scan.files.length, 0),
				0,
			);
			// Joined, so a failure prints the offending files instead of an elided array.
			assert.strictEqual(
				scans
					.flatMap(({ root, scan }) => scan.violations.map((violation) => `${relative(WORKSPACE, root)}/${violation}`))
					.join("\n"),
				"",
			);
			// The confinement matched: a rule or a waiver that finds nothing would pass the check above for free.
			const engine = scans.find(({ root }) => root === engineRoot);
			const waivedFiles = new Set((engine?.scan.waived ?? []).map((offence) => offence.file));
			for (const file of WAIVED) {
				assert.isTrue(waivedFiles.has(file), `expected ${file} to be waived, waived: ${[...waivedFiles].join(", ")}`);
			}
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
