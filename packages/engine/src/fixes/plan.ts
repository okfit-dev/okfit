import { MarkdownEdit } from "@effected/markdown";
import type { Diagnostic } from "@okfit/core";
import { DiagnosticFix, MarkdownFixes } from "@okfit/core";
import { Effect } from "effect";

/**
 * One file with the diagnostics about it that carry a fix. Every edit is an offset into `text`.
 *
 * @public
 */
export interface FixableFile {
	/** Bundle-relative. */
	readonly file: string;
	/** The text the diagnostics are of, without a byte order mark. */
	readonly text: string;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
}

/** The new text of one file and the codes whose fixes made it. @public */
export interface PlannedFix {
	/** Bundle-relative. */
	readonly path: string;
	/** The text the plan was made from, without a byte order mark. */
	readonly before: string;
	readonly text: string;
	/** Sorted, each once. */
	readonly codes: ReadonlyArray<string>;
}

/** What {@link planFixes} comes to. @public */
export interface FixRounds {
	/** One entry per file that changes, by path. */
	readonly edits: ReadonlyArray<PlannedFix>;
	/** `false` when the last round still left a fix to apply: the fixes undo or feed each other. */
	readonly settled: boolean;
}

/** The most rounds a plan applies before it gives up on settling. */
const MAX_ROUNDS = 10;

/** Whether two edits cannot both be applied in one round. */
const meets = (a: MarkdownEdit, b: MarkdownEdit): boolean =>
	// Two edits at one place have no order between them, so an insert meets whatever starts where it stands.
	a.offset === b.offset || (a.offset < b.offset + b.length && b.offset < a.offset + a.length);

/** One round over one file: its text with the fixes applied that can be applied together. */
const applyRound = (text: string, diagnostics: ReadonlyArray<Diagnostic>): string => {
	const composed = MarkdownFixes.compose(text, diagnostics);
	// The offsets of every other fix are of the text before, so they wait for the next round.
	if (composed !== text) return composed;
	const taken: Array<MarkdownEdit> = [];
	for (const { fix } of diagnostics) {
		if (fix === undefined || fix.group === MarkdownFixes.group) continue;
		if (!fix.edits.some((edit) => taken.some((other) => meets(edit, other)))) taken.push(...fix.edits);
	}
	return MarkdownEdit.applyAll(text, taken);
};

/**
 * Plans the fixes of a set of files in rounds: apply what can be applied together, check the new texts, and go on until
 * nothing changes.
 *
 * @remarks
 * Pure over texts: `check` is the only thing it asks, and it writes nothing. `check` is given the text of every file
 * the plan has changed so far (none at first) and answers the files whose diagnostics carry a fix, in report order; it
 * reports no suppressed diagnostic and none that is `off`, so none is fixed. In one round over one file the markdown
 * rules' fixes are applied together as markdownlint does (`MarkdownFixes.compose`); with none of those, each other fix
 * is applied whole in report order unless it meets one already taken, which leaves it to the next round, where the check
 * says whether it is still wanted. A fix that does not fit its text is left out.
 *
 * After ten rounds that each changed something the plan stops: `settled` is `false` and the texts are those of the last
 * round.
 *
 * @public
 */
export const planFixes = <E = never, R = never>(options: {
	readonly check: (changed: ReadonlyMap<string, string>) => Effect.Effect<ReadonlyArray<FixableFile>, E, R>;
	/** Which diagnostics to fix. */
	readonly applies: (diagnostic: Diagnostic, file: string) => boolean;
}): Effect.Effect<FixRounds, E, R> =>
	Effect.gen(function* () {
		const before = new Map<string, string>();
		const changed = new Map<string, string>();
		const codes = new Map<string, Set<string>>();
		let settled = false;
		for (let round = 0; ; round++) {
			const next: Array<FixableFile> = [];
			for (const { file, text, diagnostics } of yield* options.check(changed)) {
				const wanted = diagnostics.filter(
					(diagnostic) =>
						diagnostic.fix !== undefined &&
						options.applies(diagnostic, file) &&
						DiagnosticFix.fits(diagnostic.fix, text),
				);
				const fixed = applyRound(text, wanted);
				if (fixed === text) continue;
				if (!before.has(file)) before.set(file, text);
				next.push({ file, text: fixed, diagnostics: wanted });
			}
			settled = next.length === 0;
			if (settled || round === MAX_ROUNDS) break;
			for (const { file, text, diagnostics } of next) {
				changed.set(file, text);
				codes.set(file, new Set([...(codes.get(file) ?? []), ...diagnostics.map(({ code }) => code)]));
			}
		}
		const edits = [...changed]
			.map(
				([path, text]): PlannedFix => ({
					path,
					before: before.get(path) ?? text,
					text,
					codes: [...(codes.get(path) ?? [])].sort(),
				}),
			)
			.filter((edit) => edit.text !== edit.before)
			.sort((a, b) => (a.path < b.path ? -1 : 1));
		return { edits, settled };
	});
