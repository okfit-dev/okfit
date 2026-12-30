import type { GitCommandError, UnknownRefError } from "@effected/git";
import type { DiagnosticSeverity, GitFactsShape, LoadedConcept } from "@okfit/core";
import { Diagnostic, DiagnosticRange } from "@okfit/core";
import type { PlatformError } from "effect";
import { Effect } from "effect";
import type { RepositoryConfigRefusedError } from "../provenance/RepositoryGit.js";
import type { PathOps, ResourceLocation } from "./repository.js";
import { isDescriptor, resourceValuesOf } from "./resources.js";

type State = "tracked" | "ignored" | "untracked";

/** The members of git the classification asks: the kit's `Git` has them, and so does the engine's `GitFacts`. */
type ClassifyGit = Pick<GitFactsShape, "submoduleStatus" | "lsFiles" | "checkIgnore">;

/** The entries one `Git.lsFiles` answers. */
type IndexEntries = Effect.Success<ReturnType<ClassifyGit["lsFiles"]>>;

const trackedByIndex = new WeakMap<IndexEntries, ReadonlySet<string>>();

/**
 * Every path an index lists and every directory above one: what is tracked. Built once for each answer of git. The engine
 * serves one answer to every document that cites a file, and an index can hold tens of thousands of paths.
 */
const trackedPaths = (entries: IndexEntries): ReadonlySet<string> => {
	const known = trackedByIndex.get(entries);
	if (known !== undefined) return known;
	const tracked = new Set<string>();
	for (const { path } of entries) {
		tracked.add(path);
		// A directory already there has its own parents there too.
		for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
			const directory = path.slice(0, at);
			if (tracked.has(directory)) break;
			tracked.add(directory);
		}
	}
	trackedByIndex.set(entries, tracked);
	return tracked;
};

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
		const tracked = trackedPaths(entries.value);
		const notTracked: Array<string> = [];
		for (const rel of own) {
			if (tracked.has(rel)) result.set(rel, "tracked");
			else notTracked.push(rel);
		}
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

/** The severities {@link untrackedFindings} reports at: the config's, or `error` for a check the runner re-severities. */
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
	/**
	 * Where a named reference ended up, for a value that is a descriptor: `found` for a file the consumer's own repository
	 * holds, `missing` for any other. Absent, a named reference is skipped.
	 */
	readonly locateReference?: (value: string) => Effect.Effect<ResourceLocation, PlatformError.PlatformError>;
}

/**
 * The `resource-ignored` and `resource-untracked` findings of one concept, for the `untracked` check: its literal `resource`
 * values that exist on disk. A named reference is a descriptor and is skipped (a file under another repository is judged
 * there, not here). The classification asks for the whole index (one answer per repository and git revision, shared by
 * every document). A document with nothing on disk to cite asks git nothing, and one outside a repository answers `[]`.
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
		const { git, realPath, locate, locateReference } = ports;
		const targets: Array<{
			readonly value: string;
			readonly fieldPath: ReadonlyArray<string | number>;
			readonly real: string;
		}> = [];
		for (const { value, path: fieldPath } of resourceValuesOf(concept)) {
			// A descriptor is a URL, a scope or a glob, or a named reference: only the last is a file, and only when the caller says where.
			const located = isDescriptor(value) ? locateReference?.(value) : locate(value);
			if (located === undefined) continue;
			const location = yield* located;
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
