import type { SecretScan } from "@okfit/core";
import { Diagnostic } from "@okfit/core";

/** What a file the scanner could not finish reports. */
const UNFINISHED =
	"This file was not fully checked for secrets: the scan did not finish (it may be too large, or hold too many findings)";

/**
 * One scan of a file as findings: one for each place, with the rule's id and never the value, and one that says a scan did
 * not finish, so the file never reads as clean.
 *
 * @internal
 */
export const secretFindings = (
	file: string,
	scan: SecretScan,
	severity: Diagnostic["severity"],
): ReadonlyArray<Diagnostic> => {
	const at = (message: string, range?: Diagnostic["range"]) =>
		Diagnostic.make({ file, code: "secret-detected", severity, message, ...(range === undefined ? {} : { range }) });
	const found = scan.found.map(({ rule, range }) => at(`Secret detected by rule ${rule}`, range));
	return scan._tag === "Scanned" ? found : [...found, at(UNFINISHED)];
};
