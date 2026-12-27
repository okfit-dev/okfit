import type { BundleReadEntry, CheckScope, FactKey, LoadedConcept } from "@okfit/core";
import { Reference } from "@okfit/core";
import type { CitedScope, ReferenceRoot } from "../config/set.js";
import type { ReferenceContext } from "../validate/references.js";
import { resourceValuesOf } from "../validate/resources.js";

const key = <A>(name: string, scope: CheckScope = "bundle"): FactKey<A> => ({ _tag: "FactKey", name, scope });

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
	/**
	 * The names the bundle's own config declares under `[references]`, sorted. A run given no context still knows them, so
	 * it can tell a name nobody declared from one it just cannot resolve.
	 */
	DeclaredReferences: key<ReadonlyArray<string>>("DeclaredReferences"),
	/**
	 * The declared roots of the references one document may cite: for each name written before a `:` in the document's
	 * `resource` values that the bundle declares, its root. A document that cites none reads an empty map. It holds
	 * nothing about the loaded bundles, the local-only names or the references the document does not cite, so a check
	 * that reads it reruns for the documents that cite a reference that moved, and for no other.
	 */
	CitedReferences: key<ReadonlyMap<string, ReferenceRoot>>("CitedReferences", "document"),
	/** Which files the bundle may take a digest of (`BundleEntry.citedScope`); `undefined` when no set was resolved. */
	CitedScope: key<CitedScope | undefined>("CitedScope"),
	/**
	 * One Markdown file as it was read, concept or not: its text, or why the read was refused. For a check that needs no
	 * parse, so a file nothing else parses stays unparsed.
	 */
	FileText: key<BundleReadEntry>("FileText", "document"),
} as const;

/**
 * How each field of a {@link ReferenceRoot} is compared. The mapped type asks for every field, so a field added to the
 * root is a type error here until it is compared, and a moved reference cannot be silently ignored.
 */
const ROOT_FIELDS: { readonly [K in keyof ReferenceRoot]-?: (a: ReferenceRoot, b: ReferenceRoot) => boolean } = {
	name: (a, b) => a.name === b.name,
	repo: (a, b) => a.repo === b.repo,
	path: (a, b) => a.path === b.path,
	local: (a, b) =>
		a.local._tag === b.local._tag &&
		(a.local._tag === "None" || (b.local._tag === "Some" && a.local.value === b.local.value)),
	missing: (a, b) => a.missing === b.missing,
	escapes: (a, b) => a.escapes === b.escapes,
	unreadable: (a, b) => a.unreadable === b.unreadable,
	own: (a, b) => a.own === b.own,
};

/**
 * Two roots resolve a reference alike when every field that decides where it lands is equal; a root rebuilt from an
 * unchanged declaration is the same root.
 */
const ROOT_COMPARISONS = Object.values(ROOT_FIELDS);

const sameRoot = (a: ReferenceRoot, b: ReferenceRoot): boolean =>
	a === b || ROOT_COMPARISONS.every((same) => same(a, b));

/**
 * Two cited-reference maps are the same when they name the same roots, each resolving alike.
 *
 * @internal
 */
export const sameCitedReferences = (
	a: ReadonlyMap<string, ReferenceRoot>,
	b: ReadonlyMap<string, ReferenceRoot>,
): boolean => a === b || sameEntries(a, b, sameRoot);

/** Two maps hold the same keys, each with the same value by `same`. */
export const sameEntries = <A>(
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

/**
 * The names a concept's `resource` values may cite as a named reference, sorted and without repeats: the text before the
 * first `:` of each value, when it is the shape of a name (declared or not: whether the bundle declares it is the
 * context's to say) and the rest does not start with `//`. A concept that is not one cites none.
 *
 * @internal
 */
export const citedNamesOf = (concept: LoadedConcept | undefined): ReadonlyArray<string> => {
	const names = new Set<string>();
	if (concept === undefined) return [];
	for (const { value } of resourceValuesOf(concept)) {
		const text = value.trim();
		const colon = text.indexOf(":");
		if (colon < 0 || text.startsWith("//", colon + 1)) continue;
		const name = text.slice(0, colon);
		if (Reference.isValidName(name)) names.add(name);
	}
	return [...names].toSorted();
};
