import type { PlatformError } from "effect";
import { Effect } from "effect";
import type { WritePlace } from "../edits/confinedWrite.js";
import { makeConfinedWriter, readKeepingBom } from "../edits/confinedWrite.js";
import { FixWriteError } from "../errors.js";
import type { FixRounds, PlannedFix } from "./plan.js";

/** A file with a fix to apply that was not written, and why. @public */
export interface RefusedFix {
	readonly file: string;
	readonly codes: ReadonlyArray<string>;
	readonly reason: string;
}

/** Whether `code` is one `codes` selects: named itself, or through its namespace. */
export const selects = (codes: ReadonlyArray<string>, code: string): boolean =>
	codes.includes(code) || codes.includes(code.split("/", 1)[0] ?? code);

const BOM = "\uFEFF";

/** Why a file that could not be read again before its write is not written. */
const unreadable = (file: string, { reason }: PlatformError.PlatformError): string => {
	const why =
		reason._tag === "NotFound"
			? "is not there any more"
			: reason._tag === "InvalidData"
				? "is not UTF-8 text"
				: `cannot be read (${reason._tag})`;
	return `${file} ${why}, so it is not written`;
};

/**
 * Writes the plan of a set of files under `root`, or with `dryRun` says what it would write: each write atomic, confined to
 * `root`, never through a link, and refused for a file that no longer holds the text the plan was made from.
 */
export const writeFixes = (options: {
	readonly root: string;
	/** What `root` is, for the words of a refusal. */
	readonly place: WritePlace;
	readonly plan: FixRounds;
	readonly dryRun: boolean;
}) =>
	Effect.gen(function* () {
		const { root, place, plan, dryRun } = options;
		const refused: Array<RefusedFix> = [];
		const ready: Array<PlannedFix> = [];
		const refuse = (edit: Pick<PlannedFix, "path" | "codes">, reason: string) =>
			refused.push({ file: edit.path, codes: edit.codes, reason });
		const writer = makeConfinedWriter<PlannedFix, FixWriteError>({
			root,
			place,
			escaped: () => false,
			failed: (failure) => new FixWriteError(failure),
		});
		for (const edit of plan.unsettled)
			refuse(edit, `${edit.path} has fixes that keep changing each other, so it is not written; fix it by hand`);
		for (const edit of plan.edits) {
			// The confined read refuses a link, so a dry run says what a write would. A plan is over texts without their byte
			// order mark, which the write gives back.
			const onDisk = yield* readKeepingBom(root, edit.path, place).pipe(
				Effect.catch((error) => Effect.succeed({ reason: unreadable(edit.path, error) })),
			);
			if ("reason" in onDisk) refuse(edit, onDisk.reason);
			else ready.push(onDisk.bom ? { ...edit, text: `${BOM}${edit.text}` } : edit);
		}
		if (!dryRun)
			for (const edit of ready) {
				const reason = yield* writer.write(edit);
				if (reason !== undefined) refuse(edit, reason);
			}
		return {
			edits: dryRun ? ready : [...writer.written],
			refused: refused.toSorted((a, b) => (a.file < b.file ? -1 : 1)),
		};
	});
