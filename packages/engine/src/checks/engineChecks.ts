import * as nodePath from "node:path";
import type { AnyCheck, DiskFactsShape, GitFactsShape } from "@okfit/core";
import { Check, DiskFacts, Facts, GitFacts, OkfVersion } from "@okfit/core";
import { Effect } from "effect";
import type { ReferenceDisk } from "../validate/references.js";
import { referenceFindings, referenceValuesIn, resolveReferenceOn } from "../validate/references.js";
import type { PathOps, ResourceDisk } from "../validate/repository.js";
import { locateResourceOn, realOrAbsentOn } from "../validate/repository.js";
import { resourceFindings } from "../validate/resources.js";
import type { SurfaceDisk } from "../validate/surfaces.js";
import { surfaceFindings } from "../validate/surfaces.js";
import { untrackedFindings } from "../validate/untracked.js";
import { EngineFacts } from "./engineFacts.js";

/**
 * The path operations a check uses: the platform's own, as the `Path` service the engine provides is. A registered check
 * cannot require the service, and the lookups they share with the lints take either.
 */
const path: PathOps = nodePath;

/** The reads of resources a lookup makes, from the disk the engine serves. */
const resourceDiskOf = (disk: DiskFactsShape): ResourceDisk => ({ realPath: disk.realPath, lstat: disk.lstat });

const referenceDiskOf = (disk: DiskFactsShape): ReferenceDisk => ({
	realOrAbsent: (target) => realOrAbsentOn(disk, target),
	confinedReal: disk.confinedReal,
	exists: disk.exists,
});

const surfaceDiskOf = (disk: DiskFactsShape): SurfaceDisk => ({ realPath: disk.realPath, matches: disk.matches });

/** Every finding a check gives is an `error`: the runner re-severities it by code (and drops an `off` one). */
const AT = "error" as const;

/**
 * The engine's own lints as checks, one per lint of `validate/`: the bodies are the lints' (`resourceFindings`,
 * `surfaceFindings`, `untrackedFindings`, `referenceFindings`), shared, so the two cannot drift. Each is memoized and
 * document-scope; each declares the outside state it asks, so a keystroke reruns `resources` and `surfaces` for the
 * edited document alone and never runs `untracked`, which asks git.
 *
 * @internal
 */
export const EngineChecks = {
	/**
	 * `source-resource-missing` and `resource-outside-project` for one document's literal `resource` values. Asks the disk
	 * (through the overlay) only, and rereads it on every `full` event.
	 */
	resources: Check.make({
		id: "resources",
		codes: ["source-resource-missing", "resource-outside-project"],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		requires: ["disk"],
		reads: { document: Facts.Document, projectRoot: EngineFacts.ProjectRoot, declared: Facts.DeclaredVersion },
		run: ({ root, values: { document, projectRoot, declared } }) =>
			Effect.gen(function* () {
				const concept = document.concept;
				if (concept === undefined) return [];
				const disk = resourceDiskOf(yield* DiskFacts);
				const legacyFallbacks = OkfVersion.allowsLegacyFallbacks(declared);
				return yield* resourceFindings(concept, { missing: AT, outside: AT }, (value) =>
					locateResourceOn(disk, path, { root, legacyFallbacks, from: concept.path, value, projectRoot }),
				);
			}),
	}),
	/**
	 * `surface-unmatched` and `resource-outside-project` for a Surface whose `resource` is a glob: the matches are asked of
	 * the disk, which keeps them for the `full` event.
	 */
	surfaces: Check.make({
		id: "surfaces",
		codes: ["surface-unmatched", "resource-outside-project"],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		requires: ["disk"],
		reads: { document: Facts.Document, projectRoot: EngineFacts.ProjectRoot },
		run: ({ root, values: { document, projectRoot } }) =>
			Effect.gen(function* () {
				const concept = document.concept;
				if (concept === undefined) return [];
				const disk = surfaceDiskOf(yield* DiskFacts);
				return yield* surfaceFindings(concept, { root, projectRoot, path, disk }, { unmatched: AT, outside: AT });
			}),
	}),
	/**
	 * `resource-ignored` and `resource-untracked` for the literal `resource` values that exist on disk but would not in a
	 * clean checkout. Asks git, so it runs on a `full` event only and keeps its last result through a keystroke; a work-tree
	 * answer is kept per disk revision too, hence both. A named reference is not judged (the check reads no reference
	 * context, as the lint is run without one), and a bundle outside git answers `[]`.
	 */
	untracked: Check.make({
		id: "untracked",
		codes: ["resource-ignored", "resource-untracked"],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		requires: ["git", "disk"],
		reads: { document: Facts.Document, projectRoot: EngineFacts.ProjectRoot, declared: Facts.DeclaredVersion },
		run: ({ root, values: { document, projectRoot, declared } }) =>
			Effect.gen(function* () {
				const concept = document.concept;
				if (concept === undefined) return [];
				const git: GitFactsShape = yield* GitFacts;
				const disk = yield* DiskFacts;
				const resourceDisk = resourceDiskOf(disk);
				const legacyFallbacks = OkfVersion.allowsLegacyFallbacks(declared);
				return yield* untrackedFindings(
					concept,
					{ root, path },
					{
						git,
						realPath: disk.realPath,
						locate: (value) =>
							locateResourceOn(resourceDisk, path, { root, legacyFallbacks, from: concept.path, value, projectRoot }),
					},
					{ ignored: AT, untracked: AT },
				);
			}),
	}),
	/**
	 * The four `reference-*` codes for one document's named references, against the context the set step committed. A
	 * bundle with no context, or one that declares no references, answers `[]`.
	 */
	references: Check.make({
		id: "references",
		codes: ["reference-undeclared", "reference-not-mounted", "reference-missing", "reference-local-only"],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		requires: ["disk"],
		reads: {
			document: Facts.Document,
			targets: Facts.LinkTargets,
			types: Facts.TypeRules,
			context: EngineFacts.References,
		},
		run: ({ values: { document, targets, types, context } }) =>
			Effect.gen(function* () {
				const concept = document.concept;
				if (concept === undefined || context === undefined || context.references.size === 0) return [];
				const disk = referenceDiskOf(yield* DiskFacts);
				return yield* referenceFindings(
					referenceValuesIn(concept, types, targets),
					context,
					{ undeclared: AT, "not-mounted": AT, missing: AT, "local-only": AT },
					(value) => resolveReferenceOn(disk, path, context, value),
				);
			}),
	}),
} as const;

/**
 * The checks of this file, in registration order: the order of the lints in the coarse step (resources, untracked, then
 * surfaces and references), which breaks a tie between findings of one code and file.
 *
 * @internal
 */
export const ENGINE_CHECKS: ReadonlyArray<AnyCheck> = [
	EngineChecks.resources,
	EngineChecks.untracked,
	EngineChecks.surfaces,
	EngineChecks.references,
];
