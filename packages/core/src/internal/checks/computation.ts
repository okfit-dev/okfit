import { Option } from "effect";
import type { LoadedConcept } from "../../Bundle.js";
import { DiagnosticRange } from "../../Diagnostic.js";
import { frontmatterPathRange } from "../frontmatter.js";
import type { Located } from "./located.js";

/**
 * OKF 0.3 §10.3: an Attested Computation with neither a `computation` key nor an inline computation is not
 * attestable. `computationBody` is already the bundle's declared reading (fenced block under 0.3, the depth-1
 * section under 0.2), so a missing or blank body is the one condition. `runtime` is not required here:
 * `computation-runtime-missing` reports that separately. `legacy` is whether the bundle reads under OKF 0.2
 * (`OkfVersion.allowsLegacyFallbacks` of its declared version): it words the message and nothing else.
 */
export const computationMissingFindings = (concept: LoadedConcept, legacy: boolean): ReadonlyArray<Located> => {
	const attested = concept.frontmatter.attested;
	if (attested === undefined || attested.computation !== undefined) return [];
	const body = concept.computationBody;
	if (Option.isSome(body) && body.value.trim() !== "") return [];
	const heading = Option.orElse(concept.document.sectionByHeading("Computation", { depth: 1 }), () =>
		concept.document.sectionByHeading("Computation"),
	);
	const range = Option.match(heading, {
		onNone: () => frontmatterPathRange(concept.document, []),
		onSome: ({ heading: node }) =>
			DiagnosticRange.fromOffset(
				concept.document.source,
				node.position.start.offset,
				node.position.end.offset - node.position.start.offset,
			),
	});
	// Under the 0.2 reading only a depth-1 Computation section counts, so a deeper-only heading is a different defect.
	const nestedOnly =
		legacy && Option.isSome(heading) && Option.isNone(concept.document.sectionByHeading("Computation", { depth: 1 }));
	const message = nestedOnly
		? "This Attested Computation has no computation: under OKF 0.2 the Computation section must be a top-level heading, and this one is not, so it is not attestable; make it a top-level heading, or declare okf_version 0.3 and put the computation in one fenced block"
		: Option.isSome(heading)
			? legacy
				? "This Attested Computation has no computation: its top-level Computation section is empty, so it is not attestable; write the computation under it, or set computation to a file"
				: // Under the 0.3 reading a present body is the first fence's code, and here it is blank.
					Option.isSome(body)
					? "This Attested Computation has no computation: the first fenced code block in its Computation section is empty (OKF 0.3 §10.3), so it is not attestable; put the computation in that block, or set computation to a file"
					: "This Attested Computation has no computation: its Computation section holds no fenced code block (OKF 0.3 §10.3), so it is not attestable; put the computation in one fenced block, or set computation to a file"
			: legacy
				? "This Attested Computation has no computation: it has no Computation section and no computation key, so it is not attestable; add a top-level Computation section that holds the computation, or set computation to a file"
				: "This Attested Computation has no computation: it has no Computation section and no computation key, so it is not attestable; add a Computation section with the computation in one fenced block, or set computation to a file";
	return [{ message, range }];
};
