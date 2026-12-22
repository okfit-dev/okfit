import { Schema } from "effect";

/**
 * What a file of a bundle is, as an override's `kinds` names it: a concept, an `index.md`, a `log.md`, or
 * (`bundle-file`) a file of the bundle that is none of the three.
 *
 * @public
 */
export const FileKind = Schema.Literals(["concept", "index", "log", "bundle-file"]).annotate({
	title: "File kind",
	description:
		"concept — a file that loads as a concept; index — an index.md; log — a log.md; bundle-file — a file of the bundle that is none of the others.",
});

/**
 * The type of {@link (FileKind:variable)}.
 *
 * @public
 */
export type FileKind = typeof FileKind.Type;
