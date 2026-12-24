import MarkdownIt from "markdown-it";

/**
 * A reader's view of a Markdown text, from a renderer that shares nothing with the parser under test. A soft line break is
 * a space, which is what a browser shows for it.
 */
export const renderHtml = (text: string): string => {
	const renderer = new MarkdownIt({ html: true });
	renderer.renderer.rules.softbreak = () => " ";
	// A browser shows a run of white space in running text as one space; a tab at the end of a line is the only one here.
	return renderer.render(text).replace(/\t+ /g, " ");
};
