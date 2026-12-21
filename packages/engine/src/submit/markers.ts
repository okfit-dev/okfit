import { dirname, join } from "node:path";
import { AtomicFile } from "@effected/files";
import { Effect, FileSystem } from "effect";
import { isAbsence } from "../config/boundary.js";
import { markerLines } from "../settle/checkout.js";
import type { ConflictedPath } from "./inflight.js";

/**
 * Whether a path the record lists is one settle could have written: a plain checkout-relative POSIX path (not empty,
 * not absolute, no empty or `..` segment, no NUL). A backslash or a line break is an ordinary byte of a file name
 * where git paths come from. The record is a file in the git directory, so anything else is never read.
 */
const isPlainPath = (path: string): boolean =>
	path !== "" &&
	!path.startsWith("/") &&
	!path.includes("\0") &&
	path.split("/").every((segment) => segment !== "" && segment !== "..");

/** The most of a listed file read for its marker lines: a longer file is read up to here and stays unresolved. */
export const MARKER_READ_CAP = 4 * 1024 * 1024;

/**
 * Whether a listed path still holds the conflict settle wrote there: a regular file inside the checkout (the kit's
 * confined, bounded `AtomicFile.readBytes`: no link at the file or in a directory above it, never a FIFO or a device,
 * read up to {@link MARKER_READ_CAP}) with more marker lines than its `baseline`. Gone, or not a regular file any more,
 * is resolved: no file holds the markers. A file that cannot be read, that is a link or leads out of the checkout, or that is longer
 * than the cap (the rest unread) counts as unresolved, since nothing shows it is resolved.
 */
const stillConflicted = (dir: string, item: ConflictedPath) =>
	AtomicFile.readBytes(join(dir, item.path), { maxBytes: MARKER_READ_CAP, confineTo: dir }).pipe(
		Effect.map((found) => found.truncated || markerLines(new TextDecoder().decode(found.bytes)) > item.baseline),
		Effect.catchTags({
			AtomicFileNotRegularError: () => Effect.succeed(false),
			// Absent (the file, or a directory above it) is resolved; a refusal or any other failure is not.
			AtomicFileBytesError: (error) =>
				Effect.succeed(!((error.operation === "stat" || error.operation === "confine") && isAbsence(error.cause))),
		}),
	);

/**
 * Whether a listed path is one {@link stillConflicted} can never clear by itself, yet holds no more marker lines than
 * its `baseline`: a regular file past {@link MARKER_READ_CAP}, read whole here, or a link, whose own content is its
 * target text (where git writes the markers of a conflicted link). Never through a link: a directory above it that is
 * one, any failure, and every other kind of path answer `false`.
 */
const clearedUnreadable = (dir: string, item: ConflictedPath) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const file = join(dir, item.path);
		const info = yield* fs.lstat(file);
		if (info.type === "SymbolicLink") {
			const above = join(yield* fs.realPath(dir), dirname(item.path));
			if ((yield* fs.realPath(dirname(file))) !== above) return false;
			return markerLines(yield* fs.readLink(file)) <= item.baseline;
		}
		if (info.type !== "File" || info.size <= BigInt(MARKER_READ_CAP)) return false;
		const found = yield* AtomicFile.readBytes(file, { maxBytes: Number(info.size), confineTo: dir });
		return !found.truncated && markerLines(new TextDecoder().decode(found.bytes)) <= item.baseline;
	}).pipe(Effect.orElseSucceed(() => false));

/**
 * The record's conflicted paths read against the checkout: `unresolved`, the listed paths that still hold more marker
 * lines than their baseline (in their order: the list as it should be written back), and `changed`, whether that list
 * is shorter than the one read. A path that is not a plain checkout-relative path is dropped unread.
 *
 * @internal
 */
export const readConflicted = (dir: string, listed: ReadonlyArray<ConflictedPath>) =>
	Effect.gen(function* () {
		const plain = listed.filter((item) => isPlainPath(item.path));
		if (plain.length === 0) return { unresolved: plain, changed: listed.length > 0 };
		const unresolved = yield* Effect.filter(plain, (item) => stillConflicted(dir, item));
		return { unresolved, changed: unresolved.length !== listed.length };
	});

/**
 * {@link readConflicted} for a submit: a link or a file past the read cap that holds no conflict is resolved first.
 * A settle move lists every path it is about to apply again before its switch, so a run that stopped there leaves such
 * a path listed with nothing in it to resolve, and the bounded read alone would refuse every submit for good.
 *
 * @internal
 */
export const unresolvedConflicts = (dir: string, listed: ReadonlyArray<ConflictedPath>) =>
	Effect.gen(function* () {
		const open = yield* Effect.filter(listed, (item) =>
			isPlainPath(item.path)
				? clearedUnreadable(dir, item).pipe(Effect.map((cleared) => !cleared))
				: Effect.succeed(true),
		);
		const read = yield* readConflicted(dir, open);
		return { ...read, changed: read.changed || open.length !== listed.length };
	});
