import { posix } from "node:path";
import { AtomicFile } from "@effected/files";
import { MarkdownEdit } from "@effected/markdown";
import { relativeWithin } from "@effected/walker";
import type { BundleLoadError, LoadedBundle, OkfitConfig } from "@okfit/core";
import { Bundle, ConceptId } from "@okfit/core";
import type { DateTime, PlatformError } from "effect";
import { Effect, FileSystem, Option, Path } from "effect";
import type { Digest } from "effect/crypto";
import { changedFiles } from "../changedDuringLoad.js";
import { guardFiles, guardWrite } from "../config/access.js";
import type { BundleEntry, BundleSet } from "../config/set.js";
import { classifyLink } from "../confinement.js";
import type { BundleReadOnlyError, TargetResolutionError } from "../errors.js";
import { MoveError, MoveWriteError } from "../errors.js";
import { Trust } from "../provenance/Trust.js";
import { readConfined, writeConfined } from "../sync/write.js";
import { Targets } from "../targets/resolve.js";
import { withoutTrailingSlashes } from "../trailingSlashes.js";
import { stripBom } from "../verify/locate.js";
import type { LeftReference, OtherBundleEdits } from "./across.js";
import { labelOf, planAcross } from "./across.js";
import type { LoadedText, MoveEdit } from "./edits.js";
import { editText, occupied, stillAsLoaded } from "./edits.js";
import { referencesOf, rewriteReference } from "./references.js";
import { readMarkdownSources } from "./sources.js";

/**
 * What `okfit mv` will do. `from` and `to` are bundle-relative `.md` paths, `fromPath` and `toPath`
 * their absolute forms. `edits` holds the post-move path, the edit count, the full new text and the text it was
 * computed from ({@link MoveEdit}) of every file that changes, the moved file always among them (`count` may be 0). `drifts` lists the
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
 * The other bundles of the set are in `others` (their edits), `left` (the references that keep their old text, with the
 * reason) and `notMounted`; all three are empty for a set of one bundle.
 *
 * @public
 */
export interface MovePlan {
	readonly from: string;
	readonly to: string;
	readonly fromPath: string;
	readonly toPath: string;
	readonly edits: ReadonlyArray<MoveEdit>;
	readonly drifts: ReadonlyArray<string>;
	/** The edits of each other bundle that has any, in set order. */
	readonly others: ReadonlyArray<OtherBundleEdits>;
	/** What in the other bundles was left as it was: in set order, then by file and position. */
	readonly left: ReadonlyArray<LeftReference>;
	/** Declared bundles that are not mounted here, so what they refer to is not known. */
	readonly notMounted: ReadonlyArray<string>;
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
	/** The set `bundleRoot` belongs to: its other present bundles are searched for references to the moved concept. */
	readonly set: BundleSet;
}

/** @public */
export interface RunMoveOptions extends PlanMoveOptions {
	readonly dryRun: boolean;
	/** The bundle this writes into: a `read` one is refused ({@link BundleReadOnlyError}) before any file changes, a dry run never. */
	readonly entry: BundleEntry;
}

/** Every failure {@link planMove} can raise; {@link runMove} adds the ones of its writes. @public */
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
	const spelled = withoutTrailingSlashes(to);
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
 * {@link planMove}, with the text of every file the plan was computed from (each concept and other Markdown file it
 * scanned, edited or not), which {@link runMove} compares with the disk before it writes. Kept off the public
 * {@link MovePlan}, which would otherwise carry the whole bundle.
 */
const planWithSources = Effect.fn("Move.plan")(function* (
	options: PlanMoveOptions,
): Effect.fn.Return<
	{ readonly plan: MovePlan; readonly sources: ReadonlyArray<LoadedText> },
	PlanError,
	FileSystem.FileSystem | Path.Path | Digest.Digest
> {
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
	const taken = bundle.files.includes(destination) || (yield* occupied(toAbsolute));
	if (taken) return yield* new MoveError({ reason: "destination-exists", detail: destination });

	// Markdown the bundle holds but did not load as a concept: scanned like a concept body, unless the file cannot
	// be read at all (unclosed or unparseable frontmatter), which refuses the move.
	const {
		sources: nonConcepts,
		unreadable,
		changed: changedSince,
		escaped,
	} = yield* readMarkdownSources(bundle, { reserved: false, gone: "changed" });
	if (changedSince.length > 0)
		return yield* new MoveError({ reason: "changed-during-read", detail: MoveError.list(changedSince) });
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
	const edits: Array<MoveEdit> = [];
	// Files saved again since the load: their new text was computed from the old one, so writing it would undo that edit.
	const resaved: Array<string> = [];
	const drifts = new Set<string>();
	// A file the move would write that is a link (an alias of another file in the bundle, or under one) is never read or
	// written: its text is the target's, so writing it would write the target with links computed for the wrong place.
	// An alias whose planned text is the target's own planned text (the target is rewritten anyway, and the alias reads
	// through to it) is left out of the edits; any other refuses the plan.
	const linked: Array<string> = [];
	const aliases: Array<{ readonly path: string; readonly target: string; readonly text: string }> = [];
	for (const item of found) {
		const { concept, isConcept, references } = item;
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
		const id = concept.path.slice(0, -3);
		const { text, unrecordable } = yield* editText({ ...item, pending, config: options.config });
		if (unrecordable) drifts.add(id);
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
			linked.push(concept.path);
			continue;
		}
		if (stripBom(read.text).text !== concept.document.source) {
			resaved.push(concept.path);
			continue;
		}
		const { bom } = read;
		edits.push({ path: fromNew, count: pending.length, text: (bom ? "\uFEFF" : "") + text, before: read.text });
		if (isConcept && pending.length > 0 && signals.get(id)?.integrity === "current") drifts.add(id);
	}
	if (resaved.length > 0)
		return yield* new MoveError({ reason: "changed-during-read", detail: MoveError.list(resaved.toSorted()) });
	for (const alias of aliases) {
		const target = edits.find((edit) => edit.path === (alias.target === source.path ? destination : alias.target));
		if (target === undefined || stripBom(target.text).text !== alias.text) linked.push(alias.path);
	}
	if (linked.length > 0)
		return yield* new MoveError({ reason: "symlinked", detail: MoveError.list(linked.toSorted()) });
	edits.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	const across = yield* planAcross({
		set: options.set,
		own: bundle,
		from: source.path,
		to: destination,
		now: options.now,
	});
	return {
		plan: {
			from: source.path,
			to: destination,
			fromPath: path.join(bundle.root, source.path),
			toPath: toAbsolute,
			edits,
			drifts: [...drifts].sort(),
			others: across.others,
			left: across.left,
			notMounted: across.notMounted,
		},
		sources: found
			.map(({ concept }) => ({
				root: bundle.root,
				file: concept.path,
				text: concept.document.source,
				label: concept.path,
			}))
			.toSorted((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
			.concat(across.sources),
	};
});

/**
 * Plan moving one concept: resolve both ends, find every reference to it across the bundle (and the
 * moved file's own outbound references), and compute the new text of each file that changes. Pure of
 * writes; refuses with {@link MoveError} when the destination is unusable, any body link cannot be
 * located for rewriting, or a file it would rewrite was saved again since it was loaded (`changed-during-read`).
 * The other bundles of `set` are planned too. Nothing there refuses the move but a file that changed while it was read:
 * a reference that cannot be rewritten is listed in `left`.
 *
 * @public
 */
export const planMove = (
	options: PlanMoveOptions,
): Effect.Effect<MovePlan, PlanError, FileSystem.FileSystem | Path.Path | Digest.Digest> =>
	Effect.map(planWithSources(options), ({ plan }) => plan);

/**
 * Plan the move, then (unless `dryRun`) write it, each file atomically and in this order: the files of the other
 * bundles (`plan.others`, in set order), the referrers in the concept's own bundle, the moved file's new text over its
 * old path, then a rename to the destination. Only the destination's directories are made before that. Nothing is
 * written until the whole plan succeeded, and nothing in a bundle whose access is `read`.
 *
 * No edit made since the plan read a file is written over (#537): once the destination's directories stand, every file
 * the plan was computed from, rewritten or not and in whichever bundle, is read again, and one that changed or is gone
 * refuses the move ({@link MoveError} `changed-during-read`) with nothing written. Each file is compared once more just
 * before its own write; a change met there stops the move too. The destination is checked again before the first write
 * (`destination-exists`) and before the rename, so a file or link that appeared there is not replaced. An edit saved
 * between that last comparison and the atomic rename over the same file is still lost, and so is a file that appears at
 * the destination between its last check and the final rename: the file system offers no compare-and-replace. A file
 * added to a bundle after the bundle was loaded is not seen, so a reference in it is neither rewritten nor listed.
 *
 * The writes are not transactional and nothing is rolled back. What stops them part way is one of two errors, and each
 * names every file already written, one of another bundle as `<path> (bundle <name>)`: {@link MoveError}
 * `write-refused` when a link appeared at a file it was about to write, and {@link MoveWriteError} for anything else (a
 * link at the destination's directory by the time of the rename included), which also says how to finish the move, by
 * running it again or, once the moved file's own links were rewritten for its new place, by the rename alone. An
 * interrupt during the writes waits until the move is made.
 *
 * No write goes through a link (#534): each is confined to the root of its own bundle, and the destination's directories
 * are made one level at a time inside the concept's, each checked as it is made, and checked again right before the
 * rename. A link swapped in between two levels can have the one next level made through it, an empty directory, and no
 * file. A link at one of the own bundle's paths is refused at plan time (an alias; another bundle's is listed in
 * `plan.left`), or, when it appeared after the plan, with `write-refused` naming the refused file first; nothing is
 * moved then, because the rename is last. A link at the destination's directory is `write-refused` before the first
 * write, and a {@link MoveWriteError} at the check before the rename. A link swapped in between the kit's last check
 * and its rename call can still redirect that one call: the file system names files by path. The final rename acts on both paths and is checked on the destination side only: a parent
 * of the source swapped for a link after the confined write of the moved file is the same class of race.
 * An alias of the moved file is refused at plan time ({@link MoveError} `aliased`).
 *
 * @public
 */
export const runMove = Effect.fn("Move.run")(function* (
	options: RunMoveOptions,
): Effect.fn.Return<
	{ readonly plan: MovePlan; readonly bundleRoot: string; readonly dryRun: boolean },
	PlanError | MoveWriteError | BundleReadOnlyError,
	FileSystem.FileSystem | Path.Path | Digest.Digest
> {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	yield* guardWrite(options.entry, options.dryRun);
	const { plan, sources } = yield* planWithSources(options);
	if (!options.dryRun) {
		// Every file of every bundle the move writes, asked before the first of them is.
		yield* guardFiles(
			options.entry,
			[plan.fromPath, plan.toPath, ...plan.edits.map((edit) => path.join(options.bundleRoot, edit.path))],
			false,
		);
		for (const other of plan.others) {
			const entry = options.set.bundles.find(({ name }) => name === other.bundle);
			if (entry === undefined) continue;
			yield* guardFiles(
				entry,
				other.edits.map((edit) => path.join(entry.root, edit.path)),
				false,
			);
		}
		const written: Array<string> = [];
		const refuse = (file: string) =>
			new MoveError({ reason: "write-refused", detail: MoveError.list([file, ...written]) });
		// The destination's directories, made one level at a time inside the bundle root, each checked as it is made (the
		// kit's `AtomicFile.makeParents`): a link at one of them, or above it, is refused, and nothing is made beneath it. A
		// run with every directory in place makes none and only checks them.
		const makeDestination = AtomicFile.makeParents(plan.toPath, { confineTo: options.bundleRoot });
		// A link swapped in since the plan is refused before anything is made through it, and if it is swapped in between
		// two levels, the second level is the only one that can still be made through it. If a directory cannot be made,
		// nothing has been written yet.
		yield* makeDestination.pipe(Effect.catchIf(AtomicFile.isConfinementRefusal, () => refuse(plan.to)));
		const changed = yield* stillAsLoaded(sources);
		if (changed.length > 0)
			return yield* new MoveError({ reason: "changed-during-read", detail: MoveError.list(changed) });
		if (yield* occupied(plan.toPath)) return yield* new MoveError({ reason: "destination-exists", detail: plan.to });
		const moved = plan.edits.find((edit) => edit.path === plan.to);
		// Once the moved file's own links were computed for its new place, a second run would compute them again from the
		// old one and break them: only the rename is left to do. Until then a second run is safe.
		let finish: MoveWriteError["finish"] = "run-again";
		const failed = (file: string, reason: string) =>
			new MoveWriteError({ file, reason, written: [...written], from: plan.from, to: plan.to, finish });
		const failedAt = (file: string) => (error: PlatformError.PlatformError) => failed(file, error.message);
		/**
		 * Writes `edit` over `file` of the bundle at `root`, where it is before the rename, unless the file no longer holds
		 * what the edit was made from. `label` is how a refusal, a failure and `written` name it.
		 */
		const writeEdit = Effect.fnUntraced(function* (root: string, file: string, edit: MoveEdit, label: string) {
			const target = path.join(root, file);
			// A file that is gone has changed as surely as one that was edited.
			const read = yield* readConfined(root, target).pipe(
				Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(undefined)),
				Effect.mapError(failedAt(label)),
			);
			if (read !== undefined && "refused" in read) return yield* refuse(label);
			if (read?.text !== edit.before) {
				// Before the first write nothing was done, and the refusal says so.
				if (written.length === 0)
					return yield* new MoveError({ reason: "changed-during-read", detail: MoveError.list([label]) });
				return yield* failed(label, "it changed since okfit mv read it");
			}
			const refused = yield* writeConfined(root, target, edit.text).pipe(Effect.mapError(failedAt(label)));
			if (refused !== undefined) return yield* refuse(label);
			written.push(label);
		});
		// An interrupt waits for the writes and the rename: it never leaves the move half made.
		yield* Effect.uninterruptible(
			Effect.gen(function* () {
				// The other bundles come first, so the concept's own bundle is changed only once they all are.
				for (const entry of options.set.bundles) {
					const other = plan.others.find(({ bundle }) => bundle === entry.name);
					if (other === undefined) continue;
					// The plan has no edits for a `read` bundle; this is the guard every writer runs on the bundle it writes.
					yield* guardWrite(entry, false);
					for (const edit of other.edits) yield* writeEdit(entry.root, edit.path, edit, labelOf(edit.path, entry));
				}
				for (const edit of plan.edits) {
					if (edit.path !== plan.to) yield* writeEdit(options.bundleRoot, edit.path, edit, edit.path);
				}
				if (moved !== undefined) {
					yield* writeEdit(options.bundleRoot, plan.from, moved, plan.from);
					if (moved.text !== moved.before) finish = "rename";
				}
				// The rename lands the file in the destination directory: a link there, swapped in after the plan, would
				// carry it out of the bundle (or into another directory of it). The moved file may hold its new text by now, so
				// this is a failure that says how to finish, never a refusal: a second run could break the file's own links.
				yield* makeDestination.pipe(
					Effect.mapError((error) =>
						AtomicFile.isConfinementRefusal(error)
							? failed(plan.to, "a link appeared at its directory after the move was planned; remove the link first")
							: failedAt(plan.to)(error),
					),
				);
				if (yield* occupied(plan.toPath))
					return yield* failed(plan.to, "a file appeared there after the move was planned");
				yield* fs.rename(plan.fromPath, plan.toPath).pipe(Effect.mapError(failedAt(plan.to)));
			}),
		);
	}
	return { plan, bundleRoot: options.bundleRoot, dryRun: options.dryRun };
});
