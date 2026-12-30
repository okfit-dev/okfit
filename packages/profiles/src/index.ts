/**
 * What okfit's own plugin shares with the engine and the front ends: the frontmatter keys its types declare and the
 * Publication helpers. The plugin itself, with the `software-project` profile, is in `@okfit/profiles/builtin`. Derivation of
 * `generated.at` and `generated.by`, provenance, trust and the git code are in `@okfit/engine`.
 *
 * @packageDocumentation
 */

export type { ProfileFieldName, ProfileKey } from "./ProfileKeys.js";
export { PROFILE_FIELD_NAMES, ProfileKeys } from "./ProfileKeys.js";
export type { RendersEntry } from "./Publications.js";
export { PUBLICATION_TYPE, Publications, SURFACE_TYPE } from "./Publications.js";
