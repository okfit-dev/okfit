import { ConfinementError, readConfinedPrefix } from "@okfit/core";
import { Effect, FileSystem, Path } from "effect";
import { escapesRoot } from "../confinement.js";

/** @public */
export interface ContextRunOptions {
	readonly bundleRoot: string;
	/**
	 * Also read the root `index.md`, confined to the bundle root (`readConfinedPrefix`), and return its text and size.
	 * The session-start hook prints the index into an agent's context, so it must get the text from the one confined
	 * read and never open the path again in another process (#524).
	 */
	readonly withIndexText?: boolean;
}

/** The most of an index's text `context` returns: the session-start hook shows a summary of at most this much. */
const INDEX_TEXT_LIMIT = 2_000_000;

/** @public */
export interface ContextResult {
	readonly indexPath: string;
	readonly indexExists: boolean;
	/** The first 2,000,000 bytes of the index as UTF-8; only with `withIndexText`, and only when it was read. */
	readonly indexText?: string;
	/** The whole size of the index in bytes; present exactly when `indexText` is. */
	readonly indexBytes?: number;
	/** `true` only with `withIndexText`, when the index exists (`indexExists`) but its text could not be read. */
	readonly indexUnreadable?: true;
}

/**
 * The whole of `context`'s filesystem work: join `index.md` onto the bundle
 * root and stat it. Loading a bundle and running conformance/lint checks
 * over it never happen here — that is what makes `context` cheap enough
 * for a hook to run on every session start and every in-bundle write
 * (M-15).
 *
 * `"index.md"` is a literal here, not read from the profile's layout: the
 * spec fixes the reserved filename regardless of profile, and a
 * profile-less merge (`profile = "none"`) has no layout to read from at
 * all — `context` behaves identically with and without a profile.
 *
 * A root `index.md` that is a symbolic link out of the bundle (or dangling)
 * is reported absent (OKF 0.3 section 3.2): the answer is trusted by the
 * session-start hook, which prints the file into an agent's context. The
 * check is `escapesRoot`, a real-path confinement of the whole path: still no
 * bundle load, and an escaping link's target is never read (its real path may be resolved to decide containment).
 *
 * With `withIndexText` the file is also read, confined (`readConfinedPrefix`: at most the first 2,000,000 bytes are ever
 * held, however large the file is; its whole size comes from the open file's `stat`). A refusal that the path leaves the bundle (a link swapped in
 * after the check above that leaves it or dangles) leaves the index absent, as the check above does. Any other
 * failure of the read (permission denied, a directory, a FIFO or a device, a file that changed under the read) is not "no index": the
 * index is reported present and no text is returned, so the session-start hook says it could not be read rather
 * than that there is none.
 *
 * `exists` is `(path) => Effect.Effect<boolean, PlatformError>`, so an
 * unreadable parent directory would otherwise fail the command; here it is
 * absorbed to `false`, because "the hook could not stat index.md" and
 * "index.md is not there" are the same fact from a consumer's point of
 * view.
 *
 * @public
 */
export const runContext = (
	options: ContextRunOptions,
): Effect.Effect<ContextResult, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const fs = yield* FileSystem.FileSystem;
		const indexPath = path.join(options.bundleRoot, "index.md");
		const escapes = yield* escapesRoot(options.bundleRoot, "index.md").pipe(Effect.orElseSucceed(() => true));
		const indexExists = escapes ? false : yield* fs.exists(indexPath).pipe(Effect.orElseSucceed(() => false));
		if (!indexExists || options.withIndexText !== true) return { indexPath, indexExists };
		const read = yield* Effect.result(readConfinedPrefix(options.bundleRoot, indexPath, INDEX_TEXT_LIMIT));
		if (read._tag === "Failure") {
			const leavesBundle =
				read.failure instanceof ConfinementError &&
				(read.failure.reason === "outside" || read.failure.reason === "unresolvable");
			return leavesBundle ? { indexPath, indexExists: false } : { indexPath, indexExists: true, indexUnreadable: true };
		}
		return {
			indexPath,
			indexExists,
			indexText: new TextDecoder("utf-8").decode(read.success.bytes),
			indexBytes: read.success.size,
		};
	});
