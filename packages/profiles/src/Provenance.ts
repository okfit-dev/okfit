import type { Git, GitCommandError, UnknownRefError } from "@effected/git";
import type { DiagnosticSeverity, GitFactsShape, LoadedBundle, LoadedConcept } from "@okfit/core";
import {
	Check,
	Diagnostic,
	DiagnosticRange,
	Facts,
	GitFacts,
	INTEGRITY_KEY,
	OkfitConfig,
	Timestamp,
} from "@okfit/core";
import type { FileSystem, PlatformError } from "effect";
import { DateTime, Effect, Option, Path, Schema } from "effect";
import type { Digest } from "effect/crypto";
import type { BodyProvenance } from "./BodyProvenance.js";
import type { ConceptOutsideRepositoryError } from "./Derivation.js";
import { Derivation } from "./Derivation.js";
import type { GitHistory, GitHistoryError } from "./GitHistory.js";
import { make as makeHistory } from "./GitHistory.js";
import type { RepositoryConfigRefusedError } from "./RepositoryGit.js";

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

/** What `lint`'s walk stops at: the first concept git cannot place in a repository. */
const OUTSIDE_GIT = Symbol("outside-git");

/**
 * Tier 2 for a bundle, with the raw services: every concept on that tier, in order. The first `NotARepositoryError` ends
 * the walk with `[]`: a bundle outside git has nothing to derive for any concept still on this tier (S-8). Tier 1 is not
 * touched by it.
 */
const gitFindings = (bundle: LoadedBundle, severity: DiagnosticSeverity) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const diagnostics: Array<Diagnostic> = [];
		for (const [, concept] of bundle.concepts) {
			if (!onGitTier(concept)) continue;
			const file = path.join(bundle.root, concept.path);
			const found = yield* gitFinding(concept, severity, Derivation.generatedAt({ file })).pipe(
				Effect.catchTag("NotARepositoryError", () => Effect.succeed(OUTSIDE_GIT)),
			);
			if (found === OUTSIDE_GIT) return [];
			if (found !== undefined) diagnostics.push(found);
		}
		return diagnostics as ReadonlyArray<Diagnostic>;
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
 * Tier 2 for one document, served `GitFacts`: the same judgement as {@link gitFindings} makes for it, with every git and
 * disk answer asked of the service (which keeps it for the repository's revision). A document outside git answers `[]`,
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
 * The tier-2 walk returns no tier-2 findings the moment a `NotARepositoryError`
 * surfaces: a bundle outside git has nothing to derive for any concept still
 * on tier 2, so the first occurrence short-circuits the whole walk, not just
 * the concept that triggered it (S-8). Tier-1 findings are never lost to it:
 * `lint` is `bodyCheck`'s findings for every concept followed by `gitCheck`'s,
 * so in a bundle outside git the tier-1 findings are still reported (before this
 * split, the short circuit returned `[]` and threw them away). Ranges at the `generated.at` value
 * (phase 4 decision 2) via `DiagnosticRange.forFrontmatterPath`; omitted
 * (`Diagnostic.range` is `Schema.optionalKey`) when the concept's document has
 * no frontmatter block at all.
 *
 * `Provenance.lint` is total over severity (S-28, amending Judge note 3):
 * when `OkfitConfig.severityFor(config, "generated-at-drift")` resolves to
 * `"off"`, it returns `[]` before any per-concept work and before any git
 * call, so it is safe to call at any severity and never needs to cast
 * `"off"` away. `validate/run.ts` (the CLI) still gates on `"off"` before
 * calling at all; the two agree by construction (both skip the walk).
 *
 * A third, optional options argument carries `skipGitTier`: when `true`, a
 * concept that falls through to tier 2 (no body digest recorded) is
 * skipped entirely -- no `Derivation.generatedAt` call, no
 * git spawn at all -- while tier 1 still runs, unaffected, for every
 * concept that DOES carry a digest. This is a runtime skip, not a
 * type-level narrowing: the R channel still lists `Git | GitHistory` even
 * when every call happens to skip them, since the type describes what the
 * function CAN require, not what one particular call ends up using.
 * Defaults to `false`, so every existing caller keeps its current
 * behavior unchanged.
 *
 * The two tiers are also registered as checks of the engine, `Provenance.bodyCheck` (memoized, one
 * document) and `Provenance.gitCheck` (opaque, the whole bundle); `lint` runs the same two for the callers that
 * do not go through the engine.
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
	 * `GitFacts`. Memoized and declaring `requires: ["git"]`: it reruns for a document when the document's text or the
	 * repository's `HEAD` or index moved, runs on a `full` event only (a keystroke keeps its last result) and spawns git
	 * once per question per revision. A document outside git answers `[]`, with no diagnostic.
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
		requires: ["git"],
		reads: { document: Facts.Document },
		run: ({ root, values: { document } }) =>
			document.concept === undefined ? Effect.succeed([]) : gitFindingOf(root, document.concept, DEFAULT_SEVERITY),
	});

	static readonly lint: (
		bundle: LoadedBundle,
		config: OkfitConfig,
		options?: { readonly skipGitTier?: boolean },
	) => Effect.Effect<
		ReadonlyArray<Diagnostic>,
		| GitHistoryError
		| GitCommandError
		| UnknownRefError
		| ConceptOutsideRepositoryError
		| RepositoryConfigRefusedError
		| PlatformError.PlatformError,
		Git | GitHistory | FileSystem.FileSystem | Path.Path | Digest.Digest
	> = Effect.fn("Provenance.lint")(function* (
		bundle: LoadedBundle,
		config: OkfitConfig,
		options?: { readonly skipGitTier?: boolean },
	) {
		// S-28: total over severity -- off returns [] before any git call, so
		// `severity` below is never "off" and needs no cast.
		const severity = OkfitConfig.severityFor(config, "generated-at-drift");
		if (severity === "off") return [];
		const tierOne: Array<Diagnostic> = [];
		for (const [, concept] of bundle.concepts) {
			const found = yield* bodyFinding(concept, severity);
			if (found !== undefined) tierOne.push(found);
		}
		if (options?.skipGitTier === true) return tierOne;
		return [...tierOne, ...(yield* gitFindings(bundle, severity))];
	});
}
