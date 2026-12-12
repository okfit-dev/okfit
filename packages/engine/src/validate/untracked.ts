import type { GitCommandError, UnknownRefError } from "@effected/git";
import { Git } from "@effected/git";
import type { DiagnosticSeverity, GitFactsShape, LoadedBundle, LoadedConcept, OkfitConfig } from "@okfit/core";
import { Diagnostic, DiagnosticRange, OkfitConfig as OkfitConfigNS } from "@okfit/core";
import type { RepositoryConfigRefusedError } from "@okfit/profiles";
import { inBundleRepository } from "@okfit/profiles";
import type { PlatformError } from "effect";
import { Effect, FileSystem, Option, Path } from "effect";
import type { ReferenceContext } from "./references.js";
import { resolveReference } from "./references.js";
import type { PathOps, ResourceLocation } from "./repository.js";
import { locateResource } from "./repository.js";
import { isDescriptor, resourceValuesOf } from "./resources.js";

type State = "tracked" | "ignored" | "untracked";

/** The members of git the classification asks: the kit's `Git` has them, and so does the engine's `GitFacts`. */
type ClassifyGit = Pick<GitFactsShape, "submoduleStatus" | "lsFiles" | "checkIgnore">;

/**
 * Classifies repo-relative paths (all existing on disk) against ONE repository (`whole`: from the whole index, not a pathspec):
 * a path inside a registered submodule is delegated to that submodule's own
 * index (recursing for nested submodules); the submodule path itself is
 * tracked (it is a gitlink); everything else costs one `Git.lsFiles` and at
 * most one `Git.checkIgnore` for the whole batch. A directory is tracked when
 * the index lists at least one file under it. A submodule that cannot be
 * queried counts as tracked, since the superproject tracks the submodule path
 * itself.
 */
const classify = (
	git: ClassifyGit,
	repoRoot: string,
	rels: ReadonlyArray<string>,
	join: (...parts: Array<string>) => string,
	whole: boolean,
): Effect.Effect<Map<string, State>, never> =>
	Effect.gen(function* () {
		const result = new Map<string, State>();
		const submodules = yield* git.submoduleStatus(repoRoot).pipe(Effect.orElseSucceed(() => []));
		const own: Array<string> = [];
		const nested = new Map<string, Array<string>>();
		for (const rel of rels) {
			const sub = submodules.find((entry) => rel === entry.path || rel.startsWith(`${entry.path}/`));
			if (sub === undefined) {
				own.push(rel);
			} else if (rel === sub.path) {
				result.set(rel, "tracked");
			} else {
				const bucket = nested.get(sub.path) ?? [];
				bucket.push(rel);
				nested.set(sub.path, bucket);
			}
		}
		for (const [subPath, bucket] of nested) {
			const inner = yield* classify(
				git,
				join(repoRoot, subPath),
				bucket.map((rel) => rel.slice(subPath.length + 1)),
				join,
				whole,
			);
			for (const rel of bucket) result.set(rel, inner.get(rel.slice(subPath.length + 1)) ?? "tracked");
		}
		if (own.length === 0) return result;
		// A failed query means we cannot prove anything: report nothing rather than guess.
		// `whole` asks for the whole index, one answer a registered check shares across its documents; the judgement below
		// reads the same entries either way.
		const entries = yield* git.lsFiles(repoRoot, whole ? {} : { pathspec: own }).pipe(Effect.option);
		if (entries._tag === "None") {
			for (const rel of own) result.set(rel, "tracked");
			return result;
		}
		const indexed = entries.value.map((entry) => entry.path);
		const notTracked = own.filter((rel) => !indexed.some((p) => p === rel || p.startsWith(`${rel}/`)));
		for (const rel of own) if (!notTracked.includes(rel)) result.set(rel, "tracked");
		if (notTracked.length === 0) return result;
		const ignored = yield* git.checkIgnore(repoRoot, notTracked).pipe(Effect.option);
		const ignoredSet = new Set(ignored._tag === "Some" ? ignored.value : []);
		for (const rel of notTracked) result.set(rel, ignoredSet.has(rel) ? "ignored" : "untracked");
		return result;
	});

/** The posix path of `real` under the repository's real top level, or `undefined` when it is not strictly inside it. */
const repoRelative = (path: PathOps, topReal: string, real: string): string | undefined => {
	const rel = path.relative(topReal, real);
	return rel === "" || rel.startsWith("..") || path.isAbsolute(rel) ? undefined : rel.split(path.sep).join("/");
};

/** The severities {@link untrackedFindings} reports at: the lint's own, or `error` for a check the runner re-severities. */
export interface UntrackedSeverities {
	readonly ignored: DiagnosticSeverity | "off";
	readonly untracked: DiagnosticSeverity | "off";
}

/** The finding for one cited path in `state`, or `undefined` for a tracked one or a code that is `off`. */
const untrackedDiagnostic = (
	concept: LoadedConcept,
	value: string,
	fieldPath: ReadonlyArray<string | number>,
	state: State,
	severities: UntrackedSeverities,
): Diagnostic | undefined => {
	if (state === "tracked") return undefined;
	const severity = state === "ignored" ? severities.ignored : severities.untracked;
	if (severity === "off") return undefined;
	const range = DiagnosticRange.forFrontmatterPath(concept.document, fieldPath);
	return Diagnostic.make({
		file: concept.path,
		code: state === "ignored" ? "resource-ignored" : "resource-untracked",
		severity,
		message:
			state === "ignored"
				? `Resource "${value}" exists locally but is gitignored, so other checkouts will not have it; restate the reasoning in the concept instead of citing it`
				: `Resource "${value}" exists locally but is not tracked by git yet; add it to the index or stop citing it`,
		...(range === undefined ? {} : { range }),
	});
};

/**
 * What {@link untrackedFindings} reads: git as the engine serves it (`GitFacts`), the real path of a directory, and where
 * a cited value ended up.
 *
 * @internal
 */
export interface UntrackedPorts {
	readonly git: Pick<GitFactsShape, "repoRoot" | "submoduleStatus" | "lsFiles" | "checkIgnore">;
	readonly realPath: (target: string) => Effect.Effect<string, PlatformError.PlatformError>;
	readonly locate: (value: string) => Effect.Effect<ResourceLocation>;
}

/**
 * The `resource-ignored` and `resource-untracked` findings of one concept: the same judgement as
 * {@link lintUntrackedResources} makes for its literal `resource` values, for the `untracked` check. A named reference is
 * a descriptor and is skipped, as it is when the lint is given no references. The classification asks for the whole index
 * (one answer per repository and git revision, shared by every document) where the lint passes the pathspec of its batch.
 * A document with nothing on disk to cite asks git nothing, and one outside a repository answers `[]`.
 *
 * @internal
 */
export const untrackedFindings = (
	concept: LoadedConcept,
	site: { readonly root: string; readonly path: PathOps },
	ports: UntrackedPorts,
	severities: UntrackedSeverities,
): Effect.Effect<
	ReadonlyArray<Diagnostic>,
	PlatformError.PlatformError | GitCommandError | UnknownRefError | RepositoryConfigRefusedError
> =>
	Effect.gen(function* () {
		const { git, realPath, locate } = ports;
		const targets: Array<{
			readonly value: string;
			readonly fieldPath: ReadonlyArray<string | number>;
			readonly real: string;
		}> = [];
		for (const { value, path: fieldPath } of resourceValuesOf(concept)) {
			if (isDescriptor(value)) continue;
			const location = yield* locate(value);
			if (location._tag === "found") targets.push({ value, fieldPath, real: location.real });
		}
		if (targets.length === 0) return [];
		const top = yield* git
			.repoRoot(yield* realPath(site.root))
			.pipe(Effect.catchTag("NotARepositoryError", () => Effect.succeed(undefined)));
		if (top === undefined) return [];
		const topReal = yield* realPath(top);
		const rels = [...new Set(targets.flatMap((target) => repoRelative(site.path, topReal, target.real) ?? []))];
		if (rels.length === 0) return [];
		const states = yield* classify(git, topReal, rels, (...parts) => site.path.join(...parts), true);
		const diagnostics: Array<Diagnostic> = [];
		for (const target of targets) {
			const rel = repoRelative(site.path, topReal, target.real);
			const state = rel === undefined ? "tracked" : (states.get(rel) ?? "tracked");
			const found = untrackedDiagnostic(concept, target.value, target.fieldPath, state, severities);
			if (found !== undefined) diagnostics.push(found);
		}
		return diagnostics;
	});

/**
 * Issue #279: a `resource` or `sources[].resource` literal path that exists on
 * disk but would not exist in a clean checkout. `resource-ignored` flags a
 * gitignored file; `resource-untracked` flags a file git does not track yet
 * (never raised once the file is staged, since the index lists it). Scope is
 * the literal `resource` / `sources[].resource` values `lintResources` walks:
 * descriptors and globs are skipped, and a missing file stays
 * `source-resource-missing`'s. A bundle outside a git repository is skipped,
 * as is everything when both codes are `off` (no filesystem or git access).
 * The git queries are batched: one `lsFiles` and at most one `checkIgnore` per
 * repository, with submodules resolved against their own index.
 *
 * With a `references` context it also judges a named reference (`kit:src/a.ts`) that resolves to a file under a
 * present root, asking git from the file's own directory because the root is usually another repository. A reference
 * that is absent, missing or leads out of its root never reaches git.
 *
 * Every git query runs in `@effected/git`'s untrusted mode (the bundle, or a referenced file, can sit in a declared
 * checkout whose own `.git/config` is not trusted), with `reuse: "scope"`: the whole lint shares one discovery per
 * repository. A config key the kit cannot pass as `-c` (one holding `=`) is neutralised, so the lint works there too.
 *
 * @public
 */
export const lintUntrackedResources = (
	bundle: LoadedBundle,
	config: OkfitConfig,
	projectRoot: string,
	references?: ReferenceContext,
): Effect.Effect<
	ReadonlyArray<Diagnostic>,
	PlatformError.PlatformError | GitCommandError | UnknownRefError | RepositoryConfigRefusedError,
	FileSystem.FileSystem | Path.Path | Git
> =>
	Effect.gen(function* () {
		const ignoredSeverity = OkfitConfigNS.severityFor(config, "resource-ignored");
		const untrackedSeverity = OkfitConfigNS.severityFor(config, "resource-untracked");
		if (ignoredSeverity === "off" && untrackedSeverity === "off") return [];
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const git = yield* Git;

		// Existing literal targets first: no git spawn unless there is something to check.
		const targets: Array<{
			readonly concept: LoadedConcept;
			readonly value: string;
			readonly fieldPath: ReadonlyArray<string | number>;
			readonly real: string;
			/** The directory git is asked from: the bundle root, or a referenced file's own directory. */
			readonly anchor: string;
		}> = [];
		for (const [, concept] of bundle.concepts) {
			for (const { value, path: fieldPath } of resourceValuesOf(concept)) {
				if (isDescriptor(value)) {
					// A named reference to a file under a present root: judged where that file lives.
					if (references === undefined) continue;
					const resolution = yield* resolveReference(references, value);
					if (
						resolution._tag !== "file" ||
						Option.exists(resolution.root.local, (root) => root === resolution.absolute)
					)
						continue;
					const real = yield* fs.realPath(resolution.absolute).pipe(Effect.orElseSucceed(() => undefined));
					if (real !== undefined) targets.push({ concept, value, fieldPath, real, anchor: path.dirname(real) });
					continue;
				}
				// A value (or a symlink under it) leaving the project root is never stat'ed and never reaches git;
				// `lintResources` reports it, so this lint stays silent and one value gets one report.
				const location = yield* locateResource({ bundle, concept, value, projectRoot });
				if (location._tag === "found")
					targets.push({ concept, value, fieldPath, real: location.real, anchor: bundle.root });
			}
		}
		if (targets.length === 0) return [];

		// One repository per anchor directory: the bundle's own, and each referenced checkout's.
		const topOf = new Map<string, string | undefined>();
		for (const anchor of new Set(targets.map((target) => target.anchor))) {
			const top = yield* git
				.repoRoot(yield* fs.realPath(anchor))
				.pipe(Effect.catchTag("NotARepositoryError", () => Effect.succeed(undefined)));
			topOf.set(anchor, top === undefined ? undefined : yield* fs.realPath(top));
		}

		const relOf = (topReal: string, real: string) => repoRelative(path, topReal, real);
		const statesOf = new Map<string, Map<string, State>>();
		for (const topReal of new Set([...topOf.values()].flatMap((top) => top ?? []))) {
			const rels = [
				...new Set(targets.flatMap((t) => (topOf.get(t.anchor) === topReal ? (relOf(topReal, t.real) ?? []) : []))),
			];
			if (rels.length > 0)
				statesOf.set(topReal, yield* classify(git, topReal, rels, (...parts) => path.join(...parts), false));
		}

		const diagnostics: Array<Diagnostic> = [];
		for (const target of targets) {
			const topReal = topOf.get(target.anchor);
			if (topReal === undefined) continue;
			const rel = relOf(topReal, target.real);
			const state = rel === undefined ? "tracked" : (statesOf.get(topReal)?.get(rel) ?? "tracked");
			if (state === "tracked") continue;
			const found = untrackedDiagnostic(target.concept, target.value, target.fieldPath, state, {
				ignored: ignoredSeverity,
				untracked: untrackedSeverity,
			});
			if (found !== undefined) diagnostics.push(found);
		}
		return diagnostics;
	}).pipe(inBundleRepository);
