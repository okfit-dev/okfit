import { MarkdownEdit } from "@effected/markdown";
import type { LoadedConcept, OkfitConfig } from "@okfit/core";
import { Bundle } from "@okfit/core";
import type { Path } from "effect";
import { Effect, FileSystem } from "effect";
import type { Digest } from "effect/crypto";
import { rerecordBodyDigest } from "../edits/bodyDigest.js";
import { keyRenamesFor, legacyIntegrity } from "../sync/legacyKeys.js";
import type { ReferenceSource } from "./references.js";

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

/** A file with the replacements to make in it: a concept, whose recorded digest is looked after, or other Markdown. */
type EditInput = (
	| { readonly concept: LoadedConcept; readonly isConcept: true }
	| { readonly concept: ReferenceSource; readonly isConcept: false }
) & { readonly pending: ReadonlyArray<MarkdownEdit>; readonly config: OkfitConfig };

/**
 * The new text of one file (no byte-order mark) and whether a digest that matched could not be re-recorded.
 *
 * A link-only edit leaves the recorded body digest stale, and the next sync would read that as an authored change and
 * re-stamp `generated.at`: it is re-recorded when it matched. A concept on old key names is left to sync (it renames the
 * keys first); a layout that cannot be edited is `unrecordable`. `config` is the file's own bundle's.
 *
 * @internal
 */
export const editText: (
	input: EditInput,
) => Effect.Effect<{ readonly text: string; readonly unrecordable: boolean }, never, Digest.Digest> = Effect.fn(
	"Move.editText",
)(function* (input: EditInput) {
	const before = input.concept.document.source;
	if (input.pending.length === 0) return { text: before, unrecordable: false };
	const after = MarkdownEdit.applyAll(before, input.pending);
	if (!input.isConcept || legacyIntegrity(input.concept, keyRenamesFor(input.config)) !== undefined)
		return { text: after, unrecordable: false };
	const kept = yield* rerecordBodyDigest({
		recorded: input.concept.frontmatter.integrity?.generated?.body,
		before,
		after,
	});
	return { text: kept.text, unrecordable: kept.outcome === "unrecordable" };
});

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
