import { Context, Effect, FileSystem, Option } from "effect";

/**
 * Who the current user is, for the one question the engine may not answer itself (it reads no `process`): the user id
 * every file that profile code comes from must be owned by. A front end provides `process.getuid?.()`. `undefined` (no
 * such function, as on Windows, or a front end that provided none) falls back to the owner of the real working directory,
 * so a directory another user planted under a shared parent still cannot vouch for itself.
 *
 * @public
 */
export const ProcessOwner = Context.Reference<{ readonly uid: number | undefined }>("okfit/ProcessOwner", {
	defaultValue: () => ({ uid: undefined }),
});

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
 * The user id profile code may come from: the front end's, else the owner of the real working directory `here`.
 *
 * @internal
 */
export const expectedOwner = (here: string): Effect.Effect<number | undefined, never, FileSystem.FileSystem> =>
	Effect.gen(function* () {
		const { uid } = yield* ProcessOwner;
		return uid ?? (yield* ownerOf(here));
	});
