import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { MemoryFileSystem } from "@effected/memfs";
import type { ActorPattern } from "@okfit/core";
import { Bundle, OkfitConfig } from "@okfit/core";
import type { FileSystem } from "effect";
import { DateTime, Effect, Layer } from "effect";
import {
	MoveError,
	QueryConceptNotFoundError,
	TargetResolutionError,
	VerifyConceptNotFoundError,
} from "../src/errors.js";
import { planMigrationFixes } from "../src/migrate/fix.js";
import { planMove } from "../src/move/run.js";
import { GitHistory } from "../src/provenance/GitHistory.js";
import { ConceptQuery } from "../src/query/ConceptQuery.js";
import { Targets } from "../src/targets/resolve.js";
import { runVerify, runVerifyBatch } from "../src/verify/run.js";
import { UNDECLARED_PROJECT, V03_PROJECT } from "./fixtures/bundles.js";
import { ROOT, mountProject, seedPlatform } from "./utils/bundle.js";
import { entryOf, setOf } from "./utils/entry.js";
import { identityConfigGet } from "./utils/gitIdentity.js";

/**
 * A file that changes under `Bundle.load` (an editor's atomic save) is left out of the bundle. Every writer that
 * derives from the whole bundle must then refuse or skip, never write something silently incomplete (#460).
 */
const AT = DateTime.makeUnsafe("2026-09-16T12:00:00Z");
const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
	actors: { humans: ["human:ada" as ActorPattern] },
	extensions: {},
});
const dropped = `${ROOT}/metrics/revenue.md`;
const resave = (fs: FileSystem.FileSystem) =>
	Effect.gen(function* () {
		const text = yield* fs.readFileString(dropped);
		yield* fs.remove(dropped);
		yield* fs.writeFileString(dropped, text);
	});
/**
 * Swap the file after the confined read has it open: the path then names another file than the one held. A control
 * passes a change that does nothing, so the same call is reached and `swap.ran` shows it, with nothing swapped.
 */
const swapping = (seed: ReturnType<typeof mountProject>, change: typeof resave = resave) => {
	const swap = MemoryFileSystem.interleave(change, { path: dropped, at: "after" });
	return [
		Layer.mergeAll(
			seedPlatform(seed, { open: swap }),
			NodeCrypto.layerDigest,
			Git.layerTest({
				repoRoot: () => Effect.succeed("/repo"),
				configGet: identityConfigGet,
			}),
			Layer.succeed(GitHistory, {} as unknown as GitHistory["Service"]),
		),
		swap,
	] as const;
};
const nothing = () => Effect.void;

describe("a file that changed during the load", () => {
	it.effect("mv refuses and plans nothing: the changed file's links to the moved file would be left behind", () => {
		const [layer, swap] = swapping(mountProject(V03_PROJECT));
		return Effect.gen(function* () {
			const error = yield* Effect.flip(
				planMove({
					from: "metrics/margin",
					to: "metrics/margin-new",
					cwd: ROOT,
					bundleRoot: ROOT,
					config,
					now: AT,
					set: setOf([entryOf(ROOT, "read-write")]),
				}),
			);
			assert.strictEqual(swap.ran, 1, "the swap must have run during the load");
			assert.instanceOf(error, MoveError);
			assert.strictEqual((error as MoveError).reason, "changed-during-read");
			assert.include((error as MoveError).message, "metrics/revenue.md");
			assert.include((error as MoveError).message, "run okfit mv again");
		}).pipe(Effect.provide(layer));
	});

	it.effect("mv control: with nothing swapped, the same move is planned", () => {
		const [layer, swap] = swapping(mountProject(V03_PROJECT), nothing);
		return Effect.gen(function* () {
			const plan = yield* planMove({
				from: "metrics/margin",
				to: "metrics/margin-new",
				cwd: ROOT,
				bundleRoot: ROOT,
				config,
				now: AT,
				set: setOf([entryOf(ROOT, "read-write")]),
			});
			assert.strictEqual(swap.ran, 1, "the call was reached, and nothing was swapped");
			assert.strictEqual(plan.to, "metrics/margin-new.md");
		}).pipe(Effect.provide(layer));
	});

	it.effect("migrate --fix plans no edit and refuses each selected finding", () => {
		const [layer, swap] = swapping(mountProject(UNDECLARED_PROJECT));
		const plan = () =>
			Effect.gen(function* () {
				const bundle = yield* Bundle.load({ root: ROOT });
				return yield* planMigrationFixes({ bundle, config, target: "0.3", now: AT });
			});
		return Effect.gen(function* () {
			const held = yield* plan();
			assert.strictEqual(swap.ran, 1, "the swap must have run during the load");
			assert.deepStrictEqual(held.edits, []);
			assert.isAbove(held.refused.length, 0);
			assert.isTrue(held.refused.every((entry) => entry.reason.includes("changed while the bundle was being read")));
		}).pipe(Effect.provide(layer));
	});

	it.effect("migrate --fix control: with nothing swapped, the version fix is planned", () => {
		const [layer, swap] = swapping(mountProject(UNDECLARED_PROJECT), nothing);
		return Effect.gen(function* () {
			const bundle = yield* Bundle.load({ root: ROOT });
			const plan = yield* planMigrationFixes({ bundle, config, target: "0.3", now: AT });
			assert.strictEqual(swap.ran, 1, "the call was reached, and nothing was swapped");
			assert.isAbove(plan.edits.length, 0);
		}).pipe(Effect.provide(layer));
	});

	it.effect("verify's batch names the dropped concept as skipped, so a batch is never silently incomplete", () => {
		const [layer, swap] = swapping(mountProject(V03_PROJECT));
		return Effect.gen(function* () {
			const batch = yield* runVerifyBatch({
				bundleRoot: ROOT,
				entry: entryOf(ROOT, "read-write"),
				projectRoot: "/repo",
				config,
				dryRun: true,
				at: AT,
				types: [],
			});
			assert.strictEqual(swap.ran, 1, "the swap must have run during the load");
			assert.deepStrictEqual(
				batch.skipped.filter((entry) => entry.reason === "changed-during-read"),
				[{ id: "metrics/revenue", reason: "changed-during-read" }],
			);
			assert.isFalse(batch.verified.some((entry) => entry.id === "metrics/revenue"));
		}).pipe(Effect.provide(layer));
	});

	it.effect("a single-concept lookup of the dropped concept answers changed, never not found (Q12)", () => {
		const [layer, swap] = swapping(mountProject(V03_PROJECT));
		return Effect.gen(function* () {
			const bundle = yield* Bundle.load({ root: ROOT });
			assert.strictEqual(swap.ran, 1, "the swap must have run during the load");
			const get = yield* Effect.flip(ConceptQuery.get(bundle, "metrics/revenue"));
			assert.instanceOf(get, QueryConceptNotFoundError);
			assert.strictEqual(get.reason, "changed-during-read");
			assert.strictEqual(get.message, '"metrics/revenue.md" changed while it was read; try again');
			const neighbors = yield* Effect.flip(ConceptQuery.neighbors(bundle, "/metrics/revenue.md"));
			assert.strictEqual(neighbors.reason, "changed-during-read");
			// a concept that never existed is still not found
			const absent = yield* Effect.flip(ConceptQuery.get(bundle, "metrics/never"));
			assert.strictEqual(absent.reason, "not-a-concept");
			const targets = yield* Effect.flip(Targets.resolve(["metrics/revenue"], bundle, ROOT));
			assert.instanceOf(targets, TargetResolutionError);
			assert.deepStrictEqual((targets as TargetResolutionError).failures, [
				{ arg: "metrics/revenue", reason: "changed-during-read" },
			]);
			assert.include((targets as TargetResolutionError).message, "changed while it was read; try again");
		}).pipe(Effect.provide(layer));
	});

	it.effect("verify <id> of the dropped concept answers changed, never not found", () => {
		const [layer, swap] = swapping(mountProject(V03_PROJECT));
		return Effect.gen(function* () {
			const verify = yield* Effect.flip(
				runVerify({
					id: "metrics/revenue",
					bundleRoot: ROOT,
					entry: entryOf(ROOT, "read-write"),
					projectRoot: "/repo",
					config,
					dryRun: true,
					at: AT,
				}),
			);
			assert.instanceOf(verify, VerifyConceptNotFoundError);
			assert.strictEqual((verify as VerifyConceptNotFoundError).reason, "changed-during-read");
			assert.strictEqual(swap.ran, 1, "the swap must have run during the load");
		}).pipe(Effect.provide(layer));
	});

	it.effect("control: with nothing swapped the same lookups succeed", () => {
		const [layer, swap] = swapping(mountProject(V03_PROJECT), nothing);
		return Effect.gen(function* () {
			const bundle = yield* Bundle.load({ root: ROOT });
			assert.strictEqual(swap.ran, 1, "the call was reached, and nothing was swapped");
			assert.strictEqual((yield* ConceptQuery.get(bundle, "metrics/revenue")).concept.id, "metrics/revenue");
			assert.strictEqual((yield* Targets.resolve(["metrics/revenue"], bundle, ROOT))[0]?.id, "metrics/revenue");
		}).pipe(Effect.provide(layer));
	});
});
