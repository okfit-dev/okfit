import { FrontmatterSource } from "@effected/markdown";
import type { Digest, LoadedConcept } from "@okfit/core";
import { Reference } from "@okfit/core";
import { Effect } from "effect";
import { Digest as DigestService } from "effect/crypto";
import { ProfileKeys } from "./ProfileKeys.js";

/**
 * The concept type name of a documentation surface.
 *
 * @public
 */
export const SURFACE_TYPE = "Surface" as const;

/**
 * The concept type name of a published page rendered from bundle concepts.
 *
 * @public
 */
export const PUBLICATION_TYPE = "Publication" as const;

/**
 * One entry of a Publication's `renders` list, with its position.
 *
 * @public
 */
export interface RendersEntry {
	readonly index: number;
	readonly path: string;
	readonly body?: string;
}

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

// OKF v0.3 section 6: a leading `/` resolves from the bundle root, anything else from the referencing file's directory.
// The same rule core's link resolver applies (`internal/links.ts`), minus its existence lookups and v0.2 root fallback.
const resolveRef = (from: string, raw: string): string => {
	const target = percentDecode(stripSuffixes(raw.trim()));
	const segments = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
	for (const part of target.replace(/\.md$/u, "").split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (segments.length === 0) return "";
			segments.pop();
			continue;
		}
		segments.push(part);
	}
	return segments.join("/");
};

// The shape the engine's `resolveReference` calls `undeclared`: the same trim, name rule and `//` exclusion.
const isNamedSource = (raw: string): boolean => {
	const text = raw.trim();
	const colon = text.indexOf(":");
	return colon >= 0 && Reference.isValidName(text.slice(0, colon)) && !text.startsWith("//", colon + 1);
};

const rendersOf = (concept: LoadedConcept): ReadonlyArray<RendersEntry> | undefined => {
	const value = concept.frontmatter.raw[ProfileKeys.renders];
	if (!Array.isArray(value)) return undefined;
	const out: Array<RendersEntry> = [];
	for (const [index, entry] of value.entries()) {
		if (typeof entry !== "object" || entry === null || typeof entry.path !== "string") return undefined;
		const current = typeof entry.body === "string" && entry.body !== "" ? entry.body : undefined;
		const legacy =
			typeof entry.body_sha256 === "string" && entry.body_sha256 !== "" ? entry.body_sha256.slice(0, 16) : undefined;
		const digest = current ?? legacy;
		out.push(digest === undefined ? { index, path: entry.path } : { index, path: entry.path, body: digest });
	}
	return out;
};

// P-6: CRLF and lone CR to LF, then trailing whitespace at end of text removed.
const bodyOf = (source: string): string => FrontmatterSource.split(source).body.replace(/\r\n?/g, "\n").trimEnd();

const bodyDigest = (source: string): Effect.Effect<Digest, never, DigestService.Digest> =>
	DigestService.Digest.use((digest) =>
		Effect.map(
			digest.digestHex(DigestService.sha256, new TextEncoder().encode(bodyOf(source))),
			(hex) => hex.slice(0, 16) as Digest,
		),
	);

/**
 * The helpers a Publication's reader shares: how a `renders` reference resolves and what its entries are. The
 * plugin `okfit`'s `publications` check (`okfit/publication-orphan` and
 * `okfit/publication-drift`) is built on them, and `okfit sync --publication` stamps with them.
 *
 * @public
 */
export class Publications {
	private constructor() {}

	/**
	 * Resolves a raw reference against a bundle-relative concept path (a leading `/` from the bundle root); `""` when it escapes the bundle.
	 * Unlike core's resolver it does not treat a URL as external (a URL yields no concept and is reported as an orphan), and it knowingly
	 * differs in having no legacy root fallback for a bare value, and in `/` alone and a climb above the root both yielding no concept.
	 */
	static readonly resolveRef: (from: string, raw: string) => string = resolveRef;

	/**
	 * Whether a `renders` value has the shape of a named reference, `<name>:<path>`: the text before the first `:` is a
	 * valid reference name and the rest does not start with `//`. Whether the bundle declares the name is the engine's
	 * `references` check to say.
	 */
	static readonly isNamedSource: (raw: string) => boolean = isNamedSource;

	/**
	 * The body of a concept's source without its frontmatter: CRLF and lone CR to LF, and trailing whitespace at the end of
	 * the text removed, so a `core.autocrlf` worktree gives the same text.
	 */
	static readonly bodyOf: (source: string) => string = bodyOf;

	/**
	 * What `renders[].body` records of a source: the first 16 lowercase hex characters of the SHA-256 of
	 * {@link Publications.bodyOf}. A frontmatter-only edit never changes it. The engine records the same digest for a
	 * generated body, so this is the one place it is computed.
	 */
	static readonly bodyDigest: (source: string) => Effect.Effect<Digest, never, DigestService.Digest> = bodyDigest;

	/** The `renders` entries of a Publication, or `undefined` when malformed. */
	static readonly rendersOf: (concept: LoadedConcept) => ReadonlyArray<RendersEntry> | undefined = rendersOf;
}
