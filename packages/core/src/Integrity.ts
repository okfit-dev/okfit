import { Predicate, Schema, SchemaTransformation } from "effect";
import { Actor } from "./Actor.js";
import { Timestamp } from "./Timestamp.js";

const DIGEST_RE = /^[0-9a-f]{16}$/u;

/**
 * An okfit digest: the first 16 lowercase hex characters (64 bits) of SHA-256 over the
 * input bytes `@okfit/profiles` defines. A signal, not a tamper seal. Core holds the
 * shape and never computes one.
 * @public
 */
export const Digest = Schema.String.pipe(
	Schema.check(Schema.isPattern(DIGEST_RE, { message: "Expected a lowercase 16-character hex digest" })),
);
/**
 * The type of {@link (Digest:variable)}.
 * @public
 */
export type Digest = typeof Digest.Type;

/**
 * The prefix of every frontmatter key okfit owns (OKF v0.3 section 4.1 extension keys).
 * @public
 */
export const OKFIT_KEY_PREFIX = "x-okfit-";

/**
 * The top-level frontmatter key that holds okfit's {@link Integrity} family.
 * Every reader and writer of that key goes through this constant.
 * @public
 */
export const INTEGRITY_KEY = `${OKFIT_KEY_PREFIX}integrity` as const;

/**
 * The body digest as of `generated.at`.
 * @public
 */
export class IntegrityGenerated extends Schema.Class<IntegrityGenerated>("IntegrityGenerated")({
	body: Digest,
}) {}

const isDigest = Schema.is(Digest);

/**
 * The digests of the files a concept cites, keyed by the cited value exactly as the concept writes it.
 * Decoding never fails: an entry whose digest is unreadable is dropped alone, and a value that is not a
 * mapping reads as no entries, so nothing in this map can void the verification it sits beside. The
 * concept decoder reports what was dropped as `value-malformed`.
 * @public
 */
export const ResourceDigests = Schema.Unknown.pipe(
	Schema.decodeTo(
		Schema.Record(Schema.String, Digest),
		SchemaTransformation.transform({
			decode: (value: unknown): { readonly [cited: string]: string } =>
				Predicate.isObject(value)
					? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, Digest] => isDigest(entry[1])))
					: {},
			encode: (digests: { readonly [cited: string]: string }): unknown => digests,
		}),
	),
);
/**
 * The type of {@link (ResourceDigests:variable)}.
 * @public
 */
export type ResourceDigests = typeof ResourceDigests.Type;

/**
 * Binds one `human:` `verified` entry (joined on `by` and `at`) to the content it covered.
 * @public
 */
export class IntegrityVerified extends Schema.Class<IntegrityVerified>("IntegrityVerified")({
	by: Actor,
	at: Timestamp,
	content: Digest,
	/**
	 * What each cited file held when the human verified the concept. `okfit verify` writes it and
	 * `resource-changed` compares it; absent on every verification that recorded none.
	 */
	resources: Schema.optionalKey(ResourceDigests),
}) {}

/**
 * okfit's own top-level frontmatter family, the only place okfit stores digests
 * (OKF v0.3 section 4.1 extension key). Spec families such as `generated` and
 * `verified` stay exactly as the spec defines them.
 * @public
 */
export class Integrity extends Schema.Class<Integrity>("Integrity")({
	generated: Schema.optionalKey(IntegrityGenerated),
	verified: Schema.optionalKey(IntegrityVerified),
}) {}
