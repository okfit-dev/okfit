// The canonical form against this repository's own mounted bundle. Only the okf tier runs it (lib/scripts/test-tiers.ts);
// the rest of the Canonical tests are in Canonical.test.ts.

import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { Bundle } from "@okfit/core";
import { Effect, Layer } from "effect";
import { Derivation } from "../../src/provenance/Derivation.js";

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
/** Loads the whole bundle from disk, which outlasts the default limit under a parallel full run. */
const BUNDLE_LOAD_TIMEOUT = 30_000;

describe("Canonical.contentInput", () => {
	it.effect(
		"a page nobody has changed since it was verified still hashes to its recorded verified.content",
		() =>
			Effect.gen(function* () {
				const root = join(import.meta.dirname, "..", "..", "..", "..", "bundles", "shared", "bundles", "tooling");
				const bundle = yield* Bundle.load({ root }).pipe(Effect.provide(platform));
				// Which pages have changed since is theirs to say, so this asks for one that has not.
				let matching = 0;
				for (const concept of bundle.concepts.values()) {
					const recorded = concept.frontmatter.integrity?.verified?.content;
					if (recorded === undefined) continue;
					assert.match(recorded, /^[0-9a-f]{16}$/u, concept.id);
					const now = yield* Derivation.contentDigest(concept.frontmatter.raw, concept.document.source);
					if (now === recorded) matching += 1;
				}
				assert.isAbove(matching, 0);
			}).pipe(Effect.provide(NodeCrypto.layerDigest)),
		BUNDLE_LOAD_TIMEOUT,
	);
});
