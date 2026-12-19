import { UntrustedText } from "@effected/kit";
import { controlCharacterProblem } from "./controlCharacter.js";

/** Why a piece of text is refused where it reaches a file path or the frontmatter: see {@link unsafeTextProblem}. */
export type UnsafeTextProblem = "control-character" | "invisible-character";

/**
 * The code points refused in every piece of text a scaffold writes: the ones that reorder or hide what a reader sees,
 * or fill a cell with nothing, whatever the language. One row per range.
 */
const HIDDEN_EVERYWHERE: ReadonlyArray<readonly [from: number, to: number]> = [
	// soft hyphen: invisible until a line breaks there
	[0x00ad, 0x00ad],
	// zero-width space: a name that looks the same and is not
	[0x200b, 0x200b],
	// bidi embeddings and overrides (LRE, RLE, PDF, LRO, RLO): reorder text; the Trojan-source characters
	[0x202a, 0x202e],
	// word joiner, the invisible function, times, separator and plus operators, the isolates (LRI, RLI, FSI, PDI) and the
	// deprecated format controls (U+206A to U+206F); U+2065 is unassigned and default-ignorable
	[0x2060, 0x206f],
	// byte-order mark, a zero-width no-break space in the middle of text
	[0xfeff, 0xfeff],
	// noncharacters, never valid for interchange
	[0xfdd0, 0xfdef],
];

/**
 * The code points real text needs and a reader does not mistake for something else, so values, frontmatter literals and
 * bodies keep them, but an expanded file path does not (the slug drops them, so a title never needs them there): the
 * zero-width non-joiner and joiner (Persian, Indic, emoji sequences), the left-to-right, right-to-left and Arabic letter
 * marks, the variation selectors (FE00 to FE0F, the Mongolian 180B to 180F, the ideographic E0100 to E01EF) and private use.
 */
const ORTHOGRAPHIC: ReadonlyArray<readonly [from: number, to: number]> = [
	[0x061c, 0x061c],
	[0x180b, 0x180f],
	[0x200c, 0x200f],
	[0xe000, 0xf8ff],
	[0xfe00, 0xfe0f],
	[0xe0100, 0xe01ef],
	[0xf0000, 0xffffd],
	[0x100000, 0x10fffd],
];

const inRanges = (codePoint: number, ranges: ReadonlyArray<readonly [number, number]>): boolean =>
	ranges.some(([from, to]) => codePoint >= from && codePoint <= to);

/** A plane's last two code points (U+FFFE, U+FFFF, U+1FFFE, ...) are noncharacters. */
const isPlaneNoncharacter = (codePoint: number): boolean => (codePoint & 0xfffe) === 0xfffe;

const isHiddenEverywhere = (codePoint: number): boolean =>
	inRanges(codePoint, HIDDEN_EVERYWHERE) ||
	isPlaneNoncharacter(codePoint) ||
	UntrustedText.isTag(codePoint) ||
	UntrustedText.isBlankFiller(codePoint);

/** What an expanded file path refuses beyond {@link isHiddenEverywhere}: everything the kit counts as invisible too. */
const isHiddenInPath = (codePoint: number): boolean =>
	isHiddenEverywhere(codePoint) ||
	inRanges(codePoint, ORTHOGRAPHIC) ||
	UntrustedText.isInvisible(codePoint) ||
	UntrustedText.isJoiner(codePoint);

const problemOf = (value: string, hidden: (codePoint: number) => boolean): UnsafeTextProblem | undefined => {
	if (controlCharacterProblem(value) !== undefined) return "control-character";
	for (const char of value) {
		if (hidden(char.codePointAt(0) as number)) return "invisible-character";
	}
	return undefined;
};

/**
 * Why `value` is unsafe to write into a concept's frontmatter or as an option value, or `undefined`: a control
 * character (what {@link controlCharacterProblem} refuses, a newline included), or a character that hides itself or
 * reorders what a reader sees: bidi embeddings, overrides and isolates, the zero-width space, the word joiner and the
 * invisible operators, the soft hyphen, the byte-order mark, blank fillers, TAG characters and noncharacters. These are
 * the Trojan-source and spoofing characters; the agent plugin hands the files to a model.
 *
 * The zero-width joiners, the direction marks, the variation selectors and private use are allowed: Persian, Indic and
 * emoji text cannot be spelt without them. {@link unsafePathProblem} refuses them in a file path.
 * `controlCharacterProblem` stays what the config's paths are held to.
 */
export const unsafeTextProblem = (value: string): UnsafeTextProblem | undefined => problemOf(value, isHiddenEverywhere);

/** The same, for text that may span lines (a body): a tab, a line feed and a CR LF are layout there. */
export const unsafeBodyProblem = (value: string): UnsafeTextProblem | undefined =>
	unsafeTextProblem(value.replace(/[\t\n]|\r(?=\n)/gu, ""));

/**
 * Why `value` cannot be part of a file path: everything {@link unsafeTextProblem} refuses, and every other invisible
 * code point the kit knows, the joiners, direction marks, variation selectors and private use among them. The slug of a
 * title drops those, so no derived name needs them.
 */
export const unsafePathProblem = (value: string): UnsafeTextProblem | undefined => problemOf(value, isHiddenInPath);

/**
 * `text` as it is quoted in an error message: one plain line with every character a reader cannot see written as a
 * marker (`<U+202E>`), because `JSON.stringify` escapes neither a bidi control nor a TAG character.
 */
export const shown = (text: string): string => JSON.stringify(UntrustedText.line(text, { invisible: "reveal" }));
