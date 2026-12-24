/**
 * The writers of the profile-code grants, for the okfit CLI alone. They have a module of their own so that `index.ts` can
 * export them in one `@internal` statement: an export list has one tag, and Biome merges two lists from one module.
 *
 * @internal
 */
export { pruneGrants, recordGrant, removeAllGrants, removeGrant } from "./store.js";
/** @internal */
export { applyTrust, planTrust } from "./trust.js";
