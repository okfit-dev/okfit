import { resolve } from "node:path";
import { NodeCrypto, NodeFileSystem, NodePath } from "@effect/platform-node";
import { Git } from "@effected/git";
import type { OkfitConfig } from "@okfit/core";
import { Effect, Layer, Option } from "effect";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { run } from "../../src/validate/run.js";
import { ENGINE_LINT_CHECKS, NOW } from "./engine.js";

/**
 * The static bundles `@okfit/profiles` keeps for its own tests (`software-project/okf`, `bad/*`), read in place by
 * absolute path, never written (the same footing as `context/run.test.ts`).
 */
export const PROFILES_FIXTURES = resolve(import.meta.dirname, "..", "..", "..", "profiles", "__test__", "fixtures");

/** Real disk, a pinned digest and git doubles that die on any call: the edit tier asks git nothing. Module-scoped so it is built once. */
const diskPlatform = Layer.mergeAll(
	NodeFileSystem.layer,
	NodePath.layer,
	NodeCrypto.layerDigest,
	Git.layerTest({}),
	GitHistory.layerTest({}),
);

/**
 * What the engine reports for the bundle on disk at `root` under `config`, with no profile: one batch at the edit tier, the
 * project root the bundle root itself and the engine's own lints (which judge a bundle against its repository) switched off:
 * the conformance findings and the lints core defines, for a bundle a test did not build.
 */
export const runOnDisk = (root: string, config: OkfitConfig) =>
	run({
		root,
		projectRoot: root,
		config,
		profile: Option.none(),
		now: NOW,
		tier: "edit",
		disabledChecks: ENGINE_LINT_CHECKS,
	}).pipe(Effect.provide(diskPlatform));
