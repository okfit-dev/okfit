import type { MarkdownDocument } from "@effected/markdown";
import { PosixPath } from "@effected/walker";
import { Option } from "effect";
import { Concept } from "../Concept.js";
import { findFrontmatterPathSpan } from "./yamlPathSpan.js";

/** Frontmatter fields whose value is a bundle path (D-23). @internal */
export type PathFieldName =
	"resource" | "sources.resource" | "computation" | "executor.resource" | "attester.resource" | "superseded_by";

/** Node kind a resolved target lands on (D-25). @internal */
export type ResolvedKind = "concept" | "file" | "missing";

/** One path-valued field as written. @internal */
export interface PathFieldRef {
	readonly field: PathFieldName;
	readonly raw: string;
	/** Where the value sits in the frontmatter YAML, for ranging the edge at its own field (okfit#353). */
	readonly path: ReadonlyArray<string | number>;
}

/** Every walked file (posix, bundle-relative, with extension) and every loaded concept id. @internal */
export interface BundleIndex {
	readonly files: ReadonlySet<string>;
	readonly concepts: ReadonlySet<string>;
	/** Whether a bare value may fall back to the bundle root (rule C); true only for a bundle declaring OKF 0.2 or earlier, or nothing. */
	readonly rootFallback: boolean;
}

/** Outcome of resolving one raw target (D-23, D-24); only `node` yields an edge. @internal */
export type LinkResolution =
	| { readonly _tag: "url" }
	| { readonly _tag: "self" }
	| { readonly _tag: "external" }
	| { readonly _tag: "descriptor" }
	| { readonly _tag: "node"; readonly id: string; readonly kind: ResolvedKind; readonly via: LinkVia };

/** Which D-23 branch produced a node: `rooted` (leading `/`), `file` (B) or `root` (C). @internal */
export type LinkVia = "rooted" | "file" | "root";

/** A span in file text, zero-based UTF-16 offsets. @internal */
export interface TextSpan {
	readonly offset: number;
	readonly length: number;
}

const SCHEME_RE = /^[a-z][a-z0-9+.-]+:/i; // two-plus character scheme, so `C:` is not a URL

/** RFC 3986 scheme or `://` anywhere (D-24). @internal */
export const isUrl = (raw: string): boolean => raw.includes("://") || SCHEME_RE.test(raw);

const stripSuffixes = (raw: string): string => {
	const hash = raw.indexOf("#");
	const noFragment = hash < 0 ? raw : raw.slice(0, hash);
	const query = noFragment.indexOf("?");
	return query < 0 ? noFragment : noFragment.slice(0, query);
};

const percentDecode = (raw: string): string => {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
};

const isReserved = (path: string): boolean => {
	const name = PosixPath.basename(path);
	return name === "index.md" || name === "log.md";
};

const escapes = (path: string): boolean => path === ".." || path.startsWith("../");

const withIndex = (candidate: string): string => (candidate.endsWith("/") ? `${candidate}index.md` : candidate);

const existing = (path: string, index: BundleIndex, via: LinkVia): LinkResolution | undefined => {
	if (!index.files.has(path)) return undefined;
	if (path.endsWith(".md") && !isReserved(path)) {
		const id = path.slice(0, -3);
		if (index.concepts.has(id)) return { _tag: "node", id, kind: "concept", via };
	}
	return { _tag: "node", id: path, kind: "file", via };
};

const lookup = (candidate: string, index: BundleIndex, via: LinkVia): LinkResolution | undefined => {
	const path = withIndex(candidate);
	if (path === "." || path === "") return undefined;
	const direct = existing(path, index, via);
	if (direct !== undefined) return direct;
	return PosixPath.basename(path).includes(".") ? undefined : existing(`${path}.md`, index, via);
};

const missing = (candidate: string, via: LinkVia): LinkResolution => ({
	_tag: "node",
	id: withIndex(candidate),
	kind: "missing",
	via,
});

/** Resolve a body link or path field from `from` (the linking file's bundle-relative path), order A-D (D-23). @internal */
export const resolveTarget = (from: string, raw: string, index: BundleIndex): LinkResolution => {
	const trimmed = raw.trim();
	if (isUrl(trimmed)) return { _tag: "url" };
	const target = percentDecode(stripSuffixes(trimmed));
	if (target === "") return { _tag: "self" };
	if (target.startsWith("/")) {
		const rooted = target.slice(1);
		const candidate = rooted === "" ? "index.md" : PosixPath.normalize(rooted);
		if (escapes(candidate)) return { _tag: "external" };
		return lookup(candidate, index, "rooted") ?? missing(candidate, "rooted");
	}
	const relative = target.startsWith("./") || target.startsWith("../");
	const fileRelative = PosixPath.join(PosixPath.dirname(from), target);
	if (escapes(fileRelative)) return { _tag: "external" };
	const hitB = lookup(fileRelative, index, "file");
	if (hitB !== undefined) return hitB;
	if (!relative && index.rootFallback) {
		const rootRelative = PosixPath.normalize(target);
		if (escapes(rootRelative)) return { _tag: "external" };
		const hitC = lookup(rootRelative, index, "root");
		if (hitC !== undefined) return hitC;
		if (target.includes("/")) return missing(rootRelative, "root");
	}
	return missing(fileRelative, "file");
};

/** Field-aware resolution (D-24): a `sources.resource` with whitespace, or that resolves to nothing, is a descriptor. @internal */
export const resolvePathField = (
	from: string,
	field: PathFieldName,
	raw: string,
	index: BundleIndex,
): LinkResolution => {
	if (field !== "sources.resource") return resolveTarget(from, raw, index);
	if (isUrl(raw.trim())) return { _tag: "url" };
	if (/\s/.test(raw.trim())) return { _tag: "descriptor" };
	const resolved = resolveTarget(from, raw, index);
	return resolved._tag === "node" && resolved.kind === "missing" ? { _tag: "descriptor" } : resolved;
};

/** The path-valued fields present on a concept, in frontmatter order. @internal */
export const pathFieldsOf = (concept: Concept): ReadonlyArray<PathFieldRef> => {
	const out: Array<PathFieldRef> = [];
	if (concept.resource !== undefined) out.push({ field: "resource", raw: concept.resource, path: ["resource"] });
	// An ignored entry shifts the decoded index off the YAML index, so the path comes from `Concept.entryPath`.
	for (const [index, source] of (concept.sources ?? []).entries()) {
		out.push({
			field: "sources.resource",
			raw: source.resource,
			path: [...Concept.entryPath(concept, "sources", index), "resource"],
		});
	}
	// The Attested Computation keys sit at the frontmatter top level (spec section 10).
	const attested = concept.attested;
	if (attested?.computation !== undefined) {
		out.push({ field: "computation", raw: attested.computation, path: ["computation"] });
	}
	if (attested?.executor?.resource !== undefined) {
		out.push({ field: "executor.resource", raw: attested.executor.resource, path: ["executor", "resource"] });
	}
	if (attested?.attester?.resource !== undefined) {
		out.push({ field: "attester.resource", raw: attested.attester.resource, path: ["attester", "resource"] });
	}
	// OKF 0.3 5.4, 6.2: a scalar path to the concept that replaces this one.
	if (concept.superseded_by !== undefined) {
		out.push({ field: "superseded_by", raw: concept.superseded_by, path: ["superseded_by"] });
	}
	return out;
};

/**
 * File span of a path-valued field's own YAML value, found by its YAML path rather than by searching
 * the text, so a value repeated in another field or a comment ranges at the right place (okfit#353).
 * `undefined` without frontmatter or when the path is absent.
 *
 * @internal
 */
export const frontmatterFieldSpan = (document: MarkdownDocument, ref: PathFieldRef): TextSpan | undefined => {
	const node = Option.getOrUndefined(document.frontmatter);
	return node === undefined ? undefined : findFrontmatterPathSpan(document.source, node, ref.path);
};
