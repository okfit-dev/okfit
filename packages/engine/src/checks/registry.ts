import type { AnyCheck, Diagnostic } from "@okfit/core";
import { CoreChecks, LINT_CODE_ORDER } from "@okfit/core";
import type { Profile } from "@okfit/profiles";
import { Provenance, Trust } from "@okfit/profiles";
import { Option } from "effect";
import { ENGINE_CHECKS } from "./engineChecks.js";

/**
 * The checks every engine runs, in registration order: the two load-time checks (the walk's findings, then each
 * document's parse findings), core's checks in `LINT_CODE_ORDER` (the per-document lints, `broken-links`, the bundle
 * ones: the config's two, `actor-email`'s two halves and `missing-index`), then provenance's two `generated-at-drift`
 * checks (the body digest per document, then git history per document, served by `GitFacts`), then profiles'
 * `verified-drift` (`Trust.check`, one per document, under every profile), then the engine's own lints: `resources`,
 * `untracked`, `surfaces` and `references`. Every code a core rule reports, and every code of the engine's four lints,
 * is a code of a check here, so the coarse step runs none of them. The conformance tier is not a check. A profile adds
 * its own checks for the roots it governs (`Profile.checks`: software-project's `publications`); they are not listed here.
 *
 * @internal
 */
export const BUILTIN_CHECKS: ReadonlyArray<AnyCheck> = [
	CoreChecks.loadWalk,
	CoreChecks.loadDocument,
	CoreChecks.configUnknownKey,
	CoreChecks.configOkfVersionStale,
	CoreChecks.unknownType,
	CoreChecks.requiredKeyMissing,
	CoreChecks.fieldValueUnknown,
	CoreChecks.requireVerifiedUnmet,
	CoreChecks.verifiedBeforeChange,
	CoreChecks.statusMissing,
	CoreChecks.nonConceptUnlisted,
	CoreChecks.generatedMissing,
	CoreChecks.computationMissing,
	CoreChecks.generatedAtFuture,
	CoreChecks.actorPrefixUnknown,
	CoreChecks.actorEmailConfig,
	CoreChecks.actorEmailDocument,
	CoreChecks.verifiedActorUnknown,
	CoreChecks.footnoteSourceUnknown,
	CoreChecks.footnoteUndefined,
	CoreChecks.brokenLinks,
	CoreChecks.supersededByOrphan,
	CoreChecks.supersededByUnresolved,
	CoreChecks.missingIndex,
	CoreChecks.stale,
	Provenance.bodyCheck,
	Provenance.gitCheck,
	Trust.check,
	...ENGINE_CHECKS,
];

const NONE: ReadonlyArray<AnyCheck> = [];

/**
 * The checks a profile adds to the built-in ones for the bundles it governs: its own list, which is a constant, so one
 * profile is one list; none for a bundle with no profile or a profile that lists none.
 *
 * @internal
 */
export const profileChecksOf = (profile: Option.Option<Profile>): ReadonlyArray<AnyCheck> =>
	Option.getOrUndefined(profile)?.checks ?? NONE;

/**
 * `checks` with each one whose id is in `disabled` marked `unavailable`: a front end switched it off, so the runner does
 * not run it and its findings are never reported. The list itself is returned when nothing is disabled.
 *
 * @internal
 */
export const withoutDisabled = (
	checks: ReadonlyArray<AnyCheck>,
	disabled: ReadonlySet<string> | undefined,
): ReadonlyArray<AnyCheck> =>
	disabled === undefined || disabled.size === 0
		? checks
		: checks.map((check): AnyCheck => (disabled.has(check.id) ? { ...check, status: "unavailable" } : check));

/**
 * The codes of a report in the order the coarse step gives them: core's `LINT_CODE_ORDER`, then `generated-at-drift`.
 * A check's diagnostics are placed in the coarse lint by this order, so the stable sort of `render/sort.ts` sees them
 * where the step used to put them. The load-time codes are not listed: the load gave them in `bundle.diagnostics` order,
 * ahead of every rule, which {@link rankOf} says with one rank for all of them.
 *
 * @internal
 */
export const PRODUCER_ORDER: ReadonlyArray<string> = [...LINT_CODE_ORDER, "generated-at-drift"];

/** The lint-coded findings of a load: the codes of the two load-time checks. */
const LOAD_CODES: ReadonlySet<string> = new Set([...CoreChecks.loadWalk.codes, ...CoreChecks.loadDocument.codes]);

/** The rank of every load-time code: ahead of every producer, and one rank, so a file's load findings keep the load's order. */
const LOAD_RANK = -1;

/**
 * The position of a code in the report: {@link LOAD_RANK} for a load-time code, its place in {@link PRODUCER_ORDER}
 * otherwise, and past the end for a code that is not listed.
 *
 * @internal
 */
export const rankOf = (code: string): number => {
	if (LOAD_CODES.has(code)) return LOAD_RANK;
	const at = PRODUCER_ORDER.indexOf(code);
	return at < 0 ? PRODUCER_ORDER.length : at;
};

/**
 * Places the diagnostics checks produced in the coarse lint: each goes after the last coarse finding whose code is
 * listed (or is a load-time one) and does not rank after its own, or first when there is none. A diagnostic keeps its
 * place among the ones placed with it, and the coarse diagnostics keep theirs. A code that is not listed goes last.
 *
 * @internal
 */
export const placeByProducer = (
	coarse: ReadonlyArray<Diagnostic>,
	fromChecks: ReadonlyArray<Diagnostic>,
): ReadonlyArray<Diagnostic> => {
	if (fromChecks.length === 0) return coarse;
	const slots = new Map<number, Array<Diagnostic>>();
	const slotOfRank = new Map<number, number>();
	const slotFor = (rank: number): number => {
		const held = slotOfRank.get(rank);
		if (held !== undefined) return held;
		let slot = rank >= PRODUCER_ORDER.length ? coarse.length : 0;
		if (rank < PRODUCER_ORDER.length) {
			for (let at = coarse.length - 1; at >= 0; at--) {
				const other = rankOf((coarse[at] as Diagnostic).code);
				if (other <= rank && other < PRODUCER_ORDER.length) {
					slot = at + 1;
					break;
				}
			}
		}
		slotOfRank.set(rank, slot);
		return slot;
	};
	for (const diagnostic of fromChecks) {
		const slot = slotFor(rankOf(diagnostic.code));
		const held = slots.get(slot);
		if (held === undefined) slots.set(slot, [diagnostic]);
		else held.push(diagnostic);
	}
	const placed: Array<Diagnostic> = [];
	for (let at = 0; at <= coarse.length; at++) {
		placed.push(...(slots.get(at) ?? []));
		if (at < coarse.length) placed.push(coarse[at] as Diagnostic);
	}
	return placed;
};
