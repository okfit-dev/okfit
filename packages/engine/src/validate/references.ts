import type {
	BundleLoadError,
	ConceptId,
	DiagnosticSeverity,
	DiskFactsShape,
	LinkTargets,
	LoadedBundle,
	LoadedConcept,
	OkfitConfig,
} from "@okfit/core";
import { Bundle, Diagnostic, DiagnosticRange, Graph, Reference } from "@okfit/core";
import { PUBLICATION_TYPE, ProfileKeys, Publications } from "@okfit/profiles";
import type { PlatformError } from "effect";
import { Effect, FileSystem, Option, Path, Result } from "effect";
import type { BundleEntry, BundleSet, ReferenceRoot } from "../config/set.js";
import { belongsToCodeRepository } from "../config/set.js";
import { fieldPaths, locateDestination } from "../move/references.js";
import type { PathOps, ResourceLocation } from "./repository.js";
import { confinedReal, realOrAbsent, realOrAbsentOn, stripSuffix, withinRoot } from "./repository.js";

/**
 * How one value resolved as a named reference (`<name>:<path>`): `none` (not a reference), `undeclared` (a
 * well-formed name the bundle never declared), `not-mounted` (the root is not present here), `missing` (the root is
 * present and the target is not there, or leads out of the root; also the root's own directory absent from a
 * repository that is present, `rootMissing`), `concept` (a concept of a loaded bundle) or `file`
 * (a file, or the root directory itself, under the root).
 *
 * @public
 */
export type ReferenceResolution =
	| { readonly _tag: "none" }
	| { readonly _tag: "undeclared"; readonly name: string }
	| { readonly _tag: "not-mounted"; readonly root: ReferenceRoot }
	| {
			readonly _tag: "missing";
			readonly root: ReferenceRoot;
			readonly path: string;
			/** The root's own directory is absent from a repository that is present here (a typo in `[references.<n>] path`). */
			readonly rootMissing?: true;
	  }
	| { readonly _tag: "concept"; readonly bundle: string; readonly id: string; readonly absolute: string }
	| { readonly _tag: "file"; readonly root: ReferenceRoot; readonly absolute: string };

/**
 * What a bundle's references can resolve against. Built by `runSet` for each bundle of a set; a standalone run
 * passes the bundle's own reference roots and no loaded bundles.
 *
 * @public
 */
export interface ReferenceContext {
	/** The roots the bundle's own config declares, by name. */
	readonly references: ReadonlyMap<string, ReferenceRoot>;
	/** Loaded bundles of the set, by absolute root; empty in a standalone run. */
	readonly loaded: ReadonlyMap<string, { readonly name: string; readonly bundle: LoadedBundle }>;
	/** Names of bundles declared only in the local config. */
	readonly localOnly: ReadonlySet<string>;
	/** Where the referencing bundle was declared; only a committed one is advised about a local-only target. */
	readonly declaredIn: "project" | "local";
}

/**
 * The concept a confined target is, in a loaded bundle: matched by the lexical path first, then by real path
 * against the bundle root's own real path, so a bundle reached through a symlinked checkout path is still found.
 * The loaded roots are bundle roots okfit already reads; resolving their real path touches nothing new.
 */
const conceptAt = (
	disk: ReferenceDisk,
	path: PathOps,
	context: ReferenceContext,
	absolute: string,
	real: string,
): Effect.Effect<Extract<ReferenceResolution, { _tag: "concept" }> | undefined, PlatformError.PlatformError> =>
	Effect.gen(function* () {
		for (const [root, { name, bundle }] of context.loaded) {
			let inside: string | undefined;
			let from = root;
			if (withinRoot(root, absolute, path)) inside = absolute;
			else {
				const realRoot = yield* disk.realOrAbsent(root);
				if (Option.isSome(realRoot) && withinRoot(realRoot.value, real, path)) {
					inside = real;
					from = realRoot.value;
				}
			}
			if (inside === undefined) continue;
			const rel = path.relative(from, inside).split(path.sep).join("/");
			if (!rel.endsWith(".md")) continue;
			const id = rel.slice(0, -3);
			if (bundle.concepts.has(id as ConceptId)) return { _tag: "concept", bundle: name, id, absolute } as const;
		}
		return undefined;
	});

/**
 * The file system reads {@link resolveReferenceOn} makes: `FileSystem`'s (with the confinement helpers), or the
 * engine's `DiskFacts`'.
 *
 * @internal
 */
export interface ReferenceDisk {
	/** The real path, or `None` when the path is absent; any other failure propagates. */
	readonly realOrAbsent: (target: string) => Effect.Effect<Option.Option<string>, PlatformError.PlatformError>;
	/** The real path of `candidate` when it stays inside `base`'s real path, else `None`. */
	readonly confinedReal: (
		base: string,
		candidate: string,
	) => Effect.Effect<Option.Option<string>, PlatformError.PlatformError>;
	readonly exists: (target: string) => Effect.Effect<boolean, PlatformError.PlatformError>;
}

/** The reads of a reference's resolution, from the disk the engine serves. @internal */
export const referenceDiskOf = (disk: DiskFactsShape): ReferenceDisk => ({
	realOrAbsent: (target) => realOrAbsentOn(disk, target),
	confinedReal: disk.confinedReal,
	exists: disk.exists,
});

/**
 * Resolves one written value as a named reference.
 *
 * @remarks
 * A name is interpreted only when `context.references` declares it. The path is always relative to the root: a leading
 * `/` is stripped, a `#fragment` or `?query` dropped, and the written `.md` extension is part of it. A path that
 * climbs out of the root, or whose real path leaves it through a link, is `missing`, and the escaped target is never
 * stat'ed, read or passed to git: the lexical check runs before any disk access, and `confineReal` is the one real-path
 * resolution that decides containment. An empty path names the root directory itself (`file`, or `not-mounted` when
 * the root is absent). `undeclared` needs at least one declared reference and the shape `<valid-name>:<path>`, so
 * `C:\x`, URLs and `mailto:` addresses are `none`.
 *
 * @public
 */
export const resolveReference = (
	context: ReferenceContext,
	value: string,
): Effect.Effect<ReferenceResolution, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const withServices = <A>(
			effect: Effect.Effect<A, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path>,
		): Effect.Effect<A, PlatformError.PlatformError> =>
			effect.pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.provideService(Path.Path, path));
		return yield* resolveReferenceOn(
			{
				realOrAbsent: (target) => withServices(realOrAbsent(target)),
				confinedReal: (base, candidate) => withServices(confinedReal(base, candidate)),
				exists: (target) => fs.exists(target),
			},
			path,
			context,
			value,
		);
	});

/**
 * {@link resolveReference} over the reads a caller gives it: the one resolution the registered check and the cross-bundle graph share.
 *
 * @internal
 */
export const resolveReferenceOn = (
	disk: ReferenceDisk,
	path: PathOps,
	context: ReferenceContext,
	value: string,
): Effect.Effect<ReferenceResolution, PlatformError.PlatformError> =>
	Effect.gen(function* () {
		const text = value.trim();
		const parsed = Reference.parse(text, new Set(context.references.keys()));
		if (Option.isNone(parsed)) {
			const colon = text.indexOf(":");
			const name = colon < 0 ? "" : text.slice(0, colon);
			return context.references.size > 0 && Reference.isValidName(name) && !text.slice(colon + 1).startsWith("//")
				? ({ _tag: "undeclared", name } as const)
				: ({ _tag: "none" } as const);
		}
		const root = context.references.get(parsed.value.name);
		if (root === undefined) return { _tag: "none" } as const;
		if (Option.isNone(root.local)) {
			return root.missing
				? ({ _tag: "missing", root, path: stripSuffix(parsed.value.path), rootMissing: true } as const)
				: ({ _tag: "not-mounted", root } as const);
		}
		const base = root.local.value;
		const written = stripSuffix(parsed.value.path).replace(/^\/+/, "");
		const missing = { _tag: "missing", root, path: written } as const;
		// The root is the one directory this may stat, and it is where the references of this root start.
		if (Option.isNone(yield* disk.realOrAbsent(base))) return { _tag: "not-mounted", root } as const;
		const absolute = path.resolve(base, written);
		if (absolute === base) return { _tag: "file", root, absolute: base } as const;
		// Lexical first: a path that climbs out of the root never reaches the disk.
		if (!withinRoot(base, absolute, path)) return missing;
		// Then the real path decides containment; a link out of the root, or one that cannot be resolved, is missing.
		const confined = yield* disk.confinedReal(base, absolute);
		if (Option.isNone(confined)) return missing;
		const real = confined.value;
		if (!(yield* disk.exists(real))) return missing;
		return (yield* conceptAt(disk, path, context, absolute, real)) ?? ({ _tag: "file", root, absolute } as const);
	});

/**
 * The absolute path of the file `value` names as a named reference, when it names one under a root in the consumer's own
 * repository (`ReferenceRoot.own`): the files the `untracked` check judges. `None` for anything else: not a reference,
 * undeclared, not mounted, missing, or a root in a declared checkout, whose files belong to another repository.
 *
 * @internal
 */
export const ownReferenceFileOn = (
	disk: ReferenceDisk,
	path: PathOps,
	context: ReferenceContext,
	value: string,
): Effect.Effect<Option.Option<string>, PlatformError.PlatformError> =>
	Effect.map(resolveReferenceOn(disk, path, context, value), (resolution) =>
		resolution._tag === "file" && resolution.root.own === true ? Option.some(resolution.absolute) : Option.none(),
	);

/**
 * Where the file {@link ownReferenceFileOn} finds ended up, as the `untracked` check wants it: `found` with its absolute
 * and real path, `missing` for anything else (not one of the consumer's own files, or a path whose real path cannot be
 * had). The check and the test helper that runs its body both call this, so the two cannot drift.
 *
 * @internal
 */
export const locateOwnReferenceOn = (
	disk: ReferenceDisk & { readonly realPath: (target: string) => Effect.Effect<string, PlatformError.PlatformError> },
	path: PathOps,
	context: ReferenceContext,
	value: string,
): Effect.Effect<ResourceLocation, PlatformError.PlatformError> =>
	ownReferenceFileOn(disk, path, context, value).pipe(
		Effect.flatMap(
			Option.match({
				onNone: () => Effect.succeed<ResourceLocation>({ _tag: "missing" }),
				onSome: (absolute) =>
					disk.realPath(absolute).pipe(
						Effect.map((real): ResourceLocation => ({ _tag: "found", absolute, real })),
						Effect.catch(() => Effect.succeed<ResourceLocation>({ _tag: "missing" })),
					),
			}),
		),
	);

const CODES = {
	undeclared: "reference-undeclared",
	"not-mounted": "reference-not-mounted",
	missing: "reference-missing",
	"local-only": "reference-local-only",
} as const;

/** The diagnostic one resolution calls for, or `undefined` when it calls for none or its code is `off`. */
const diagnosticFor = (
	context: ReferenceContext,
	severities: Readonly<Record<keyof typeof CODES, DiagnosticSeverity | "off">>,
	file: string,
	value: string,
	resolution: ReferenceResolution,
	range: DiagnosticRange | undefined,
): Diagnostic | undefined => {
	const make = (code: (typeof CODES)[keyof typeof CODES], severity: DiagnosticSeverity | "off", message: string) =>
		severity === "off"
			? undefined
			: Diagnostic.make({ file, code, severity, message, ...(range === undefined ? {} : { range }) });
	switch (resolution._tag) {
		case "undeclared":
			return make(
				CODES.undeclared,
				severities.undeclared,
				`Reference "${value}" names "${resolution.name}", which is not declared under [references]; declare it or write the value as a plain path`,
			);
		case "not-mounted":
			return make(
				CODES["not-mounted"],
				severities["not-mounted"],
				resolution.root.unreadable === true
					? `Reference "${value}" was not checked: the path "${resolution.root.path}" of "${resolution.root.name}" cannot be read in ${resolution.root.repo}, so it is treated as not mounted`
					: resolution.root.escapes === true
						? `Reference "${value}" was not checked: the path "${resolution.root.path}" of "${resolution.root.name}" is a link that leaves ${resolution.root.repo}, so nothing under it is read`
						: `Reference "${value}" was not checked: "${resolution.root.name}" (${resolution.root.repo}) is not present here`,
			);
		case "missing":
			if (resolution.rootMissing === true) {
				return make(
					CODES.missing,
					severities.missing,
					`Reference "${value}" was not checked: the directory "${resolution.root.path}" of "${resolution.root.name}" was not found in ${resolution.root.repo}`,
				);
			}
			return make(
				CODES.missing,
				severities.missing,
				`Reference "${value}" does not exist under "${resolution.root.name}" (${resolution.root.repo}${resolution.root.path === "" ? "" : `, ${resolution.root.path}`})`,
			);
		case "concept":
			return context.declaredIn === "project" && context.localOnly.has(resolution.bundle)
				? make(
						CODES["local-only"],
						severities["local-only"],
						`Reference "${value}" names bundle "${resolution.bundle}", which only your local config declares; a committed bundle that names it leaks it`,
					)
				: undefined;
		default:
			return undefined;
	}
};

/**
 * One value of a bundle that may be a named reference: where it is written (`file`, a bundle-relative path), its text
 * and its range.
 *
 * @public
 */
export interface ReferenceValue {
	readonly file: string;
	readonly value: string;
	readonly range: DiagnosticRange | undefined;
}

/**
 * The values of one concept that may be a named reference, in the order {@link referenceValues} gives them: `resource`,
 * `sources[].resource` and every path field its type declares, then the destination of each body link that is not a
 * bundle path. `resolvesAs` says what a link destination resolves as (`Graph.resolve`'s tag): the bundle's, or the one
 * `Graph.resolveIn` gives over its link targets, which is the same answer.
 *
 * @internal
 */
export const referenceValuesOf = (
	concept: LoadedConcept,
	config: { readonly types?: OkfitConfig["types"] | undefined },
	resolvesAs: (from: string, url: string) => string,
): ReadonlyArray<ReferenceValue> => {
	const values: Array<ReferenceValue> = [];
	for (const field of fieldPaths(concept, config)) {
		values.push({
			file: concept.path,
			value: field.value,
			range: DiagnosticRange.forFrontmatterPath(concept.document, field.path),
		});
	}
	const source = concept.document.source;
	for (const link of concept.document.links) {
		const { node } = link;
		if (link.url === undefined || (node.type !== "link" && node.type !== "image" && node.type !== "definition"))
			continue;
		const kind = resolvesAs(concept.path, link.url);
		if (kind !== "url" && kind !== "external") continue;
		const { start, end } = node.position;
		const at = locateDestination(source, node, link.url);
		const range =
			at < 0
				? DiagnosticRange.fromDocument(concept.document, start.offset, end.offset - start.offset)
				: DiagnosticRange.fromDocument(concept.document, start.offset + at, link.url.length);
		values.push({ file: concept.path, value: link.url, range });
	}
	return values;
};

/**
 * Every value of `bundle` that may be a named reference, in file order: `resource`, `sources[].resource` and every path
 * field the bundle's type declares (the same enumeration `okfit mv` rewrites), then the destination of each body link
 * that is not a bundle path (a link the graph resolves as `url` or `external`; core classifies `kit:x` as a URL).
 * The one enumeration behind the `references` check and the cross-bundle graph. With `concepts`, only those of the bundle
 * are read, for a caller that asks about one of them.
 *
 * @public
 */
export const referenceValues = (
	bundle: LoadedBundle,
	config: OkfitConfig,
	concepts: Iterable<LoadedConcept> = bundle.concepts.values(),
): ReadonlyArray<ReferenceValue> =>
	[...concepts].flatMap((concept) =>
		referenceValuesOf(concept, config, (from, url) => Graph.resolve(bundle, from, url)._tag),
	);

/**
 * The same enumeration for one concept over the link targets of its bundle: what the `references` check reads.
 *
 * @internal
 */
export const referenceValuesIn = (
	concept: LoadedConcept,
	config: { readonly types?: OkfitConfig["types"] | undefined },
	targets: LinkTargets,
): ReadonlyArray<ReferenceValue> =>
	referenceValuesOf(concept, config, (from, url) => Graph.resolveIn(targets, from, url)._tag);

/**
 * The loaded bundles of a set a reference may land in: every present one from {@link loadSet}, or only those a
 * validation needs.
 *
 * @public
 */
export interface LoadedSet {
	/** Loaded bundles by absolute root. */
	readonly loaded: ReadonlyMap<string, { readonly name: string; readonly bundle: LoadedBundle }>;
	/** Names of bundles declared only in the local config. */
	readonly localOnly: ReadonlySet<string>;
	/** The mounted code repositories' bundles that could not be read, which are passed over; absent when none was. */
	readonly unread?: ReadonlyArray<{ readonly entry: BundleEntry; readonly error: BundleLoadError }>;
}

/**
 * Loads every present bundle of `set`, selected or not, so references can land in any of them. A bundle that fails to
 * load fails the whole load, as a single bundle does today, but for a mounted code repository's own one: the project cannot
 * repair it, so it is passed over and listed in `unread`, unless `asked` holds it.
 *
 * @public
 */
export const loadSet = (
	set: BundleSet,
	asked: ReadonlyArray<BundleEntry> = [],
): Effect.Effect<LoadedSet, BundleLoadError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const loaded = new Map<string, { readonly name: string; readonly bundle: LoadedBundle }>();
		const unread: Array<{ readonly entry: BundleEntry; readonly error: BundleLoadError }> = [];
		for (const entry of set.bundles) {
			if (entry.state !== "present") continue;
			const bundle = yield* Effect.result(Bundle.load({ root: entry.root }));
			if (Result.isSuccess(bundle)) loaded.set(entry.root, { name: entry.name, bundle: bundle.success });
			else if (asked.includes(entry) || !belongsToCodeRepository(set.projectRoot, entry)) return yield* bundle.failure;
			else unread.push({ entry, error: bundle.failure });
		}
		const localOnly = new Set(set.bundles.filter((entry) => entry.declaredIn === "local").map((entry) => entry.name));
		return { loaded, localOnly, ...(unread.length === 0 ? {} : { unread }) };
	});

/**
 * One present bundle of a set, loaded, or why it could not be.
 *
 * @public
 */
export interface BundleLoad {
	readonly entry: BundleEntry;
	readonly bundle: Result.Result<LoadedBundle, BundleLoadError>;
}

/**
 * Loads every present bundle of `set` on its own, in set order; one that fails to load does not stop the others, as it
 * does {@link loadSet}.
 *
 * @public
 */
export const loadEach = (
	set: BundleSet,
): Effect.Effect<ReadonlyArray<BundleLoad>, never, FileSystem.FileSystem | Path.Path> =>
	Effect.forEach(
		set.bundles.filter((entry) => entry.state === "present"),
		(entry) => Effect.map(Effect.result(Bundle.load({ root: entry.root })), (bundle) => ({ entry, bundle })),
	);

/**
 * What `entry`'s references resolve against in a set: its own declared roots and the bundles `set` holds.
 * The one construction behind the engine's set step and `runSetGraph`.
 *
 * @public
 */
export const referenceContextFor = (entry: BundleEntry, set: LoadedSet): ReferenceContext => ({
	references: entry.references,
	loaded: set.loaded,
	localOnly: set.localOnly,
	declaredIn: entry.declaredIn,
});

/**
 * The concept a reference that resolved to one names, in the bundle of `loaded` that holds it.
 *
 * @internal
 */
export const resolvedConcept = (
	loaded: LoadedSet["loaded"],
	resolution: Extract<ReferenceResolution, { readonly _tag: "concept" }>,
): LoadedConcept | undefined =>
	[...loaded.values()].find((held) => held.name === resolution.bundle)?.bundle.concepts.get(resolution.id as ConceptId);

/** The severities {@link referenceFindings} reports at: the config's, or `error` for a check the runner re-severities. */
export type ReferenceSeverities = Readonly<Record<keyof typeof CODES, DiagnosticSeverity | "off">>;

/**
 * The reference findings of `values`: the body of the `references` check, for a list of values (one bundle's, or one
 * concept's).
 *
 * @internal
 */
export const referenceFindings = <R>(
	values: ReadonlyArray<ReferenceValue>,
	context: ReferenceContext,
	severities: ReferenceSeverities,
	resolve: (value: string) => Effect.Effect<ReferenceResolution, PlatformError.PlatformError, R>,
): Effect.Effect<ReadonlyArray<Diagnostic>, PlatformError.PlatformError, R> =>
	Effect.gen(function* () {
		const diagnostics: Array<Diagnostic> = [];
		for (const found of values) {
			const resolution = yield* resolve(found.value);
			const diagnostic = diagnosticFor(context, severities, found.file, found.value, resolution, found.range);
			if (diagnostic !== undefined) diagnostics.push(diagnostic);
		}
		return diagnostics;
	});

/**
 * The render sources of a Publication that have the shape of a named reference and are no concept of the bundle: the
 * sources the profile's orphan finding leaves to the `references` check. `[]` for any other concept, and for a bundle
 * whose config declares no Publication type.
 *
 * @internal
 */
export const undeclaredRenders = (
	concept: LoadedConcept,
	config: { readonly types?: OkfitConfig["types"] | undefined },
	targets: LinkTargets,
): ReadonlyArray<ReferenceValue> => {
	if (concept.frontmatter.type !== PUBLICATION_TYPE || !Object.hasOwn(config.types ?? {}, PUBLICATION_TYPE)) return [];
	return (Publications.rendersOf(concept) ?? [])
		.filter(
			(entry) =>
				Publications.isNamedSource(entry.path) &&
				!targets.concepts.has(Publications.resolveRef(concept.path, entry.path)),
		)
		.map((entry) => ({
			file: concept.path,
			value: entry.path,
			range: DiagnosticRange.forFrontmatterPath(concept.document, [ProfileKeys.renders, entry.index, "path"]),
		}));
};
