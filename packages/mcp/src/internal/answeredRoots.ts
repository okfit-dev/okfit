import { UntrustedText } from "@effected/kit";
import type { BundleSet } from "@okfit/engine";

/**
 * The `project_root` and `bundle_root` of an answer: which project the server resolved and which bundle's directory the
 * answer was read from, `null` when it was read from none. The server's project is fixed when it starts, so an agent
 * that works in another worktree of the repository sees here that the answer is not about its own files.
 *
 * @internal
 */
export const answeredRoots = <Root extends string | null>(set: Pick<BundleSet, "projectRoot">, bundleRoot: Root) => ({
	project_root: UntrustedText.verbatim(set.projectRoot),
	bundle_root: (bundleRoot === null ? null : UntrustedText.verbatim(bundleRoot)) as Root extends null ? null : string,
});
