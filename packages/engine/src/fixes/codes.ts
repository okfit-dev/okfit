import { CoreChecks, LintCode } from "@okfit/core";
import { Option } from "effect";
import type { BundleEntry } from "../config/set.js";
import { selects } from "./write.js";

/**
 * Which of `codes` name neither a lint code nor a namespace of one (`markdown`): core's, or one the loaded profile of any
 * of `entries` declares.
 *
 * @public
 */
export const unknownFixCodes = (
	codes: ReadonlyArray<string>,
	entries: ReadonlyArray<Pick<BundleEntry, "profile">>,
): ReadonlyArray<string> => {
	const known = [
		...LintCode.literals,
		...CoreChecks.markdown.codes,
		...entries.flatMap(({ profile }) =>
			Option.isNone(profile)
				? []
				: Object.keys(profile.value.manifest.codes ?? {}).map((code) => `${profile.value.name}/${code}`),
		),
	];
	return codes.filter((code) => !known.some((one) => selects([code], one)));
};
