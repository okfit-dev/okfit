/**
 * Named okfit configuration profiles: derivation of `generated.at` and
 * `generated.by` from git, and the `software-project` profile's config,
 * layout, and bundle checks.
 *
 * @packageDocumentation
 */

export type { UncommittedReason } from "./BodyProvenance.js";
export { BodyCommitted, BodyProvenance, BodyUncommitted } from "./BodyProvenance.js";
export { Canonical, ContentUnhashableError } from "./Canonical.js";
export type {
	GeneratedAtError,
	GeneratedAtOptions,
	GeneratedAtPorts,
	GeneratedByError,
	GeneratedByOptions,
	GitIdentity,
	VerifierError,
	Writer,
} from "./Derivation.js";
export {
	ActorConfigInvalidError,
	AgentActorUnconfiguredError,
	ConceptOutsideRepositoryError,
	Derivation,
	HumanActorNotAllowedError,
	HumanActorUnresolvedError,
} from "./Derivation.js";
export type { GitHistoryShape, PathLogOptions } from "./GitHistory.js";
export { GitHistory, GitHistoryError, PathHistoryEntry } from "./GitHistory.js";
export type { DocsPreset, Layout, LayoutDirectory, Profile, ProfileName, SurfaceTemplate } from "./Profile.js";
export { PROFILE_NAMES, ProfileDiagnostic, ProfileDiagnosticCode } from "./Profile.js";
export type { ProfileFieldName, ProfileKey } from "./ProfileKeys.js";
export { PROFILE_FIELD_NAMES, ProfileKeys } from "./ProfileKeys.js";
export { Profiles } from "./Profiles.js";
export { Provenance } from "./Provenance.js";
export type { RendersEntry } from "./Publications.js";
export { PUBLICATION_TYPE, Publications, SURFACE_TYPE } from "./Publications.js";
export type { RepositoryTrustValue } from "./RepositoryGit.js";
export {
	RepositoryConfigRefusedError,
	RepositoryTrust,
	asConsumerRepository,
	asDeclaredCheckout,
	inBundleRepository,
	refusedRepositoryKeys,
} from "./RepositoryGit.js";
export type { ConceptSignal, ContentDigest, EvaluateInput, IntegrityState, SignalParts } from "./Trust.js";
export { DriftReason, Trust } from "./Trust.js";
