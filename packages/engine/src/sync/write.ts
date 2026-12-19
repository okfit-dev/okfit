import { AtomicFile } from "@effected/files";
import { Effect } from "effect";
import { detectNewline, stripBom } from "../verify/locate.js";

/**
 * S-33: the one atomic write every sync mode shares, over the kit's
 * `AtomicFile.write`. A symlinked `index.md`/`log.md`/concept file is written
 * through its link, an existing file keeps its mode, a file `sync` creates for
 * the first time is simply created, and a failure at any step leaves the
 * target untouched with no temp file behind. A target without write permission
 * is refused rather than replaced.
 *
 * @internal
 */
export const writeAtomic = Effect.fn("Sync.writeAtomic")(function* (target: string, contents: string) {
	// The kit's `AtomicFileWriteError` names the failed step; the published sync and move unions carry the
	// `PlatformError` it wraps, unchanged.
	yield* AtomicFile.write(target, contents).pipe(Effect.mapError((error) => error.cause));
});

/**
 * `AtomicFile.readText` of a file the caller has already found, failing with the `PlatformError` the kit's
 * `AtomicFileReadError` wraps: the published sync, move and verify unions carry that error, unchanged. The text keeps a
 * leading BOM, which `readFileString` drops.
 *
 * @internal
 */
export const readAtomic = (target: string) => AtomicFile.readText(target).pipe(Effect.mapError((error) => error.cause));

/**
 * A line ending sync can keep: LF or CRLF. A lone CR is not one; a file whose only line breaks are lone CRs counts as
 * LF.
 *
 * @internal
 */
export type Newline = "\n" | "\r\n";

/**
 * Read a file that may not exist yet, confined to `root` by real path (OKF 0.3 section 3.2): `AtomicFile.readText` with
 * `links: "resolve"` follows a link that stays inside the bundle (sync writes through one) and refuses one that leaves
 * it, resolving the target before the read and again after it, so a file swapped for a link out after the caller's
 * `escapesBundle` check is never read. Decoding is strict: a file that is not valid UTF-8 fails with a
 * `PlatformError` of reason `InvalidData` naming it, and nothing is written.
 *
 * A refused read is an answer, not a failure: `{ skip }` carries the `SkipReason` a sync mode records, `symlink-escape`
 * for a file that now leaves `root` (or dangles) and `changed-during-read` for one that changed under the read
 * (transient: sync again). Neither file is read. An absent file is `text: undefined`, unless it is absent because it
 * sits behind a dangling link or under a directory that links out, which is an escape. `text` is the content without
 * its leading BOM, `bom` the BOM that was stripped (`""` when none) and `newline` the file's line ending
 * (`detectNewline` of the text: CRLF when its first LF is preceded by CR, otherwise LF, so a file with no LF, or an
 * absent one, is LF), so a writer can work in LF, compare with {@link toLf}, and write
 * `bom + withNewline(contents, newline)`. The write that follows stays a check then `writeAtomic`.
 *
 * @internal
 */
export const readOptionalOrSkip = (root: string, target: string) =>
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
			const { cause } = error;
			const absent = cause.reason._tag === "NotFound";
			const refused = error.isConfinementRefusal;
			if (!absent && !refused) return Effect.fail(cause);
			// Ask where the path stands now, after the failure so a swap during the read keeps its answer: a place under
			// the real root (`Absent`, or `Confined` once the file appeared) is absent or changed; a location outside it,
			// or one that cannot be resolved, is a link out.
			return AtomicFile.checkReadable(target, { confineTo: root, links: "resolve" }).pipe(
				// `Absent` is also what the kit answers for a dangling link that points inside the root; it names that link in
				// `danglingLink`, and sync skips it.
				Effect.map(
					(now) =>
						(now._tag === "Refused" || (now._tag === "Absent" && now.danglingLink !== undefined)
							? { skip: "symlink-escape" as const }
							: absent
								? { text: undefined, bom: "", newline: "\n" as const }
								: { skip: "changed-during-read" as const }) as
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
