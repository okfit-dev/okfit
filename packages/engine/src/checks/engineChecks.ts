import type { AnyCheck, DiskFactsShape, GitFactsShape } from "@okfit/core";
import { Check, DiskFacts, Facts, GitFacts, OkfVersion, SecretFacts } from "@okfit/core";
import { Effect, Path } from "effect";
import { readCited } from "../cited/files.js";
import { changedFinding, hasChanged, recordedDigest, recordsDigests } from "../cited/signal.js";
import { Trust } from "../provenance/Trust.js";
import { secretFindings } from "../secrets/findings.js";
import type { ReferenceContext, ReferenceResolution } from "../validate/references.js";
import {
	locateOwnReferenceOn,
	referenceDiskOf,
	referenceFindings,
	referenceValuesIn,
	resolveReferenceOn,
	undeclaredRenders,
} from "../validate/references.js";
import type { ResourceDisk } from "../validate/repository.js";
import { locateResourceOn } from "../validate/repository.js";
import { resourceFindings } from "../validate/resources.js";
import type { SurfaceDisk } from "../validate/surfaces.js";
import { patternCache, surfaceFindings } from "../validate/surfaces.js";
import { untrackedFindings } from "../validate/untracked.js";
import { EngineFacts } from "./engineFacts.js";

/** The reads of resources a lookup makes, from the disk the engine serves. */
const resourceDiskOf = (disk: DiskFactsShape): ResourceDisk => ({ realPath: disk.realPath, lstat: disk.lstat });

/** The surface disk of each engine's `DiskFacts`: one per disk, so its compiled patterns live and die with the engine. */
const surfaceDisks = new WeakMap<object, SurfaceDisk>();

/** @internal */
export const surfaceDiskOf = (disk: Pick<DiskFactsShape, "realPath" | "matches">): SurfaceDisk => {
	const held = surfaceDisks.get(disk);
	if (held !== undefined) return held;
	const made: SurfaceDisk = { realPath: disk.realPath, matches: disk.matches, compile: patternCache() };
	surfaceDisks.set(disk, made);
	return made;
};

/**
 * A project root of nothing names no directory, and `path.resolve("", x)` would take the working directory for it: a
 * lint that judges a file by where it lies in the project says nothing, as it cannot say what is inside it.
 */
const NO_PROJECT = (projectRoot: string): boolean => projectRoot === "";

/** Every finding a check gives is an `error`: the runner re-severities it by code (and drops an `off` one). */
const AT = "error" as const;

/** The severities the `references` check reports at. */
const REFERENCES_AT = { undeclared: AT, "not-mounted": AT, missing: AT, "local-only": AT } as const;

/** The context of a bundle that declares no references. */
const NO_REFERENCES: ReferenceContext = {
	references: new Map(),
	loaded: new Map(),
	localOnly: new Set(),
	declaredIn: "project",
};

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
				if (concept === undefined || NO_PROJECT(projectRoot)) return [];
				const path = yield* Path.Path;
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
				if (concept === undefined || NO_PROJECT(projectRoot)) return [];
				const path = yield* Path.Path;
				const disk = surfaceDiskOf(yield* DiskFacts);
				return yield* surfaceFindings(concept, { root, projectRoot, path, disk }, { unmatched: AT, outside: AT });
			}),
	}),
	/**
	 * `resource-ignored` and `resource-untracked` for the literal `resource` values that exist on disk but would not in a
	 * clean checkout. Asks git, so it runs on a `full` event only and keeps its last result through a keystroke; a work-tree
	 * answer is kept per disk revision too, hence both. A file behind a named reference is judged as any other when its root
	 * is in the consumer's own repository (`ReferenceRoot.own`); one behind a reference into a declared checkout belongs
	 * to that checkout's repository and is skipped. It reads only the roots its document cites (`CitedReferences`), so a
	 * moved reference moves it for the documents that cite it. A bundle outside git answers `[]`.
	 */
	untracked: Check.make({
		id: "untracked",
		codes: ["resource-ignored", "resource-untracked"],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		requires: ["git", "disk"],
		reads: {
			document: Facts.Document,
			projectRoot: EngineFacts.ProjectRoot,
			declared: Facts.DeclaredVersion,
			cited: EngineFacts.CitedReferences,
		},
		run: ({ root, values: { document, projectRoot, declared, cited } }) =>
			Effect.gen(function* () {
				const concept = document.concept;
				if (concept === undefined || NO_PROJECT(projectRoot)) return [];
				const path = yield* Path.Path;
				const git: GitFactsShape = yield* GitFacts;
				const disk = yield* DiskFacts;
				const resourceDisk = resourceDiskOf(disk);
				const referenceDisk = referenceDiskOf(disk);
				// Only what the document cites: no loaded bundle, so a reference into one is a file here, as it is on disk.
				const context: ReferenceContext = {
					references: cited,
					loaded: new Map(),
					localOnly: new Set(),
					declaredIn: "project",
				};
				const legacyFallbacks = OkfVersion.allowsLegacyFallbacks(declared);
				return yield* untrackedFindings(
					concept,
					{ root, path },
					{
						git,
						realPath: disk.realPath,
						locate: (value) =>
							locateResourceOn(resourceDisk, path, { root, legacyFallbacks, from: concept.path, value, projectRoot }),
						locateReference: (value) =>
							locateOwnReferenceOn({ ...referenceDisk, realPath: disk.realPath }, path, context, value),
					},
					{ ignored: AT, untracked: AT },
				);
			}),
	}),
	/**
	 * The four `reference-*` codes for one document's named references, against the context the set step committed. In a
	 * bundle with no context, or one that declares no references, a value with a colon may be anything and is left alone,
	 * except a Publication's render source: the profile's orphan finding leaves one of that shape to this check, so it is
	 * `reference-undeclared` here unless the bundle's own config declares the name (a run given no context cannot resolve it).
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
			declared: EngineFacts.DeclaredReferences,
		},
		run: ({ values: { document, targets, types, context, declared } }) =>
			Effect.gen(function* () {
				const concept = document.concept;
				if (concept === undefined) return [];
				if (context === undefined || context.references.size === 0) {
					return yield* referenceFindings(
						undeclaredRenders(concept, types, targets),
						context ?? NO_REFERENCES,
						REFERENCES_AT,
						(value) => {
							const text = value.trim();
							const name = text.slice(0, text.indexOf(":"));
							return Effect.succeed<ReferenceResolution>(
								declared.includes(name) ? { _tag: "none" } : { _tag: "undeclared", name },
							);
						},
					);
				}
				const path = yield* Path.Path;
				const disk = referenceDiskOf(yield* DiskFacts);
				return yield* referenceFindings(referenceValuesIn(concept, types, targets), context, REFERENCES_AT, (value) =>
					resolveReferenceOn(disk, path, context, value),
				);
			}),
	}),
	/**
	 * `resource-changed` for the cited files of one document whose digest is not the one its human verification recorded.
	 * It looks at a value only when the verification recorded it, and at nothing when that verification no longer covers the
	 * concept's own text, which `verified-drift` says. It reads files, so a keystroke never runs it (`onEdit`), and a file two
	 * documents cite is read once for each `full` event. A file with no digest gives no finding: not checked is not changed.
	 */
	citedCode: Check.make({
		id: "cited-code",
		codes: ["resource-changed"],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		requires: ["disk"],
		onEdit: "skip",
		reads: {
			document: Facts.Document,
			actors: Facts.Actors,
			projectRoot: EngineFacts.ProjectRoot,
			declared: Facts.DeclaredVersion,
			references: EngineFacts.CitedReferences,
			scope: EngineFacts.CitedScope,
		},
		run: ({ root, values: { document, actors, projectRoot, declared, references, scope } }) =>
			Effect.gen(function* () {
				const concept = document.concept;
				if (concept === undefined || !recordsDigests(concept)) return [];
				const verified = yield* Trust.standing(concept, actors?.humans ?? []);
				if (verified === undefined) return [];
				const legacyFallbacks = OkfVersion.allowsLegacyFallbacks(declared);
				const files = yield* readCited(
					yield* DiskFacts,
					yield* Path.Path,
					{ root, projectRoot, legacyFallbacks, references, scope },
					concept,
					(value) => recordedDigest(concept, value) !== undefined,
				);
				return files
					.filter((file) => hasChanged(concept, file))
					.map((file) => changedFinding(concept, verified, file, AT));
			}),
	}),
	/**
	 * The secrets in one Markdown file, concept or not, as the project's scanner finds them: one finding for each place, with
	 * the rule's id and never the value. It asks the scanner alone, which reads only the text, so it runs on a keystroke. A
	 * scan that did not finish is a finding too: the file never reads as clean. A bundle with no scanner gives none here; the
	 * bundle's `SecretsStatus` says so.
	 */
	secrets: Check.make({
		id: "secrets",
		codes: ["secret-detected"],
		source: "core.lint",
		scope: "document",
		status: "implemented",
		kind: "memoized",
		requires: ["secrets"],
		reads: { read: EngineFacts.FileText },
		run: ({ file = "", values: { read } }) =>
			Effect.gen(function* () {
				if (!("text" in read)) return [];
				const secrets = yield* SecretFacts;
				return secretFindings(file, yield* secrets.scan(file, read.text), AT);
			}),
	}),
} as const;

/**
 * The checks of this file, in registration order: resources, untracked, then surfaces, references, cited-code and secrets, which breaks a tie
 * between findings of one code and file.
 *
 * @internal
 */
export const ENGINE_CHECKS: ReadonlyArray<AnyCheck> = [
	EngineChecks.resources,
	EngineChecks.untracked,
	EngineChecks.surfaces,
	EngineChecks.references,
	EngineChecks.citedCode,
	EngineChecks.secrets,
];
