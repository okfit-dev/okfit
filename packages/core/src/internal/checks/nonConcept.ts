import { GlobPattern } from "@effected/glob";
import { Result } from "effect";
import type { Diagnostic } from "../../Diagnostic.js";

/** One `non-concept-unlisted` finding: the file it names, its message and the range of the load diagnostic it follows. */
export interface NonConceptFinding {
	readonly file: string;
	readonly message: string;
	readonly range: Diagnostic["range"];
}

/**
 * R45/R46: an okfit opinion layered on the load diagnostics `frontmatter-missing` and `type-missing`
 * (OKF 0.3 §3.2 allows such files). Silent when `[bundle] non_concepts` is absent; otherwise a typeless
 * file no glob matches is reported, ranged like its load diagnostic. The load diagnostics are unchanged. `loaded` is
 * the load diagnostics of one file (the check) or of the whole bundle (the rule); only those two codes take part.
 */
export const nonConceptUnlistedFindings = (
	loaded: ReadonlyArray<Diagnostic>,
	globs: ReadonlyArray<string> | undefined,
): ReadonlyArray<NonConceptFinding> => {
	if (globs === undefined) return [];
	const why = (code: string) => (code === "frontmatter-missing" ? "no frontmatter" : "no type");
	const candidates = loaded.filter((d) => d.code === "frontmatter-missing" || d.code === "type-missing");
	if (candidates.length === 0) return [];
	// The config schema rejects an uncompilable glob at load, so the empty branch is unreachable for a decoded config.
	const patterns = globs.flatMap((glob) => {
		const compiled = GlobPattern.compileResult(glob);
		return Result.isSuccess(compiled) ? [compiled.success] : [];
	});
	return candidates
		.filter((d) => !patterns.some((pattern) => pattern.matches(d.file)))
		.map((d) => ({
			file: d.file,
			message:
				globs.length === 0
					? `${d.file} is not a concept (${why(d.code)}) and [bundle] non_concepts is empty, so it allows no non-concept file; add frontmatter with a type, move it out of the bundle, or add a glob that matches it to non_concepts`
					: `${d.file} is not a concept (${why(d.code)}) and matches no [bundle] non_concepts glob (${globs.join(", ")}); add frontmatter with a type, move it out of the bundle, or list it in non_concepts`,
			range: d.range,
		}));
};
