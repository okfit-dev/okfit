import { UntrustedText } from "@effected/kit";
import { controlCharacterProblem } from "./controlCharacter.js";

/** Why a piece of text is refused where it reaches a file path or the frontmatter: see {@link unsafeTextProblem}. */
export type UnsafeTextProblem = "control-character" | "invisible-character";

const isHidden = (codePoint: number): boolean =>
	UntrustedText.isInvisible(codePoint) || UntrustedText.isJoiner(codePoint) || UntrustedText.isBlankFiller(codePoint);

/**
 * Why `value` is unsafe to write into a concept's path, frontmatter or body, or `undefined`: a control character
 * (what {@link controlCharacterProblem} refuses, a newline included), or a character a reader cannot see or that
 * reorders what a reader sees: bidi embeddings, overrides and isolates (U+202A to U+202E, U+2066 to U+2069, U+200E,
 * U+200F, U+061C), zero-width characters and joiners (U+200B to U+200D), the soft hyphen (U+00AD), the byte-order mark
 * (U+FEFF), TAG characters and blank fillers. These are the Trojan-source and spoofing characters; the agent plugin
 * hands the files to a model. `controlCharacterProblem` stays what the config's paths are held to.
 */
export const unsafeTextProblem = (value: string): UnsafeTextProblem | undefined => {
	if (controlCharacterProblem(value) !== undefined) return "control-character";
	for (const char of value) {
		if (isHidden(char.codePointAt(0) as number)) return "invisible-character";
	}
	return undefined;
};

/** The same, for text that may span lines (a body): a tab, a line feed and a CR LF are layout there. */
export const unsafeBodyProblem = (value: string): UnsafeTextProblem | undefined =>
	unsafeTextProblem(value.replace(/[\t\n]|\r(?=\n)/gu, ""));

/**
 * `text` as it is quoted in an error message: one plain line with every character a reader cannot see written as a
 * marker (`<U+202E>`), because `JSON.stringify` escapes neither a bidi control nor a TAG character.
 */
export const shown = (text: string): string => JSON.stringify(UntrustedText.line(text, { invisible: "reveal" }));
