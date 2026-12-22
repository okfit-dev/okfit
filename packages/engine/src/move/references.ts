import { posix } from "node:path";
import type { MarkdownDocument } from "@effected/markdown";
import type { OkfitConfig, PathField } from "@okfit/core";
import { DiagnosticRange, Graph, LoadedBundle } from "@okfit/core";
import { ProfileKeys } from "@okfit/profiles";

/**
 * One reference's value text inside a file: whole-file offsets, quotes excluded. `field` is set for
 * the frontmatter fields core resolves with path-field rules (`resource`, `sources.resource`, ...).
 *
 * @public
 */
export interface Reference {
	readonly file: string;
	readonly offset: number;
	readonly length: number;
	readonly raw: string;
	readonly quote: "" | "'" | '"';
	readonly field?: PathField;
	/** Set for a body link whose destination sits inside angle brackets (`](<...>)`), where whitespace is legal. */
	readonly angle?: true;
}

/**
 * A reference {@link referencesOf} could not locate in its file: the `file: value` line and the
 * decoded value, so a caller can tell whether it would have needed rewriting.
 *
 * @public
 */
export interface UnlocatableReference {
	readonly entry: string;
	readonly raw: string;
	readonly field?: PathField;
}

const SCHEME = /^[a-z][a-z0-9+.-]+:/i;
const isUrl = (raw: string): boolean => raw.includes("://") || SCHEME.test(raw);
const splitSuffix = (raw: string): readonly [string, string] => {
	const at = raw.search(/[?#]/);
	return at < 0 ? [raw, ""] : [raw.slice(0, at), raw.slice(at)];
};

type Segment = string | number;
/** One path-valued frontmatter field of a file. @internal */
export interface FieldPath {
	readonly path: ReadonlyArray<Segment>;
	/** The decoded value: what the located text must spell for the reference to be rewritable. */
	readonly value: string;
	readonly field?: PathField;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

interface CoreField {
	/** The top-level frontmatter key the field lives under. */
	readonly key: string;
	/** Whether the key holds the path itself, so a declared extension field of that name would double it. */
	readonly scalar: boolean;
	/** The field's path values in this frontmatter. */
	readonly read: (raw: Record<string, unknown>) => ReadonlyArray<Found>;
}

type Found = Omit<FieldPath, "field">;

const scalarAt = (raw: Record<string, unknown>, key: string): ReadonlyArray<Found> => {
	const value = raw[key];
	return typeof value === "string" ? [{ path: [key], value }] : [];
};

const nestedAt = (raw: Record<string, unknown>, key: string, inner: string): ReadonlyArray<Found> => {
	const holder = raw[key];
	const value = isRecord(holder) ? holder[inner] : undefined;
	return typeof value === "string" ? [{ path: [key, inner], value }] : [];
};

/**
 * Every path field core reads (OKF 0.3 5.4, 6.2, 10.2, 11.2). Typed `Record<PathField, ...>` so a new
 * member of core's `PathField` is a compile error here until `mv` handles it.
 */
const CORE_FIELDS: Record<PathField, CoreField> = {
	resource: { key: "resource", scalar: true, read: (raw) => scalarAt(raw, "resource") },
	"sources.resource": {
		key: "sources",
		scalar: false,
		read: (raw) => {
			const { sources } = raw;
			// OKF 0.3 11.2 rule 2: a single mapping stands for a one-item list.
			if (isRecord(sources)) return nestedAt(raw, "sources", "resource");
			if (!Array.isArray(sources)) return [];
			return sources.flatMap((entry, i) =>
				isRecord(entry) && typeof entry.resource === "string"
					? [{ path: ["sources", i, "resource"], value: entry.resource }]
					: [],
			);
		},
	},
	// The Attested Computation keys sit at the frontmatter top level (OKF 0.3 10.2).
	computation: { key: "computation", scalar: true, read: (raw) => scalarAt(raw, "computation") },
	"executor.resource": {
		key: "executor",
		scalar: false,
		read: (raw) => nestedAt(raw, "executor", "resource"),
	},
	"attester.resource": {
		key: "attester",
		scalar: false,
		read: (raw) => nestedAt(raw, "attester", "resource"),
	},
	superseded_by: { key: "superseded_by", scalar: true, read: (raw) => scalarAt(raw, "superseded_by") },
};

/** Keys a declared `kind = "path"` extension field must not reuse: core already lists them. */
const CORE_SCALAR_KEYS: ReadonlySet<string> = new Set(
	Object.values(CORE_FIELDS)
		.filter((field) => field.scalar)
		.map((field) => field.key),
);

/**
 * A parsed Markdown file {@link referencesOf} can scan: a loaded concept, or a file that is not a concept
 * (no frontmatter, or no `type`) read by `okfit mv` itself, whose `frontmatter.raw` is `{}` without a block.
 *
 * @public
 */
export interface ReferenceSource {
	readonly path: string;
	readonly document: MarkdownDocument;
	readonly frontmatter: {
		readonly raw: Record<string, unknown>;
		/** An undefined type skips the profile-declared path fields (a non-concept has none). */
		readonly type?: string;
	};
}

/**
 * The frontmatter paths whose values are bundle paths, for this file: every core path field, every field the
 * concept's type declares with `kind = "path"`, and `x-okfit-renders[].path`. Shared with the reference lint.
 *
 * @internal
 */
export const fieldPaths = (
	concept: ReferenceSource,
	config: { readonly types?: OkfitConfig["types"] | undefined },
): ReadonlyArray<FieldPath> => {
	const raw = concept.frontmatter.raw;
	const out: Array<FieldPath> = [];
	for (const [field, core] of Object.entries(CORE_FIELDS) as Array<[PathField, CoreField]>) {
		for (const found of core.read(raw)) out.push({ ...found, field });
	}
	const type = concept.frontmatter.type;
	const declared =
		(type === undefined || config.types === undefined || !Object.hasOwn(config.types, type)
			? undefined
			: config.types[type]?.fields) ?? {};
	for (const [key, declaration] of Object.entries(declared)) {
		if (declaration.kind !== "path" || CORE_SCALAR_KEYS.has(key)) continue;
		const value = raw[key];
		if (typeof value === "string") out.push({ path: [key], value });
		else if (Array.isArray(value)) {
			value.forEach((item, i) => {
				if (typeof item === "string") out.push({ path: [key, i], value: item });
			});
		}
	}
	const renders = raw[ProfileKeys.renders];
	if (Array.isArray(renders)) {
		renders.forEach((entry, i) => {
			if (isRecord(entry) && typeof entry.path === "string")
				out.push({ path: [ProfileKeys.renders, i, "path"], value: entry.path });
		});
	}
	return out;
};

const DESTINATION_AFTER = new Set([")", ">", " ", "\t", "\n"]);

/**
 * Where an image's description closes in its source: at the `]` that balances the `![`, past escapes and code spans.
 * The node keeps the description as plain text only, so what it holds (a link with the same destination) has no position.
 */
const descriptionEnd = (slice: string): number => {
	const runAt = (at: number): number => {
		let end = at;
		while (slice[end] === "`") end++;
		return end - at;
	};
	/** Past the code span whose opening run is at `at`, or past the run alone when none closes it. */
	const pastCode = (at: number): number => {
		const opening = runAt(at);
		for (let next = slice.indexOf("`", at + opening); next >= 0; ) {
			const run = runAt(next);
			if (run === opening) return next + run;
			next = slice.indexOf("`", next + run);
		}
		return at + opening;
	};
	let depth = 0;
	for (let at = 1; at < slice.length; ) {
		const char = slice[at];
		if (char === "`") {
			at = pastCode(at);
			continue;
		}
		if (char === "[") depth++;
		else if (char === "]" && --depth === 0) return at;
		at += char === "\\" ? 2 : 1;
	}
	return 0;
};

/** A body node with a destination of its own. */
type LinkNode = Extract<MarkdownDocument["links"][number]["node"], { readonly type: "link" | "image" | "definition" }>;

/**
 * The destination `url` of a link, image or definition in `source`, as an offset from the node's start: the first
 * occurrence of `url` right after `](` / `](<` (inline) or after `]:` and whitespace (definition), never the link
 * text, a title or the destination of something the link holds (`[![a](x.md)](x.md)`). `-1` when it is not there as
 * written. Shared with the reference lint.
 *
 * @internal
 */
export const locateDestination = (source: string, node: LinkNode, url: string): number => {
	const { type } = node;
	const { start, end } = node.position;
	const slice = source.slice(start.offset, end.offset);
	const inner = type === "link" ? node.children.at(-1)?.position.end.offset : undefined;
	const from = type === "image" ? descriptionEnd(slice) : inner === undefined ? 0 : inner - start.offset;
	const opener = type === "definition" ? /\]:[ \t]*\n?[ \t]*<?/y : /\]\([ \t]*\n?[ \t]*<?/y;
	for (let at = slice.indexOf(url, from); at >= 0; at = slice.indexOf(url, at + 1)) {
		const after = at + url.length >= slice.length ? " " : (slice[at + url.length] as string);
		if (!DESTINATION_AFTER.has(after)) continue;
		// Does an opener end exactly at `at`? Try each opener start before it.
		for (let start = at - 1; start >= from && at - start <= 16; start--) {
			if (slice[start] !== "]") continue;
			opener.lastIndex = start;
			const match = opener.exec(slice);
			if (match !== null && start + match[0].length === at) return at;
		}
	}
	return -1;
};

/**
 * One body link destination or path field value and, when its exact text was found, where it is written.
 *
 * @internal
 */
export interface LocatedValue {
	/** The decoded value. */
	readonly raw: string;
	readonly body: boolean;
	/** Where in the file it stands: its text, or the link or field that holds it when the text was not found. */
	readonly at: number;
	readonly field?: PathField;
	/** Absent when the text in the file is not the value itself (an escape, a block scalar), so it cannot be replaced. */
	readonly reference?: Reference;
}

/**
 * Every body link destination (links, images and definitions with a URL) and path field value (see {@link fieldPaths})
 * that `wanted` accepts, body first, each with the place its exact text is written. A blank field value is skipped.
 *
 * @internal
 */
export const locatedValues = (
	concept: ReferenceSource,
	config: OkfitConfig,
	wanted: (raw: string) => boolean,
): ReadonlyArray<LocatedValue> => {
	const source = concept.document.source;
	const values: Array<LocatedValue> = [];
	for (const link of concept.document.links) {
		const { node } = link;
		if (link.url === undefined || (node.type !== "link" && node.type !== "image" && node.type !== "definition"))
			continue;
		if (!wanted(link.url)) continue;
		const { start } = node.position;
		const at = locateDestination(source, node, link.url);
		if (at < 0) {
			values.push({ raw: link.url, body: true, at: start.offset });
			continue;
		}
		values.push({
			raw: link.url,
			body: true,
			at: start.offset + at,
			reference: {
				file: concept.path,
				offset: start.offset + at,
				length: link.url.length,
				raw: link.url,
				quote: "",
				...(at > 0 && source[start.offset + at - 1] === "<" ? { angle: true as const } : {}),
			},
		});
	}
	for (const { path, value, field } of fieldPaths(concept, config)) {
		if (value.trim() === "" || !wanted(value)) continue;
		const named = field === undefined ? {} : { field };
		const range = DiagnosticRange.forFrontmatterPath(concept.document, path);
		const text = range === undefined ? "" : source.slice(range.offset, range.offset + range.length);
		const first = text[0];
		const quoted = text.length >= 2 && (first === '"' || first === "'") && text.at(-1) === first;
		const raw = quoted ? text.slice(1, -1) : text;
		if (range === undefined || raw !== value) {
			values.push({ raw: value, body: false, at: range?.offset ?? 0, ...named });
			continue;
		}
		values.push({
			raw: value,
			body: false,
			at: range.offset,
			...named,
			reference: {
				file: concept.path,
				offset: range.offset + (quoted ? 1 : 0),
				length: raw.length,
				raw,
				quote: quoted ? (first as "'" | '"') : "",
				...named,
			},
		});
	}
	return values;
};

/**
 * Every rewritable reference in a concept (or other {@link ReferenceSource}), plus the references that could not be located in their file
 * (`unlocatable` as `file: value` lines, `unlocatableRefs` with the decoded value). Body links, images and definitions with a URL; the path-valued frontmatter fields;
 * every field the concept's type declares with `kind = "path"`; and `x-okfit-renders[].path`.
 *
 * @public
 */
export const referencesOf = (
	concept: ReferenceSource,
	config: OkfitConfig,
): {
	readonly references: ReadonlyArray<Reference>;
	readonly unlocatable: ReadonlyArray<string>;
	readonly unlocatableRefs: ReadonlyArray<UnlocatableReference>;
} => {
	const references: Array<Reference> = [];
	const unlocatable: Array<string> = [];
	const unlocatableRefs: Array<UnlocatableReference> = [];
	// A URL can never name a bundle path: nothing to rewrite, nothing to locate.
	for (const { raw, field, reference } of locatedValues(concept, config, (value) => !isUrl(value.trim()))) {
		if (reference !== undefined) {
			references.push(reference);
			continue;
		}
		const entry = `${concept.path}: ${raw}`;
		unlocatable.push(entry);
		unlocatableRefs.push({ entry, raw, ...(field === undefined ? {} : { field }) });
	}
	return { references, unlocatable, unlocatableRefs };
};

const stripMd = (path: string, keep: boolean): string => (keep || !path.endsWith(".md") ? path : path.slice(0, -3));

/** `to` relative to the bundle-relative directory `fromDir`, where `to` may itself climb out (`../x`). */
const relativeTo = (fromDir: string, to: string): string => {
	const from = fromDir === "." || fromDir === "" ? [] : fromDir.split("/");
	const target = to.split("/");
	if (target[0] === "..") return `${"../".repeat(from.length)}${to}`;
	let shared = 0;
	while (shared < from.length && shared < target.length - 1 && from[shared] === target[shared]) shared++;
	return [...Array.from({ length: from.length - shared }, () => ".."), ...target.slice(shared)].join("/");
};

const afterMove = new WeakMap<LoadedBundle, Map<string, LoadedBundle>>();

/** The bundle as it will be once `movedFrom` has become `movedTo`: only its file and concept sets matter. */
const bundleAfterMove = (bundle: LoadedBundle, movedFrom: string, movedTo: string): LoadedBundle => {
	const cached = afterMove.get(bundle)?.get(`${movedFrom}\0${movedTo}`);
	if (cached !== undefined) return cached;
	const fromId = movedFrom.slice(0, -3);
	const concepts = new Map(bundle.concepts);
	const moved = concepts.get(fromId as never);
	concepts.delete(fromId as never);
	if (moved !== undefined) concepts.set(movedTo.slice(0, -3) as never, moved);
	const files = [...bundle.files.filter((file) => file !== movedFrom), movedTo];
	const next = LoadedBundle.make({ ...bundle, files, concepts });
	const byMove = afterMove.get(bundle) ?? new Map<string, LoadedBundle>();
	byMove.set(`${movedFrom}\0${movedTo}`, next);
	afterMove.set(bundle, byMove);
	return next;
};

/**
 * The new text for one reference after `movedFrom` (a bundle-relative `.md` path) moves to `movedTo`,
 * or `undefined` when the text stays as written. The reference was written in `fromOld`, which is
 * now at `fromNew` (equal unless the file itself is the one that moved). The spelling is kept: a
 * rooted reference stays rooted, a bare one stays bare, `./`, a dropped `.md`, a `#fragment`/`?query`
 * suffix and a trailing `/` survive. The result may hold whitespace even when `angle` is unset (a
 * percent-encoded space decodes); the caller must then refuse rather than write it outside angle brackets.
 *
 * @public
 */
export const rewriteReference = (
	raw: string,
	options: {
		readonly bundle: LoadedBundle;
		readonly fromOld: string;
		readonly fromNew: string;
		readonly movedFrom: string;
		readonly movedTo: string;
		readonly field?: PathField;
		/** The reference is a body link inside angle brackets, so its path may hold whitespace. */
		readonly angle?: boolean;
	},
): string | undefined => {
	const trimmed = raw.trim();
	if (trimmed === "" || isUrl(trimmed)) return undefined;
	// Whitespace is a descriptor (`sources.resource`) or a broken value, except inside a body link's angle brackets.
	if (/\s/.test(trimmed) && !(options.angle === true && options.field === undefined)) return undefined;
	const [pathPart, suffix] = splitSuffix(trimmed);
	if (pathPart === "") return undefined;
	const resolved = Graph.resolve(options.bundle, options.fromOld, trimmed, options.field);
	const explicit = pathPart.startsWith("./") || pathPart.startsWith("../");
	let target: string;
	let via: "rooted" | "file" | "root";
	if (resolved._tag === "node") {
		if (resolved.kind === "missing") return undefined;
		target = resolved.kind === "concept" ? `${resolved.id}.md` : resolved.id;
		via = resolved.via;
	} else if (resolved._tag === "external" && explicit) {
		target = posix.join(posix.dirname(options.fromOld), pathPart);
		via = "file";
	} else return undefined;
	const moved = target === options.movedFrom;
	const next = moved ? options.movedTo : target;
	if (via === "file" && !moved && options.fromNew === options.fromOld) return undefined;
	if (via === "rooted" && !moved) return undefined;
	const keepMd = pathPart.endsWith(".md");
	const directory = pathPart.endsWith("/");
	const stripped = (path: string) =>
		directory ? `${posix.dirname(path) === "." ? "" : posix.dirname(path)}/` : stripMd(path, keepMd);
	let written: string;
	if (via === "rooted") {
		written = `/${stripped(next)}`;
	} else if (via === "root") {
		// A bare reference resolves file-relative first (D-23 B): if the post-move location would
		// retarget it, spell it rooted instead.
		const after = bundleAfterMove(options.bundle, options.movedFrom, options.movedTo);
		const bare = stripped(next);
		const lands = (text: string): boolean => {
			const again = Graph.resolve(after, options.fromNew, `${text}${suffix}`, options.field);
			return (
				again._tag === "node" &&
				again.kind !== "missing" &&
				(again.kind === "concept" ? `${again.id}.md` : again.id) === next
			);
		};
		// An unmoved target keeps the author's own text (percent-encoding and all) while it still lands.
		written = moved ? (lands(bare) ? bare : `/${bare}`) : lands(pathPart) ? pathPart : `/${pathPart}`;
	} else {
		const base = directory ? posix.dirname(next) : next;
		let relative = relativeTo(posix.dirname(options.fromNew), base);
		if (directory) relative = `${relative === "" ? "." : relative}/`;
		if (pathPart.startsWith("./") && !relative.startsWith(".")) relative = `./${relative}`;
		written = directory ? relative : stripMd(relative, keepMd);
	}
	return written === pathPart ? undefined : `${written}${suffix}`;
};
