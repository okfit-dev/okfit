import { confineReal } from "@effected/walker";
import type { DiagnosticSeverity, LoadedBundle, LoadedConcept } from "@okfit/core";
import { Diagnostic, DiagnosticRange, OkfVersion } from "@okfit/core";
import type { PlatformError } from "effect";
import { Effect, FileSystem, Option, Path } from "effect";
import type { BundleSet } from "../config/set.js";

/**
 * Where a resource candidate lies: inside the bundle (OKF's own resolution) or
 * inside the project root but outside the bundle (okfit's repository check,
 * which OKF 0.3 §6 does not define).
 *
 * @public
 */
export type ResourceScope = "bundle" | "repository";

/**
 * One absolute path a `resource` value may name, classified by {@link ResourceScope}.
 *
 * @public
 */
export interface ResourceCandidate {
	readonly absolute: string;
	readonly scope: ResourceScope;
}

/**
 * The path operations a resource lookup uses: `Path.Path`'s, so a caller with the service and one with `node:path`
 * (a registered check cannot require the service) share every line of the lookup.
 *
 * @internal
 */
export type PathOps = Pick<Path.Path, "sep" | "isAbsolute" | "relative" | "resolve" | "join" | "dirname" | "basename">;

/**
 * The file system reads a resource lookup makes: `FileSystem`'s, or the engine's `DiskFacts`'.
 *
 * @internal
 */
export interface ResourceDisk {
	readonly realPath: (target: string) => Effect.Effect<string, PlatformError.PlatformError>;
	readonly lstat: (target: string) => Effect.Effect<FileSystem.File.Info, PlatformError.PlatformError>;
}

/** Strips a trailing `#fragment` or `?query` suffix before filesystem resolution. */
export const stripSuffix = (value: string): string => {
	const at = value.search(/[?#]/);
	return at === -1 ? value : value.slice(0, at);
};

/**
 * Lexical containment: true when `absolute` is `root` or lies under it. Purely textual, so a symlink
 * inside `root` that points out of it still passes; callers that touch the disk also check the real path.
 *
 * @public
 */
export const withinRoot = (root: string, absolute: string, path: PathOps): boolean => {
	const rel = path.relative(root, absolute);
	return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

/**
 * Whether an absolute path lies under the root of any bundle of `set`, mounted or not, or in a declared checkout, by the
 * paths the config states and by the real ones.
 *
 * @internal
 */
export const heldBy = (
	set: Pick<BundleSet, "bundles" | "checkouts">,
	path: PathOps,
): ((absolute: string) => boolean) => {
	// Git lists the composed form of a name the disk may store decomposed, so one form is compared.
	const roots = [
		...set.bundles.map((b) => [b.root, b.realRoot, b.spelledRoot]),
		...set.checkouts.map((c) => [c.path, c.real, c.spelledPath]),
	].flatMap((spellings) => spellings.flatMap((root) => (root === undefined ? [] : [root.normalize("NFC")])));
	return (absolute) => roots.some((root) => withinRoot(root, absolute.normalize("NFC"), path));
};

/** A name as a disk that finds it in any case and any Unicode form compares it. */
export const foldedName = (name: string): string => name.normalize("NFC").toLowerCase();

/**
 * Answers how the disk spells a path below `base`: each name as the directory that holds it lists it, or `undefined` when
 * that is the path as given, when it is not below `base`, or when it is not there. A name the listing lacks and the disk
 * still finds is one it stores in another case or Unicode form. Each directory is listed once.
 *
 * @internal
 */
export const diskSpelling = Effect.fnUntraced(function* (base: string) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const listings = new Map<string, ReadonlySet<string>>();
	const namesIn = (directory: string) =>
		Effect.gen(function* () {
			const names =
				listings.get(directory) ??
				new Set(yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed((): Array<string> => [])));
			listings.set(directory, names);
			return names;
		});
	return (target: string): Effect.Effect<string | undefined> =>
		Effect.gen(function* () {
			if (target === base || !withinRoot(base, target, path)) return undefined;
			let at = base;
			for (const name of path.relative(base, target).split(path.sep)) {
				const names = yield* namesIn(at);
				if (!names.has(name)) {
					if (!(yield* fs.exists(path.join(at, name)).pipe(Effect.orElseSucceed(() => false)))) return undefined;
					const stored = [...names].find((one) => foldedName(one) === foldedName(name));
					if (stored === undefined) return undefined;
					at = path.join(at, stored);
				} else at = path.join(at, name);
			}
			return at === target ? undefined : at;
		});
});

/**
 * The absolute candidates a literal `resource` value may resolve to, in OKF 0.3 §6 order: a leading `/`
 * names the bundle root only; otherwise the file-relative path, then the bundle root for a bare value when
 * the bundle still allows the v0.2 fallbacks. Each candidate is `bundle` when lexically inside `bundle.root`,
 * `repository` when inside `projectRoot` but not the bundle, and dropped when outside `projectRoot`, so an
 * empty result for a non-descriptor means the value points outside the project and must never be touched.
 * The caller has already ruled out descriptors.
 *
 * @public
 */
export const resourceCandidates = (input: {
	readonly bundle: LoadedBundle;
	readonly concept: LoadedConcept;
	readonly value: string;
	readonly projectRoot: string;
	readonly path: Path.Path;
}): ReadonlyArray<ResourceCandidate> =>
	candidatesOf({
		root: input.bundle.root,
		legacyFallbacks: OkfVersion.legacyFallbacks(input.bundle),
		from: input.concept.path,
		value: input.value,
		projectRoot: input.projectRoot,
		path: input.path,
	});

/**
 * What {@link candidatesOf} and {@link locateResourceOn} need of a bundle: its root and whether it still allows the
 * v0.2 fallbacks, so a caller holding only those two facts (a check) reads no bundle.
 *
 * @internal
 */
export interface ResourceSite {
	readonly root: string;
	readonly legacyFallbacks: boolean;
	/** The bundle-relative path of the concept the value is written in. */
	readonly from: string;
	readonly value: string;
	readonly projectRoot: string;
}

/**
 * {@link resourceCandidates} over the bundle's root and its fallback gate instead of the bundle.
 *
 * @internal
 */
export const candidatesOf = (input: ResourceSite & { readonly path: PathOps }): ReadonlyArray<ResourceCandidate> => {
	const { root, legacyFallbacks, from, value, projectRoot, path } = input;
	const stripped = stripSuffix(value);
	const absolutes = stripped.startsWith("/")
		? [path.join(root, stripped.slice(1))]
		: [
				path.resolve(root, path.dirname(from), stripped),
				...(!(stripped.startsWith("./") || stripped.startsWith("../")) && legacyFallbacks
					? [path.resolve(root, stripped)]
					: []),
			];
	const candidates: Array<ResourceCandidate> = [];
	for (const absolute of absolutes) {
		if (withinRoot(root, absolute, path)) candidates.push({ absolute, scope: "bundle" });
		else if (withinRoot(projectRoot, absolute, path)) candidates.push({ absolute, scope: "repository" });
	}
	return candidates;
};

/**
 * Where a literal `resource` value ended up: `found` (a real path inside the project), `outside` (it, or the
 * symlink it goes through, leaves the project root; nothing beyond containment was read), or `missing`.
 *
 * @public
 */
export type ResourceLocation =
	| { readonly _tag: "found"; readonly absolute: string; readonly real: string }
	| { readonly _tag: "outside" }
	| { readonly _tag: "missing" };

/**
 * `realPath`, or `undefined` when it cannot be resolved for any reason (absent, a file used as a directory,
 * a symlink loop, an unreadable directory): one hostile frontmatter value must not fail the whole run, and
 * `fs.exists` used to answer `false` for the first three as well.
 */
const realOrUndefined = (fs: ResourceDisk, target: string): Effect.Effect<string | undefined> =>
	fs.realPath(target).pipe(Effect.orElseSucceed(() => undefined));

/**
 * Resolves one candidate: `found` at its real path, `outside` when that real path (or, for a path `realPath`
 * cannot see, its parent's) leaves `realRoots`, `missing` otherwise. A path `realPath` cannot see but `lstat`
 * can is a document that lives only in the editor overlay (the overlay shadows `lstat`, not `realPath`): it
 * counts at its parent's real path, unless it is a symlink (dangling). The `lstat` runs only after the parent
 * has been shown to be inside, so nothing is ever statted through a link that leads out of the project.
 */
const resolveCandidate = (
	fs: ResourceDisk,
	path: PathOps,
	realRoots: ReadonlyArray<string>,
	absolute: string,
): Effect.Effect<ResourceLocation> =>
	Effect.gen(function* () {
		const inside = (real: string) => realRoots.some((root) => withinRoot(root, real, path));
		const real = yield* realOrUndefined(fs, absolute);
		if (real !== undefined) {
			return inside(real) ? ({ _tag: "found", absolute, real } as const) : ({ _tag: "outside" } as const);
		}
		const parent = yield* realOrUndefined(fs, path.dirname(absolute));
		if (parent === undefined) return { _tag: "missing" } as const;
		if (!inside(parent)) return { _tag: "outside" } as const;
		const info = yield* fs.lstat(absolute).pipe(Effect.orElseSucceed(() => undefined));
		return info === undefined || info.type === "SymbolicLink"
			? ({ _tag: "missing" } as const)
			: ({ _tag: "found", absolute, real: path.join(parent, path.basename(absolute)) } as const);
	});

/**
 * Resolves a literal `resource` value to a real path inside the project, trying each candidate in order.
 * A candidate is resolved with `realPath` (resolving a link to decide containment is permitted); one whose real
 * path leaves the real project root (and the real bundle root) is never `exists`ed, `stat`ed, read or descended,
 * so a symlink, or a symlinked parent, that leads out of the project is reported `outside`. A value with no
 * in-project candidate is `outside` without touching the filesystem at all. Any `realPath` failure counts as
 * `missing`.
 *
 * @public
 */
export const locateResource = (input: {
	readonly bundle: LoadedBundle;
	readonly concept: LoadedConcept;
	readonly value: string;
	readonly projectRoot: string;
}): Effect.Effect<ResourceLocation, never, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		return yield* locateResourceOn(fs, path, {
			root: input.bundle.root,
			legacyFallbacks: OkfVersion.legacyFallbacks(input.bundle),
			from: input.concept.path,
			value: input.value,
			projectRoot: input.projectRoot,
		});
	});

/**
 * {@link locateResource} over the reads a caller gives it and the bundle's root and fallback gate: the one lookup the
 * lint and the registered check share.
 *
 * @internal
 */
export const locateResourceOn = (
	fs: ResourceDisk,
	path: PathOps,
	input: ResourceSite,
): Effect.Effect<ResourceLocation> =>
	Effect.gen(function* () {
		const candidates = candidatesOf({ ...input, path });
		if (candidates.length === 0) return { _tag: "outside" } as const;
		const realRoots: Array<string> = [];
		for (const root of [input.projectRoot, input.root]) {
			realRoots.push((yield* realOrUndefined(fs, root)) ?? root);
		}
		let escaped = false;
		for (const candidate of candidates) {
			const located = yield* resolveCandidate(fs, path, realRoots, candidate.absolute);
			if (located._tag === "found") return located;
			if (located._tag === "outside") escaped = true;
		}
		return escaped ? ({ _tag: "outside" } as const) : ({ _tag: "missing" } as const);
	});

/**
 * The `resource-outside-project` diagnostic for one value, ranged at its frontmatter path. okfit's own
 * repository check, not OKF.
 *
 * @public
 */
export const outsideProjectDiagnostic = (
	concept: LoadedConcept,
	value: string,
	fieldPath: ReadonlyArray<string | number>,
	severity: DiagnosticSeverity,
): Diagnostic => {
	const range = DiagnosticRange.forFrontmatterPath(concept.document, fieldPath);
	return Diagnostic.make({
		file: concept.path,
		code: "resource-outside-project",
		severity,
		message: `Resource "${value}" resolves outside the project root; okfit does not read it`,
		...(range === undefined ? {} : { range }),
	});
};

/** A failure that means "there is nothing there" rather than "the disk could not be read". */
const isAbsence = (error: PlatformError.PlatformError): boolean =>
	error.reason._tag === "NotFound" || error.reason._tag === "BadResource";

/**
 * The real path of `candidate` when it stays inside `base`'s real path, else `None`: outside, a NUL byte, or
 * anything that stops the candidate's real path from being resolved (a dangling link, a link loop, a link into an
 * unreadable directory). A candidate that does not exist yet is not one of those: the kit resolves an absent tail
 * lexically from its real existing ancestor and answers contained, and callers (`readGoverning`, the bundle roots)
 * rely on that. A failure to resolve the candidate otherwise means containment cannot be proved, so the answer is
 * "not contained" whatever the reason and its text is never surfaced. Only the BASE (the trusted checkout
 * or project root) propagates a failure other than absence. Built on the kit's `confineReal`, the one real-path
 * resolution that decides containment; `candidate` is never read or listed.
 *
 * @internal
 */
export const confinedReal = (
	base: string,
	candidate: string,
): Effect.Effect<Option.Option<string>, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
	Effect.flatMap(realOrAbsent(base), (realBase) =>
		Option.isNone(realBase)
			? Effect.succeed(Option.none<string>())
			: confineReal(base, candidate).pipe(
					Effect.map(Option.some),
					Effect.catchTag("PathEscapeError", () => Effect.succeed(Option.none<string>())),
				),
	);

/**
 * `FileSystem.realPath`, or `None` when the path is absent; any other failure propagates.
 *
 * @internal
 */
export const realOrAbsent = (
	target: string,
): Effect.Effect<Option.Option<string>, PlatformError.PlatformError, FileSystem.FileSystem> =>
	Effect.flatMap(FileSystem.FileSystem, (fs) => realOrAbsentOn(fs, target));

/**
 * {@link realOrAbsent} over the `realPath` a caller gives it.
 *
 * @internal
 */
export const realOrAbsentOn = (
	disk: Pick<ResourceDisk, "realPath">,
	target: string,
): Effect.Effect<Option.Option<string>, PlatformError.PlatformError> =>
	disk.realPath(target).pipe(
		Effect.map(Option.some),
		Effect.catchIf(isAbsence, () => Effect.succeed(Option.none<string>())),
	);
