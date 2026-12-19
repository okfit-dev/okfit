import { GlobPattern } from "@effected/glob";
import type { DiagnosticSeverity, DiskMatchOptions, LoadedConcept } from "@okfit/core";
import { Diagnostic, DiagnosticRange } from "@okfit/core";
import { SURFACE_TYPE } from "@okfit/profiles";
import type { PlatformError } from "effect";
import { Effect, Result } from "effect";
import type { PathOps } from "./repository.js";
import { outsideProjectDiagnostic, withinRoot } from "./repository.js";
import { GLOB_RE } from "./resources.js";

/** The most compiled patterns one cache holds: a source comes from document text, so the cache is bounded. */
const COMPILED_CAP = 512;

type Compiled = ReturnType<typeof GlobPattern.compileResult>;

/**
 * A cache of `GlobPattern.compileResult(rest)` kept by its source: `DiskFacts.matches` keeps an answer per pattern value,
 * so a pattern compiled once per call would be asked afresh every time. One cache belongs to one disk (one engine), so
 * two engines never share a pattern value or each other's cap.
 *
 * @internal
 */
export const patternCache = (): ((rest: string) => Compiled) => {
	const compiled = new Map<string, Compiled>();
	return (rest) => {
		const held = compiled.get(rest);
		if (held !== undefined) return held;
		if (compiled.size >= COMPILED_CAP) compiled.clear();
		const made = GlobPattern.compileResult(rest);
		compiled.set(rest, made);
		return made;
	};
};

/**
 * The file system reads {@link surfaceFindings} makes: `FileSystem` and `descend`'s, or the engine's `DiskFacts`'.
 *
 * @internal
 */
export interface SurfaceDisk {
	readonly realPath: (target: string) => Effect.Effect<string, PlatformError.PlatformError>;
	readonly matches: (pattern: GlobPattern, options: DiskMatchOptions) => Effect.Effect<ReadonlyArray<string>, unknown>;
	/** The compiled pattern of a glob's source: the one value per source, for as long as this disk is the one asked. */
	readonly compile: (rest: string) => Compiled;
}

/** The severities {@link surfaceFindings} reports at: the config's, or `error` for a check the runner re-severities. */
export interface SurfaceSeverities {
	readonly unmatched: DiagnosticSeverity | "off";
	readonly outside: DiagnosticSeverity | "off";
}

/**
 * The `surface-unmatched` and `resource-outside-project` findings of one concept: the body of the `surfaces` check.
 * Nothing but a Surface whose `resource` is a glob reports.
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
			const pattern = disk.compile(rest);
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
