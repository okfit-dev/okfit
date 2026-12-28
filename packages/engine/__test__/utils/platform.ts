import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { Git } from "@effected/git";
import { Layer } from "effect";
import type { Digest } from "effect/crypto";
import type { PluginResolver } from "../../src/plugins/resolver.js";
import type { ProfileResolver } from "../../src/profiles/resolver.js";
import { grantAll } from "./grants.js";
import { testProcessOwner } from "./owner.js";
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
	testProcessOwner,
	grantAll,
);

/** The services {@link TestPlatform} provides. */
export type TestServices = NodeServices.NodeServices | Digest.Digest | ProfileResolver | PluginResolver;

/**
 * {@link TestPlatform} and the real `Git`, for a test that resolves a project's config: resolution asks git whether a local
 * file is tracked (only when that file grants something). Not part of {@link TestPlatform} itself, because a test that merges
 * its own `Git` double with it would be shadowed by the real one.
 */
export const ResolvingPlatform: Layer.Layer<TestServices | Git> = Git.layer.pipe(Layer.provideMerge(TestPlatform));

/**
 * The services a profile load needs from the platform and nothing else: the live Node file system and path, and the digest.
 * For a test that calls `mergeWithProfile` over a resolver of its own (`resolverOver`), which {@link TestPlatform} would shadow.
 */
export const PlainPlatform: Layer.Layer<NodeServices.NodeServices | Digest.Digest> = Layer.mergeAll(
	NodeServices.layer,
	NodeCrypto.layerDigest,
	testProcessOwner,
	grantAll,
);
