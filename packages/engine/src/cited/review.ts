import type { LoadedBundle, LoadedConcept } from "@okfit/core";
import { Effect, Path } from "effect";
import { diskForRun } from "../checks/outside.js";
import type { BundleEntry } from "../config/set.js";
import { asDeclaredCheckout } from "../provenance/RepositoryGit.js";
import { Trust } from "../provenance/Trust.js";
import type { ChangeSince } from "../verify/diff.js";
import { changeSince } from "../verify/diff.js";
import { citedSiteOf, isUnder, readCited } from "./files.js";
import { hasChanged, recordedDigest } from "./signal.js";

/**
 * A cited file that changed since a human verified the concept: the value as the concept writes it, and what changed.
 *
 * @public
 */
export interface CitedChange {
	readonly value: string;
	readonly change: ChangeSince;
}

/**
 * What a person is shown of the files a concept cites before they verify it again.
 *
 * @public
 */
export interface CitedReview {
	readonly changes: ReadonlyArray<CitedChange>;
	/** The digest of each cited file at that moment, by value: what the write compares with, so a later change is refused. */
	readonly digests: ReadonlyMap<string, string>;
}

/** The review of a concept that cites nothing to show. @internal */
export const NO_REVIEW: CitedReview = { changes: [], digests: new Map() };

/**
 * Reads, for the concepts of one bundle, which cited files changed since the verification that recorded them and the patch
 * of each: a function of the concept. A draft or a deprecated concept has nothing to review, as it has no signal.
 *
 * @remarks
 * Git runs under the trust of the scope, the bundle's own (`repositoryTrustFor`). A file in a checkout okfit manages is
 * read under the strict allow-list whatever the scope says. A history that cannot be read is a `no-baseline`, never a
 * failure.
 *
 * @public
 */
export const citedReview = Effect.fn("Cited.review")(function* (entry: BundleEntry, bundle: LoadedBundle) {
	const path = yield* Path.Path;
	const disk = yield* diskForRun;
	const site = citedSiteOf(entry, bundle);
	return Effect.fnUntraced(function* (concept: LoadedConcept) {
		const at = concept.frontmatter.integrity?.verified?.at;
		if (at === undefined || Trust.exempt(concept)) return NO_REVIEW;
		const files = yield* readCited(disk, path, site, concept);
		const digests = new Map(
			files.flatMap(({ value, outcome }) => (outcome._tag === "Digest" ? [[value, outcome.digest] as const] : [])),
		);
		const changes: Array<CitedChange> = [];
		for (const file of files) {
			const digest = recordedDigest(concept, file.value);
			if (file.real === undefined || digest === undefined || !hasChanged(concept, file)) continue;
			const read = changeSince({ file: file.real, at, digest });
			// Without a resolved scope nothing says whose repository the file is in, so it is read as another's.
			const sealed = site.scope === undefined || isUnder(site.scope.managed, file.real, path);
			const change = yield* (sealed ? asDeclaredCheckout(read) : read).pipe(
				Effect.catchTags({
					GitCommandError: () => Effect.succeed(UNREADABLE),
					RepositoryConfigRefusedError: () => Effect.succeed(UNREADABLE),
				}),
			);
			changes.push({ value: file.value, change });
		}
		return { changes, digests } satisfies CitedReview;
	});
});

const UNREADABLE: ChangeSince = { _tag: "no-baseline", reason: "not-a-repository" };
