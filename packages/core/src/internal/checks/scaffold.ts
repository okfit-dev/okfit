import { UntrustedText } from "@effected/kit";
import { Result } from "effect";
import type { Scaffolds } from "../../Facts.js";
import type { Located } from "./located.js";

/** How many code units of a finding's text are kept; a scaffold failure names a type and the options it takes. */
const LIMIT = 500;

/**
 * `scaffold-invalid`: one finding per type whose scaffold failed to build, in the order of the fact. The text is
 * the failure's own message (what `okfit new` says), as one plain line with every hidden character written as a marker
 * and cut when long: a type and its option names come from a config that may be another repository's. A finding names no
 * file (its file is `""`) and has no range.
 */
export const scaffoldInvalidFindings = (scaffolds: Scaffolds): ReadonlyArray<Located> =>
	Object.values(scaffolds).flatMap((built) =>
		Result.isFailure(built)
			? [
					{
						message: UntrustedText.line(built.failure.message, { invisible: "reveal", limit: LIMIT }),
						range: undefined,
					},
				]
			: [],
	);
