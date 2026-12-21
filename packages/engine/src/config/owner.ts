import { Context, Effect, FileSystem, Option } from "effect";
import type { GrantLookup } from "../grants/reference.js";

/**
 * What a front end tells the engine about who the current user is.
 *
 * @public
 */
export interface ProcessOwnerValue {
	/** The user id every file profile code comes from must be owned by (`process.getuid?.()`); `undefined` when the front end has none. */
	readonly uid: number | undefined;
	/**
	 * Take the owner of the real working directory as the user when `uid` is `undefined`. Off unless a front end asks: a
	 * directory another user planted under a shared parent can vouch for itself only when this is on, so it is for a
	 * platform that has no user id to give (Windows), never a default.
	 */
	readonly workingDirectory?: boolean;
}

/**
 * Who the current user is, for the one question the engine may not answer itself (it reads no `process`): the user id
 * every file that profile code comes from must be owned by. A front end provides it, and a consumer that provides nothing
 * gets the answer "not known": no file can be shown to be the user's, so all profile code is held (`untrusted`) and the
 * finding says the process owner is not known. {@link processOwnerOf} builds the value a front end provides.
 *
 * @public
 */
export const ProcessOwner = Context.Reference<ProcessOwnerValue>("okfit/ProcessOwner", {
	defaultValue: () => ({ uid: undefined }),
});

/**
 * The {@link ProcessOwner} value for the user id a front end read (`process.getuid?.()`): that id when there is one, else
 * the explicit fallback to the owner of the working directory (a platform with no user id, as Windows). The fallback is
 * the weaker check, and the engine says when it decided.
 *
 * @public
 */
export const processOwnerOf = (uid: number | undefined): ProcessOwnerValue =>
	uid === undefined ? { uid: undefined, workingDirectory: true } : { uid };

/**
 * Why the host holds all profile code, when it does: a front end whose host runs it in a restricted mode (an editor whose
 * workspace the user has not trusted) provides one line that says so, and no path or package profile's module is imported in
 * any project, whatever the config says. `reason` is read at each resolution, so a host that learns its state after the
 * engine was built still holds the code; `undefined` means the host holds nothing back, which is the default.
 *
 * @public
 */
export const HostRestriction = Context.Reference<{ readonly reason: () => string | undefined }>(
	"okfit/HostRestriction",
	{ defaultValue: () => ({ reason: () => undefined }) },
);

/**
 * The user id that owns `file`, following links; `undefined` when the file cannot be inspected or the platform reports no
 * owner, so a caller compares it against a known id and fails closed.
 *
 * @internal
 */
export const ownerOf = (file: string): Effect.Effect<number | undefined, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const info = yield* fs.stat(file).pipe(Effect.option);
		return Option.isSome(info) ? Option.getOrUndefined(info.value.uid) : undefined;
	});

/**
 * Whether a file owned by `uid` counts as the user's: it is owned by `owner` (the user), or by the user a `--foreign-owner`
 * grant recorded, or the front end's override covers the root (whose author vouches for the workspace). A file whose owner is
 * not known never counts, unless the override does.
 *
 * @internal
 */
export const countsAsUsers = (
	uid: number | undefined,
	owner: number | undefined,
	grant: Pick<GrantLookup, "state" | "owner">,
): boolean =>
	grant.state === "environment" ||
	(uid !== undefined && (uid === owner || (grant.owner !== null && uid === grant.owner)));

/**
 * The user id profile code may come from, and where it came from: `process` (the front end's id), `working-directory` (the
 * front end asked for the fallback, and the owner of the real working directory `here` stands in) or `unknown` (none was
 * provided: the id is `undefined`, which holds the code).
 *
 * @internal
 */
export interface CodeOwner {
	readonly uid: number | undefined;
	readonly source: "process" | "working-directory" | "unknown";
}

/**
 * The user id profile code may come from.
 *
 * @internal
 */
export const expectedOwner = (here: string): Effect.Effect<CodeOwner, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const { uid, workingDirectory } = yield* ProcessOwner;
		if (uid !== undefined) return { uid, source: "process" };
		return workingDirectory === true
			? { uid: yield* ownerOf(here), source: "working-directory" }
			: { uid: undefined, source: "unknown" };
	});
