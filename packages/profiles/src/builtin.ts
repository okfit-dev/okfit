import type { ProfileManifest, ProfileRegister } from "@okfit/core";
import { manifest } from "./software-project/manifest.js";
import register from "./software-project/register.js";

/**
 * One profile the okfit distribution ships: its manifest as a typed literal and its code module's `register`.
 *
 * @public
 */
export interface BuiltinProfile {
	readonly manifest: ProfileManifest;
	readonly register: ProfileRegister;
}

/**
 * The profiles the okfit distribution ships, today `software-project`. A front end passes this list to the engine's
 * `ProfileResolver.layer({ builtins })`; the engine names no profile and imports neither subpath.
 *
 * @public
 */
export const BUILTIN_PROFILES: ReadonlyArray<BuiltinProfile> = [{ manifest, register }];
