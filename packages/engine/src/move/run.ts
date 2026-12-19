import { posix } from "node:path";
import { MarkdownEdit } from "@effected/markdown";
import { relativeWithin } from "@effected/walker";
import type { BundleLoadError, LoadedBundle, OkfitConfig } from "@okfit/core";
import { Bundle, ConceptId } from "@okfit/core";
import { Trust } from "@okfit/profiles";
import type { DateTime, PlatformError } from "effect";
import { Effect, FileSystem, Option, Path } from "effect";
import type { Digest } from "effect/crypto";
import { changedFiles } from "../changedDuringLoad.js";
import { guardWrite } from "../config/access.js";
import type { BundleEntry } from "../config/set.js";
import { classifyLink } from "../confinement.js";
import { rerecordBodyDigest } from "../edits/bodyDigest.js";
import type { BundleReadOnlyError, TargetResolutionError } from "../errors.js";
import { MoveError } from "../errors.js";
import { keyRenamesFor, legacyIntegrity } from "../sync/legacyKeys.js";
import { linkedAt, readConfined, writeConfined } from "../sync/write.js";
import { Targets } from "../targets/resolve.js";
import { stripBom } from "../verify/locate.js";
import { referencesOf, rewriteReference } from "./references.js";
import { readMarkdownSources } from "./sources.js";

/**
 * What `okfit mv` will do. `from` and `to` are bundle-relative `.md` paths, `fromPath` and `toPath`
 * their absolute forms. `edits` holds the post-move path, the edit count and the full new text of
 * every file that changes, the moved file always among them (`count` may be 0). `drifts` lists the
 * ids (the moved file by its old id) whose human verification is `current` now and whose text changes, plus an
 * edited concept whose recorded body digest matched before the move but could not be re-recorded (its integrity block
 * has a layout that is never edited), even when no human verified it. Each `text` is the exact bytes written, a leading byte-order mark the file had
 * included; an edited concept's `x-okfit-integrity.generated.body` is re-recorded only when it matched the body before the
 * move, so the next sync keeps `generated.at`. A digest already stale, an absent one (a concept that records only
 * `generated.body_sha256` included) and a concept still on old key names are not re-recorded: once the move is committed, the next sync re-stamps
 * `generated.at`, or reports the
 * concept when it cannot edit its frontmatter (both key spellings present, an old key it cannot rename in place, or an
 * integrity block in a layout it does not edit; `sync` skips those as `legacy-key-conflict`, `legacy-key-unsupported`
 * and `integrity-unsupported`).
 *
 * @public
 */
export interface MovePlan {
	readonly from: string;
	readonly to: string;
	readonly fromPath: string;
	readonly toPath: string;
	readonly edits: ReadonlyArray<{ readonly path: string; readonly count: number; readonly text: string }>;
	readonly drifts: ReadonlyArray<string>;
}

/** @public */
export interface PlanMoveOptions {
	/** The concept to move: a path or id, resolved like any other concept target. */
	readonly from: string;
	/** The destination: an absolute path, a cwd-relative path or a bundle-relative id; `.md` is appended when missing. */
	readonly to: string;
	readonly cwd: string;
	readonly bundleRoot: string;
	readonly config: OkfitConfig;
	readonly now: DateTime.Utc;
}

/** @public */
export interface RunMoveOptions extends PlanMoveOptions {
	readonly dryRun: boolean;
	/** The bundle this writes into: a `read` one is refused ({@link BundleReadOnlyError}) before any file changes, a dry run never. Absent: no access check. */
	readonly entry?: BundleEntry;
}

/** Every failure {@link planMove} and {@link runMove} can raise. @public */
export type PlanError = MoveError | TargetResolutionError | BundleLoadError | PlatformError.PlatformError;

const withMd = (value: string): string => (value.endsWith(".md") ? value : `${value}.md`);

/**
 * The destination's bundle-relative path (R5'): the cwd-relative path (inside the bundle) or the id
 * (a leading `/` tolerated). A destination naming an existing bundle directory, or ending in `/`,
 * means "into that directory, keeping the source's basename". Every candidate must lie inside the
 * bundle; `undefined` when none does.
 */
const resolveDestination = Effect.fn("Move.destination")(function* (
	to: string,
	cwd: string,
	bundle: LoadedBundle,
	sourcePath: string,
) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const realOr = (absolute: string) => fs.realPath(absolute).pipe(Effect.orElseSucceed(() => absolute));
	const root = yield* realOr(bundle.root);
	/**
	 * Bundle-relative posix path of `absolute` (`""` for the root itself), resolved physically through
	 * its deepest existing ancestor, since the destination does not exist yet (`@effected/walker`'s
	 * `relativeWithin`); `undefined` outside the bundle or when containment cannot be proved.
	 */
	const within = (absolute: string) => Effect.map(relativeWithin(root, absolute), Option.getOrUndefined);
	const exists = (absolute: string) => fs.exists(absolute).pipe(Effect.orElseSucceed(() => false));
	const isDirectory = (absolute: string) =>
		fs.stat(absolute).pipe(
			Effect.map((info) => info.type === "Directory"),
			Effect.orElseSucceed(() => false),
		);
	const trailingSlash = /\/$/.test(to);
	const spelled = trailingSlash ? to.replace(/\/+$/, "") : to;
	const base = posix.basename(sourcePath);

	const underCwd = path.isAbsolute(spelled) ? spelled : path.resolve(cwd, spelled);
	const cwdPath = yield* within(underCwd);
	// A cwd reading that is lexically inside the bundle but really leads out (a symlinked directory)
	// is refused outright; the id-reading fallback is only for spellings that are not bundle paths.
	const lexicalInside = (base: string) => {
		const relative = path.relative(base, underCwd);
		return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
	};
	if (cwdPath === undefined && (lexicalInside(root) || lexicalInside(bundle.root))) return undefined;
	// The id reading: posix-normalised so `..` cannot slip through, a leading `/` tolerated. For an
	// absolute destination it applies only when the path is not a real location (its top directory
	// does not exist), so `/tmp/x/outside` stays outside the bundle.
	const idReadable = path.isAbsolute(spelled)
		? cwdPath === undefined &&
			!(yield* exists(path.join(path.parse(spelled).root, spelled.split("/").find((s) => s !== "") ?? "")))
		: true;
	const idPath = yield* Effect.gen(function* () {
		if (!idReadable) return undefined;
		const id = Option.getOrUndefined(ConceptId.normalize(spelled));
		if (id === undefined) return undefined;
		// Resolve through the deepest existing ancestor so a symlinked directory cannot lead out.
		return yield* within(path.join(root, posix.normalize(id)));
	});
	// Into a directory: it exists in the bundle under either reading, or the destination ends in `/`.
	const dirs = [cwdPath, idPath].filter((candidate): candidate is string => candidate !== undefined);
	const existingDir = yield* Effect.findFirst(dirs, (candidate) => isDirectory(path.join(root, candidate)));
	if (Option.isSome(existingDir)) return posix.join(existingDir.value, base);
	const parentExists = (candidate: string | undefined) =>
		candidate === undefined ? Effect.succeed(false) : exists(path.join(root, posix.dirname(candidate)));
	if (trailingSlash) {
		const pick = (yield* parentExists(cwdPath === undefined ? undefined : `${cwdPath}/x`))
			? cwdPath
			: (yield* parentExists(idPath === undefined ? undefined : `${idPath}/x`))
				? idPath
				: (cwdPath ?? idPath);
		return pick === undefined ? undefined : posix.join(pick, base);
	}

	const withExt = (candidate: string | undefined) => (candidate === undefined ? undefined : withMd(candidate));
	const cwdCandidate = withExt(cwdPath);
	const idCandidate = withExt(idPath);
	if (cwdCandidate === "" || idCandidate === "") return undefined;
	if (yield* parentExists(cwdCandidate)) return cwdCandidate;
	if (yield* parentExists(idCandidate)) return idCandidate;
	return cwdCandidate ?? idCandidate;
});

/**
 * Plan moving one concept: resolve both ends, find every reference to it across the bundle (and the
 * moved file's own outbound references), and compute the new text of each file that changes. Pure of
 * writes; refuses with {@link MoveError} when the destination is unusable or any body link cannot be
 * located for rewriting.
 *
 * @public
 */
export const planMove = Effect.fn("Move.plan")(function* (
	options: PlanMoveOptions,
): Effect.fn.Return<MovePlan, PlanError, FileSystem.FileSystem | Path.Path | Digest.Digest> {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const bundle = yield* Bundle.load({ root: options.bundleRoot });
	// A file that changed under the load is missing from the bundle, so its links to the moved file would be left
	// pointing at the old path with nothing said: refuse, write nothing.
	const changed = changedFiles(bundle);
	if (changed.length > 0)
		return yield* new MoveError({ reason: "changed-during-read", detail: MoveError.list(changed) });
	const [source] = yield* Targets.resolve([options.from], bundle, options.cwd);
	if (source === undefined) return yield* new MoveError({ reason: "same-path" });
	// The root Project concept (the profile layout's project file) must stay at the bundle root.
	if (source.path === "project.md") return yield* new MoveError({ reason: "project-file", detail: source.path });
	if (/\s/.test(options.to)) return yield* new MoveError({ reason: "invalid-name", detail: options.to });
	// A reserved name in any letter case is refused, as the file name and as any directory of the destination (as the
	// spelled name too, since `INDEX.MD` is not given a `.md` suffix, and before the destination is resolved, since a
	// directory called `index.md` is not a bundle path either): on a case-insensitive file system `Index.md` is
	// `index.md`, which sync writes, and a directory by that name blocks it. Only the destination is checked this way;
	// `ConceptId.isReservedFile` stays exact-case, so an existing `Index.md` is an ordinary concept.
	const reservedName = (name: string) =>
		name
			.split("/")
			.filter((segment) => segment !== "")
			.some((segment) => ConceptId.isReservedFile(segment.toLowerCase()));
	// An absolute spelling names directories above the bundle too; its resolved path is checked below.
	if (!path.isAbsolute(options.to) && reservedName(options.to))
		return yield* new MoveError({ reason: "reserved", detail: options.to });
	const destination = yield* resolveDestination(options.to, options.cwd, bundle, source.path);
	if (destination === undefined) return yield* new MoveError({ reason: "outside-bundle", detail: options.to });
	if (reservedName(destination)) return yield* new MoveError({ reason: "reserved", detail: destination });
	if (destination === source.path) return yield* new MoveError({ reason: "same-path" });
	const toAbsolute = path.join(bundle.root, destination);
	const taken =
		bundle.files.includes(destination) || (yield* fs.exists(toAbsolute).pipe(Effect.orElseSucceed(() => false)));
	if (taken) return yield* new MoveError({ reason: "destination-exists", detail: destination });

	// Markdown the bundle holds but did not load as a concept: scanned like a concept body, unless the file cannot
	// be read at all (unclosed or unparseable frontmatter), which refuses the move.
	const { sources: nonConcepts, unreadable, escaped } = yield* readMarkdownSources(bundle, { reserved: false });
	// A file that links out of the bundle is never read, so its links to the moved file cannot be rewritten either.
	const unloaded = [...unreadable, ...escaped].toSorted();
	if (unloaded.length > 0) return yield* new MoveError({ reason: "unloaded-files", detail: MoveError.list(unloaded) });

	const found = [
		...[...bundle.concepts.values()].map((concept) => ({
			concept,
			isConcept: true as const,
			...referencesOf(concept, options.config),
		})),
		...nonConcepts.map((concept) => ({ concept, isConcept: false as const, ...referencesOf(concept, options.config) })),
	];
	// A file that is a link, inside the bundle, to the moved file (an alias of it) is left pointing at nothing by the move,
	// whether or not a link in it needs rewriting: refuse, listing each. The alias loads as a concept (or a Markdown file)
	// with the moved file's own bytes, so only a file with those bytes is asked.
	const movedSource = found.find(({ concept }) => concept.path === source.path)?.concept.document.source;
	const aliasesOfMoved: Array<string> = [];
	for (const { concept } of found) {
		if (concept.path === source.path || concept.document.source !== movedSource) continue;
		const classified = yield* classifyLink(bundle.root, concept.path);
		if (classified._tag === "Inside" && classified.inside === source.path) aliasesOfMoved.push(concept.path);
	}
	if (aliasesOfMoved.length > 0)
		return yield* new MoveError({ reason: "aliased", detail: MoveError.list(aliasesOfMoved.toSorted()) });
	// Only a reference that would need rewriting (it sits in the moved file, or resolves to it) can
	// block the move; an unrelated link the locator cannot read is left alone.
	const unlocatable = found.flatMap(({ concept, unlocatableRefs }) =>
		unlocatableRefs
			.filter(
				(missing) =>
					concept.path === source.path ||
					rewriteReference(missing.raw, {
						bundle,
						fromOld: concept.path,
						fromNew: concept.path,
						movedFrom: source.path,
						movedTo: destination,
						...(missing.field === undefined ? {} : { field: missing.field }),
					}) !== undefined,
			)
			.map((missing) => missing.entry),
	);
	// A rewritten path that holds whitespace is only valid Markdown inside angle brackets.
	for (const { concept, references } of found) {
		for (const reference of references) {
			const next = rewriteReference(reference.raw, {
				bundle,
				fromOld: concept.path,
				fromNew: concept.path === source.path ? destination : concept.path,
				movedFrom: source.path,
				movedTo: destination,
				...(reference.field === undefined ? {} : { field: reference.field }),
				...(reference.angle === true ? { angle: true } : {}),
			});
			if (next !== undefined && /\s/.test(next) && reference.angle !== true)
				unlocatable.push(`${concept.path}: ${reference.raw}`);
		}
	}
	if (unlocatable.length > 0)
		return yield* new MoveError({ reason: "unrewritable", detail: MoveError.list(unlocatable) });

	const signals = yield* Trust.signals(bundle, options.config, options.now);
	const edits: Array<{ path: string; count: number; text: string }> = [];
	const drifts = new Set<string>();
	const renames = keyRenamesFor(options.config);
	// A file the move would write that is a link (an alias of another file in the bundle, or under one) is never read or
	// written: its text is the target's, so writing it would write the target with links computed for the wrong place.
	// An alias whose planned text is the target's own planned text (the target is rewritten anyway, and the alias reads
	// through to it) is left out of the edits; any other refuses the plan.
	const linked: Array<string> = [];
	const changedNow: Array<string> = [];
	const aliases: Array<{ readonly path: string; readonly target: string; readonly text: string }> = [];
	for (const { concept, isConcept, references } of found) {
		const isMoved = concept.path === source.path;
		const fromNew = isMoved ? destination : concept.path;
		const pending: Array<MarkdownEdit> = [];
		for (const reference of references) {
			const next = rewriteReference(reference.raw, {
				bundle,
				fromOld: concept.path,
				fromNew,
				movedFrom: source.path,
				movedTo: destination,
				...(reference.field === undefined ? {} : { field: reference.field }),
				...(reference.angle === true ? { angle: true } : {}),
			});
			if (next !== undefined)
				pending.push(MarkdownEdit.make({ offset: reference.offset, length: reference.length, content: next }));
		}
		if (pending.length === 0 && !isMoved) continue;
		let text = pending.length === 0 ? concept.document.source : MarkdownEdit.applyAll(concept.document.source, pending);
		const id = concept.path.slice(0, -3);
		// A link-only edit leaves the recorded body digest stale, and the next sync would read that as an authored
		// change and re-stamp `generated.at`: re-record it when it matched. A concept on old key names is left to
		// sync (it renames the keys first); a layout that cannot be edited is listed instead.
		if (isConcept && pending.length > 0 && legacyIntegrity(concept, renames) === undefined) {
			const kept = yield* rerecordBodyDigest({
				recorded: concept.frontmatter.integrity?.generated?.body,
				before: concept.document.source,
				after: text,
			});
			text = kept.text;
			if (kept.outcome === "unrecordable") drifts.add(id);
		}
		const classified = yield* classifyLink(bundle.root, concept.path);
		if (classified._tag !== "Confined") {
			if (!isMoved && classified._tag === "Inside")
				aliases.push({ path: concept.path, target: classified.inside, text });
			else linked.push(concept.path);
			continue;
		}
		// The loader reads through `readFileString`, which drops a leading BOM; give back the one the file had. The read
		// is confined: a link at the file (it appeared since the load) is a refusal, never followed.
		const read = yield* readConfined(bundle.root, path.join(bundle.root, concept.path));
		if ("refused" in read) {
			(read.refused === "changed-during-read" ? changedNow : linked).push(concept.path);
			continue;
		}
		const { bom } = read;
		edits.push({ path: fromNew, count: pending.length, text: (bom ? "\uFEFF" : "") + text });
		if (isConcept && pending.length > 0 && signals.get(id)?.integrity === "current") drifts.add(id);
	}
	for (const alias of aliases) {
		const target = edits.find((edit) => edit.path === (alias.target === source.path ? destination : alias.target));
		if (target === undefined || stripBom(target.text).text !== alias.text) linked.push(alias.path);
	}
	if (linked.length > 0)
		return yield* new MoveError({ reason: "symlinked", detail: MoveError.list(linked.toSorted()) });
	if (changedNow.length > 0)
		return yield* new MoveError({ reason: "changed-during-read", detail: MoveError.list(changedNow.toSorted()) });
	edits.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return {
		from: source.path,
		to: destination,
		fromPath: path.join(bundle.root, source.path),
		toPath: toAbsolute,
		edits,
		drifts: [...drifts].sort(),
	};
});

/**
 * Plan the move, then (unless `dryRun`) write it: every referrer atomically, the moved file's new
 * text over its old path, then a rename to the destination (its directory created first). Nothing is
 * written until the whole plan succeeded; the writes themselves are not transactional (the rename is last).
 *
 * No write goes through a link (#534): each is confined to the bundle root, and the destination directory is checked
 * before its creation, after it and again right before the rename. A link at one of them is refused at plan time (an
 * alias), or, when it appeared after the plan, with {@link MoveError} `write-refused` naming the refused file and every
 * file already rewritten (the moved file's old path among them once its new text is written); nothing is moved then,
 * because the rename is last. A link swapped in between the kit's last check and its rename call can still redirect that
 * one call: the file system names files by path. A link swapped into the destination's path after the first check and before
 * its directories are made can still have them made through it; the check after refuses, but those empty directories stay.
 * An alias of the moved file is refused at plan time ({@link MoveError} `aliased`).
 *
 * @public
 */
export const runMove = Effect.fn("Move.run")(function* (
	options: RunMoveOptions,
): Effect.fn.Return<
	{ readonly plan: MovePlan; readonly bundleRoot: string; readonly dryRun: boolean },
	PlanError | BundleReadOnlyError,
	FileSystem.FileSystem | Path.Path | Digest.Digest
> {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	yield* guardWrite(options.entry, options.dryRun);
	const plan = yield* planMove(options);
	if (!options.dryRun) {
		const written: Array<string> = [];
		const refuse = (file: string) =>
			new MoveError({ reason: "write-refused", detail: MoveError.list([file, ...written]) });
		// Whether a link stands at the destination's directory or at one above it. A directory that is not made yet cannot be
		// a link, so the nearest one that exists is asked instead (a link that dangles exists, as a link).
		const linkedAbove = (
			directory: string,
		): Effect.Effect<boolean, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
			directory === "."
				? Effect.succeed(false)
				: linkedAt(options.bundleRoot, directory).pipe(
						Effect.map((kind) => kind !== undefined),
						Effect.catchIf(
							(error) => error.reason._tag === "NotFound",
							() => linkedAbove(posix.dirname(directory)),
						),
					);
		const destinationLinked = () => linkedAbove(posix.dirname(plan.to));
		// A link at the destination's directory (or above it), swapped in since the plan, is refused before any directory is
		// made, so nothing is created through it.
		if (yield* destinationLinked()) return yield* refuse(plan.to);
		// Create the destination directory next: if it cannot be made, nothing has been written yet.
		yield* fs.makeDirectory(path.dirname(plan.toPath), { recursive: true });
		// A link swapped in between that check and the directories being made is caught here, leaving only empty directories.
		if (yield* destinationLinked()) return yield* refuse(plan.to);
		for (const edit of plan.edits) {
			if (edit.path === plan.to) continue;
			const refused = yield* writeConfined(options.bundleRoot, path.join(options.bundleRoot, edit.path), edit.text);
			if (refused !== undefined) return yield* refuse(edit.path);
			written.push(edit.path);
		}
		const moved = plan.edits.find((edit) => edit.path === plan.to);
		if (moved !== undefined) {
			const refused = yield* writeConfined(options.bundleRoot, plan.fromPath, moved.text);
			if (refused !== undefined) return yield* refuse(plan.from);
			written.push(plan.from);
		}
		// The rename lands the file in the destination directory: a link there, swapped in after the plan, would
		// carry it out of the bundle (or into another directory of it).
		if (yield* destinationLinked()) return yield* refuse(plan.to);
		yield* fs.rename(plan.fromPath, plan.toPath);
	}
	return { plan, bundleRoot: options.bundleRoot, dryRun: options.dryRun };
});
