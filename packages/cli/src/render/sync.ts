import { GENERATED_AT_TOLERANCE_TEXT } from "@okfit/core";
import type { PublicationEnvelope, SyncResult } from "@okfit/engine";
import { syncSkipText } from "@okfit/engine";
import { oneLine } from "./text.js";

const humanMode = (name: string, mode: SyncResult["generated"], dryRun: boolean): ReadonlyArray<string> => {
	if (!mode.selected) return [`${name}: not selected`];
	const lines: Array<string> = [`${name}:`];
	// A dry run writes nothing: its per-file lines say what the summary line says (#542).
	for (const id of mode.written) lines.push(`  ${dryRun ? "would write" : "wrote"} ${id}`);
	for (const id of mode.migrated) lines.push(`  ${dryRun ? "would migrate" : "migrated"} ${id}`);
	for (const id of mode.unchanged) lines.push(`  unchanged ${id}`);
	for (const entry of mode.skipped) {
		// A concept that could not be stamped still has its old okfit keys renamed: say so beside the reason.
		const renamed = mode.migrated.includes(entry.id)
			? ` (its old okfit keys ${dryRun ? "would still be" : "are still"} renamed)`
			: "";
		lines.push(`  skipped ${entry.id}: ${syncSkipText(entry)}${renamed}`);
	}
	return lines;
};

/**
 * Contract §9.2 (design §2): per mode, three lists, then a one-line
 * summary. A mode `--only` excluded from renders as `not selected` rather
 * than three empty lists — an implementer choice within the fixed JSON
 * shape (§14 makes no ruling on the human half; this is cosmetic).
 *
 * @internal
 */
export const humanSync = (result: SyncResult): ReadonlyArray<string> => {
	const lines: Array<string> = [
		...humanMode("generated", result.generated, result.dryRun),
		...humanMode("index", result.index, result.dryRun),
		...humanMode("log", result.log, result.dryRun),
	];
	const totalWritten = result.generated.written.length + result.index.written.length + result.log.written.length;
	const totalMigrated = result.generated.migrated.length + result.index.migrated.length + result.log.migrated.length;
	const totalUnchanged =
		result.generated.unchanged.length + result.index.unchanged.length + result.log.unchanged.length;
	const totalSkipped = result.generated.skipped.length + result.index.skipped.length + result.log.skipped.length;
	lines.push(
		result.dryRun
			? `would write ${totalWritten}, migrated ${totalMigrated}, unchanged ${totalUnchanged}, skipped ${totalSkipped} (dry run, nothing written)`
			: `wrote ${totalWritten}, migrated ${totalMigrated}, unchanged ${totalUnchanged}, skipped ${totalSkipped}`,
	);
	return lines;
};

/**
 * #509: the one stderr line for a run that saw `generated.at` stamps or commit dates ahead of its clock; `undefined`
 * when it saw none. It says the clock may be behind and what sync does with such a stamp, never that it re-stamped one.
 *
 * @internal
 */
export const humanClockWarning = (result: SyncResult): string | undefined => {
	const behind = result.clockBehind;
	if (behind === undefined) return undefined;
	return `warning: ${behind.concepts.length} concept(s) carry a generated.at or commit date more than ${GENERATED_AT_TOLERANCE_TEXT} later than now (${behind.now}; the latest is ${behind.latest}), so this machine's clock may be behind; when sync writes such a concept it re-stamps it to now, or lists it as skipped when re-stamping would make a verification count`;
};

/**
 * Human output for `okfit sync --publication`: one line per rendered source's
 * digest (or that its bundle is not mounted here), then whether the Publication file changed.
 *
 * @internal
 */
export const humanPublication = (result: PublicationEnvelope, dryRun: boolean): ReadonlyArray<string> => [
	`publication ${result.id}:`,
	...result.digests.map((d) => {
		const at = `  ${oneLine(d.path)}`;
		if (d.state === undefined) return `${at} ${oneLine(d.body ?? "")}`;
		return d.body === undefined ? `${at} (not mounted, never stamped)` : `${at} ${oneLine(d.body)} (not mounted, kept)`;
	}),
	result.written
		? dryRun
			? `would restamp ${result.id} (dry run, nothing written)`
			: `restamped ${result.id}`
		: `unchanged ${result.id}`,
];

/**
 * One line per source of a `sync --publication` run left alone because its bundle is not mounted here, for stderr. The
 * path comes from the Publication's file, so it goes through `oneLine`.
 *
 * @internal
 */
export const publicationNotes = (result: PublicationEnvelope): ReadonlyArray<string> =>
	result.digests
		.filter((d) => d.state === "not-mounted")
		.map(
			(d) =>
				`note: source "${oneLine(d.path)}" of ${oneLine(result.id)} is not mounted here, so its digest was left as it was`,
		);
