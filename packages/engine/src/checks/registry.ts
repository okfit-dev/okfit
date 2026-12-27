import type { AnyCheck } from "@okfit/core";
import { CORE_CODE_NAMESPACES, CoreChecks, LINT_CODE_ORDER, coreNamespaceOf } from "@okfit/core";
import { Provenance, Trust } from "@okfit/profiles";
import { Option } from "effect";
import type { LoadedProfile } from "../profiles/load.js";
import { ENGINE_CHECKS } from "./engineChecks.js";

/**
 * The checks every engine runs, in registration order: the two load-time checks (the walk's findings, then each
 * document's parse findings), core's checks in `LINT_CODE_ORDER` (the per-document lints, `broken-links`, the bundle
 * ones: the config's three, `scaffold-invalid`, `actor-email`'s two halves, `missing-index` and `path-hidden-character`; last `shape`, a body
 * against the shape its type declares, `shape-words`, `style-avoid`, `style-sentence-length`, `hard-wrapped-paragraph`, `cited-concept-missing`, and `suppressions`, which runs to nothing: the runner
 * gives its codes when it puts a report together), then provenance's two `generated-at-drift`
 * checks (the body digest per document, then git history per document, served by `GitFacts`), then profiles'
 * `verified-drift` (`Trust.check`, one per document, under every profile), then the engine's own lints: `resources`,
 * `untracked`, `surfaces`, `references`, `cited-code` and `secrets`, and last core's `markdown` (markdownlint's rules, a family of its own, whose
 * findings a report ranks after every other). Every code a core rule reports, and every code of the engine's six lints,
 * is a code of a check here, so no rule runs outside the registry. The conformance tier is not a check. A profile adds
 * its own checks for the roots it governs (`LoadedProfile.checks`, such as the `software-project` profile's two); they are not listed here.
 *
 * @internal
 */
export const BUILTIN_CHECKS: ReadonlyArray<AnyCheck> = [
	CoreChecks.loadWalk,
	CoreChecks.loadDocument,
	CoreChecks.configUnknownKey,
	CoreChecks.configOkfVersionStale,
	CoreChecks.overrideUnmatched,
	CoreChecks.scaffoldInvalid,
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
	CoreChecks.pathHiddenCharacter,
	CoreChecks.stale,
	CoreChecks.shape,
	CoreChecks.shapeWords,
	CoreChecks.styleAvoid,
	CoreChecks.styleSentenceLength,
	CoreChecks.hardWrappedParagraph,
	CoreChecks.citedConceptMissing,
	CoreChecks.suppressions,
	Provenance.bodyCheck,
	Provenance.gitCheck,
	Trust.check,
	...ENGINE_CHECKS,
	CoreChecks.markdown,
];

const NONE: ReadonlyArray<AnyCheck> = [];

/**
 * The checks a profile adds to the built-in ones for the bundles it governs: its own list, which is a constant, so one
 * profile is one list; none for a bundle with no profile or a profile that lists none.
 *
 * @internal
 */
export const profileChecksOf = (profile: Option.Option<LoadedProfile>): ReadonlyArray<AnyCheck> =>
	Option.getOrUndefined(profile)?.checks ?? NONE;

/** Whether the check is that of a module of the project's own markdown rules, which goes with the `markdown` check. */
const isRuleCheck = ({ id }: AnyCheck): boolean => id.startsWith("markdown/");

/**
 * `checks` with each one whose id is in `disabled` marked `disabled-by-front-end`: a front end switched it off, so the
 * runner does not run it and its findings are never reported. One that does not run anyway (`planned`, unavailable) keeps
 * its own status, and its reason. The list itself is returned when nothing is disabled.
 *
 * @internal
 */
export const withoutDisabled = (
	checks: ReadonlyArray<AnyCheck>,
	disabled: ReadonlySet<string> | undefined,
): ReadonlyArray<AnyCheck> =>
	disabled === undefined || disabled.size === 0
		? checks
		: checks.map(
				(check): AnyCheck =>
					check.status === "implemented" && (disabled.has(check.id) || (isRuleCheck(check) && disabled.has("markdown")))
						? { ...check, status: "disabled-by-front-end" }
						: check,
			);

/** The ids of the set step's own findings: names a front end may switch off, and no check. */
const SET_STEP_IDS: ReadonlyArray<string> = ["config-local-tracked", "private-concept-named", "checkout-unsettled"];

/**
 * The ids in `disabled` that name nothing the engine can switch off: no check of `checks`, none of `profileChecks` (the
 * ids of every check a built-in profile adds: they are added only for a bundle that has the profile, so a front end may
 * name one before any bundle does) and not one of the set step's own ({@link SET_STEP_IDS}). Sorted. A mistyped id would otherwise
 * leave its check running with no word.
 *
 * @internal
 */
export const unknownDisabled = (
	checks: ReadonlyArray<AnyCheck>,
	disabled: ReadonlySet<string> | undefined,
	profileChecks: ReadonlySet<string>,
): ReadonlyArray<string> => {
	if (disabled === undefined || disabled.size === 0) return [];
	const known = new Set<string>([...SET_STEP_IDS, ...checks.map((check) => check.id), ...profileChecks]);
	return [...disabled].filter((id) => !known.has(id)).toSorted();
};

/**
 * The codes of a report in the order the lint rules gave them: core's `LINT_CODE_ORDER`, then `generated-at-drift`. A
 * check's diagnostics are sorted by this order, then by file, so the stable sort of `render/sort.ts` sees them where the
 * rules used to put them. The load-time codes are not listed: the load gave them in `bundle.diagnostics` order, ahead of
 * every rule, which {@link rankOf} says with one rank for all of them.
 *
 * @internal
 */
export const PRODUCER_ORDER: ReadonlyArray<string> = [...LINT_CODE_ORDER, "generated-at-drift"];

/**
 * The checks after those, in the order their lints report: trust, then the engine's four and the profile's publications
 * (resources, untracked, surfaces, references, cited-code), then `secrets`. They are placed by the id of
 * the check that reported, not by code, because `resource-outside-project` is reported by two of them, at two places.
 */
const TRAILING_ORDER: ReadonlyArray<string> = [
	"verified-drift",
	"resources",
	"untracked",
	"surfaces",
	"references",
	"cited-code",
	"secrets",
];

/** The lint-coded findings of a load: the codes of the two load-time checks. */
const LOAD_CODES: ReadonlySet<string> = new Set([...CoreChecks.loadWalk.codes, ...CoreChecks.loadDocument.codes]);

/** The rank of every load-time code: ahead of every producer, and one rank, so a file's load findings keep the load's order. */
const LOAD_RANK = -1;

/**
 * The position of a finding in the report: {@link LOAD_RANK} for a load-time code, its place in {@link PRODUCER_ORDER}
 * for a code that is listed, then the place of the check `checkId` among the trailing ones (a check not listed, or no
 * check named, after them all), and so past the end of {@link PRODUCER_ORDER} for any code that is not listed. A code of
 * a family core owns goes after every one of those, in the families' order, whichever check reports it.
 *
 * @internal
 */
export const rankOf = (code: string, checkId?: string): number => {
	if (LOAD_CODES.has(code)) return LOAD_RANK;
	const at = PRODUCER_ORDER.indexOf(code);
	if (at >= 0) return at;
	const family = coreNamespaceOf(code);
	if (family !== undefined) {
		return PRODUCER_ORDER.length + TRAILING_ORDER.length + 1 + CORE_CODE_NAMESPACES.indexOf(family);
	}
	const trailing = checkId === undefined ? -1 : TRAILING_ORDER.indexOf(checkId);
	return PRODUCER_ORDER.length + (trailing < 0 ? TRAILING_ORDER.length : trailing);
};
