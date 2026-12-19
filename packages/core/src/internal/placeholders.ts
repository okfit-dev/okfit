/**
 * The `{option}` placeholder grammar of a scaffold's templates (`file`, `body` and the strings of `frontmatter`).
 *
 * A placeholder is `{name}` where `name` is a letter or underscore followed by letters, digits, underscores or hyphens.
 * `{{` is the escape for a literal `{`, so `{{title}` is the text `{title}`. A `}` is always literal text and has no
 * escape of its own, so `{{title}}` is the text `{title}}` (the second `}` is one more literal `}`). A `{` that opens
 * no placeholder (`{ "a": 1 }`, `{1}`) is literal too, so a body may hold code samples without escapes.
 */

/** One piece of a parsed template: literal text or the name of an option. */
export type TemplateSegment = { readonly text: string } | { readonly placeholder: string };

const PLACEHOLDER_AT = /\{([A-Za-z_][A-Za-z0-9_-]*)\}/uy;

/** The grammar of a placeholder (and so of an option) name, for a schema that checks option names. */
export const PLACEHOLDER_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/u;

/** Split `template` into literal text and placeholders, in order; adjacent literal text is joined. */
export const parseTemplate = (template: string): ReadonlyArray<TemplateSegment> => {
	const segments: Array<TemplateSegment> = [];
	let text = "";
	let index = 0;
	while (index < template.length) {
		const char = template[index];
		if (char === "{") {
			if (template[index + 1] === "{") {
				text += "{";
				index += 2;
				continue;
			}
			PLACEHOLDER_AT.lastIndex = index;
			const match = PLACEHOLDER_AT.exec(template);
			if (match !== null) {
				if (text !== "") segments.push({ text });
				text = "";
				segments.push({ placeholder: match[1] as string });
				index += match[0].length;
				continue;
			}
		}
		text += char;
		index += 1;
	}
	if (text !== "") segments.push({ text });
	return segments;
};

/** The distinct placeholder names `template` uses, in order of first use. */
export const placeholdersOf = (template: string): ReadonlyArray<string> => {
	const names = new Set<string>();
	for (const segment of parseTemplate(template)) {
		if ("placeholder" in segment) names.add(segment.placeholder);
	}
	return [...names];
};

/** The pieces of a scaffold that hold templates: the file pattern, the body and the frontmatter's values. */
export interface TemplatePieces {
	readonly file?: string | undefined;
	readonly body?: string | undefined;
	readonly frontmatter?: Readonly<Record<string, string | number | boolean | ReadonlyArray<string>>> | undefined;
}

/** Every template of `pieces`: the file pattern, the body, and each string (or list item) of the frontmatter. */
export const templatesOf = (pieces: TemplatePieces): ReadonlyArray<string> => [
	...(pieces.file === undefined ? [] : [pieces.file]),
	...(pieces.body === undefined ? [] : [pieces.body]),
	...Object.values(pieces.frontmatter ?? {}).flatMap((value) =>
		typeof value === "string" ? [value] : Array.isArray(value) ? value : [],
	),
];

/** The distinct placeholder names `pieces` use, in order of first use. */
export const placeholdersIn = (pieces: TemplatePieces): ReadonlyArray<string> => [
	...new Set(templatesOf(pieces).flatMap(placeholdersOf)),
];
