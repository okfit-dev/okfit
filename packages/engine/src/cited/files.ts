import type { DiskFactsShape, LoadedBundle, LoadedConcept } from "@okfit/core";
import { OkfVersion } from "@okfit/core";
import { Effect, Option, Schema } from "effect";
import type { BundleEntry, CitedScope, ReferenceRoot } from "../config/set.js";
import type { ReferenceContext } from "../validate/references.js";
import { referenceDiskOf, resolveReferenceOn } from "../validate/references.js";
import type { PathOps } from "../validate/repository.js";
import { foldedName, locateResourceOn, withinRoot } from "../validate/repository.js";
import type { ResourceValue } from "../validate/resources.js";
import { GLOB_RE, isDescriptor, resourceValuesOf } from "../validate/resources.js";

/** How many files of one concept are read. @internal */
export const MAX_CITED_FILES = 64;

/**
 * The longest value a digest is kept under. It is written as a quoted key on one line, where YAML allows 1024 characters and
 * a quote is written twice.
 */
const MAX_VALUE = 500;

/** Why a cited file has no digest. @public */
export const CitedReason = Schema.Literals([
	"not-present",
	"missing",
	"outside-project",
	"private",
	"too-large",
	"lfs-pointer",
	"not-regular",
	"unreadable",
	"too-long",
	"over-limit",
]);
/** @public */
export type CitedReason = typeof CitedReason.Type;

/** Each {@link CitedReason} in the words a person reads in brackets after the value. @internal */
export const CITED_REASONS: Readonly<Record<CitedReason, string>> = {
	"not-present": "not present here",
	missing: "no such file",
	"outside-project": "outside the project",
	private: "in a private checkout",
	"too-large": "larger than 1 MiB",
	"lfs-pointer": "a Git LFS pointer, not the file it stands for",
	"not-regular": "not a regular file",
	unreadable: "could not be read",
	"too-long": "too long a value to record",
	"over-limit": `past the first ${MAX_CITED_FILES} files the concept cites`,
};

/**
 * What a cited value is resolved against: the bundle, the project it sits in, the references it declares and which
 * directories no digest may be taken from.
 *
 * @internal
 */
export interface CitedSite {
	readonly root: string;
	/** `""` for a bundle in no project: only its named references are then resolved. */
	readonly projectRoot: string;
	readonly legacyFallbacks: boolean;
	readonly references: ReadonlyMap<string, ReferenceRoot>;
	readonly scope: CitedScope | undefined;
}

/** The {@link CitedSite} of a loaded bundle of a set. @internal */
export const citedSiteOf = (entry: BundleEntry, bundle: LoadedBundle): CitedSite => ({
	root: bundle.root,
	projectRoot: entry.projectRoot,
	legacyFallbacks: OkfVersion.legacyFallbacks(bundle),
	references: entry.references,
	scope: entry.citedScope,
});

/** One cited file: the value as the concept writes it, where, and its digest or why there is none. @internal */
export interface CitedFile extends ResourceValue {
	/** The file's real path; only for one that was read. */
	readonly real?: string;
	readonly outcome:
		| { readonly _tag: "Digest"; readonly digest: string }
		| { readonly _tag: "None"; readonly reason: CitedReason };
}

/**
 * Whether `real` lies in one of `directories`, by name whatever the case or the Unicode form, so a file is not outside a
 * directory for being spelled another way.
 *
 * @internal
 */
export const isUnder = (directories: ReadonlyArray<string>, real: string, path: PathOps): boolean =>
	directories.some((directory) => withinRoot(foldedName(directory), foldedName(real), path));

/** Where a value leads: a file to read under a boundary, why it cannot be read, or nothing that counts as a cited file. */
type Target = { readonly boundary: string; readonly real: string } | { readonly reason: CitedReason } | undefined;

/**
 * The files `concept` cites, each value once and in order, with the digest of each. It is the one place a cited value is
 * resolved, judged and read: `okfit verify` records what it answers and the `cited-code` check compares with it, so the two
 * cannot differ.
 *
 * A URL, a glob, a directory, an undeclared name and a file inside a bundle of the set are not cited files, and are left
 * out. A file in a checkout marked private is never read unless the bundle is private too: a digest confirms a guess about
 * the file and shows when it changes. A value `wanted` refuses is not looked at. Nothing here fails: a file that cannot be
 * read is one with no digest.
 *
 * @internal
 */
export const readCited = Effect.fnUntraced(function* (
	disk: DiskFactsShape,
	path: PathOps,
	site: CitedSite,
	concept: LoadedConcept,
	wanted: (value: string) => boolean = () => true,
) {
	const { root, projectRoot, legacyFallbacks, scope = { bundles: [root], withheld: [], managed: [] } } = site;
	const references = referenceDiskOf(disk);
	const context: ReferenceContext = {
		references: site.references,
		loaded: new Map(),
		localOnly: new Set(),
		declaredIn: "project",
	};

	const targetOf = (value: string): Effect.Effect<Target> =>
		Effect.gen(function* () {
			const reference = yield* resolveReferenceOn(references, path, context, value);
			if (reference._tag === "not-mounted") return { reason: "not-present" } as const;
			if (reference._tag === "missing")
				return GLOB_RE.test(reference.path) ? undefined : ({ reason: "missing" } as const);
			if (reference._tag === "file") {
				const boundary = Option.getOrElse(reference.root.local, () => reference.absolute);
				const real = yield* disk.confinedReal(boundary, reference.absolute);
				return Option.isNone(real) ? ({ reason: "unreadable" } as const) : { boundary, real: real.value };
			}
			if (reference._tag !== "none" || isDescriptor(value) || projectRoot === "") return undefined;
			const found = yield* locateResourceOn(disk, path, {
				root,
				legacyFallbacks,
				from: concept.path,
				value,
				projectRoot,
			});
			if (found._tag !== "found") return { reason: found._tag === "outside" ? "outside-project" : "missing" } as const;
			// The lookup takes a file inside the project or inside the bundle: the read is held to the one it is in.
			const inProject = yield* disk.confinedReal(projectRoot, found.real);
			return { boundary: Option.isSome(inProject) ? projectRoot : root, real: found.real };
		}).pipe(Effect.orElseSucceed(() => ({ reason: "unreadable" }) as const));

	const files: Array<CitedFile> = [];
	const seen = new Set<string>();
	for (const cited of resourceValuesOf(concept)) {
		if (seen.has(cited.value) || !wanted(cited.value)) continue;
		seen.add(cited.value);
		const none = (reason: CitedReason) => files.push({ ...cited, outcome: { _tag: "None", reason } });
		const target = yield* targetOf(cited.value);
		if (target === undefined) continue;
		if ("reason" in target) {
			none(target.reason);
			continue;
		}
		const { boundary, real } = target;
		if (isUnder(scope.bundles, real, path)) continue;
		const info = yield* Effect.option(disk.stat(real));
		if (Option.isSome(info) && info.value.type === "Directory") continue;
		if (isUnder(scope.withheld, real, path)) none("private");
		else if (cited.value.length > MAX_VALUE) none("too-long");
		else if (files.length >= MAX_CITED_FILES) none("over-limit");
		else files.push({ ...cited, real, outcome: yield* disk.digest(boundary, real) });
	}
	return files as ReadonlyArray<CitedFile>;
});
