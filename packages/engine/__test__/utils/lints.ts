import { Git } from "@effected/git";
import { descend } from "@effected/walker";
import type { Diagnostic, LoadedBundle } from "@okfit/core";
import { OkfitConfig } from "@okfit/core";
import type { PlatformError } from "effect";
import { Effect, FileSystem, Path } from "effect";
import { inBundleRepository } from "../../src/provenance/RepositoryGit.js";
import type { ReferenceContext } from "../../src/validate/references.js";
import {
	locateOwnReferenceOn,
	referenceFindings,
	referenceValues,
	resolveReference,
} from "../../src/validate/references.js";
import { confinedReal, locateResource, realOrAbsent } from "../../src/validate/repository.js";
import { resourceFindings } from "../../src/validate/resources.js";
import type { SurfaceDisk } from "../../src/validate/surfaces.js";
import { patternCache, surfaceFindings } from "../../src/validate/surfaces.js";
import { untrackedFindings } from "../../src/validate/untracked.js";

// The engine's own lints, run over a whole hand-made bundle the way the registered checks run them over each document:
// the findings of each concept in bundle order, at the severity the config gives each code, and nothing when every code the
// lint reports is `off`. The lints are checks of the engine now (`ENGINE_CHECKS`); these give the tests that build a bundle
// and a project root by hand (some of them nowhere on disk) a way to ask one lint a question without an engine.

/** `resourceFindings` for every concept of `bundle`, with `projectRoot` the repository the values are judged inside. */
export const lintResources = (
	bundle: LoadedBundle,
	config: OkfitConfig,
	projectRoot: string,
): Effect.Effect<ReadonlyArray<Diagnostic>, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const severities = {
			missing: OkfitConfig.severityFor(config, "source-resource-missing"),
			outside: OkfitConfig.severityFor(config, "resource-outside-project"),
		};
		if (severities.missing === "off" && severities.outside === "off") return [];
		const diagnostics: Array<Diagnostic> = [];
		for (const [, concept] of bundle.concepts) {
			diagnostics.push(
				...(yield* resourceFindings(concept, severities, (value) =>
					locateResource({ bundle, concept, value, projectRoot }),
				)),
			);
		}
		return diagnostics;
	});

/** `surfaceFindings` for every concept of `bundle`, over the real `FileSystem`. */
export const lintSurfaces = (
	bundle: LoadedBundle,
	config: OkfitConfig,
	projectRoot: string,
): Effect.Effect<ReadonlyArray<Diagnostic>, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const severities = {
			unmatched: OkfitConfig.severityFor(config, "surface-unmatched"),
			outside: OkfitConfig.severityFor(config, "resource-outside-project"),
		};
		if (severities.unmatched === "off" && severities.outside === "off") return [];
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const disk: SurfaceDisk = {
			realPath: (target) => fs.realPath(target),
			compile: patternCache(),
			matches: (pattern, options) =>
				descend(pattern, options).pipe(
					Effect.provideService(FileSystem.FileSystem, fs),
					Effect.provideService(Path.Path, path),
				),
		};
		const diagnostics: Array<Diagnostic> = [];
		for (const [, concept] of bundle.concepts) {
			diagnostics.push(
				...(yield* surfaceFindings(concept, { root: bundle.root, projectRoot, path, disk }, severities)),
			);
		}
		return diagnostics;
	});

/**
 * `untrackedFindings` for every concept of `bundle`, over the real `Git` and `FileSystem`, in the bundle's repository's
 * trust scope. A named reference is skipped unless `context` says where its roots are: then a file under a root in the
 * consumer's own repository is judged as the check judges it.
 */
export const lintUntrackedResources = (
	bundle: LoadedBundle,
	config: OkfitConfig,
	projectRoot: string,
	context?: ReferenceContext,
) =>
	Effect.gen(function* () {
		const severities = {
			ignored: OkfitConfig.severityFor(config, "resource-ignored"),
			untracked: OkfitConfig.severityFor(config, "resource-untracked"),
		};
		if (severities.ignored === "off" && severities.untracked === "off") return [] as ReadonlyArray<Diagnostic>;
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const git = yield* Git;
		const withServices = <A>(
			effect: Effect.Effect<A, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path>,
		): Effect.Effect<A, PlatformError.PlatformError> =>
			effect.pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.provideService(Path.Path, path));
		const diagnostics: Array<Diagnostic> = [];
		for (const [, concept] of bundle.concepts) {
			diagnostics.push(
				...(yield* untrackedFindings(
					concept,
					{ root: bundle.root, path },
					{
						git,
						realPath: (target) => fs.realPath(target),
						locate: (value) =>
							locateResource({ bundle, concept, value, projectRoot }).pipe(
								Effect.provideService(FileSystem.FileSystem, fs),
								Effect.provideService(Path.Path, path),
							),
						...(context === undefined
							? {}
							: {
									// The check's own body, over the same disk ports `resolveReference` wires.
									locateReference: (value: string) =>
										locateOwnReferenceOn(
											{
												realOrAbsent: (target) => withServices(realOrAbsent(target)),
												confinedReal: (base, candidate) => withServices(confinedReal(base, candidate)),
												exists: (target) => fs.exists(target),
												realPath: (target) => fs.realPath(target),
											},
											path,
											context,
											value,
										),
								}),
					},
					severities,
				)),
			);
		}
		return diagnostics as ReadonlyArray<Diagnostic>;
	}).pipe(inBundleRepository);

/** `referenceFindings` over every reference value of `bundle`; nothing when the bundle declares none or all four codes are `off`. */
export const lintReferences = (
	bundle: LoadedBundle,
	config: OkfitConfig,
	context: ReferenceContext,
): Effect.Effect<ReadonlyArray<Diagnostic>, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const severities = {
			undeclared: OkfitConfig.severityFor(config, "reference-undeclared"),
			"not-mounted": OkfitConfig.severityFor(config, "reference-not-mounted"),
			missing: OkfitConfig.severityFor(config, "reference-missing"),
			"local-only": OkfitConfig.severityFor(config, "reference-local-only"),
		};
		if (context.references.size === 0 || Object.values(severities).every((severity) => severity === "off")) return [];
		return yield* referenceFindings(referenceValues(bundle, config), context, severities, (value) =>
			resolveReference(context, value),
		);
	});
