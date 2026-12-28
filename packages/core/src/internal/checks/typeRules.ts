import type { LoadedConcept } from "../../Bundle.js";
import { Concept } from "../../Concept.js";
import { Derive } from "../../Derive.js";
import type { TypeRules } from "../../Facts.js";
import type { Located } from "./located.js";
import { atPath } from "./located.js";

/**
 * The bodies of the lints that read the config's `types` and `concepts` tables, shared by the lint rules (over every
 * concept) and the per-document checks (over one), so the two cannot drift.
 */

/** OKF 0.3 §11.2 rule 1: a key holding null, the empty string or the empty list is absent. */
const present = (raw: Record<string, unknown>, key: string): boolean =>
	Object.hasOwn(raw, key) && !Concept.isAbsent(raw[key]);

/** The declaration of concept type `type`, an own entry of `types` only (a type named `constructor` is not `Object`). */
const typeSpec = (types: TypeRules["types"], type: string) =>
	types !== undefined && Object.hasOwn(types, type) ? types[type] : undefined;

/** Silent while the types are incomplete: a plugin that did not load may define the one no loaded source does. */
export const unknownTypeFindings = (concept: LoadedConcept, rules: TypeRules): ReadonlyArray<Located> =>
	rules.incomplete === true || Object.hasOwn(rules.types ?? {}, concept.frontmatter.type)
		? []
		: [atPath(concept, `Type "${concept.frontmatter.type}" is not declared in [types]`, ["type"])];

export const requiredKeyMissingFindings = (concept: LoadedConcept, rules: TypeRules): ReadonlyArray<Located> => {
	const declared = typeSpec(rules.types, concept.frontmatter.type)?.required ?? [];
	const keys = [...new Set([...(rules.concepts?.required ?? []), ...declared])];
	const raw = concept.frontmatter.raw;
	// Empty and missing share one code (R16); only the wording differs, and the range sits on the key when it is written.
	return keys
		.filter((key) => !present(raw, key))
		.map((key) => atPath(concept, `Required key "${key}" is ${Object.hasOwn(raw, key) ? "empty" : "missing"}`, [key]));
};

export const fieldValueUnknownFindings = (concept: LoadedConcept, rules: TypeRules): ReadonlyArray<Located> => {
	const fields = typeSpec(rules.types, concept.frontmatter.type)?.fields ?? {};
	const out: Array<Located> = [];
	for (const [key, declaration] of Object.entries(fields)) {
		if (declaration.values === undefined || !present(concept.frontmatter.raw, key)) {
			continue;
		}
		const value = concept.frontmatter.raw[key];
		if (typeof value !== "string" || !Object.hasOwn(declaration.values, value)) {
			out.push(
				atPath(
					concept,
					`Value ${JSON.stringify(value)} for "${key}" is not one of: ${Object.keys(declaration.values).join(", ")}`,
					[key],
				),
			);
		}
	}
	return out;
};

// A draft is unsettled by definition, so it is exempt (issue #31): otherwise a
// freshly authored bundle can never validate clean before a human verifies it.
export const requireVerifiedUnmetFindings = (concept: LoadedConcept, rules: TypeRules): ReadonlyArray<Located> =>
	typeSpec(rules.types, concept.frontmatter.type)?.require_verified === true &&
	concept.frontmatter.status !== "draft" &&
	(concept.frontmatter.verified ?? []).length === 0
		? [
				atPath(
					concept,
					// An unknown status is not exempt, and `okfit verify` refuses it, so the message names the way out (#459).
					Derive.status(concept.frontmatter) === "unknown"
						? `Type "${concept.frontmatter.type}" requires a verified entry; status "${Derive.rawStatus(concept.frontmatter)}" is not draft, stable or deprecated, so set it first or verify with okfit verify --stable or --draft`
						: `Type "${concept.frontmatter.type}" requires a verified entry`,
					["status"],
				),
			]
		: [];
