import { DateTime, Option, Schema } from "effect";
import { Actor } from "../../Actor.js";
import type { LoadedConcept } from "../../Bundle.js";
import { Concept } from "../../Concept.js";
import { Derive } from "../../Derive.js";
import {
	GENERATED_AT_TOLERANCE_TEXT,
	generatedAtIsFuture,
	verificationBlockingRestamp,
} from "../../GeneratedAtFuture.js";
import { Timestamp } from "../../Timestamp.js";
import { tierOf } from "../tier.js";
import type { Located } from "./located.js";
import { atPath } from "./located.js";

/**
 * The bodies of the lints about a concept's verification, generation stamp and staleness, shared by the lint rules
 * (over every concept) and the per-document checks (over one), so the two cannot drift.
 */

const TIER_RANK = { unverified: 0, "machine-confirmed": 1, "human-reviewed": 2 } as const;

const instant = Schema.encodeSync(Timestamp);

/**
 * #471: a `generated.at` later than now counts for no verification (OKF 0.3 §5.3) and `okfit verify` refuses it;
 * `okfit sync` re-stamps it to now (a file with uncommitted edits is skipped until they are committed), except when a verification would then count
 * (`verificationBlockingRestamp`). No clock, no finding.
 */
export const generatedAtFutureFindings = (
	concept: LoadedConcept,
	now: DateTime.Utc | undefined,
): ReadonlyArray<Located> => {
	const at = concept.frontmatter.generated?.at;
	if (at === undefined || now === undefined || !generatedAtIsFuture(at, now)) return [];
	const head = `generated.at ${instant(at)} is more than ${GENERATED_AT_TOLERANCE_TEXT} later than now (${instant(now)}), so no verification can count yet (OKF 0.3 §5.3) and okfit verify refuses this concept`;
	const blocking = verificationBlockingRestamp(
		(concept.frontmatter.verified ?? []).map((entry) => entry.at),
		at,
		now,
	);
	return [
		atPath(
			concept,
			Option.isSome(blocking)
				? `${head}; okfit sync will not re-stamp it, because the verification dated ${instant(blocking.value)} would then count without a re-verification; a human must correct generated.at or that verification`
				: `${head}; run okfit sync, which re-stamps it to now (commit any edits to it first)`,
			["generated", "at"],
		),
	];
};

// OKF 0.3 §5.3 "verified before the last change". Reports one defect once (R32): `require-verified-unmet` still
// means no entry at all. Fires only when the tier actually fell, naming the newest event that lost its weight.
// Draft, deprecated and unknown-status concepts are exempt, as for `verified-drift`: `okfit verify` skips them.
export const verifiedBeforeChangeFindings = (concept: LoadedConcept): ReadonlyArray<Located> => {
	const frontmatter = concept.frontmatter;
	const generatedAt = frontmatter.generated?.at;
	const status = Derive.status(frontmatter);
	if (generatedAt === undefined || status === "draft" || status === "deprecated" || status === "unknown") return [];
	const events = frontmatter.verified ?? [];
	const all = tierOf(events);
	const current = Derive.trustTier(frontmatter);
	if (TIER_RANK[all] <= TIER_RANK[current]) return [];
	const lost = events
		.map((entry, index) => ({ entry, index }))
		.filter(({ entry }) => !Derive.isCurrent(frontmatter, entry.at));
	const newest = (items: typeof lost) =>
		items.reduce<(typeof lost)[number] | undefined>(
			(best, item) =>
				best === undefined || DateTime.toEpochMillis(item.entry.at) > DateTime.toEpochMillis(best.entry.at)
					? item
					: best,
			undefined,
		);
	const target =
		(all === "human-reviewed" ? newest(lost.filter(({ entry }) => Actor.isHuman(entry.by))) : undefined) ??
		newest(lost);
	if (target === undefined) return [];
	return [
		atPath(
			concept,
			`Verified by ${target.entry.by} at ${instant(target.entry.at)}, before the last change at ${instant(generatedAt)}; the trust tier is now ${current} (OKF 0.3 §5.3); re-run okfit verify`,
			Concept.entryPath(frontmatter, "verified", target.index),
		),
	];
};

// Issue #110: `Derive.status` reads an absent `status` as `stable`, so a freshly
// generated, never-verified concept looked settled to every consumer.
export const statusMissingFindings = (concept: LoadedConcept): ReadonlyArray<Located> =>
	concept.frontmatter.status === undefined &&
	Derive.rawStatus(concept.frontmatter) === undefined &&
	(concept.frontmatter.verified ?? []).length === 0
		? [
				atPath(
					concept,
					"Concept has no status and no verified entry, so it reads as stable; set status: draft or stable explicitly",
				),
			]
		: [];

/** `stale`: a concept past its `stale_after` at `now`. No clock, no finding. */
export const staleFindings = (concept: LoadedConcept, now: DateTime.Utc | undefined): ReadonlyArray<Located> =>
	now !== undefined && concept.frontmatter.stale_after !== undefined && Derive.isStale(concept.frontmatter, now)
		? [
				atPath(concept, `Concept is stale since ${DateTime.formatIso(concept.frontmatter.stale_after)}`, [
					"stale_after",
				]),
			]
		: [];
