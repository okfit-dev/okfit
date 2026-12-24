import type { PlatformError } from "effect";
import { Effect, Result } from "effect";
import type { WritePlace } from "../edits/confinedWrite.js";
import { goneReason, makeConfinedWriter, readKeepingBom } from "../edits/confinedWrite.js";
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

/** How many files are read, and then written, at once. */
const CONCURRENCY = 8;

/** Why a file that could not be read again before its write is not written. */
const unreadable = (file: string, { reason }: PlatformError.PlatformError): string => {
	if (reason._tag === "NotFound") return goneReason(file);
	const why = reason._tag === "InvalidData" ? "is not UTF-8 text" : `cannot be read (${reason._tag})`;
	return `${file} ${why}, so it is not written`;
};

/**
 * Writes the plan of a set of files under `root`, or with `dryRun` says what it would write: each write atomic, confined to
 * `root`, never through a link, and refused for a file that no longer holds the text the plan was made from.
 *
 * @remarks
 * The files are written a few at a time; what is answered is in the plan's order. After a write that fails none begins, and
 * the error names every file written by then, those that were under way included.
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
		const onDisk = yield* Effect.forEach(
			plan.edits,
			(edit) =>
				// The confined read refuses a link, so a dry run says what a write would. A plan is over texts without their byte
				// order mark, which the write gives back.
				readKeepingBom(root, edit.path, place).pipe(
					Effect.catch((error) => Effect.succeed({ reason: unreadable(edit.path, error) })),
					Effect.map((read) => ({ edit, read })),
				),
			{ concurrency: CONCURRENCY },
		);
		for (const { edit, read } of onDisk) {
			if ("reason" in read) refuse(edit, read.reason);
			else ready.push(read.bom ? { ...edit, text: `${BOM}${edit.text}` } : edit);
		}
		let failure: FixWriteError | undefined;
		if (!dryRun)
			yield* Effect.forEach(
				ready,
				(edit) =>
					Effect.gen(function* () {
						if (failure !== undefined) return;
						// Kept as a value: a failure here must not cut off a write under way, which would go unnamed.
						const written = yield* Effect.result(writer.write(edit));
						if (Result.isFailure(written)) failure ??= written.failure;
						else if (written.success !== undefined) refuse(edit, written.success);
					}),
				{ concurrency: CONCURRENCY, discard: true },
			);
		const done = new Set(writer.written.map((edit) => edit.path));
		if (failure !== undefined) {
			const { file, reason } = failure;
			return yield* new FixWriteError({ file, reason, written: [...done].sort() });
		}
		return {
			edits: dryRun ? ready : ready.filter((edit) => done.has(edit.path)),
			refused: refused.toSorted((a, b) => (a.file < b.file ? -1 : 1)),
		};
	});
