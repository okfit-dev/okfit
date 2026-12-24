import { constants } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { open } from "node:fs/promises";
import { Effect, FileSystem, PlatformError, Scope } from "effect";

/** The normalised tag core's Node file system gives an `errno` code, so a refusal here reads as one from it would. */
const TAGS: Readonly<Record<string, PlatformError.SystemErrorTag>> = {
	ENOENT: "NotFound",
	EACCES: "PermissionDenied",
	EPERM: "PermissionDenied",
	EBUSY: "Busy",
	EISDIR: "BadResource",
	ENOTDIR: "BadResource",
	ELOOP: "BadResource",
};

/**
 * Opening a socket by path, or a device with nothing behind it, fails with one of these: it is no regular file either.
 * The last is macOS's `EOPNOTSUPP`, which it answers for a socket and libuv has no name for.
 */
const NO_PEER: ReadonlySet<string> = new Set(["ENXIO", "EOPNOTSUPP", "ENOTSUP", "ENODEV", "Unknown system error -102"]);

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

/** A call of Node's on `path`, with its error as core's file system would give it. */
const attempt = <A>(method: string, path: string, call: (signal: AbortSignal) => Promise<A>) =>
	Effect.tryPromise({ try: call, catch: (cause) => failure(method, path, cause as NodeJS.ErrnoException) });

/**
 * `path` opened for reading without waiting, for the length of the scope, and refused unless what is open is a regular
 * file or a directory. The handle is the same file whatever `path` names by then. Closing it waits for a read that is
 * still running, so an interrupted read never has its descriptor closed, and given to another file, under it.
 */
const checked = (
	method: string,
	path: string,
	flags: number,
): Effect.Effect<FileHandle, PlatformError.PlatformError, Scope.Scope> =>
	Effect.acquireRelease(
		attempt(method, path, () => open(path, flags)),
		(handle) => Effect.ignore(attempt(method, path, () => handle.close())),
	).pipe(
		Effect.tap((handle) =>
			Effect.filterOrFail(
				attempt(method, path, () => handle.stat()),
				(stat) => stat.isFile() || stat.isDirectory(),
				() => notRegular(method, path),
			),
		),
	);

/** Whether a non-blocking open was refused where a plain one waits: on Linux, a file another process holds a lease on. */
const wouldWait = (error: PlatformError.PlatformError) =>
	(error.reason.cause as NodeJS.ErrnoException | undefined)?.code === "EAGAIN";

/**
 * `fs`, Node's own, with every read refused that could wait for ever or never end: opening a FIFO nobody writes to blocks
 * a thread of Node's pool, which no timeout and no signal but `SIGKILL` ends, and a device such as `/dev/zero` has no last
 * byte. A read of a FIFO, a socket or a device, itself or through a link, fails with a `PlatformError` that names the path.
 *
 * Core's `FileSystem.open` has no non-blocking flag, and a `stat` before it can be raced, so the file is opened here first
 * with `O_NONBLOCK` and judged by the open handle. `readFile` reads from that handle, not by `fs.readFile(<descriptor>)`,
 * which answers a read that failed with an empty file. `open` goes to `fs` through `/dev/fd/<descriptor>`, which is that
 * same open file. So one swapped in under the path afterwards is never opened.
 *
 * Two cases open the path itself and leave that swap possible: an `open` where `/dev/fd` gives nothing (a container without
 * `/proc`), and a file another process holds a lease on (Linux), whose non-blocking open fails with `EAGAIN`; that one goes
 * to `fs` only when a `stat` says it is a regular file, and waits at most as long as the kernel lets a lease be held.
 *
 * A platform with no `O_NONBLOCK` (Windows, which has no FIFO at a path) gets `fs` back unchanged. A write is not looked at.
 *
 * @internal
 */
export const refuseSpecialFiles = (fs: FileSystem.FileSystem): FileSystem.FileSystem => {
	const nonBlocking: number | undefined = constants.O_NONBLOCK;
	if (nonBlocking === undefined) return fs;
	const flags = constants.O_RDONLY | nonBlocking;
	/** `guarded`, or `plain`, the read `fs` itself does, for a regular file whose non-blocking open was refused. */
	const orPlain = <A, R>(
		method: string,
		path: string,
		guarded: Effect.Effect<A, PlatformError.PlatformError, R>,
		plain: Effect.Effect<A, PlatformError.PlatformError, R>,
	) =>
		Effect.catchIf(guarded, wouldWait, () =>
			Effect.flatMap(fs.stat(path), (info) => (info.type === "File" ? plain : Effect.fail(notRegular(method, path)))),
		);
	return FileSystem.make({
		...fs,
		open: (path, options) => {
			const plain = fs.open(path, options);
			if (options?.flag !== undefined && options.flag !== "r") return plain;
			const mode = options?.noFollow === true ? flags | constants.O_NOFOLLOW : flags;
			const guarded = Effect.flatMap(Effect.scope, (outer) =>
				Effect.scoped(
					Effect.flatMap(checked("open", path, mode), ({ fd }) =>
						fs.open(`/dev/fd/${fd}`).pipe(
							Effect.catch(() => plain),
							Scope.provide(outer),
						),
					),
				),
			);
			return orPlain("open", path, guarded, plain);
		},
		readFile: (path) =>
			orPlain(
				"readFile",
				path,
				Effect.scoped(
					Effect.flatMap(checked("readFile", path, flags), (handle) =>
						attempt("readFile", path, (signal) => handle.readFile({ signal })),
					),
				),
				fs.readFile(path),
			),
	});
};
