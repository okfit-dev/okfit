import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { Layer } from "effect";
import type { Digest } from "effect/crypto";
import type { ProfileResolver } from "../../src/profiles/resolver.js";
import { testProfiles } from "./profiles.js";

/**
 * The live Node platform the engine suites run on: `NodeServices.layer` plus
 * `NodeCrypto.layerDigest` and the profile resolver the front ends build (`testProfiles`). Since Effect 4.1 `NodeServices` carries no crypto,
 * and every body and content digest needs core's `Digest`.
 */
export const TestPlatform: Layer.Layer<TestServices> = Layer.mergeAll(
	NodeServices.layer,
	NodeCrypto.layerDigest,
	testProfiles,
);

/** The services {@link TestPlatform} provides. */
export type TestServices = NodeServices.NodeServices | Digest.Digest | ProfileResolver;

/**
 * The services a profile load needs from the platform and nothing else: the live Node file system and path, and the digest.
 * For a test that calls `mergeWithProfile` over a resolver of its own (`resolverOver`), which {@link TestPlatform} would shadow.
 */
export const PlainPlatform: Layer.Layer<NodeServices.NodeServices | Digest.Digest> = Layer.mergeAll(
	NodeServices.layer,
	NodeCrypto.layerDigest,
);
