import type { AtomicFileReadError, AtomicFileWriteError } from "@effected/files";
import { AtomicFile } from "@effected/files";
import { Effect, Option, Path } from "effect";
import { classifyLink } from "../confinement.js";
import { detectNewline, stripBom } from "../verify/locate.js";

/**
 * S-33: the plain atomic write over the kit's `AtomicFile.write`: an existing file keeps its mode, a file created for
 * the first time is simply created, and a failure at any step leaves the target untouched with no temp file behind. A
 * target without write permission is refused rather than replaced. It follows a symbolic link at the target and is
 * confined to nothing: every okfit writer (sync, verify and `okfit mv`) writes through {@link writeConfined} instead, so
 * nothing but its own tests uses this one.
 *
 * @internal
 */
export const writeAtomic = Effect.fn("Sync.writeAtomic")(function* (target: string, contents: string) {
	// The kit's `AtomicFileWriteError` names the failed step; the published sync and move unions carry the
	// `PlatformError` it wraps, unchanged.
	yield* AtomicFile.write(target, contents).pipe(Effect.mapError((error) => error.cause));
});

/**
 * `AtomicFile.readText` of a bundle file that a writer will edit and write back, confined to `root` (`confineTo`): a link at
 * the file or at a directory below the root is refused, checked again after the read, so the text a writer works from is
 * never the text of a file reached through a link (#524; the open-then-check races it leaves are the kit's). A refusal
 * is an answer: `{ refused }` carries the {@link LinkRefusal}, and the file is neither read nor written. The text keeps
 * a leading BOM in `text`, which `readFileString` drops, and `bom` says whether it had one; invalid UTF-8 fails with the
 * `PlatformError` of reason `InvalidData` as a plain read of the file does.
 *
 * @internal
 */
export const readConfined = Effect.fn("Sync.readConfined")(function* (root: string, target: string) {
	return yield* AtomicFile.readText(target, { confineTo: root }).pipe(
		Effect.catchTag("AtomicFileReadError", (error) =>
			error.isConfinementRefusal ? Effect.succeed({ refused: refusalOf(error) } as const) : Effect.fail(error.cause),
		),
	);
});

/**
 * Why sync, verify or `sync --publication` did not write a file because a link stands at it or at a directory below the
 * root: `symlinked` for a link whose whole real path stays inside the bundle (an alias), `symlink-escape` for one that
 * leaves it or cannot be resolved, `changed-during-read` for a read whose path resolved elsewhere under it
 * ({@link readOptionalOrSkip}). Every writer reports it as it is, so a consumer can tell an alias from a link out.
 *
 * @internal
 */
export type LinkRefusal = "symlinked" | "symlink-escape" | "changed-during-read";

/**
 * The {@link LinkRefusal} a kit confinement refusal says, read off the refusal itself (`AtomicFile`'s `linkLeads`: whether
 * the link behind it leads inside the root or outside it, judged on the file's whole real path): `inside` is
 * `symlinked`, `outside` is `symlink-escape`. These two operations use the kit's default rule, which refuses any link,
 * so the only refusal that says nothing about a link is a path that is not under the root at all (or is the root):
 * containment that cannot be shown is a link out, `symlink-escape`. (`changed`, which says a path resolved twice to
 * different places, belongs to `links: "resolve"`; {@link readOptionalOrSkip} reads that way and asks for itself.)
 *
 * @internal
 */
const refusalOf = (error: AtomicFileReadError | AtomicFileWriteError): "symlinked" | "symlink-escape" =>
	Option.contains(error.linkLeads, "inside") ? "symlinked" : "symlink-escape";

/**
 * What stands at `relative` under `root` for a writer, asked with the kit's write rule (`classifyLink`): `undefined`
 * when no link is in the way, otherwise the {@link LinkRefusal} a writer reports. A failure of the check itself (an
 * absent root) is the error channel's.
 *
 * @internal
 */
export const linkedAt = Effect.fn("Sync.linkedAt")(function* (root: string, relative: string) {
	const classified = yield* classifyLink(root, relative);
	const refusal: "symlinked" | "symlink-escape" | undefined =
		classified._tag === "Confined" ? undefined : classified._tag === "Inside" ? "symlinked" : "symlink-escape";
	return refusal;
});

/**
 * The one atomic write every sync mode and verify share, confined to `root` (`AtomicFile.write` with `confineTo`): a
 * link at the file or at any directory below the root is refused, checked again before the temp is opened and just
 * before the rename, so nothing is ever written through a link, one that stays inside the bundle included (#534). A
 * refusal is an answer, not a failure: `undefined` means the file was written, otherwise `symlinked` or `symlink-escape`
 * says why it was not (the kit's own `linkLeads` of the refusal, so nothing is asked a second time) and the file is as it
 * was. Any other failure is the `PlatformError` the kit wraps. A link swapped in
 * between the kit's last check and its rename call can still redirect the rename: the file system names files by path.
 *
 * @internal
 */
export const writeConfined = Effect.fn("Sync.writeConfined")(function* (
	root: string,
	target: string,
	contents: string,
) {
	return yield* AtomicFile.write(target, contents, { confineTo: root }).pipe(
		Effect.as(undefined),
		Effect.catchTag("AtomicFileWriteError", (error) =>
			error.isConfinementRefusal ? Effect.succeed(refusalOf(error)) : Effect.fail(error.cause),
		),
	);
});

/**
 * A line ending sync can keep: LF or CRLF. A lone CR is not one; a file whose only line breaks are lone CRs counts as
 * LF.
 *
 * @internal
 */
export type Newline = "\n" | "\r\n";

/**
 * Read a file that may not exist yet, confined to `root` by real path (OKF 0.3 section 3.2). A link at the file or at a
 * directory below the root is a skip before anything is read, `symlinked` when it stays inside the bundle and
 * `symlink-escape` when it leaves it (sync never writes through a link, #534). The read itself is `AtomicFile.readText`
 * with `links: "resolve"`, resolving the target before the read and again after it, so a file swapped for a link after
 * that check is never read. Decoding is strict: a file that is not valid UTF-8 fails with a
 * `PlatformError` of reason `InvalidData` naming it, and nothing is written.
 *
 * A refused read is an answer, not a failure: `{ skip }` carries the `SkipReason` a sync mode records: `symlinked` and
 * `symlink-escape` as above (the latter also for a file swapped for a link out, or one that dangles), and
 * `changed-during-read` for one that changed under the read (transient: sync again). Neither file is read. An absent file is `text: undefined`, unless it is absent because it
 * sits behind a dangling link or under a directory that links out, which is an escape. `text` is the content without
 * its leading BOM, `bom` the BOM that was stripped (`""` when none) and `newline` the file's line ending
 * (`detectNewline` of the text: CRLF when its first LF is preceded by CR, otherwise LF, so a file with no LF, or an
 * absent one, is LF), so a writer can work in LF, compare with {@link toLf}, and write
 * `bom + withNewline(contents, newline)`. The write that follows is `writeConfined`.
 *
 * @internal
 */
export const readOptionalOrSkip = (root: string, target: string) =>
	Effect.gen(function* () {
		// Sync never writes through a link (#534), so a file behind one is not read to be rewritten either: an alias that
		// stays inside the bundle is `symlinked`, one that leaves it or dangles `symlink-escape`.
		const path = yield* Path.Path;
		const linked = yield* linkedAt(root, path.relative(root, target));
		if (linked !== undefined) return { skip: linked } as const;
		return yield* readFollowing(root, target);
	});

const readFollowing = (root: string, target: string) =>
	AtomicFile.readText(target, { confineTo: root, links: "resolve" }).pipe(
		Effect.map(({ text: raw }) => {
			const { text, bom } = stripBom(raw);
			return { text, bom, newline: detectNewline(text) } as {
				readonly text: string | undefined;
				readonly bom: string;
				readonly newline: Newline;
			};
		}),
		Effect.catchTag("AtomicFileReadError", (error) => {
			// A refusal says by itself what happened (the kit's `linkLeads`, of what stands at the path now): a path that
			// resolved elsewhere between the two resolutions is `changed` and transient, unless what stands there now leads
			// out of the root; any other refusal is a link out (resolved outside, opened outside, or not under the root).
			if (error.isConfinementRefusal) {
				const moved = Option.contains(error.refusalReason, "changed") && !Option.contains(error.linkLeads, "outside");
				return Effect.succeed({
					skip: moved ? ("changed-during-read" as const) : ("symlink-escape" as const),
				} as const);
			}
			const { cause } = error;
			if (cause.reason._tag !== "NotFound") return Effect.fail(cause);
			// An absent file is no refusal to read, so ask where the path stands now: after the failure so a swap during the
			// read keeps its answer. A location outside the real root, or one that cannot be resolved, is a link out;
			// `Absent` is also what the kit answers for a dangling link that points inside the root, which it names in
			// `danglingLink`, and sync skips it.
			return AtomicFile.checkReadable(target, { confineTo: root, links: "resolve" }).pipe(
				Effect.map(
					(now) =>
						(now._tag === "Refused" || (now._tag === "Absent" && now.danglingLink !== undefined)
							? { skip: "symlink-escape" as const }
							: { text: undefined, bom: "", newline: "\n" as const }) as
							| { readonly skip: "symlink-escape" | "changed-during-read" }
							| { readonly text: string | undefined; readonly bom: string; readonly newline: Newline },
				),
			);
		}),
	);

/**
 * `text` (LF throughout, as the renderers produce it) in the given line ending. For CRLF every LF becomes CRLF; text
 * that already carries CRLF is not doubled. The rule covers LF and CRLF only: a sync rewrite uses the file's first
 * newline throughout (#505), the same rule verify uses, and a file with no LF is written LF.
 *
 * @internal
 */
export const withNewline = (text: string, newline: Newline): string =>
	newline === "\n" ? text : text.replace(/\r?\n/g, "\r\n");

/**
 * `text` with every CRLF turned into LF (a lone CR is left alone): the form sync merges and compares in, so a file
 * that differs from a render only in its line endings is not a change (#505).
 *
 * @internal
 */
export const toLf = (text: string): string => text.replace(/\r\n/g, "\n");

/**
 * The baseline a mode records for a file it will write: the text the bundle load read (`loaded`), or `null` ("must
 * still be absent") when the load saw no such file (`loadedFiles`, the bundle-relative files of a real `Bundle.load`,
 * does not hold `relative`), so a file created after the load is refused at apply, never overwritten. `undefined`
 * (no baseline: `planSync` reads the target itself) when `loadedFiles` is not given, as for a hand-built bundle, or
 * when the load saw the file but kept no text for it.
 *
 * @internal
 */
export const loadedBaseline = (
	loaded: string | undefined,
	relative: string,
	loadedFiles: ReadonlySet<string> | undefined,
): string | null | undefined => loaded ?? (loadedFiles !== undefined && !loadedFiles.has(relative) ? null : undefined);

/**
 * A write a sync mode would perform: the plan half of plan/apply. `target` is
 * the absolute path written, atomically; `contents` the full text. `before`
 * is the baseline `applySyncPlan` checks: the text the bundle load read from `target` (a mode sets it from the loaded
 * document), `null` when the load saw no such file (it must still be absent), or, when a mode set none, what `planSync` reads from `target` last (`null` = the file was absent).
 * `applySyncPlan` refuses to run when a target no longer matches it.
 * A write without `before` is applied unchecked.
 *
 * @public
 */
export interface PendingWrite {
	readonly target: string;
	readonly contents: string;
	readonly before?: string | null;
}
