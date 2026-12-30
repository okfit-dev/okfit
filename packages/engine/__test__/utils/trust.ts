import { Layer } from "effect";
import { RepositoryTrust } from "../../src/provenance/RepositoryGit.js";

/**
 * The consumer's trust for every bundle-repository read under it (the kit's pin form), as a layer: for a suite whose
 * repositories stand for the consumer's own and whose calls carry no entry to grant it. Without it those reads run
 * under the strict allow-list, the default.
 */
export const ConsumerTrust = Layer.succeed(RepositoryTrust)({ consumer: true, sealed: false });
