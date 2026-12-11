import type { Diagnostic, LintCode } from "../../Diagnostic.js";
import { isLintCode } from "../../Diagnostic.js";

/**
 * The lint-coded findings a load gives, split by what gives them: a walk or a refused read (`load-walk`) or one
 * document's parse (`load-document`). The conformance-coded ones are neither: that tier is not a check (R4).
 */

/** The codes of the walk's own findings and of a read that was refused. */
export const LOAD_WALK_CODES: ReadonlyArray<LintCode> = ["walk-unreadable", "symlink-escape", "read-changed"];

/** The codes a file's parse can give, a concept's frontmatter, an index or a log. */
export const LOAD_DOCUMENT_CODES: ReadonlyArray<LintCode> = [
	"family-invalid",
	"computation-runtime-missing",
	"log-frontmatter",
	"legacy-timestamp",
	"index-metadata-invalid",
	"value-malformed",
	"value-unknown",
	"frontmatter-missing",
	"type-missing",
	"entry-ignored",
];

/**
 * The entries of `loaded` that are lint-coded and whose code `wanted` accepts, in order: what `loadTimeLint` and the two
 * load checks share. A check accepts the codes it declares, so a conformance-coded entry never gets through.
 */
export const loadFindings = (
	loaded: ReadonlyArray<Diagnostic>,
	wanted: (code: LintCode) => boolean,
): ReadonlyArray<Diagnostic> => loaded.filter((entry) => isLintCode(entry.code) && wanted(entry.code));
