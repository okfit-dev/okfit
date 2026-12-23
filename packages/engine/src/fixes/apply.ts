import type { Diagnostic } from "@okfit/core";
import type { DateTime, FileSystem, PlatformError } from "effect";
import { Effect, Option, Path } from "effect";
import { guardWrite } from "../config/access.js";
import type { BundleEntry } from "../config/set.js";
import { makeConfinedWriter, readKeepingBom } from "../edits/confinedWrite.js";
import type { Engine } from "../engine/Engine.js";
import type { BundleReadOnlyError } from "../errors.js";
import { FixWriteError } from "../errors.js";
import type { RevalidateError, RevalidateTier } from "../session/tier.js";
import type { PlannedFix } from "./plan.js";
import { planFixes } from "./plan.js";

/**
 * What to fix in one bundle and whether to write it.
 *
 * @public
 */
export interface ApplyFixesOptions {
	/**
	 * An engine that has validated the bundle and that nothing else uses meanwhile: each round of the plan is an event over
	 * the planned texts as open documents. They are closed again at the end, and the results of the last round stay until the
	 * caller validates again.
	 */
	readonly engine: Engine;
	readonly entry: BundleEntry;
	/** Bundle-relative paths to fix; absent, every file. */
	readonly files?: ReadonlySet<string>;
	/** Codes to fix, a namespace (`markdown`) standing for each of its codes; absent, every code. */
	readonly codes?: ReadonlyArray<string>;
	readonly now: DateTime.Utc;
	/** The tier the bundle was validated on, which each round runs on too: on `edit` no check asks git. */
	readonly tier: RevalidateTier;
	/** Plan and write nothing: the one form a read-only bundle allows. */
	readonly dryRun: boolean;
}

/**
 * What {@link applyFixes} did, or with `dryRun` would do.
 *
 * @public
 */
export interface AppliedFixes {
	/** The files written, by path. */
	readonly edits: ReadonlyArray<PlannedFix>;
	/** The files with a fix to apply that were not written, and why. */
	readonly refused: ReadonlyArray<{
		readonly file: string;
		readonly codes: ReadonlyArray<string>;
		readonly reason: string;
	}>;
	/** The ids of the written concepts whose verification was current and is not any more, sorted. */
	readonly drifts: ReadonlyArray<string>;
	/** `false` when the fixes of a file kept changing each other; each such file is in `refused`. */
	readonly settled: boolean;
}

/** Whether `code` is one `codes` selects: named itself, or through its namespace. */
const selects = (codes: ReadonlyArray<string>, code: string): boolean =>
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
 * Applies the safe fixes of one bundle's findings: plans them over the whole bundle ({@link planFixes}), then writes
 * each changed file.
 *
 * @remarks
 * A suggestion (`safe: false`) is never applied, nor is the fix of a finding that is suppressed or `off`. Each write is
 * atomic, confined to the bundle, never through a link, and refused for a file that no longer holds the text the plan
 * was made from; a refusal is reported and the other files are written. So is a file that cannot be read by then, or is
 * not UTF-8, and one whose fixes keep changing each other. A write that fails for another reason fails with
 * {@link FixWriteError}, which names the files already written: nothing is rolled back.
 *
 * It is an ordinary content edit: `generated`, `verified` and every recorded digest stay as they are, so a verified
 * concept it changes is in `drifts`. A read-only bundle is refused before anything is planned, except with `dryRun`.
 *
 * @public
 */
export const applyFixes = Effect.fn("Fixes.apply")(function* (
	options: ApplyFixesOptions,
): Effect.fn.Return<
	AppliedFixes,
	RevalidateError | PlatformError.PlatformError | FixWriteError | BundleReadOnlyError,
	FileSystem.FileSystem | Path.Path
> {
	const { engine, entry, files, codes, now, tier, dryRun } = options;
	yield* guardWrite(entry, dryRun);
	const path = yield* Path.Path;
	const root = entry.root;
	const opened = new Map<string, string>();

	/** The findings of the bundle with the files in `changed` as they would be. */
	const check = (changed: ReadonlyMap<string, string>) =>
		Effect.gen(function* () {
			if (changed.size > 0) {
				const changes = [...changed].flatMap(([file, text]) => {
					const held = opened.get(file);
					opened.set(file, text);
					return held === text
						? []
						: [
								{
									_tag: held === undefined ? ("DocumentOpened" as const) : ("DocumentChanged" as const),
									path: path.join(root, file),
									text,
								},
							];
				});
				const outcome = yield* engine.dispatch({ changes, now, tier, validate: [root] });
				for (const one of outcome.bundles.values()) if (one._tag === "Failed") return yield* Effect.fail(one.error);
			}
			return yield* engine.fixes(root);
		});
	const applies = ({ fix, code }: Diagnostic, file: string): boolean =>
		fix?.safe === true && (files === undefined || files.has(file)) && (codes === undefined || selects(codes, code));

	const current = Effect.map(
		engine.signals(root),
		(signals) =>
			new Set(
				[...Option.getOrElse(signals, () => new Map())].flatMap(([id, { integrity }]) =>
					integrity === "current" ? [id] : [],
				),
			),
	);
	const verified = yield* current;
	const { plan, still } = yield* Effect.gen(function* () {
		const planned = yield* planFixes({ check, applies });
		return { plan: planned, still: yield* current };
	}).pipe(
		Effect.ensuring(
			Effect.suspend(() =>
				engine.dispatch({
					changes: [...opened.keys()].map((file) => ({ _tag: "DocumentClosed", path: path.join(root, file) })),
					now,
					tier: "edit",
					validate: "none",
				}),
			),
		),
	);

	const refused: Array<AppliedFixes["refused"][number]> = [];
	const ready: Array<PlannedFix> = [];
	const refuse = (edit: Pick<PlannedFix, "path" | "codes">, reason: string) =>
		refused.push({ file: edit.path, codes: edit.codes, reason });
	const writer = makeConfinedWriter<PlannedFix, FixWriteError>({
		root,
		escaped: () => false,
		failed: (failure) => new FixWriteError(failure),
	});
	for (const edit of plan.unsettled)
		refuse(edit, `${edit.path} has fixes that keep changing each other, so it is not written; fix it by hand`);
	for (const edit of plan.edits) {
		// The confined read refuses a link, so a dry run says what a write would. The engine reads a file without its byte
		// order mark, which the write gives back.
		const onDisk = yield* readKeepingBom(root, edit.path).pipe(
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
	const edits = dryRun ? ready : [...writer.written];
	return {
		edits,
		refused: refused.toSorted((a, b) => (a.file < b.file ? -1 : 1)),
		drifts: edits
			.map((edit) => edit.path.slice(0, -".md".length))
			.filter((id) => verified.has(id) && !still.has(id))
			.sort(),
		settled: plan.settled,
	};
});
