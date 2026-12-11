import { Option } from "effect";
import { Actor } from "../../Actor.js";
import type { LoadedConcept } from "../../Bundle.js";
import { Concept } from "../../Concept.js";
import { Generated } from "../../Generated.js";
import { INTEGRITY_KEY } from "../../Integrity.js";
import type { OkfitConfig } from "../../OkfitConfig.js";
import { isReplaceableNull } from "../yamlPathSpan.js";
import type { Located } from "./located.js";
import { atPath } from "./located.js";

/**
 * The bodies of the lints about the actors a concept names, shared by the lint rules (over every concept) and the
 * per-document checks (over one), so the two cannot drift.
 */

type Path = ReadonlyArray<string | number>;

// Issue #73, #466: `okfit sync` can create a `generated:` block that is missing, or complete one that exists, but it
// replaces only an unwritten (or plain null) block. This reads the decoded `generated`, as sync does: a written block
// the decoder ignores (no readable `by`, OKF 0.3 §5.2) reads as absent, and so does a legacy `timestamp` that only
// folds into one. Those two need a hand edit, so each says so at the key, before the commit.
export const generatedMissingFindings = (
	concept: LoadedConcept,
	actors: OkfitConfig["actors"],
): ReadonlyArray<Located> => {
	const agent = actors?.agent;
	if (agent === undefined) return [];
	const frontmatter = concept.frontmatter;
	if (frontmatter.generated !== undefined) {
		return !Concept.isAbsent(frontmatter.raw.generated) || frontmatter.generated.by !== Generated.LEGACY_BY
			? []
			: [
					atPath(
						concept,
						"Concept has no generated block, only a legacy timestamp, which okfit sync cannot convert; replace it with a generated block (generated.by, and generated.at from the timestamp) by hand",
						["timestamp"],
					),
				];
	}
	// Sync replaces only an unwritten key or an untagged plain null; `""`, `[]`, a tagged or anchored null and any
	// value the decoder ignored are written, so they need a hand edit.
	// A concept exists only when its frontmatter block parsed, so the block is always there. The `hasOwn` guard is
	// needed: `isReplaceableNull` answers `false` for any flow-style block, including one that never wrote `generated`.
	const document = Option.getOrUndefined(concept.document.frontmatter);
	const written =
		document !== undefined && Object.hasOwn(frontmatter.raw, "generated") && !isReplaceableNull(document, "generated");
	if (written) {
		return [
			atPath(
				concept,
				"Concept's generated block has no readable generated.by, so it reads as absent (OKF 0.3 §5.2), and okfit sync cannot fill in a block that is written; set generated.by by hand",
				["generated"],
			),
		];
	}
	return [
		atPath(
			concept,
			`Concept has no generated block; okfit sync will create it from actors.agent (${agent}) once the body is committed, or set generated.by by hand`,
		),
	];
};

export const actorPrefixUnknownFindings = (concept: LoadedConcept): ReadonlyArray<Located> => {
	const candidates: ReadonlyArray<{ readonly by: Actor | undefined; readonly path: Path }> = [
		{ by: concept.frontmatter.generated?.by, path: ["generated", "by"] },
		...(concept.frontmatter.verified ?? []).map((entry, index) => ({
			by: entry.by,
			path: [...Concept.entryPath(concept.frontmatter, "verified", index), "by"] as Path,
		})),
		...(concept.frontmatter.sources ?? []).map((entry, index) => ({
			by: entry.author,
			path: [...Concept.entryPath(concept.frontmatter, "sources", index), "author"] as Path,
		})),
	];
	const out: Array<Located> = [];
	for (const candidate of candidates) {
		if (candidate.by === undefined || Actor.form(candidate.by) !== "other") continue;
		out.push(
			atPath(
				concept,
				`Actor "${candidate.by}" uses an unknown prefix; expected human:<id>, team:<id>, process:<id>, or <producer>/<version>`,
				candidate.path,
			),
		);
	}
	return out;
};

/** Every actor-valued frontmatter field of a concept, with the path that names it. */
const actorsOf = (concept: LoadedConcept): ReadonlyArray<{ readonly by: Actor; readonly path: Path }> => {
	const verifiedPath = (index: number): Path => [...Concept.entryPath(concept.frontmatter, "verified", index), "by"];
	const binding = concept.frontmatter.integrity?.verified;
	return [
		...(concept.frontmatter.generated === undefined
			? []
			: [{ by: concept.frontmatter.generated.by, path: ["generated", "by"] }]),
		...(concept.frontmatter.verified ?? []).map((entry, index) => ({ by: entry.by, path: verifiedPath(index) })),
		...(binding === undefined ? [] : [{ by: binding.by, path: [INTEGRITY_KEY, "verified", "by"] }]),
	];
};

/** What `actor-email` says about an address, at the concept and in the config alike. */
export const EMAIL_HINT = "okfit never stores email addresses; use a human:<id> without the domain";

/** The concept half of `actor-email`: each actor of the concept that holds an `@`. The config half is {@link actorEmailConfigFindings}. */
export const actorEmailFindings = (concept: LoadedConcept): ReadonlyArray<Located> =>
	actorsOf(concept)
		.filter((candidate) => candidate.by.includes("@"))
		.map((candidate) => atPath(concept, `Actor "${candidate.by}" contains "@"; ${EMAIL_HINT}`, candidate.path));

/** The config half of `actor-email`: each `actors.humans` entry that holds an `@`. The finding names no file. */
export const actorEmailConfigFindings = (actors: OkfitConfig["actors"]): ReadonlyArray<Located> =>
	(actors?.humans ?? [])
		.filter((entry) => entry.includes("@"))
		.map((entry) => ({ message: `actors.humans entry "${entry}" contains "@"; ${EMAIL_HINT}`, range: undefined }));

export const verifiedActorUnknownFindings = (
	concept: LoadedConcept,
	actors: OkfitConfig["actors"],
): ReadonlyArray<Located> => {
	const humans = actors?.humans ?? [];
	if (humans.length === 0) return [];
	return actorsOf(concept)
		.filter((candidate) => candidate.path[0] !== "generated")
		.filter((candidate) => Actor.isHuman(candidate.by) && !Actor.allowed(candidate.by, humans))
		.map((candidate) =>
			atPath(
				concept,
				`Verifier "${candidate.by}" matches no entry of actors.humans; add it there, or have a listed human re-verify`,
				candidate.path,
			),
		);
};
