import { percentDecode } from "../graph/runSet.js";
import type { PathOps } from "../validate/repository.js";
import { stripSuffix, withinRoot } from "../validate/repository.js";
import type { Reference } from "./references.js";

/** A written path as its lead (`/`, `./` or nothing), its path and its `#fragment`/`?query` suffix. */
const partsOf = (written: string): { readonly lead: string; readonly path: string; readonly suffix: string } => {
	const path = stripSuffix(written);
	return { lead: /^(?:\/+|(?:\.\/)+)?/.exec(path)?.[0] ?? "", path, suffix: written.slice(path.length) };
};

const relativePosix = (from: string, to: string, path: PathOps): string =>
	path.relative(from, to).split(path.sep).join("/");

/**
 * The named reference `raw` (`<name>:<path>`) rewritten to name `target`, with the author's name, leading `/` or `./`
 * and suffix kept; `undefined` when `target` is outside `base`, the reference's root, so no path under it can name it.
 * Both paths are absolute and in one spelling (both as written, or both real).
 *
 * @internal
 */
export const respellNamed = (
	raw: string,
	to: { readonly base: string; readonly target: string },
	path: PathOps,
): string | undefined => {
	if (!withinRoot(to.base, to.target, path)) return undefined;
	const text = raw.trim();
	const colon = text.indexOf(":");
	const { lead, suffix } = partsOf(text.slice(colon + 1));
	return `${text.slice(0, colon + 1)}${lead}${relativePosix(to.base, to.target, path)}${suffix}`;
};

/** What ends, splits or is decoded in a link destination, outside and inside angle brackets. */
const NEEDS_ENCODING = /[\s()<>#?%\\]/;
const NEEDS_ENCODING_IN_ANGLE = /[<>#?%\\]/;

const encodeSegment = (segment: string): string =>
	encodeURI(segment).replace(/[#?()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The relative link `raw` from another bundle rewritten to land on `target`: a rooted spelling stays rooted at the
 * linking bundle, and `./`, a dropped `.md`, percent-encoding and the suffix are kept. `.md` is written after all when
 * the new id holds a dot, since `siblingTarget` gives a bare name its extension only when it has none.
 *
 * @internal
 */
export const respellSibling = (
	raw: string,
	to: {
		/** The linking bundle's root and the linking file under it. */
		readonly from: string;
		readonly file: string;
		/** The moved concept's new absolute path, in the spelling of `from`, and its new id. */
		readonly target: string;
		readonly id: string;
		/** The link sits inside angle brackets, where whitespace and parentheses are legal. */
		readonly angle: boolean;
	},
	path: PathOps,
): string => {
	const { lead, path: written, suffix } = partsOf(raw.trim());
	const decoded = percentDecode(written);
	const base = lead.startsWith("/") ? to.from : path.join(to.from, path.dirname(to.file));
	const relative = relativePosix(base, to.target, path);
	const next = decoded.endsWith(".md") || to.id.includes(".") ? relative : relative.replace(/\.md$/, "");
	const encode = decoded !== written || (to.angle ? NEEDS_ENCODING_IN_ANGLE : NEEDS_ENCODING).test(next);
	return `${lead}${encode ? next.split("/").map(encodeSegment).join("/") : next}${suffix}`;
};

/** An HTML entity or character reference, which Markdown decodes in a destination. */
const ENTITY = /&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/i;

/**
 * Whether `text` can replace `reference` where it stands without changing how the file parses or how the value reads
 * back. It errs on the side of no (a balanced parenthesis, a comma in a plain YAML scalar outside a flow collection):
 * a refused text leaves the reference as it was and is reported.
 *
 * @internal
 */
export const fitsAt = (text: string, reference: Reference, body: boolean): boolean => {
	if (body) {
		// A `|` splits a table cell and a backtick can open a code span, both before the link is read.
		return !(reference.angle === true ? /[<>\\`|\r\n]/ : /[\s()<>\\`|]/).test(text) && !ENTITY.test(text);
	}
	if (/[\r\n]/.test(text)) return false;
	if (reference.quote === "'") return !text.includes("'");
	if (reference.quote === '"') return !/["\\]/.test(text);
	return !/^[\s&*!|>'"%@`#]|[,[\]{}]|\s#|:(?:\s|$)|\s$/.test(text);
};
