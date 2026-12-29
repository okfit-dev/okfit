/**
 * Drops every trailing `/` without a regex: a `/\/+$/` pattern is quadratic on a long run of slashes that does not end the
 * text, and what it reads may come from another person's config.
 *
 * @internal
 */
export const withoutTrailingSlashes = (text: string): string => {
	let end = text.length;
	while (end > 0 && text.charCodeAt(end - 1) === 0x2f) end -= 1;
	return text.slice(0, end);
};
