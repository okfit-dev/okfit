import type { Document } from "@effected/cli-kit";
import { Doc } from "@effected/cli-kit";
import { GENERATED_AT_TOLERANCE_TEXT, INTEGRITY_KEY } from "@okfit/core";
import type { BundleSet, NotCurrentDetail, NotRecorded, VerifyBundlePlan, VerifySkip } from "@okfit/engine";
import { notRecordedText } from "@okfit/engine";
import { bundleHeading } from "../internal/bundle-set.js";
/** @internal */
export interface VerifyLines {
	readonly id: string;
	readonly by: string;
	readonly at: string;
	/** Every prior entry by the SAME actor, in list order (V-2). */
	readonly priorAt: ReadonlyArray<string>;
	readonly dryRun: boolean;
	/** The exact bytes a real run would splice in; printed only when `dryRun`. */
	readonly fragment: string;
	/** Issue #185: the status change requested, or `null` when no status flag was given. */
	readonly status: { readonly from: string | null; readonly to: string } | null;
	/** The exact status bytes a real run would splice in; printed only when `dryRun`. */
	readonly statusFragment: string | null;
	/** Why the concept's prior human verification had drifted (this run re-verifies it), else `null`/absent. */
	readonly priorDrift?: string | null;
	/** The cited files whose digest was not recorded; one line each, last. */
	readonly notRecorded: ReadonlyArray<NotRecorded>;
}

/**
 * The lines announcing prior attestations: a re-verify of drifted content when this actor
 * had verified it before, else one per prior entry (V-2). An actor with no prior entry gets
 * the first-time wording even when another actor's entry had drifted: it is not re-verifying.
 */
const priorLines = (input: VerifyLines): ReadonlyArray<string> =>
	input.priorDrift === undefined || input.priorDrift === null || input.priorAt.length === 0
		? input.priorAt.map((at) => `already verified by ${input.by} at ${at}; appending`)
		: [`re-verifying (was drifted: ${input.priorDrift})`];

/**
 * Indent every line of `fragment` two spaces for display under a
 * `would write:` header, dropping the single trailing empty line a
 * newline-terminated fragment produces on split (I3).
 */
const indentFragment = (fragment: string): ReadonlyArray<string> => {
	const lines = fragment.split(/\r\n|\n/);
	return (lines[lines.length - 1] === "" ? lines.slice(0, -1) : lines).map((line) => `  ${line}`);
};

const statusSuffixOf = (status: VerifyLines["status"]): string =>
	status === null
		? ""
		: status.from === status.to
			? `; status already ${status.to}`
			: `; status ${status.from ?? "(absent)"} -> ${status.to}`;

/** A fragment as a `Doc.verbatim` block: indented two spaces, never wrapped, trailing newline dropped (I3). */
const fragmentBlock = (fragment: string) => Doc.verbatim(indentFragment(fragment).join("\n"));

/**
 * V-11's human output: one line per fact. One `already verified` line per
 * prior entry by the same actor, in list order (V-2 says "entries",
 * plural), then the success line. A prior entry by a DIFFERENT actor is
 * not called out: it stays on disk untouched (V-1) and is simply not this
 * line's subject. Under `--dry-run` (I3), a `would write:` header and the
 * exact fragment a real run would splice in follow, so the preview
 * exercises — and shows — the same edit the write path would make.
 *
 * @internal
 */
export const humanVerify = (input: VerifyLines): ReadonlyArray<string> => {
	const statusSuffix = statusSuffixOf(input.status);
	return [
		...priorLines(input),
		input.dryRun
			? `would verify ${input.id} by ${input.by} at ${input.at}${statusSuffix} (dry run, nothing written)`
			: `verified ${input.id} by ${input.by} at ${input.at}${statusSuffix}`,
		...(input.dryRun ? ["would write:", ...indentFragment(input.fragment)] : []),
		...(input.dryRun && input.statusFragment !== null
			? ["would set status:", ...indentFragment(input.statusFragment)]
			: []),
		...input.notRecorded.map(notRecordedText),
	];
};

/** Issue #138: `humanVerifyBatch`'s input shape. @internal */
export interface VerifyBatchLines {
	readonly by: string;
	readonly at: string;
	readonly dryRun: boolean;
	readonly verified: ReadonlyArray<{
		readonly id: string;
		readonly fragment: string;
		readonly notRecorded: ReadonlyArray<NotRecorded>;
	}>;
	readonly skipped: ReadonlyArray<VerifySkip>;
}

/**
 * What to do about a concept a verification at the given time would not count for, by kind: the same step
 * `okfit verify <id>` names when it refuses that concept alone (#504).
 *
 * @internal
 */
export const notCurrentReason = (detail: NotCurrentDetail): string => {
	const g = detail.generatedAt;
	switch (detail.kind) {
		case "future":
			return `generated.at ${g} is later than now, so no verification made now would count; run okfit sync, which re-stamps it to now (commit any edits to it first), then verify it again`;
		case "near-future":
			return `generated.at ${g} is later than now by less than ${GENERATED_AT_TOLERANCE_TEXT}, so no verification made now would count yet; check the clock, or verify it again at or after ${g}`;
		case "blocked":
			return `generated.at ${g} is later than now, and okfit sync will not re-stamp it, because the verification dated ${detail.blockedBy} would then count without a re-verification; a human must correct generated.at or that verification`;
		default:
			return `generated.at ${g} is later than the verification time ${detail.at}, so a verification then would not count; verify it at or after ${g}, or omit --at to verify now`;
	}
};

/** A skip for a link that leaves the bundle: there is no file inside the bundle to name instead. */
const SYMLINK_ESCAPE_SKIP =
	"is, or sits under, a symbolic link that leaves the bundle, so okfit never writes through it";

const skippedReason = (entry: VerifySkip, input: VerifyBatchLines): string =>
	entry.reason === "draft"
		? `status draft, so a batch leaves it out; verify it on its own with okfit verify ${entry.id} --stable to settle it, or --draft to keep it a draft`
		: entry.reason === "deprecated"
			? `status deprecated, so a batch leaves it out, and a batch has nothing to verify while it is retired; if it is current again, set its status, or verify it with okfit verify ${entry.id} --stable`
			: entry.reason === "already-verified"
				? `already verified by ${input.by}, and that verification still covers its content; nothing to do; if code it cites changed, read that code and verify it by its id; if it is past stale_after, okfit stale --verify rolls that date forward`
				: entry.reason === "unknown-status" && entry.status !== undefined
					? `status "${entry.status}" is not draft, stable or deprecated, so it cannot be verified; set its status in the frontmatter, or verify it on its own with okfit verify ${entry.id} --stable or --draft`
					: entry.reason === "not-current" && entry.notCurrent !== undefined
						? notCurrentReason(entry.notCurrent)
						: entry.reason === "changed-during-read"
							? "changed or was removed while okfit was running, so it was not verified; run okfit verify again"
							: entry.reason === "symlinked"
								? "is, or sits under, a symbolic link, so okfit never writes through it; verify the file it points to"
								: entry.reason === "symlink-escape"
									? SYMLINK_ESCAPE_SKIP
									: entry.reason === "changed-since-shown"
										? "changed or was removed since it was shown, or code it cites did, so it was not verified; run okfit verify again"
										: entry.reason === "content-unhashable"
											? "its content cannot be hashed, so it was not verified"
											: entry.reason;

const skippedLine = (entry: VerifySkip, input: VerifyBatchLines): string =>
	`skipped ${entry.id}: ${skippedReason(entry, input)}`;

/**
 * The line for a concept a `--revoke` of several left alone, because a link stood at it, or it changed, after the plan
 * was made. The rest of the list was still revoked.
 *
 * @internal
 */
export const humanRevokeSkipped = (entry: VerifySkip): string =>
	entry.reason === "symlinked"
		? `skipped ${entry.id}: is, or sits under, a symbolic link, so okfit never writes through it; revoke from the file it points to`
		: entry.reason === "symlink-escape"
			? `skipped ${entry.id}: ${SYMLINK_ESCAPE_SKIP}`
			: `skipped ${entry.id}: changed or was removed while okfit was running, so nothing was revoked; run okfit verify --revoke again`;

/** What a batch says under a concept of the cited files it did not record. */
const batchNotRecorded = (entry: VerifyBatchLines["verified"][number]): ReadonlyArray<string> =>
	entry.notRecorded.map((one) => `  ${notRecordedText(one)}`);

/**
 * V-11-at-batch-scale (#138): one line per skipped candidate, then one line
 * (or, under `--dry-run`, three) per verified concept with one more for each cited
 * file it did not record, then a trailing tally.
 *
 * @internal
 */
export const humanVerifyBatch = (input: VerifyBatchLines): ReadonlyArray<string> => [
	...input.skipped.map((entry) => skippedLine(entry, input)),
	...input.verified.flatMap((entry) => [
		...(input.dryRun
			? [`would verify ${entry.id} by ${input.by} at ${input.at}`, "would write:", ...indentFragment(entry.fragment)]
			: [`verified ${entry.id} by ${input.by} at ${input.at}`]),
		...batchNotRecorded(entry),
	]),
	input.dryRun
		? `would verify ${input.verified.length}, skipped ${input.skipped.length} (dry run, nothing written)`
		: `verified ${input.verified.length}, skipped ${input.skipped.length}`,
];

/** One fact line: kept whole at any width, so a reader (or grep) sees it as one line. */
const fact = (text: string) => Doc.line(text, { wrap: false });

const paragraphs = (lines: ReadonlyArray<string>): Document => lines.map(fact);

/**
 * The `Doc` form of {@link humanVerify}: each fact line a paragraph, each
 * `--dry-run` fragment a `Doc.verbatim` block (indented, never wrapped, so a
 * YAML block keeps its shape). Plain output is byte-identical to
 * `humanVerify(input).join("\n")`.
 *
 * @internal
 */
export const humanVerifyDoc = (input: VerifyLines): Document =>
	Doc.concat(
		priorLines(input).map(fact),
		fact(
			input.dryRun
				? `would verify ${input.id} by ${input.by} at ${input.at}${statusSuffixOf(input.status)} (dry run, nothing written)`
				: `verified ${input.id} by ${input.by} at ${input.at}${statusSuffixOf(input.status)}`,
		),
		input.dryRun && [fact("would write:"), fragmentBlock(input.fragment)],
		input.dryRun && input.statusFragment !== null && [fact("would set status:"), fragmentBlock(input.statusFragment)],
		input.notRecorded.map((one) => fact(notRecordedText(one))),
	);

/**
 * The `Doc` form of `humanVerifyBatch`; plain output is byte-identical
 * to `humanVerifyBatch(input).join("\n")`.
 *
 * @internal
 */
export const humanVerifyBatchDoc = (input: VerifyBatchLines): Document =>
	Doc.concat(
		paragraphs(input.skipped.map((entry) => skippedLine(entry, input))),
		input.verified.flatMap((entry) => [
			...(input.dryRun
				? [
						fact(`would verify ${entry.id} by ${input.by} at ${input.at}`),
						fact("would write:"),
						fragmentBlock(entry.fragment),
					]
				: [fact(`verified ${entry.id} by ${input.by} at ${input.at}`)]),
			...batchNotRecorded(entry).map(fact),
		]),
		fact(
			input.dryRun
				? `would verify ${input.verified.length}, skipped ${input.skipped.length} (dry run, nothing written)`
				: `verified ${input.verified.length}, skipped ${input.skipped.length}`,
		),
	);

/** `humanRevoke`'s input shape. @internal */
export interface RevokeLines {
	readonly id: string;
	readonly by: string;
	/** The `at` of every removed entry, in list order. */
	readonly removed: ReadonlyArray<string>;
	readonly bindingCleared: boolean;
	readonly dryRun: boolean;
}

/**
 * `okfit verify --revoke`'s human output: one headline, then one line per
 * removed entry and one for the integrity binding. Under `--dry-run` every line
 * is phrased as what would happen and the headline says nothing was written.
 *
 * @internal
 */
export const humanRevoke = (input: RevokeLines): ReadonlyArray<string> => {
	const count = `${input.removed.length} verified ${input.removed.length === 1 ? "entry" : "entries"}`;
	return [
		input.dryRun
			? `would revoke ${count} of ${input.id} by ${input.by} (dry run, nothing written)`
			: `revoked ${count} of ${input.id} by ${input.by}`,
		...input.removed.map((at) => `  ${input.dryRun ? "would remove" : "removed"} entry at ${at}`),
		...(input.bindingCleared
			? [`  ${input.dryRun ? "would clear" : "cleared"} the ${INTEGRITY_KEY}.verified binding`]
			: []),
	];
};

/**
 * The `Doc` form of {@link humanRevoke}; plain output is byte-identical to
 * `humanRevoke(input).join("\n")`.
 *
 * @internal
 */
export const humanRevokeDoc = (input: RevokeLines): Document => humanRevoke(input).map(fact);

/**
 * The one line a bundle that refuses the user gets, in the picker and on stderr: its heading, then why. A read-only
 * bundle says so, with how many concepts it would have offered when the plan counted them; any other refusal says
 * `cannot verify:` and the plan's own message, which the engine already cleaned and capped.
 *
 * @internal
 */
export const refusalLine = (set: BundleSet, plan: Extract<VerifyBundlePlan, { readonly _tag: "Refused" }>): string => {
	const heading = bundleHeading(set, plan.entry);
	if (plan.reason !== "read-only") return `${heading}  cannot verify: ${plan.message}`;
	return plan.pending === undefined ? `${heading}  read-only` : `${heading}  read-only, ${plan.pending} need verifying`;
};
