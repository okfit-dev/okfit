import { AtomicFile } from "@effected/files";
import type { FileSystem, PlatformError } from "effect";
import { Effect, Path, Result } from "effect";
import { classifyLink } from "../confinement.js";
import { stripBom } from "../verify/locate.js";

const isGone = ({ reason }: PlatformError.PlatformError): boolean => reason._tag === "NotFound";

/** The reason a file that is there no more is not written: a write would bring it back. */
export const goneReason = (file: string) => `${file} is not there any more, so it is not written`;

/** What the root of a write is, for the words of a refusal. */
export type WritePlace = "bundle" | "project";

/** The reason a file's links-out refusal carries. */
export const linksOut = (file: string, place: WritePlace = "bundle") =>
	`${file} links out of the ${place}, so it is not written`;

/** The reason a file that changed under a confined read is not read: it is neither a link now nor the file it was. */
const changedWhileRead = (file: string) => `${file} changed while it was read; try again`;

/**
 * Read a bundle file under the write's own confinement (`AtomicFile.readText` with `confineTo`: a link at the file or
 * above it is refused, checked again after the read), keeping a leading BOM in `text`. A refusal is an answer, sorted
 * by asking {@link linkVerdict} what stands at the path now: a link that leaves the bundle (or dangles) is `escaped`,
 * so the file is neither read nor written; a link that stays inside is named as such and is not `escaped`; no link
 * any more means the file changed under the read (a link swapped in and out again, or the file vanished), reported as
 * such and not `escaped`. After a check that passed, these answers are guards reachable only through a race.
 */
export const readKeepingBom = (root: string, file: string, place?: WritePlace) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		return yield* AtomicFile.readText(path.join(root, file), { confineTo: root });
	}).pipe(
		Effect.catchTag("AtomicFileReadError", (error) =>
			error.isConfinementRefusal
				? linkVerdict(root, file).pipe(
						Effect.map((verdict) =>
							verdict === undefined
								? ({ reason: changedWhileRead(file), escaped: false } as const)
								: verdict.escapes
									? ({ reason: linksOut(file, place), escaped: true } as const)
									: ({ reason: aliasReason(file, verdict.inside), escaped: false } as const),
						),
						Effect.orElseSucceed(() => ({ reason: changedWhileRead(file), escaped: false }) as const),
					)
				: Effect.fail(error.cause),
		),
	);

/**
 * What the kit's write rule says about `file` under `root`, asked as data before the write: `undefined` when the write
 * would be confined, `{ escapes: true }` for a link whose full real location leaves the root or cannot be resolved, and
 * otherwise `{ escapes: false, inside }` with the root-relative real location. `checkConfined` decides whether the write
 * is refused and {@link classifyLink} sorts the refusal by the file's whole real path, so a link to a directory that
 * holds a link out is a link out, not an alias.
 */
const linkVerdict = (root: string, file: string) =>
	classifyLink(root, file).pipe(
		Effect.map((classified) =>
			classified._tag === "Confined"
				? undefined
				: classified._tag === "Outside"
					? ({ escapes: true } as const)
					: ({ escapes: false, inside: classified.inside } as const),
		),
	);

/** The reason a file that is, or sits under, a link to `inside` (root-relative, in the bundle) is not written. */
const aliasReason = (file: string, inside: string) =>
	`${file} is a link to ${inside}, so it is not written; fix the file it points to`;

/**
 * The reason a file is not written because it is, or sits under, a link that stays inside the bundle. Nothing is ever
 * written through a link, even one that stays in the bundle: a link loads as its own concept and its links resolve from
 * the link's directory, so a rewrite through it would change what the target's links mean. A link that leaves the
 * bundle has its own refusal ({@link linksOut}), so it is `undefined` here.
 */
export const linkedReason = (root: string, file: string) =>
	linkVerdict(root, file).pipe(
		Effect.map((verdict) => (verdict === undefined || verdict.escapes ? undefined : aliasReason(file, verdict.inside))),
		Effect.orElseSucceed(() => undefined),
	);

/** The reason a file is not written because it is, or sits under, a link of either kind; `undefined` for one that is not. */
export const anyLinkReason = (root: string, file: string, place?: WritePlace) =>
	linkVerdict(root, file).pipe(
		Effect.map((verdict) =>
			verdict === undefined ? undefined : verdict.escapes ? linksOut(file, place) : aliasReason(file, verdict.inside),
		),
	);

/** The new text of one bundle file, and the text it was planned from. */
export interface PlannedText {
	/** Bundle-relative. */
	readonly path: string;
	readonly text: string;
	/** The file's text, a leading BOM dropped, that `text` was built from; the write refuses a file that differs. */
	readonly before: string;
}

/** What a failed write names: the files already written, sorted, the one that failed and why. */
export interface FailedWrite {
	readonly written: ReadonlyArray<string>;
	readonly file: string;
	readonly reason: string;
}

/**
 * The one writer of planned edits: each file is checked again right before its atomic write, which is confined to the
 * bundle root (`AtomicFile.write` with `confineTo`: a link at the file or at a directory below the root is refused,
 * checked again before the temp is opened and just before the rename).
 *
 * `write` answers why the edit was not written, `undefined` when it was: the file is a link or under one, leaves the
 * bundle through one (`escaped` names those the load already found), is gone, or no longer holds the text the edit was
 * built from. Any other failure is `failed`'s error, which names what was already written: nothing is rolled back.
 * `written` holds each edit written so far.
 */
export const makeConfinedWriter = <Edit extends PlannedText, E>(options: {
	readonly root: string;
	/** What `root` is, for the words of a refusal; a bundle unless given. */
	readonly place?: WritePlace;
	readonly escaped: (file: string) => boolean;
	readonly failed: (failure: FailedWrite) => E;
}): {
	readonly written: ReadonlyArray<Edit>;
	readonly write: (edit: Edit) => Effect.Effect<string | undefined, E, FileSystem.FileSystem | Path.Path>;
} => {
	const { root, place } = options;
	const written: Array<Edit> = [];
	const failed = (file: string) => (cause: PlatformError.PlatformError) =>
		options.failed({ written: written.map((edit) => edit.path).sort(), file, reason: cause.message });
	/** Why this edit must not be written now, or `undefined` when it may be. */
	const withheld = (edit: Edit) =>
		Effect.gen(function* () {
			// The load's finding answers first; the kit's write rule decides every other case, a link that appeared after the
			// load included.
			if (options.escaped(edit.path)) return linksOut(edit.path, place);
			const linked = yield* anyLinkReason(root, edit.path, place);
			if (linked !== undefined) return linked;
			const current = yield* readKeepingBom(root, edit.path, place).pipe(
				Effect.catchIf(isGone, () => Effect.succeed({ reason: goneReason(edit.path) })),
			);
			if ("reason" in current) return current.reason;
			// A file already holding the intended text (a link inside the bundle names it twice) is not a lost update.
			const now = stripBom(current.text).text;
			return now === edit.before || now === stripBom(edit.text).text
				? undefined
				: `${edit.path} changed after the plan was made, so it is not written; run it again`;
		}).pipe(Effect.mapError(failed(edit.path)));
	return {
		written,
		write: (edit) =>
			Effect.gen(function* () {
				const path = yield* Path.Path;
				const reason = yield* withheld(edit);
				if (reason !== undefined) return reason;
				const outcome = yield* AtomicFile.write(path.join(root, edit.path), edit.text, { confineTo: root }).pipe(
					Effect.result,
				);
				if (Result.isSuccess(outcome)) {
					written.push(edit);
					return undefined;
				}
				if (!outcome.failure.isConfinementRefusal) return yield* Effect.fail(failed(edit.path)(outcome.failure.cause));
				// The same answers the check before the write gives; when the link is already gone again, say so.
				return (
					(yield* withheld(edit)) ?? `${edit.path} was a link while it was written, so it is not written; run it again`
				);
			}),
	};
};
