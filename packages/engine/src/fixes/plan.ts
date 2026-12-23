import type { MarkdownEdit } from "@effected/markdown";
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
	/** One entry per file that changes and settled, by path. */
	readonly edits: ReadonlyArray<PlannedFix>;
	/** The files that were still changing at the last round, by path, with the codes of their fixes, which undo or feed each other. */
	readonly unsettled: ReadonlyArray<Pick<PlannedFix, "path" | "codes">>;
	/** Whether every file settled. */
	readonly settled: boolean;
}

/** The most rounds a plan applies before it gives up on settling. */
const MAX_ROUNDS = 10;

/** Sums over a line of `size` places, each of which can be added to: both in the logarithm of `size`. */
const makeTally = (size: number) => {
	const sums = new Int32Array(size + 1);
	return {
		add: (at: number, amount: number): void => {
			for (let index = at + 1; index <= size; index += index & -index) sums[index] = (sums[index] ?? 0) + amount;
		},
		/** The sum of the places before `at`. */
		before: (at: number): number => {
			let sum = 0;
			for (let index = at; index > 0; index -= index & -index) sum += sums[index] ?? 0;
			return sum;
		},
	};
};

/**
 * The edits of the fixes that can be applied to `text` together: each fix in turn is taken whole, or left out when an
 * edit of it meets one already taken.
 */
const takeTogether = (text: string, fixes: ReadonlyArray<DiagnosticFix>): ReadonlyArray<MarkdownEdit> => {
	const size = text.length + 2;
	const starts = makeTally(size);
	// One more where an edit starts and one less where it ends, so the sum up to a place says whether an edit covers it.
	const covers = makeTally(size);
	const meets = ({ offset, length }: MarkdownEdit): boolean =>
		// Two fixes have no order between them at one place, so an insert meets whatever starts where it stands.
		covers.before(offset + 1) > 0 || starts.before(offset + Math.max(length, 1)) > starts.before(offset);
	const taken: Array<MarkdownEdit> = [];
	for (const { edits } of fixes) {
		if (edits.some(meets)) continue;
		for (const edit of edits) {
			starts.add(edit.offset, 1);
			covers.add(edit.offset, 1);
			covers.add(edit.offset + edit.length, -1);
			taken.push(edit);
		}
	}
	return taken;
};

/** One round over one file: its text with the fixes applied that can be applied together. */
const applyRound = (text: string, diagnostics: ReadonlyArray<Diagnostic>): string => {
	const composed = MarkdownFixes.compose(text, diagnostics);
	// The offsets of every other fix are of the text before, so they wait for the next round.
	if (composed !== text) return composed;
	const others = diagnostics.flatMap(({ fix }) =>
		fix === undefined || fix.group === MarkdownFixes.group ? [] : [fix],
	);
	return DiagnosticFix.applyAll(text, takeTogether(text, others));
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
 * After ten rounds that each changed something the plan stops. A file the next round would change again is `unsettled` and
 * has no edit: its text is one step of a loop. The files that settled keep theirs.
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
		let unsettled: ReadonlySet<string> = new Set();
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
			for (const { file, diagnostics } of next)
				codes.set(file, new Set([...(codes.get(file) ?? []), ...diagnostics.map(({ code }) => code)]));
			if (next.length === 0 || round === MAX_ROUNDS) {
				unsettled = new Set(next.map(({ file }) => file));
				break;
			}
			for (const { file, text } of next) changed.set(file, text);
		}
		const codesOf = (file: string): ReadonlyArray<string> => [...(codes.get(file) ?? [])].sort();
		const edits = [...changed]
			.map(
				([path, text]): PlannedFix => ({
					path,
					before: before.get(path) ?? text,
					text,
					codes: codesOf(path),
				}),
			)
			.filter((edit) => edit.text !== edit.before && !unsettled.has(edit.path))
			.sort((a, b) => (a.path < b.path ? -1 : 1));
		return {
			edits,
			unsettled: [...unsettled].sort().map((path) => ({ path, codes: codesOf(path) })),
			settled: unsettled.size === 0,
		};
	});
