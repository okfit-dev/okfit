import { PosixPath } from "@effected/walker";
import type { BundleEntry, BundleSet, ReferenceRoot } from "@okfit/engine";
import { withoutTrailingSlashes } from "@okfit/engine";
import type { Path } from "effect";
import { Option } from "effect";

/** A repository-relative directory in one spelling: no `.` or empty segment, no trailing `/`, `""` for the repository's own root. */
const normalized = (path: string): string => {
	const clean = withoutTrailingSlashes(PosixPath.normalize(path));
	return clean === "." ? "" : clean;
};

/**
 * The set bundle a reference root points at, found by location and never by name (a reference name is chosen by each
 * bundle and is not a bundle's name in the set). A present root matches the bundle whose root is that directory; a root
 * the repository does not hold here matches the declared bundle sitting at the same repository and path in a checkout.
 * The two paths are compared as directories, not as written: `infra`, `./infra` and `infra/` are one place. `null` when no
 * bundle of the set is there.
 *
 * @internal
 */
export const bundleAtRoot = (path: Path.Path, set: BundleSet, root: ReferenceRoot): string | null => {
	if (Option.isSome(root.local)) {
		const local = root.local.value;
		return set.bundles.find((entry) => entry.root === local || entry.realRoot === local)?.name ?? null;
	}
	const declaredAt = (entry: BundleEntry): boolean => {
		if (Option.isNone(entry.checkout)) return false;
		const name = entry.checkout.value;
		const checkout = set.checkouts.find((candidate) => candidate.name === name);
		if (checkout === undefined || checkout.repo !== root.repo) return false;
		// Through the platform `Path`, never string slicing: a win32 root separates with `\`.
		const inside = path.relative(checkout.path, entry.root);
		if (inside === "" || path.isAbsolute(inside)) return false;
		const posixInside = inside.split(path.sep).join("/");
		if (posixInside === ".." || posixInside.startsWith("../")) return false;
		return normalized(posixInside) === normalized(root.path);
	};
	return set.bundles.find(declaredAt)?.name ?? null;
};
