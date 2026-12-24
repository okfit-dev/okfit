/**
 * `@okfit/lsp`: the okfit language server. The bin is `okfit-lsp`. This barrel holds what an embedder needs to serve over
 * a transport of its own, and the names and shapes of okfit's own requests, notifications and commands, for a client.
 *
 * @packageDocumentation
 */
export { LspError } from "./errors.js";
export type { BundlesResult, DeclaredBundle } from "./features/bundles.js";
export { BUNDLES_REQUEST } from "./features/bundles.js";
export type { RevalidateResult } from "./features/commands.js";
export type { BundleChangedParams, BundleSummary, ConceptSummary, ConceptsResult } from "./features/concepts.js";
export { BUNDLE_CHANGED_NOTIFICATION, CONCEPTS_REQUEST } from "./features/concepts.js";
export { OKFIT_CODE_ACTION_KINDS, OKFIT_COMMANDS } from "./features/names.js";
export type { ListenOutcome, LspTransportShape } from "./protocol/LspTransport.js";
export { LspTransport } from "./protocol/LspTransport.js";
export type { ReferenceTransportOptions } from "./protocol/reference.js";
export { makeReferenceTransport } from "./protocol/reference.js";
export type { InitializeParams, InitializeResult } from "./protocol/types.js";
export type { ServeOptions, ServeServices } from "./server.js";
export { serve } from "./server.js";
export type { SessionRegistryServices } from "./session/registry.js";
export { LSP_VERSION } from "./version.js";
