import { UntrustedText } from "@effected/kit";
import { named, unsafePathProblem } from "../unsafeText.js";
import type { Located } from "./located.js";

/** How many code units of the directory a name is in are shown. */
const DIRECTORY_LIMIT = 200;

/** More than one name can take when each of its characters is written as a marker (a name is at most 255 bytes). */
const NAME_LIMIT = 4096;

/** A tab or a line break: `UntrustedText.line` writes one as a space, which would hide it here. */
const BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]/u;

/**
 * `text` with every character the path rule refuses written as a marker. The kit's `reveal` keeps a joiner or a selector
 * that does its work (a Persian word, an emoji sequence) as it is, and the path rule refuses those too, so they are marked
 * first.
 */
const revealed = (text: string, limit: number): string =>
	named(
		[...text]
			.map((char) => {
				const point = char.codePointAt(0) as number;
				return BREAKS.test(char) || UntrustedText.isJoiner(point) || UntrustedText.isPresentationSelector(point)
					? UntrustedText.marker(point)
					: char;
			})
			.join(""),
		limit,
	);

/**
 * `path-hidden-character`: one finding per file and per directory of a bundle whose own name holds a character
 * `unsafePathProblem` refuses, in the order of the walked files, a directory before what is in it. A directory is reported
 * once and not again for what is below it. The message shows the character as a marker (`<U+200B>`), and the finding names
 * no file (its file is `""`), because the path itself would carry the character raw. The name comes before its directory, so a
 * front end that cuts a long message keeps the character.
 */
export const hiddenPathFindings = (files: ReadonlyArray<string>): ReadonlyArray<Located> => {
	const judged = new Set<string>();
	return files.flatMap((file) => {
		const segments = file.split("/");
		return segments.flatMap((name, at) => {
			const path = segments.slice(0, at + 1).join("/");
			if (judged.has(path)) return [];
			judged.add(path);
			if (unsafePathProblem(name) === undefined) return [];
			const directory = segments.slice(0, at).join("/");
			const where = directory === "" ? "" : ` in ${JSON.stringify(revealed(directory, DIRECTORY_LIMIT))}`;
			const what = at === segments.length - 1 ? "file" : "directory";
			return [
				{
					message: `The ${what} name ${JSON.stringify(revealed(name, NAME_LIMIT))}${where} holds a character a reader cannot see, so it can look the same as another name; rename it`,
					range: undefined,
				},
			];
		});
	});
};

/**
 * What `path-hidden-character` says of one bundle-relative path: a message for the file and for each directory above it whose
 * own name holds such a character, empty when none does. The finding of a whole bundle names no file, so this is how a run
 * over named files tells which of them are theirs.
 *
 * @public
 */
export const hiddenPathMessages = (file: string): ReadonlyArray<string> =>
	hiddenPathFindings([file]).map(({ message }) => message);
