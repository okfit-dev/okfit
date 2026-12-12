import type { Git, GitCommandError, UnknownRefError } from "@effected/git";
import type { BundleLoadError, Diagnostic, LoadedBundle } from "@okfit/core";
import { OkfitConfig as OkfitConfigNS, Validate, isLintCode } from "@okfit/core";
import type {
	ConceptOutsideRepositoryError,
	GitHistory,
	GitHistoryError,
	ProfileDiagnostic,
	RepositoryConfigRefusedError,
} from "@okfit/profiles";
import { Provenance, Publications, Trust } from "@okfit/profiles";
import type { FileSystem, Path, PlatformError } from "effect";
import { Effect, Option } from "effect";
import type { Digest } from "effect/crypto";
import { migrationFindings } from "../migrate/findings.js";
import { readMarkdownSources } from "../move/sources.js";
import { hasLegacyKeyNames, keyRenamesFor } from "../sync/legacyKeys.js";
import { lintReferences } from "./references.js";
import { lintResources } from "./resources.js";
import type { RunOptions, RunResult } from "./run.js";
import { lintSurfaces } from "./surfaces.js";
import { lintUntrackedResources } from "./untracked.js";

/**
 * What the coarse step needs: the run's options with the bundle already read, and the two skips the engine's tier maps
 * onto, for the lints that are not registered checks.
 *
 * @internal
 */
export interface CoarseOptions extends Omit<RunOptions, "tier" | "disabledChecks"> {
	/** The bundle the engine read; the coarse step loads nothing. */
	readonly bundle: LoadedBundle;
	/** Skip `Provenance.lint`'s git tier (the `edit` tier). */
	readonly skipProvenance?: boolean;
	/** Skip the git-backed untracked-resource lint (the `edit` tier). */
	readonly skipUntracked?: boolean;
	/**
	 * Codes the engine runs as registered checks: the coarse step leaves their rules out and, when `generated-at-drift`
	 * is among them, does not call `Provenance.lint`.
	 */
	readonly moved?: ReadonlySet<string>;
}

/** The `Validate.run` span's name attribute: a bundle name is an id, never a path, and a run without one records none. */
const bundleNameAttribute = (name: string | undefined): Record<string, string> =>
	name === undefined ? {} : { "okfit.bundle.name": name };

/**
 * What the engine's step still computes itself: the conformance tier, the profile check, the trust signals, the legacy
 * key names, the migration report, and every lint that is not a registered check (all of them but the codes in
 * `options.moved`). The engine adds what its checks report to this; it is the part of a validation that is not a check
 * yet.
 *
 * `Provenance.lint` runs unless `generated-at-drift` is `off` or moved, and with `skipProvenance` only its tier 1 (the
 * recorded body digest) runs, so no git command is made. The other lints each gate themselves on their own severity;
 * the untracked-resource lint, which needs git, is skipped by `skipProvenance` and by `skipUntracked`.
 *
 * @internal
 */
export const coarseRun = (
	options: CoarseOptions,
): Effect.Effect<
	RunResult,
	| BundleLoadError
	| GitHistoryError
	| GitCommandError
	| UnknownRefError
	| ConceptOutsideRepositoryError
	| RepositoryConfigRefusedError
	| PlatformError.PlatformError,
	FileSystem.FileSystem | Path.Path | Git | GitHistory | Digest.Digest
> =>
	Effect.gen(function* () {
		const { bundle } = options;
		const moved = options.moved ?? new Set<string>();
		const skip = new Set([...moved].filter(isLintCode));
		/**
		 * One of the engine's own lints, not run at all when every code it reports is a check's. A lint whose codes are only
		 * partly moved runs whole: a code it shares with another lint (`resource-outside-project` is both `resources`' and
		 * `surfaces`') is a check's only when the lint's own check is registered, and a lint's check always covers all of its
		 * codes, so what a partly moved lint reports is never a registered check's.
		 */
		const lintUnlessMoved = <E, R>(
			codes: ReadonlyArray<string>,
			lint: Effect.Effect<ReadonlyArray<Diagnostic>, E, R>,
		): Effect.Effect<ReadonlyArray<Diagnostic>, E, R> =>
			codes.every((code) => moved.has(code)) ? Effect.succeed([]) : lint;
		const report = Validate.all(bundle, options.config, {
			now: options.now,
			...(skip.size === 0 ? {} : { skip }),
			...(options.configPath === undefined ? {} : { configPath: options.configPath }),
		});
		const profileDiagnostics = Option.match(options.profile, {
			onNone: (): ReadonlyArray<ProfileDiagnostic> => [],
			onSome: (profile) => profile.check(bundle),
		});
		const severity = OkfitConfigNS.severityFor(options.config, "generated-at-drift");
		const provenance =
			severity === "off" || options.moved?.has("generated-at-drift") === true
				? []
				: yield* Provenance.lint(bundle, options.config, { skipGitTier: options.skipProvenance === true });
		const signals = yield* Trust.signals(bundle, options.config, options.now);
		const drift = yield* lintUnlessMoved(["verified-drift"], Trust.lint(bundle, options.config, options.now, signals));
		const resources = yield* lintUnlessMoved(
			["source-resource-missing", "resource-outside-project"],
			lintResources(bundle, options.config, options.projectRoot),
		);
		// #279: git-backed, so --skip-provenance (the edit-time hook path) skips it.
		const untracked =
			options.skipProvenance === true || options.skipUntracked === true
				? []
				: yield* lintUnlessMoved(
						["resource-ignored", "resource-untracked"],
						lintUntrackedResources(bundle, options.config, options.projectRoot),
					);
		// Publication lints are software-project's; any other profile (or none)
		// may declare its own `Publication` type with different semantics.
		const publications = Option.exists(options.profile, (profile) => profile.name === "software-project")
			? yield* lintUnlessMoved(["publication-drift", "publication-orphan"], Publications.lint(bundle, options.config))
			: [];
		const surfaces = yield* lintUnlessMoved(
			["surface-unmatched", "resource-outside-project"],
			lintSurfaces(bundle, options.config, options.projectRoot),
		);
		const references =
			options.references === undefined
				? []
				: yield* lintUnlessMoved(
						["reference-undeclared", "reference-not-mounted", "reference-missing", "reference-local-only"],
						lintReferences(bundle, options.config, options.references),
					);
		const markdown =
			options.target === undefined
				? { sources: [], escaped: [] }
				: yield* readMarkdownSources(bundle, { reserved: true });
		const renames = keyRenamesFor(options.config);
		const legacyKeys = [...bundle.concepts]
			.filter(([, concept]) => hasLegacyKeyNames(concept, renames))
			.map(([id]) => id as string)
			.sort();
		return {
			bundle,
			legacyKeys,
			report: {
				...report,
				lint: [
					...report.lint,
					...provenance,
					...drift,
					...resources,
					...untracked,
					...publications,
					...surfaces,
					...references,
				],
			},
			profileDiagnostics,
			signals,
			migration:
				options.target === undefined
					? []
					: migrationFindings(bundle, options.config, options.target, markdown.sources, markdown.escaped),
		};
	}).pipe(
		Effect.tap((result) =>
			Effect.annotateCurrentSpan({
				"okfit.documents.count": result.bundle.concepts.size,
				"okfit.diagnostics.count":
					result.report.conformance.length + result.report.lint.length + result.profileDiagnostics.length,
			}),
		),
		Effect.withSpan("Validate.run", {
			attributes: bundleNameAttribute(options.bundleName ?? options.config.bundle?.name),
		}),
	);
