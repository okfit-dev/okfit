// The canonical form against this repository's own okf/ bundle. Only the okf tier runs it (lib/scripts/test-tiers.ts);
// the rest of the Canonical tests are in Canonical.test.ts.

import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { Bundle } from "@okfit/core";
import { Effect, Layer } from "effect";
import { Derivation } from "../../src/provenance/Derivation.js";

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
/** Loads the whole okf/ bundle from disk, which outlasts the default limit under a parallel full run. */
const BUNDLE_LOAD_TIMEOUT = 30_000;

describe("Canonical.contentInput", () => {
	it.effect(
		"the migrated okf/decisions/comparable-version.md still hashes to its recorded verified.content",
		() =>
			Effect.gen(function* () {
				const root = join(import.meta.dirname, "..", "..", "..", "..", "okf");
				const bundle = yield* Bundle.load({ root }).pipe(Effect.provide(platform));
				const concept = [...bundle.concepts.values()].find((c) => c.id === "decisions/comparable-version");
				assert.isDefined(concept);
				if (concept === undefined) return;
				const recorded = concept.frontmatter.integrity?.verified?.content;
				assert.match(recorded ?? "", /^[0-9a-f]{16}$/u);
				assert.strictEqual(yield* Derivation.contentDigest(concept.frontmatter.raw, concept.document.source), recorded);
			}).pipe(Effect.provide(NodeCrypto.layerDigest)),
		BUNDLE_LOAD_TIMEOUT,
	);
});
