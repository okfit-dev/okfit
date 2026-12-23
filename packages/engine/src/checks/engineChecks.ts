import type { AnyCheck, DiskFactsShape, GitFactsShape } from "@okfit/core";
import { Check, Diagnostic, DiskFacts, Facts, GitFacts, OkfVersion, SecretFacts } from "@okfit/core";
import { Effect, Path } from "effect";
import type { ReferenceContext, ReferenceDisk, ReferenceResolution } from "../validate/references.js";
import {
	locateOwnReferenceOn,
	referenceFindings,
	referenceValuesIn,
	resolveReferenceOn,
	undeclaredRenders,
} from "../validate/references.js";
import type { ResourceDisk } from "../validate/repository.js";
import { locateResourceOn, realOrAbsentOn } from "../validate/repository.js";
import { resourceFindings } from "../validate/resources.js";
import type { SurfaceDisk } from "../validate/surfaces.js";
import { patternCache, surfaceFindings } from "../validate/surfaces.js";
import { untrackedFindings } from "../validate/untracked.js";
import { EngineFacts } from "./engineFacts.js";

/** The reads of resources a lookup makes, from the disk the engine serves. */
const resourceDiskOf = (disk: DiskFactsShape): ResourceDisk => ({ realPath: disk.realPath, lstat: disk.lstat });

const referenceDiskOf = (disk: DiskFactsShape): ReferenceDisk => ({
	realOrAbsent: (target) => realOrAbsentOn(disk, target),
	confinedReal: disk.confinedReal,
	exists: disk.exists,
});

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

/** What a file the scanner could not finish reports. */
const UNFINISHED =
	"This file was not fully checked for secrets: the scan did not finish (it may be too large, or hold too many findings)";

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
		reads: { markdown: Facts.Markdown },
		run: ({ file = "", values: { markdown } }) =>
			Effect.gen(function* () {
				if (markdown === undefined) return [];
				const secrets = yield* SecretFacts;
				const scan = yield* secrets.scan(file, markdown.text);
				const at = (message: string, range?: Diagnostic["range"]) =>
					Diagnostic.make({
						file,
						code: "secret-detected",
						severity: AT,
						message,
						...(range === undefined ? {} : { range }),
					});
				const found = scan.found.map(({ rule, range }) => at(`Secret detected by rule ${rule}`, range));
				return scan._tag === "Scanned" ? found : [...found, at(UNFINISHED)];
			}),
	}),
} as const;

/**
 * The checks of this file, in registration order: resources, untracked, then surfaces, references and secrets, which breaks a tie
 * between findings of one code and file.
 *
 * @internal
 */
export const ENGINE_CHECKS: ReadonlyArray<AnyCheck> = [
	EngineChecks.resources,
	EngineChecks.untracked,
	EngineChecks.surfaces,
	EngineChecks.references,
	EngineChecks.secrets,
];
