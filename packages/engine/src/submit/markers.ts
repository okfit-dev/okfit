import { dirname, join } from "node:path";
import { AtomicFile } from "@effected/files";
import { Git } from "@effected/git";
import { Effect, FileSystem, Option } from "effect";
import { isAbsence } from "../config/boundary.js";
import { classifyLink } from "../confinement.js";
import { markerLines } from "../settle/checkout.js";
import { inCheckout, printable } from "./edits.js";
import type { ConflictedPath, InFlightFile } from "./inflight.js";

/**
 * Whether a path the record lists is one settle could have written: a plain checkout-relative POSIX path (not empty,
 * not absolute, no empty, `.` or `..` segment, no NUL). A backslash or a line break is an ordinary byte of a file name
 * where git paths come from. The record is a file in the git directory, so anything else is never read.
 */
const isPlainPath = (path: string): boolean =>
	path !== "" &&
	!path.startsWith("/") &&
	!path.includes("\0") &&
	path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

/** The most of a listed file read for its marker lines: a longer file is read up to here and stays unresolved. */
export const MARKER_READ_CAP = 4 * 1024 * 1024;

/**
 * Whether a listed path whose confined read was refused is not a file of the checkout at all: a link in a directory
 * above it takes it out of the checkout, or nowhere. A link at the path itself, in a real directory, is a file of the
 * checkout wherever it points: git writes the markers of a conflicted link into its target text. A check that fails
 * answers `false`: nothing shows the path is outside.
 */
const leadsOut = (dir: string, item: ConflictedPath) =>
	Effect.gen(function* () {
		if ((yield* classifyLink(dir, item.path))._tag !== "Outside") return false;
		const above = dirname(item.path);
		return above !== "." && (yield* classifyLink(dir, above))._tag !== "Confined";
	}).pipe(Effect.orElseSucceed(() => false));

/**
 * What a listed path holds now. `unresolved`: a regular file inside the checkout (the kit's confined, bounded
 * `AtomicFile.readBytes`: no link at the file or in a directory above it, never a FIFO or a device, read up to
 * {@link MARKER_READ_CAP}) with more marker lines than its `baseline`. `resolved`: no more than that, or gone, or not a
 * regular file any more (no file holds the markers). `outside`: a directory above it leads out of the checkout, so no
 * submit can carry it. A file that cannot be read, that is a link, that is behind one that stays inside, or that is
 * longer than the cap (the rest unread) is `unresolved`, since nothing shows it is resolved.
 */
const standingOf = (dir: string, item: ConflictedPath) =>
	AtomicFile.readBytes(join(dir, item.path), { maxBytes: MARKER_READ_CAP, confineTo: dir }).pipe(
		Effect.map((found) =>
			found.truncated || markerLines(new TextDecoder().decode(found.bytes)) > item.baseline
				? ("unresolved" as const)
				: ("resolved" as const),
		),
		Effect.catchTags({
			AtomicFileNotRegularError: () => Effect.succeed("resolved" as const),
			AtomicFileBytesError: (error) => {
				if (error.isConfinementRefusal) {
					return Effect.map(leadsOut(dir, item), (out) => (out ? ("outside" as const) : ("unresolved" as const)));
				}
				// Absent (the file, or a directory above it) is resolved; any other failure is not.
				const absent = (error.operation === "stat" || error.operation === "confine") && isAbsence(error.cause);
				return Effect.succeed(absent ? ("resolved" as const) : ("unresolved" as const));
			},
		}),
	);

/**
 * Whether a listed path is one {@link standingOf} can never clear by itself, yet holds no more marker lines than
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
 * lines than their baseline (in their order: the list as it should be written back), `changed`, whether that list is
 * shorter than the one read, and `outside`, the paths dropped because a directory above them leads out of the checkout.
 * A path that is not a plain checkout-relative path is dropped unread and not named.
 *
 * @internal
 */
export const readConflicted = (dir: string, listed: ReadonlyArray<ConflictedPath>) =>
	Effect.gen(function* () {
		const unresolved: Array<ConflictedPath> = [];
		const outside: Array<string> = [];
		for (const item of listed) {
			if (!isPlainPath(item.path)) continue;
			const standing = yield* standingOf(dir, item);
			if (standing === "unresolved") unresolved.push(item);
			if (standing === "outside") outside.push(item.path);
		}
		return { unresolved, changed: unresolved.length !== listed.length, outside };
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

/** Every path the checkout's `HEAD` or index tracks; none when that cannot be read. */
const trackedPaths = (dir: string) =>
	Effect.gen(function* () {
		const git = yield* Git;
		const entries = [...(yield* git.lsTree(dir, "HEAD")), ...(yield* git.lsFiles(dir))];
		return new Set(entries.map((entry) => entry.path));
	}).pipe(inCheckout, Effect.option);

/**
 * The record's conflicted paths as a submit takes them: {@link unresolvedConflicts}, where a path that leads out of the
 * checkout leaves the list only when it cannot come back.
 *
 * @remarks
 * A path that `HEAD` or the index tracks, or that an entry waiting for its resolution names, stays `unresolved`: once
 * its directory is put back, the markers settle wrote are in the checkout again, and a record that had forgotten the
 * path would let a submit push them. The same when git cannot say what is tracked. `linkedOut` names those of
 * `unresolved` that refuse only because a directory above them leads out.
 *
 * @internal
 */
export const recordedConflicts = (dir: string, file: InFlightFile) =>
	Effect.gen(function* () {
		const read = yield* unresolvedConflicts(dir, file.conflicted);
		if (read.outside.length === 0) return { ...read, linkedOut: [] as ReadonlyArray<string> };
		const tracked = yield* trackedPaths(dir);
		// An entry holds its conflict paths as `printable` text.
		const waiting = new Set(
			file.entries.flatMap((entry) => (entry.state === "needs-resolution" ? entry.conflictPaths : [])),
		);
		const linkedOut = read.outside.filter(
			(path) => Option.isNone(tracked) || tracked.value.has(path) || waiting.has(printable(path)),
		);
		const kept = new Set([...read.unresolved.map(({ path }) => path), ...linkedOut]);
		const unresolved = file.conflicted.filter(({ path }) => kept.has(path));
		return {
			unresolved,
			changed: unresolved.length !== file.conflicted.length,
			outside: read.outside.filter((path) => !kept.has(path)),
			linkedOut,
		};
	});
