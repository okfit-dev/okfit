import type { StyleCheck, StyleRule } from "@okfit/core";

type WordCheck = Extract<StyleCheck, { readonly kind: "word" }>;

/** What a rule for one preferred word says beside the word: the fields of the rule, and those of its check. */
interface WordEntry
	extends Pick<WordCheck, "replaces" | "except" | "exact_case" | "patterns">,
		Omit<StyleRule, "title" | "check"> {
	readonly part: string;
	readonly meaning: string;
	readonly examples: NonNullable<StyleRule["examples"]>;
}

/** The rule that prefers `word`, with the word as its title. */
export const preferred = (
	word: string,
	{ part, meaning, replaces, except = [], exact_case = false, patterns = [], ...rule }: WordEntry,
): StyleRule => ({
	title: word,
	...rule,
	check: { kind: "word", word, part, meaning, replaces, except, exact_case, patterns },
});
