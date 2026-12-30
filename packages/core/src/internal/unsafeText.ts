import type { UntrustedTextHazardKind } from "@effected/kit";
import { UntrustedText } from "@effected/kit";
import { controlCharacterProblem } from "./controlCharacter.js";

/** Why a piece of text is refused where it reaches a file path or the frontmatter: see {@link unsafeTextProblem}. */
export type UnsafeTextProblem = "control-character" | "invisible-character";

/**
 * The kinds of hidden character that real text needs and a reader does not mistake for something else, so values,
 * frontmatter literals and bodies keep them, but an expanded file path does not (the slug drops them, so a title never
 * needs them there): the left-to-right, right-to-left and Arabic letter marks, the zero-width non-joiner and joiner
 * (Persian, Indic, emoji sequences), the variation selectors and private use (icon-font glyphs). The text rule is the
 * path rule less these kinds.
 *
 * The kit's own list of what honest prose holds stops at the first three. `"private-use"` is added here because
 * icon-font glyphs are private-use characters.
 */
const ORTHOGRAPHIC: ReadonlySet<UntrustedTextHazardKind> = new Set([
	"bidi-mark",
	"joiner",
	"variation-selector",
	"private-use",
]);

/** Whether `value` holds a hazard of a kind outside `allowed`: what the kit reports as hidden, controls included. */
const hasHazardOtherThan = (value: string, allowed: ReadonlySet<UntrustedTextHazardKind>): boolean =>
	UntrustedText.hazards(value).some((hazard) => !allowed.has(hazard.kind));

/**
 * Whether `value` holds a joiner or a presentation selector. The kit's hazards leave out one that does its work (a
 * Persian word, an emoji sequence); a file path refuses it too.
 */
const hasJoinerOrSelector = (value: string): boolean => {
	for (const char of value) {
		const codePoint = char.codePointAt(0) as number;
		if (UntrustedText.isJoiner(codePoint) || UntrustedText.isPresentationSelector(codePoint)) return true;
	}
	return false;
};

const problemOf = (value: string, hidden: (value: string) => boolean): UnsafeTextProblem | undefined => {
	if (controlCharacterProblem(value) !== undefined) return "control-character";
	return hidden(value) ? "invisible-character" : undefined;
};

/**
 * Why `value` is unsafe to write into a concept's frontmatter or as an option value, or `undefined`: a control
 * character (what {@link controlCharacterProblem} refuses, a newline included), or a character that hides itself or
 * reorders what a reader sees: bidi embeddings, overrides and isolates, the zero-width space, the word joiner and the
 * invisible operators, the soft hyphen, the byte-order mark, blank fillers, TAG characters, noncharacters and lone
 * surrogates, and every other code point the kit counts as invisible (the Mongolian vowel separator U+180E among them). These are the Trojan-source and spoofing characters; the agent plugin
 * hands the files to a model.
 *
 * The zero-width joiners, the direction marks, the variation selectors and private use are allowed: Persian, Indic and
 * emoji text cannot be spelt without them. {@link unsafePathProblem} refuses them in a file path.
 * `controlCharacterProblem` stays what the config's paths are held to.
 */
export const unsafeTextProblem = (value: string): UnsafeTextProblem | undefined =>
	problemOf(value, (text) => hasHazardOtherThan(text, ORTHOGRAPHIC));

/** The same, for text that may span lines (a body): a tab, a line feed and a CR LF are layout there. */
export const unsafeBodyProblem = (value: string): UnsafeTextProblem | undefined =>
	unsafeTextProblem(value.replace(/[\t\n]|\r(?=\n)/gu, ""));

/**
 * Why `value` cannot be part of a file path: everything {@link unsafeTextProblem} refuses and the orthographic marks it
 * allows: the zero-width non-joiner and joiner, the left-to-right, right-to-left and Arabic letter marks, the variation
 * selectors (FE00 to FE0F, 180B to 180D and 180F, E0100 to E01EF) and private use. The slug of a title drops those, so no derived
 * name needs them.
 */
export const unsafePathProblem = (value: string): UnsafeTextProblem | undefined =>
	problemOf(value, (text) => UntrustedText.hazards(text).length > 0 || hasJoinerOrSelector(text));

/** How many code units of a hostile text an error message quotes before it cuts the rest with `…`. */
const SHOWN_LIMIT = 200;

/**
 * `text` as it is quoted in an error message (cut to `limit` code units): one plain line with every character a reader cannot see written as a
 * marker (`<U+202E>`), because `JSON.stringify` escapes neither a bidi control nor a TAG character.
 */
export const shown = (text: string, limit: number = SHOWN_LIMIT): string =>
	JSON.stringify(UntrustedText.line(text, { invisible: "reveal", limit }));

/** {@link shown} with every space of `text` kept, and one that only looks like U+0020 as a marker: for a text whose white space is what is wrong. */
export const shownSpaced = (text: string): string =>
	JSON.stringify(
		UntrustedText.line(text, { invisible: "reveal", limit: SHOWN_LIMIT, whitespace: "preserve", spaces: "reveal" }),
	);

/** A regular expression's `source` as an author writes it, between slashes and with no escape added, hidden characters as markers. */
export const shownPattern = (source: string): string =>
	`/${UntrustedText.line(source, { invisible: "reveal", limit: SHOWN_LIMIT, whitespace: "preserve" })}/`;

/**
 * `text` named in the middle of a sentence: {@link shown} without the quotes (cut to `limit` code units), so a plain name
 * reads as it is written and a hostile one reads as one plain line with its hidden characters as markers.
 */
export const named = (text: string, limit: number = SHOWN_LIMIT): string =>
	UntrustedText.line(text, { invisible: "reveal", limit });

/** Why a message cannot show all of `text`, the `what` of a rule: {@link shown} and {@link named} would cut it. */
export const cutProblem = (what: string, text: string): ReadonlyArray<string> =>
	named(text, Number.POSITIVE_INFINITY).length <= SHOWN_LIMIT
		? []
		: [`the ${what} ${shown(text, 40)} is longer than ${SHOWN_LIMIT} characters, and a finding would cut it`];
