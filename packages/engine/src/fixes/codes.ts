import { CoreChecks, LintCode } from "@okfit/core";
import type { BundleEntry } from "../config/set.js";
import { compositionOf, qualifiedCodes } from "../plugins/compose.js";
import type { RuleModule } from "../profiles/ruleModule.js";
import { rulesInForce } from "../profiles/ruleModule.js";
import { selects } from "./write.js";

/**
 * Which of `codes` name neither a lint code nor a namespace of one (`markdown`): core's, or one the loaded profile or a plugin
 * of any of `entries` declares, or one of the project's own markdown rules (`BundleSet.ruleModules`).
 *
 * @public
 */
export const unknownFixCodes = (
	codes: ReadonlyArray<string>,
	entries: ReadonlyArray<Pick<BundleEntry, "profile" | "composition">>,
	ruleModules?: ReadonlyArray<RuleModule>,
): ReadonlyArray<string> => {
	const known = [
		...LintCode.literals,
		...CoreChecks.markdown.codes,
		...rulesInForce(ruleModules).flatMap(({ rules }) => rules.map(({ code }) => code)),
		...entries.flatMap((entry) => qualifiedCodes(compositionOf(entry))),
	];
	return codes.filter((code) => !known.some((one) => selects([code], one)));
};
