import { Bundle } from "@okfit/core";
import type { Path } from "effect";
import { Effect, FileSystem } from "effect";

/**
 * One file a move rewrites.
 *
 * @public
 */
export interface MoveEdit {
	/** Bundle-relative, after the move. */
	readonly path: string;
	readonly count: number;
	/** The exact bytes to write, a leading byte-order mark included. */
	readonly text: string;
	/** The exact bytes `text` was computed from; the write is refused when the file no longer holds them. */
	readonly before: string;
}

/**
 * A Markdown file a plan read, as the loader read it (no byte-order mark).
 *
 * @internal
 */
export interface LoadedText {
	readonly root: string;
	readonly file: string;
	readonly text: string;
	/** How a refusal names it: `file`, or `file (bundle <name>)` for another bundle's. */
	readonly label: string;
}

/**
 * The labels of the files that no longer read as they did, in the order given. Each is read again as the loader reads it
 * (`Bundle.readFile`), so a file that is gone, cannot be read or now leads out of its bundle counts as changed.
 *
 * @internal
 */
export const stillAsLoaded: (
	files: ReadonlyArray<LoadedText>,
) => Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> = Effect.fn("Move.stillAsLoaded")(
	function* (files: ReadonlyArray<LoadedText>) {
		const changed: Array<string> = [];
		for (const { root, file, text, label } of files) {
			const same = yield* Bundle.readFile(root, file).pipe(
				Effect.map((read) => "text" in read && read.text === text),
				Effect.orElseSucceed(() => false),
			);
			if (!same) changed.push(label);
		}
		return changed;
	},
);

/**
 * Whether anything stands at `target`, a dangling link included (`lstat`, which `exists` is not).
 *
 * @internal
 */
export const occupied: (target: string) => Effect.Effect<boolean, never, FileSystem.FileSystem> = Effect.fn(
	"Move.occupied",
)(function* (target: string) {
	const fs = yield* FileSystem.FileSystem;
	return yield* fs.lstat(target).pipe(
		Effect.as(true),
		Effect.orElseSucceed(() => false),
	);
});
