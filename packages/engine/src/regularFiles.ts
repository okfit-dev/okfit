import type { BigIntStats } from "node:fs";
import { close, constants, fstat, open } from "node:fs";
import { Effect, FileSystem, PlatformError, Scope } from "effect";

/** The normalised tag core's Node file system gives an `errno` code, so a refusal here reads as one from it would. */
const TAGS: Readonly<Record<string, PlatformError.SystemErrorTag>> = {
	ENOENT: "NotFound",
	EACCES: "PermissionDenied",
	EPERM: "PermissionDenied",
	EBUSY: "Busy",
	ENOTDIR: "BadResource",
	ELOOP: "BadResource",
};

/** Opening a socket by path, or a device with nothing behind it, fails with one of these: it is no regular file either. */
const NO_PEER: ReadonlySet<string> = new Set(["ENXIO", "EOPNOTSUPP", "ENOTSUP", "ENODEV"]);

const failure = (method: string, path: string, cause: NodeJS.ErrnoException) =>
	NO_PEER.has(cause.code ?? "")
		? notRegular(method, path)
		: PlatformError.systemError({
				_tag: TAGS[cause.code ?? ""] ?? "Unknown",
				module: "FileSystem",
				method,
				pathOrDescriptor: path,
				...(cause.syscall === undefined ? {} : { syscall: cause.syscall }),
				cause,
			});

const notRegular = (method: string, path: string) =>
	PlatformError.systemError({
		_tag: "BadResource",
		module: "FileSystem",
		method,
		pathOrDescriptor: path,
		description: "not a regular file (a FIFO, a socket or a device), so it is not read",
	});

/**
 * `path` opened for reading without waiting, for the length of the scope, and refused unless what is open is a regular
 * file or a directory. The answer is the open file's own second path: opening that gives the same file whatever `path`
 * names by then.
 */
const checked = (method: string, path: string, flags: number) =>
	Effect.acquireRelease(
		Effect.callback<number, PlatformError.PlatformError>((resume) => {
			open(path, flags, (error, fd) =>
				resume(error === null ? Effect.succeed(fd) : Effect.fail(failure(method, path, error))),
			);
		}),
		(fd) => Effect.callback<void>((resume) => close(fd, () => resume(Effect.void))),
	).pipe(
		Effect.tap((fd) =>
			Effect.callback<BigIntStats, PlatformError.PlatformError>((resume) => {
				fstat(fd, { bigint: true }, (error, stat) =>
					resume(error === null ? Effect.succeed(stat) : Effect.fail(failure(method, path, error))),
				);
			}).pipe(
				Effect.filterOrFail(
					(stat) => stat.isFile() || stat.isDirectory(),
					() => notRegular(method, path),
				),
			),
		),
		Effect.map((fd) => `/dev/fd/${fd}`),
	);

/**
 * `fs`, Node's own, with every read refused that could wait for ever or never end: opening a FIFO nobody writes to blocks
 * a thread of Node's pool, which no timeout and no signal but `SIGKILL` ends, and a device such as `/dev/zero` has no last
 * byte. A read of a FIFO, a socket or a device, itself or through a link, fails with a `PlatformError` that names the path.
 *
 * Core's `FileSystem.open` has no non-blocking flag, and a `stat` before it can be raced, so the file is opened here first
 * with `O_NONBLOCK` and judged by the open descriptor. The read then goes to `fs` through `/dev/fd/<descriptor>`, which is
 * that same open file, so one swapped in under the path afterwards is never opened. Where `/dev/fd` gives nothing (a
 * container without `/proc`) the read falls back to the path, and there only the swap stays open. A platform with no
 * `O_NONBLOCK` (Windows, which has no FIFO at a path) gets `fs` back unchanged. A write is not looked at.
 *
 * @internal
 */
export const refuseSpecialFiles = (fs: FileSystem.FileSystem): FileSystem.FileSystem => {
	const nonBlocking: number | undefined = constants.O_NONBLOCK;
	if (nonBlocking === undefined) return fs;
	const flags = constants.O_RDONLY | nonBlocking;
	return FileSystem.make({
		...fs,
		open: (path, options) =>
			options?.flag !== undefined && options.flag !== "r"
				? fs.open(path, options)
				: Effect.flatMap(Effect.scope, (outer) =>
						Effect.scoped(
							Effect.flatMap(
								checked("open", path, options?.noFollow === true ? flags | constants.O_NOFOLLOW : flags),
								(same) =>
									fs.open(same).pipe(
										Effect.catch(() => fs.open(path, options)),
										Scope.provide(outer),
									),
							),
						),
					),
		readFile: (path) =>
			Effect.scoped(
				Effect.flatMap(checked("readFile", path, flags), (same) =>
					Effect.catch(fs.readFile(same), () => fs.readFile(path)),
				),
			),
	});
};
