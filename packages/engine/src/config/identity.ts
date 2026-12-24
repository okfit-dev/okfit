import { Effect, FileSystem, Option } from "effect";

/**
 * What the disk calls `target`, for telling whether two paths name one entry however each is spelled: its device and inode,
 * its real path where the platform reports no inode, and the path itself when it cannot be resolved. A real path alone does
 * not tell on a disk that finds a name in any letter case: it keeps the case it was asked in.
 *
 * @internal
 */
export const diskIdentity = (target: string): Effect.Effect<string, never, FileSystem.FileSystem> =>
	Effect.flatMap(FileSystem.FileSystem, (fs) =>
		fs.stat(target).pipe(
			Effect.flatMap(({ dev, ino }) =>
				Option.isSome(ino) && ino.value !== 0n ? Effect.succeed(`${dev}:${ino.value}`) : fs.realPath(target),
			),
			Effect.orElseSucceed(() => target),
		),
	);
