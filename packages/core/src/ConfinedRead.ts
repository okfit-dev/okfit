import { OpenFile } from "@effected/files";
import { confineReal } from "@effected/walker";
import { Effect, FileSystem, Option, Schema } from "effect";

/**
 * The transient wording every surface uses for a file that changed under a read: the quoted `subject` (a path or
 * a concept file name) followed by `changed while it was read; try again`. One spelling, so the CLI, the MCP server
 * and `ConfinementError` never drift. It is never an escape verdict.
 *
 * @public
 */
export const changedWhileRead = (subject: string): string => `"${subject}" changed while it was read; try again`;

/**
 * The wording for a path that names a FIFO, a socket or a device, which okfit never reads: the quoted `subject` (a path
 * or a concept file name) followed by what it is not.
 *
 * @public
 */
export const notRegularFile = (subject: string): string =>
	`"${subject}" is not a regular file (a FIFO, a socket or a device)`;

/**
 * A file read was refused (OKF 0.3 section 3.2).
 *
 * `reason` says why: `outside` (a link on the path resolves outside the root), `unresolvable` (a link on the path
 * dangles or cannot be resolved) or `changed` (the path no longer names the file that was opened, or what it names
 * could not be compared: it was swapped, replaced or removed while it was read, so reading again may succeed). Only
 * `outside` and `unresolvable` mean the path leaves the bundle; `changed` is transient and never an escape verdict, and
 * `not-regular` (the path is a FIFO, a socket or a device, itself or through a link that stays inside) is not one either:
 * reading such a file could wait for ever, so it is not opened.
 *
 * @public
 */
export class ConfinementError extends Schema.TaggedError<ConfinementError>()("ConfinementError", {
	root: Schema.String,
	/** The path that was read, as it was given. */
	path: Schema.String,
	reason: Schema.Literals(["outside", "unresolvable", "changed", "not-regular"]),
}) {
	override get message(): string {
		if (this.reason === "changed") return changedWhileRead(this.path);
		if (this.reason === "not-regular") return `${notRegularFile(this.path)}, so it is not read`;
		return this.reason === "outside"
			? `"${this.path}" resolves outside the bundle root "${this.root}"`
			: `"${this.path}" could not be resolved, so it cannot be shown to stay inside the bundle root "${this.root}"`;
	}
}

/**
 * Whether opening or reading a file of `type` can wait for ever or never end: a FIFO, a socket, a device, or an entry the
 * platform cannot name. A directory is not one: opening it returns, and reading it fails.
 *
 * @internal
 */
export const isSpecial = (type: FileSystem.File.Type): boolean =>
	type !== "File" && type !== "Directory" && type !== "SymbolicLink";

const CHUNK = 64 * 1024;

/**
 * `path` is `root` or under it, as a prefix up to a separator (a root `/a/b` holds `/a/b/x` and `/a/b (deleted)`, never
 * `/a/bc/x`); both are real paths, and the check only runs where `/proc` exists, so POSIX separators.
 */
const within = (root: string, path: string): boolean =>
	path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);

/** The one confined read behind {@link readConfinedBytes} and {@link readConfinedPrefix}: the file's first `maxBytes` bytes and its whole size. */
const readConfinedUpTo = Effect.fnUntraced(function* (
	root: string,
	target: string,
	maxBytes: number,
	options?: { readonly realRoot?: string },
) {
	const fs = yield* FileSystem.FileSystem;
	const refuse = (reason: ConfinementError["reason"]) => new ConfinementError({ root, path: target, reason });
	return yield* Effect.scoped(
		Effect.gen(function* () {
			// Asked before the open, which waits for ever on a FIFO nobody writes to. A FIFO put there between this and the
			// open is for the platform to refuse: `FileSystem.open` has no non-blocking flag (the engine's platform layer
			// opens one so), and the open handle's own type is asked again below.
			const named = yield* fs.stat(target).pipe(Effect.option);
			const special = Option.isSome(named) && isSpecial(named.value.type);
			const opened = special ? undefined : yield* Effect.result(fs.open(target));
			if (opened === undefined || opened._tag === "Failure") {
				// A dangling link, or a missing file under a link that leaves the root, is an escape, not an absence.
				const refused = yield* confineReal(root, target).pipe(
					Effect.match({ onFailure: (error) => error.reason, onSuccess: () => undefined }),
				);
				if (refused !== undefined) return yield* refuse(refused === "outside" ? "outside" : "unresolvable");
				if (opened === undefined) return yield* refuse("not-regular");
				// The open failed on a file that is special now: the platform refused the one put there after the check.
				const now = yield* fs.stat(target).pipe(Effect.option);
				if (Option.isSome(now) && isSpecial(now.value.type)) return yield* refuse("not-regular");
				return yield* Effect.fail(opened.failure);
			}
			const file = opened.success;
			const real = yield* confineReal(root, target).pipe(
				Effect.mapError((error) => refuse(error.reason === "outside" ? "outside" : "unresolvable")),
			);
			// The open succeeded, so the path exists: `confineReal` resolves a missing tail lexically, which means the
			// file is gone (or was never at this path) now, and what was opened is not what the path names. A second
			// resolution must also land where `confineReal` did: a link above the file swapped between the two samples
			// resolves elsewhere, and that is a path that changed under the read.
			const again = yield* fs.realPath(target).pipe(Effect.mapError(() => refuse("changed")));
			if (again !== real) return yield* refuse("changed");
			// The open file's own true path, where the platform gives it: a link above the file swapped between the open
			// and the checks above cannot hide where the file really is. `OpenFile.truePath` is `Option.none()` where the
			// platform does not say (macOS, Windows, a container without `/proc`, a file with no descriptor): the
			// documented gap there.
			const where = yield* OpenFile.truePath(file);
			if (
				Option.isSome(where) &&
				!within(options?.realRoot ?? (yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => root))), where.value)
			) {
				return yield* refuse("outside");
			}
			const held = yield* file.stat;
			if (isSpecial(held.type)) return yield* refuse("not-regular");
			const settled = yield* fs.lstat(real).pipe(Effect.mapError(() => refuse("changed")));
			if (settled.type !== "File") return yield* refuse("changed");
			if (held.dev !== settled.dev || !Option.isSome(held.ino) || !Option.isSome(settled.ino))
				return yield* refuse("changed");
			if (held.ino.value !== settled.ino.value) return yield* refuse("changed");
			const chunks: Array<Uint8Array> = [];
			let length = 0;
			// Never more than `maxBytes` in memory, whatever the file's size: the last chunk asks for what is left.
			while (length < maxBytes) {
				const chunk = yield* file.readAlloc(Math.min(CHUNK, maxBytes - length));
				if (Option.isNone(chunk)) break;
				chunks.push(chunk.value);
				length += chunk.value.length;
			}
			const bytes = new Uint8Array(length);
			let offset = 0;
			for (const chunk of chunks) {
				bytes.set(chunk, offset);
				offset += chunk.length;
			}
			return { bytes, size: Number(held.size) };
		}),
	);
});

/**
 * Read the file `target` (an absolute path) under `root` confined to it, so a link swapped in after a check is not
 * read: open the file, resolve the path with `confineReal` (every link on it, at the file or at a directory above
 * it), require that the path still exists (`realPath`), then require that the open file is the file the resolved
 * path names (`dev` and `ino` of the open file's `stat` against `lstat` of the real path, which must itself be a
 * file and not a link). The bytes come from the open file, never from a second open of the path.
 *
 * A link at the file itself, swapped in at any moment during the read, is refused. A race through a directory above
 * the file can win where the platform cannot name an open file's true path, because the open and the resolution are
 * separate steps on the path (okfit-dev/okfit#524); there is no retry, which would only widen that window. On
 * Linux the open file's true path (`readlink` of `/proc/self/fd/<fd>`) must itself lie under the root, so there the
 * race cannot win; elsewhere that is the documented gap.
 *
 * It fails with {@link ConfinementError} (`outside` or `unresolvable` when a link on the path leaves the root or
 * dangles; `changed` when the path no longer names the file that was opened, or either stat lacks an `ino`;
 * `not-regular` for a FIFO, a socket or a device, which is never opened), and
 * with the `PlatformError` of the open or the read otherwise. A missing file is that `PlatformError` (`NotFound`)
 * unless a link on its path escapes or dangles. A hard link to a file under the root is a file under the root
 * (OKF 0.3 section 3.2) and is read.
 *
 * Only reads are confined this way. The engine confines a write with the kit's `AtomicFile.write` and `confineTo`.
 *
 * On Linux each read resolves the root's real path once more to compare it with the open file's true path; a caller that
 * reads many files under one root passes it as `options.realRoot` and pays for it once. The comparison is by the
 * spelling the kernel gives, so on a case-insensitive Linux mount (WSL's `/mnt/c`, an ext4 casefold directory, CIFS,
 * vfat) a root spelled in a different case than on disk is refused as `outside`, every file of it.
 *
 * @public
 */
export const readConfinedBytes = Effect.fn("ConfinedRead.readConfinedBytes")(function* (
	root: string,
	target: string,
	options?: { readonly realRoot?: string },
) {
	const read = yield* readConfinedUpTo(root, target, Number.POSITIVE_INFINITY, options);
	return read.bytes;
});

/**
 * {@link readConfinedBytes} for at most `maxBytes` bytes: the same confinement, the same refusals, but the file is read
 * in chunks only until `maxBytes` are in hand, so a file of any size holds no more than that in memory. `size` is the
 * whole file's size in bytes, from the open file's own `stat` (a file that grows during the read is not re-measured),
 * so a caller can tell that `bytes` is a cut, and by how much.
 *
 * @public
 */
export const readConfinedPrefix = Effect.fn("ConfinedRead.readConfinedPrefix")(function* (
	root: string,
	target: string,
	maxBytes: number,
	options?: { readonly realRoot?: string },
) {
	return yield* readConfinedUpTo(root, target, maxBytes, options);
});

/**
 * {@link readConfinedBytes} decoded as UTF-8. A leading byte-order mark is dropped, as Effect's
 * `FileSystem.readFileString` (a `TextDecoder`) drops it, so the loader reads a BOM file as it always did and a
 * writer gives the BOM back.
 *
 * @public
 */
export const readConfinedString = Effect.fn("ConfinedRead.readConfinedString")(function* (
	root: string,
	target: string,
	options?: { readonly realRoot?: string },
) {
	const bytes = yield* readConfinedBytes(root, target, options);
	return new TextDecoder("utf-8").decode(bytes);
});
