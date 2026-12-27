import { UntrustedText } from "@effected/kit";
import type { LoadedBundle, LoadedConcept } from "@okfit/core";
import { Effect, Path } from "effect";
import { diskForRun } from "../checks/outside.js";
import type { BundleEntry } from "../config/set.js";
import type { CitedReason } from "./files.js";
import { CITED_REASONS, citedSiteOf, readCited } from "./files.js";

/**
 * A cited file a verification did not record, and why.
 *
 * @public
 */
export interface NotRecorded {
	/** The value as the concept writes it. */
	readonly value: string;
	readonly reason: CitedReason;
}

/**
 * What a verification records of the files a concept cites: the digest of each, by the value that cites it, and the ones it
 * could not take.
 *
 * @public
 */
export interface CitedRecord {
	readonly resources: ReadonlyMap<string, string>;
	readonly notRecorded: ReadonlyArray<NotRecorded>;
}

/**
 * `not recorded: <value> (<reason>)`: the one line every surface says of a cited file a verification did not record.
 *
 * @public
 */
export const notRecordedText = ({ value, reason }: NotRecorded): string =>
	`not recorded: ${UntrustedText.line(value, { limit: 500 })} (${CITED_REASONS[reason]})`;

/**
 * Reads the files cited by the concepts of one bundle, now, for a verification to record: a function of the concept that
 * keeps what it read for its own life, so a file several concepts cite is read once. Make one for each run that writes.
 *
 * @public
 */
export const citedDigests = Effect.fn("Cited.digests")(function* (entry: BundleEntry, bundle: LoadedBundle) {
	const path = yield* Path.Path;
	const disk = yield* diskForRun;
	const site = citedSiteOf(entry, bundle);
	return (concept: LoadedConcept): Effect.Effect<CitedRecord> =>
		Effect.map(readCited(disk, path, site, concept), (files) => ({
			resources: new Map(
				files.flatMap(({ value, outcome }) => (outcome._tag === "Digest" ? [[value, outcome.digest] as const] : [])),
			),
			notRecorded: files.flatMap(({ value, outcome }) =>
				outcome._tag === "None" ? [{ value, reason: outcome.reason }] : [],
			),
		}));
});
