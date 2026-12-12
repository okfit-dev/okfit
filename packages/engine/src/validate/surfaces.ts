import { GlobPattern } from "@effected/glob";
import { descend } from "@effected/walker";
import type { DiagnosticSeverity, DiskMatchOptions, LoadedBundle, LoadedConcept, OkfitConfig } from "@okfit/core";
import { Diagnostic, DiagnosticRange, OkfitConfig as OkfitConfigNS } from "@okfit/core";
import { SURFACE_TYPE } from "@okfit/profiles";
import type { PlatformError } from "effect";
import { Effect, FileSystem, Path, Result } from "effect";
import type { PathOps } from "./repository.js";
import { outsideProjectDiagnostic, withinRoot } from "./repository.js";
import { GLOB_RE } from "./resources.js";

/** The compiled patterns kept, so one pattern value answers every document that writes it and `DiskFacts` keeps its matches. */
const compiled = new Map<string, ReturnType<typeof GlobPattern.compileResult>>();
const COMPILED_CAP = 512;

/**
 * `GlobPattern.compileResult(rest)`, kept by its source: `DiskFacts.matches` keeps an answer per pattern value, so a
 * pattern compiled once per call would be asked afresh every time. The cache is bounded (a source comes from document text).
 */
const compiledOnce = (rest: string) => {
	const held = compiled.get(rest);
	if (held !== undefined) return held;
	if (compiled.size >= COMPILED_CAP) compiled.clear();
	const made = GlobPattern.compileResult(rest);
	compiled.set(rest, made);
	return made;
};

/**
 * The file system reads {@link surfaceFindings} makes: `FileSystem` and `descend`'s, or the engine's `DiskFacts`'.
 *
 * @internal
 */
export interface SurfaceDisk {
	readonly realPath: (target: string) => Effect.Effect<string, PlatformError.PlatformError>;
	readonly matches: (pattern: GlobPattern, options: DiskMatchOptions) => Effect.Effect<ReadonlyArray<string>, unknown>;
}

/** The severities {@link surfaceFindings} reports at: the lint's own, or `error` for a check the runner re-severities. */
export interface SurfaceSeverities {
	readonly unmatched: DiagnosticSeverity | "off";
	readonly outside: DiagnosticSeverity | "off";
}

/**
 * The `surface-unmatched` and `resource-outside-project` findings of one concept: the body of {@link lintSurfaces}
 * for a concept, and of the `surfaces` check. Nothing but a Surface whose `resource` is a glob reports.
 *
 * @internal
 */
export const surfaceFindings = (
	concept: LoadedConcept,
	site: { readonly root: string; readonly projectRoot: string; readonly path: PathOps; readonly disk: SurfaceDisk },
	severities: SurfaceSeverities,
): Effect.Effect<ReadonlyArray<Diagnostic>> =>
	Effect.gen(function* () {
		const { root, projectRoot, path, disk } = site;
		const { unmatched: severity, outside: outsideSeverity } = severities;
		if (concept.frontmatter.type !== SURFACE_TYPE) return [];
		const resource = concept.frontmatter.resource;
		if (resource === undefined || !GLOB_RE.test(resource)) return [];
		// Split on the resource as written, not on the resolved absolute path:
		// a metacharacter in the bundle root's own path must not move the split.
		// A leading `/` anchors at the bundle root (OKF 0.3 section 3.2), as a literal repository resource does.
		const rooted = resource.startsWith("/");
		const written = (rooted ? resource.slice(1) : resource).split("/");
		const firstGlob = written.findIndex((segment) => GLOB_RE.test(segment));
		if (firstGlob < 0) return [];
		const prefix = path.resolve(root, rooted ? "" : path.dirname(concept.path), ...written.slice(0, firstGlob));
		const outside = (): ReadonlyArray<Diagnostic> =>
			outsideSeverity === "off" ? [] : [outsideProjectDiagnostic(concept, resource, ["resource"], outsideSeverity)];
		// A prefix outside the project root is reported as `resource-outside-project` and never reaches the disk.
		if (!withinRoot(projectRoot, prefix, path)) return outside();
		const restSegments = written.slice(firstGlob);
		const rest = restSegments.join("/");
		let problem: string | undefined;
		// `descend` reads only directories a match can lie in, never enters a symlinked directory, and treats
		// a symlinked base as empty, so the prefix is resolved first; that real path must stay inside the
		// project, or a link under it that points out would be walked.
		const real = yield* disk.realPath(prefix).pipe(Effect.orElseSucceed(() => undefined));
		if (real === undefined) {
			problem = "";
		} else {
			const realProject = yield* disk.realPath(projectRoot).pipe(Effect.orElseSucceed(() => projectRoot));
			if (!withinRoot(realProject, real, path)) return outside();
			const pattern = compiledOnce(rest);
			if (Result.isFailure(pattern)) {
				problem = `: ${pattern.failure.message}`;
			} else {
				// `node_modules` stays pruned unless the pattern names it.
				const matches = yield* disk
					.matches(pattern.success, {
						cwd: real,
						match: "any",
						prune: restSegments.some((segment) => segment.includes("node_modules")) ? [] : ["node_modules"],
						onUnreadable: "skip",
					})
					.pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
				if (matches.length === 0) problem = "";
			}
		}
		if (problem === undefined || severity === "off") return [];
		const range = DiagnosticRange.forFrontmatterPath(concept.document, ["resource"]);
		return [
			Diagnostic.make({
				file: concept.path,
				code: "surface-unmatched",
				severity,
				message: `Surface resource "${resource}" matches nothing under ${path.relative(root, prefix) || "."}${problem}`,
				...(range === undefined ? {} : { range }),
			}),
		];
	});

/**
 * A Surface's `resource` glob matches nothing on disk. Only concepts of type
 * `Surface` whose `resource` contains a glob metacharacter are checked; a
 * literal `resource` is `lintResources`'s concern (`source-resource-missing`).
 * The pattern is split, as written, at its first metacharacter segment into a
 * static `prefix` (resolved against the concept's directory) and a `rest`; the
 * `prefix` directory is walked only as deep as `rest` can match (unbounded with
 * `**`, skipping `node_modules` and dot-directories `rest` does not name) and
 * `rest` is matched against the entries. A missing or unreadable `prefix` (for
 * example a file), an empty match, or a `rest` that fails to compile all count
 * as unmatched, and report a warning (a brand-new monorepo legitimately has no
 * packages yet), ranged at the `["resource"]` frontmatter value. Total over
 * severity (mirrors `lintResources`): returns `[]`, touching neither
 * `FileSystem` nor `Path`, the moment
 * `OkfitConfig.severityFor(config, "surface-unmatched")` is `"off"`.
 *
 * @public
 */
export const lintSurfaces = (
	bundle: LoadedBundle,
	config: OkfitConfig,
	projectRoot: string,
): Effect.Effect<ReadonlyArray<Diagnostic>, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const severities = {
			unmatched: OkfitConfigNS.severityFor(config, "surface-unmatched"),
			outside: OkfitConfigNS.severityFor(config, "resource-outside-project"),
		};
		if (severities.unmatched === "off" && severities.outside === "off") return [];
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const disk: SurfaceDisk = {
			realPath: (target) => fs.realPath(target),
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
