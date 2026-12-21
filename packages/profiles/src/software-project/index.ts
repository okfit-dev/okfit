/**
 * The `software-project` profile on the public profile contract: its manifest and its code module's `register`. Reach
 * it as `@okfit/profiles/software-project`; the okfit distribution lists it in `BUILTIN_PROFILES`
 * (`@okfit/profiles/builtin`), and the one loader loads it like any other profile.
 *
 * @packageDocumentation
 */

export { manifest } from "./manifest.js";
export { default } from "./register.js";
