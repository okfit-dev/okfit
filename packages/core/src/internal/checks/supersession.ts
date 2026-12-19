import type { LoadedConcept } from "../../Bundle.js";
import { Derive } from "../../Derive.js";
import type { LinkResolution } from "../../Graph.js";
import type { Located } from "./located.js";
import { atPath } from "./located.js";

/**
 * The bodies of the `superseded_by` checks, over one concept.
 */

// OKF 0.3 5.4: `superseded_by` has a meaning only with `status: deprecated`. The derived status is read, so an
// out-of-vocabulary status (`unknown`) is not deprecated; an absent, empty or non-string value is never typed here.
export const supersededByOrphanFindings = (concept: LoadedConcept): ReadonlyArray<Located> =>
	concept.frontmatter.superseded_by !== undefined && Derive.status(concept.frontmatter) !== "deprecated"
		? [
				atPath(
					concept,
					"superseded_by is set but status is not deprecated; it has a meaning only with status: deprecated",
					["superseded_by"],
				),
			]
		: [];

// OKF 0.3 5.4: a deprecated concept's replacement must be a concept. A missing target is `broken-links`' defect.
// `resolved` is how the concept's `superseded_by` resolved (`Graph.supersededBy`): `undefined` when it has none to resolve.
export const supersededByUnresolvedFindings = (
	concept: LoadedConcept,
	resolved: LinkResolution | undefined,
): ReadonlyArray<Located> => {
	const raw = concept.frontmatter.superseded_by;
	if (raw === undefined || resolved === undefined) return [];
	const reason =
		resolved._tag === "node"
			? resolved.kind === "missing"
				? undefined
				: resolved.kind === "file"
					? "a file that is not a concept"
					: resolved.id === (concept.id as string)
						? "the concept itself"
						: undefined
			: resolved._tag === "self"
				? "the concept itself"
				: "an external value";
	return reason === undefined
		? []
		: [atPath(concept, `superseded_by "${raw}" resolves to ${reason}, not a replacement concept`, ["superseded_by"])];
};
