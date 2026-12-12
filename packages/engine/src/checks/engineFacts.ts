import type { FactKey } from "@okfit/core";
import type { ReferenceContext } from "../validate/references.js";

const key = <A>(name: string): FactKey<A> => ({ _tag: "FactKey", name, scope: "bundle" });

/**
 * The facts only the engine's own checks read: the engine's own vocabulary, so core names no engine type. Each is a
 * bundle-scope fact the runner resolves like the ones of `Facts`.
 *
 * @internal
 */
export const EngineFacts = {
	/** The absolute project root of the bundle: the one place a repository `resource` is ever checked. */
	ProjectRoot: key<string>("ProjectRoot"),
	/**
	 * What the bundle's named references resolve against, committed on each event that runs the set step; `undefined`
	 * for a bundle with no context (it declares none).
	 */
	References: key<ReferenceContext | undefined>("References"),
} as const;

const sameEntries = <A>(
	a: ReadonlyMap<string, A>,
	b: ReadonlyMap<string, A>,
	same: (x: A, y: A) => boolean,
): boolean => {
	if (a.size !== b.size) return false;
	for (const [name, value] of a) {
		const other = b.get(name);
		if (other === undefined || !same(value, other)) return false;
	}
	return true;
};

/**
 * Two contexts are the same when they resolve every reference alike: the same declared roots (the very values), the same
 * loaded bundles (the very values: the documents' facts keep one while the bundle's files do not change) under the same
 * names, the same local-only names and the same declaring file. A context rebuilt on a keystroke from the one before is
 * therefore not a change, so a document's reference results survive it.
 *
 * @internal
 */
export const sameReferenceContext = (a: ReferenceContext | undefined, b: ReferenceContext | undefined): boolean => {
	if (a === b) return true;
	if (a === undefined || b === undefined) return false;
	return (
		a.declaredIn === b.declaredIn &&
		sameEntries(a.references, b.references, Object.is) &&
		a.localOnly.size === b.localOnly.size &&
		[...a.localOnly].every((name) => b.localOnly.has(name)) &&
		sameEntries(a.loaded, b.loaded, (x, y) => x.name === y.name && x.bundle === y.bundle)
	);
};
