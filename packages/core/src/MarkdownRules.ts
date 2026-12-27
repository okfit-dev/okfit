import type { MarkdownRule } from "./internal/checks/markdown.js";
import { MARKDOWN_RULE_LIST } from "./internal/checks/markdown.js";

export type { MarkdownRule } from "./internal/checks/markdown.js";

/**
 * Every markdown rule okfit has, in the order a report lists them: markdownlint's, by its numbers, then okfit's own.
 *
 * @public
 */
export const MARKDOWN_RULES: ReadonlyArray<MarkdownRule> = MARKDOWN_RULE_LIST;
