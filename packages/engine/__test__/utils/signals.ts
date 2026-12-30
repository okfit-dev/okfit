import { Bundle } from "@okfit/core";
import { Effect, Result } from "effect";
import type { Digest } from "effect/crypto";
import { Trust } from "../../src/provenance/Trust.js";

/** A human verification of `title`'s concept, bound to `content`; the bytes of the file are `body` under that title. */
export const boundText = (title: string, body: string, content: string, by = "human:spencer"): string =>
	`---\ntype: Module\ntitle: ${title}\nverified:\n  - by: ${by}\n    at: 2026-03-01T00:00:00Z\nx-okfit-integrity:\n  verified:\n    by: ${by}\n    at: 2026-03-01T00:00:00Z\n    content: ${content}\n---\n\n# ${title}\n\n${body}\n`;

/**
 * The text of a concept bound to the digest of its own bytes (what `okfit verify` would write): the digest is
 * computed the way the signal checks it, over the parse of the text with a placeholder in the binding (the integrity
 * block is no part of the content it binds).
 */
export const boundTo = (title: string, body = "Body."): Effect.Effect<string, never, Digest.Digest> =>
	Effect.gen(function* () {
		const concept = Bundle.parseFile(`${title}.md`, boundText(title, body, "0000000000000000")).concept;
		if (concept === undefined) return yield* Effect.die(`the fixture ${title} did not parse as a concept`);
		const digest = yield* Trust.contentDigest(concept);
		if (Result.isFailure(digest)) return yield* Effect.die(`the fixture ${title} cannot be hashed`);
		return boundText(title, body, digest.success);
	});
