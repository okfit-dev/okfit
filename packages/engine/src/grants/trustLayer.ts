import type { AppDirs } from "@effected/xdg";
import type { Path } from "effect";
import { Layer } from "effect";
import { ProcessOwner, processOwnerOf } from "../config/owner.js";
import { GrantOverride, ignoredRootsNote, parseTrustedRoots, profileGrantsLayer } from "./reference.js";

/**
 * What a front end reads from its process for the profile-code gate. The engine reads no `process`, so every value is
 * passed in, and each is required: a front end cannot leave one out by accident.
 *
 * @public
 */
export interface ProfileCodeTrustInput {
	/** The value of `OKFIT_TRUSTED_ROOTS`, as the environment has it. */
	readonly trustedRoots: string | undefined;
	/**
	 * `process.getuid?.()`. Passing `undefined` says the platform has no user id, and asks for the owner of the working
	 * directory in its place ({@link processOwnerOf}). An input with no `uid` at all asks for nothing: the owner is not
	 * known, and all profile code is held.
	 */
	readonly uid: number | undefined;
	/** `node:path`'s `delimiter`. */
	readonly delimiter: string;
	/** `node:path`'s `isAbsolute`. */
	readonly isAbsolute: (entry: string) => boolean;
}

/**
 * The profile-code gate as a front end provides it.
 *
 * @public
 */
export interface ProfileCodeTrust {
	/**
	 * Who the user is (`ProcessOwner`), what the environment trusts (`GrantOverride`) and the user's own grants
	 * (`ProfileGrants`), which are read from the data directory at each lookup, so a grant written while a server runs
	 * counts on its next resolution.
	 */
	readonly layer: Layer.Layer<never, never, AppDirs | Path.Path>;
	/** The one line to show the user when `trustedRoots` names entries that are not absolute paths; else `undefined`. */
	readonly note: string | undefined;
}

/**
 * Builds the profile-code gate from what the front end read of its process: the one place the three pieces are put
 * together, so no front end can leave one out. A front end hands the result to `configServicesLayer` and shows `note`,
 * on stderr when stdout is a protocol. Whatever is not provided fails closed: it holds profile code and never runs it.
 *
 * @public
 */
export const profileCodeTrust = (input: ProfileCodeTrustInput): ProfileCodeTrust => {
	const { delimiter, isAbsolute } = input;
	const { override, ignored } = parseTrustedRoots(input.trustedRoots, { delimiter, isAbsolute });
	return {
		layer: Layer.mergeAll(
			Layer.succeed(ProcessOwner, "uid" in input ? processOwnerOf(input.uid) : { uid: undefined }),
			Layer.succeed(GrantOverride, override),
			profileGrantsLayer,
		),
		note: ignored > 0 ? ignoredRootsNote(override.source, ignored) : undefined,
	};
};
