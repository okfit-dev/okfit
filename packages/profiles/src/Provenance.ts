import type { DiagnosticSeverity, GitFactsShape, LoadedConcept } from "@okfit/core";
import { Check, Diagnostic, DiagnosticRange, Facts, GitFacts, INTEGRITY_KEY, Timestamp } from "@okfit/core";
import { DateTime, Effect, Option, Schema } from "effect";
import type { Digest } from "effect/crypto";
import type { BodyProvenance } from "./BodyProvenance.js";
import { Derivation } from "./Derivation.js";
import { make as makeHistory } from "./GitHistory.js";

const encodeAt = Schema.encodeSync(Timestamp);

/** The severity a check's finding carries before the runner re-severities it by code. */
const DEFAULT_SEVERITY: DiagnosticSeverity = "warning";

const drift = (
	file: string,
	message: string,
	range: DiagnosticRange | undefined,
	severity: DiagnosticSeverity,
): Diagnostic =>
	Diagnostic.make({
		file,
		code: "generated-at-drift",
		severity,
		message,
		...(range === undefined ? {} : { range }),
	});

/**
 * Tier 1 for one concept: a recorded body digest against the current body, never git. `undefined` when the concept
 * records none, or when the digest still matches.
 */
const bodyFinding = (
	concept: LoadedConcept,
	severity: DiagnosticSeverity,
): Effect.Effect<Diagnostic | undefined, never, Digest.Digest> =>
	Effect.gen(function* () {
		const generated = concept.frontmatter.generated;
		if (generated === undefined) return undefined;
		const recordedDigest = Derivation.recordedBody(concept);
		if (recordedDigest === undefined) return undefined;
		const currentDigest = yield* Derivation.bodyDigest(concept.document.source);
		if (currentDigest === recordedDigest) return undefined;
		// Name the field the recorded value came from: a legacy concept reads its own spelling.
		const legacy = generated.body_sha256;
		const recordedAs =
			concept.frontmatter.integrity?.generated?.body === undefined && legacy !== undefined
				? `generated.body_sha256 is ${legacy}`
				: `${INTEGRITY_KEY}.generated.body is ${recordedDigest}`;
		return drift(
			concept.path,
			`the body has changed since generated.at was last stamped: ${recordedAs}, the current body hashes to ${currentDigest}`,
			DiagnosticRange.forFrontmatterPath(concept.document, ["generated", "at"]),
			severity,
		);
	});

/** Whether a concept is on tier 2: it has `generated` and records no body digest, so git is what dates it. */
const onGitTier = (concept: LoadedConcept): boolean =>
	concept.frontmatter.generated !== undefined && Derivation.recordedBody(concept) === undefined;

/**
 * Tier 2 for one concept on that tier: the git-derived date comparison. `derive` is how the concept's last body change is
 * read, so a caller with the raw services and one served `GitFacts` share every line of the judgement. A
 * `NotARepositoryError` is the caller's to say: a bundle outside git has nothing to derive.
 */
const gitFinding = <E, R>(
	concept: LoadedConcept,
	severity: DiagnosticSeverity,
	derive: Effect.Effect<BodyProvenance, E, R>,
): Effect.Effect<Diagnostic | undefined, E, R> =>
	Effect.gen(function* () {
		const generated = concept.frontmatter.generated;
		if (generated === undefined || !onGitTier(concept)) return undefined;
		const derived = yield* derive;
		if (derived._tag === "uncommitted") return undefined;
		const recorded = generated.at;
		if (recorded !== undefined && DateTime.Equivalence(recorded, derived.at)) return undefined;
		return drift(
			concept.path,
			`generated.at is ${
				recorded === undefined ? "missing" : encodeAt(recorded)
			}; the last body change was ${encodeAt(derived.at)} (${derived.sha.slice(0, 7)})`,
			DiagnosticRange.forFrontmatterPath(concept.document, ["generated", "at"]),
			severity,
		);
	});

/**
 * The work tree a directory sits in, as the derivation finds its repository: from the directory alone, then as the
 * environment says. `None` outside any work tree.
 */
const treeOf = (git: GitFactsShape, dir: string) =>
	Effect.gen(function* () {
		const clean = yield* git.treeIdentity(dir, { ignoreRepositoryEnv: true });
		return Option.isSome(clean) ? clean : yield* git.treeIdentity(dir);
	});

/**
 * Tier 2 for one document, served `GitFacts`: every git and disk answer is asked of the service (which keeps it for the repository's revision). A document outside git answers `[]`,
 * and no diagnostic: tier 1 is another check's.
 */
const gitFindingOf = (root: string, concept: LoadedConcept, severity: DiagnosticSeverity) =>
	Effect.gen(function* () {
		if (!onGitTier(concept)) return [] as ReadonlyArray<Diagnostic>;
		const git = yield* GitFacts;
		const slash = concept.path.lastIndexOf("/");
		const base = root.endsWith("/") ? root : `${root}/`;
		const file = `${base}${concept.path}`;
		const dir = slash < 0 ? root : `${base}${concept.path.slice(0, slash)}`;
		if (Option.isNone(yield* treeOf(git, dir))) return [];
		const found = yield* gitFinding(
			concept,
			severity,
			Derivation.generatedAtWith(
				{
					git,
					history: makeHistory(git),
					// The text the document was parsed from: the file as the engine reads it, an open buffer included.
					worktree: Effect.succeed(concept.document.source),
					locate: git.locate,
				},
				{ file, dir },
			),
		).pipe(Effect.catchTag("NotARepositoryError", () => Effect.succeed(undefined)));
		return found === undefined ? [] : [found];
	});

/**
 * A profiles-owned lint over committed provenance (S-8). NOT a `Profile`
 * member and NOT a `ProfileDiagnostic` -- it returns core `Diagnostic`s with
 * code `"generated-at-drift"`, a real `LintCode` member, so `severityFor`,
 * the `[lint]` table, the renderers, the hook, and the MCP tool treat it
 * like every other lint (S-7). `Profile.check` and `ProfileDiagnosticCode`
 * are unchanged.
 *
 * Two tiers per concept (issue #19, body-digest design): when a body digest
 * is recorded (`x-okfit-integrity.generated.body`, else the 16-hex prefix of a legacy
 * `generated.body_sha256`, via `Derivation.recordedBody`), drift is decided
 * ENTIRELY by comparing it to
 * `Derivation.bodyDigest` of the concept's current source -- no git call at
 * all, so this works for a dirty worktree too (that is the point: an edited
 * body is caught immediately, before it is even committed) and survives a
 * squash/rebase merge that only rewrites commit dates, since the body
 * itself, and therefore its digest, never changed. When no digest is recorded
 * at all (a concept `okfit sync` has never stamped), this falls back to the original
 * git-derived date comparison against `Derivation.generatedAt`, preserving
 * `--skip-provenance`'s meaning for bundles that have not run `okfit sync`
 * since the digest was introduced. The drift message names the field the
 * recorded value came from, so a legacy concept reads `generated.body_sha256`.
 *
 * A document outside git answers no tier-2 finding (a bundle outside git has nothing to derive for any concept still on tier
 * 2), and tier 1 is never lost to it: the two tiers are two checks, `Provenance.bodyCheck` (memoized, one document, no git)
 * and `Provenance.gitCheck` (memoized, one document, `requires: ["git"]`), so in a bundle outside git the tier-1 findings are
 * still reported. Ranges at the `generated.at` value (phase 4 decision 2) via `DiagnosticRange.forFrontmatterPath`; omitted
 * (`Diagnostic.range` is `Schema.optionalKey`) when the concept's document has no frontmatter block at all.
 *
 * Both checks carry the default severity; the runner gives each finding the severity `[lint] generated_at_drift` says, and
 * does not run them when it is `off`. `--skip-provenance` is the engine's `edit` tier, which never runs a check that
 * requires git, so tier 1 alone runs.
 *
 * @public
 */
export class Provenance {
	private constructor() {}

	/**
	 * Tier 1 as a check: one document with a recorded body digest, against its current body. Memoized, so a keystroke
	 * reruns it for the edited document only; it needs `Digest` and touches no git.
	 *
	 * @internal
	 */
	static readonly bodyCheck = Check.make({
		id: "generated-at-drift-body",
		codes: ["generated-at-drift"],
		source: "profile",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		reads: { document: Facts.Document },
		run: ({ values: { document } }) =>
			Effect.gen(function* () {
				const concept = document.concept;
				if (concept === undefined) return [];
				const found = yield* bodyFinding(concept, DEFAULT_SEVERITY);
				return found === undefined ? [] : [found];
			}),
	});

	/**
	 * Tier 2 as a check: one document with `generated` and no recorded digest, against its git history, asked of
	 * `GitFacts`. Memoized and declaring `requires: ["git", "disk"]`: it reruns for a document when the document's text or the
	 * repository's `HEAD` or index moved, and on every `full` event for the disk it reads (`GitFacts.locate` proves the file
	 * lies inside the repository, which a link retargeted to the same bytes changes with neither `HEAD` nor the index
	 * moving). It runs on a `full` event only (a keystroke keeps its last result) and spawns git once per question per
	 * revision. A document outside git answers `[]`, with no diagnostic.
	 *
	 * @internal
	 */
	static readonly gitCheck = Check.make({
		id: "generated-at-drift-git",
		codes: ["generated-at-drift"],
		source: "profile",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		requires: ["git", "disk"],
		reads: { document: Facts.Document },
		run: ({ root, values: { document } }) =>
			document.concept === undefined ? Effect.succeed([]) : gitFindingOf(root, document.concept, DEFAULT_SEVERITY),
	});
}
