import type { Fact, Read } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import type { FileSelector, FileSubject, ResolvedSeverity } from "@okfit/core";
import { severityAt } from "@okfit/core";
import { fileOfKey, memberKey, rootOfKey } from "../facts/keys.js";
import type { CodeScope } from "./severity.js";
import { kindOf } from "./severity.js";

/**
 * What a config says over some of a bundle's files: the overrides, and what turns a bundle-relative path into the one
 * their globs are written against.
 */
interface Scoped {
	readonly overrides: ReadonlyArray<FileSelector>;
	readonly prefix: string;
}

/**
 * Whether one of `overrides` selects by kind, so which files are concepts decides what it applies to.
 *
 * @internal
 */
export const readsKinds = (overrides: ReadonlyArray<FileSelector>): boolean =>
	overrides.some(({ kinds }) => kinds !== undefined);

/** Reads a node of the graph: a compute's own `read`, or the graph's from outside one. */
type ReadNode = <A>(node: Fact<A>) => A;

/**
 * A bundle-relative file as the overrides of `scoped` select it. Which files are concepts is read only when one of them
 * asks, so a bundle whose config selects by path alone never builds that fact.
 */
const subjectOf = (
	read: ReadNode,
	scoped: Scoped,
	conceptPaths: () => Fact<ReadonlySet<string>>,
	file: string,
): FileSubject => ({
	path: `${scoped.prefix}${file}`,
	kind: kindOf(file, readsKinds(scoped.overrides) && read(conceptPaths()).has(file)),
});

/**
 * The severity of a code in one bundle-relative file; its base one for `""`, the file of a finding about none.
 *
 * @internal
 */
export const severityAtFile = (
	read: ReadNode,
	scoped: CodeScope,
	conceptPaths: () => Fact<ReadonlySet<string>>,
	file: string,
): ResolvedSeverity =>
	file === "" || scoped.overrides.length === 0
		? scoped.severity
		: severityAt(scoped, subjectOf(read, scoped, conceptPaths, file));

/** What the facts for one file are made from: facts of the root, none of them of the file itself. */
interface FileFactsEnv {
	/** What the config gives one code of the root. */
	readonly scopeOf: (root: string, code: string) => Fact<CodeScope>;
	/** Which files of the root are concepts. */
	readonly conceptPaths: (root: string) => Fact<ReadonlySet<string>>;
}

/**
 * What the config says of one file, overrides applied, each under structural equality: an edit of `[lint]` or
 * `[overrides]` moves the facts of the files it changes something for, and no others. A fact belongs to a file of a root
 * and is dropped with either; nothing about the file is read, so it may be one the bundle does not hold.
 *
 * @internal
 */
export interface FileFacts {
	/**
	 * The level each of `codes` has at `file` (the base level for `""`), in their order. It is keyed by the codes and not by
	 * a check, so checks of the same codes share it and a check that comes back with other codes gets another.
	 */
	readonly levels: (root: string, codes: ReadonlyArray<string>, file: string) => Fact<ReadonlyArray<ResolvedSeverity>>;
	/** Drops each of the root's facts whose node id `isRead` answers false for, of `ids` or of all it holds. */
	readonly sweep: (root: string, isRead: (id: string) => boolean, ids?: Iterable<string>) => void;
	/** Drops every fact of the root. It comes before the root's documents, which a `kinds` override makes a fact read. */
	readonly release: (root: string) => void;
	/** How many facts are held, over every root. */
	readonly size: () => number;
}

/**
 * Builds the facts for one file over a fact graph.
 *
 * @internal
 */
export const makeFileFacts = (facts: FactGraph, env: FileFactsEnv): FileFacts => {
	/** Each root's facts by node id, each with what drops it. */
	const held = new Map<string, Map<string, () => void>>();

	const levels = facts.family<ReadonlyArray<ResolvedSeverity>>("levels", (key) => {
		const root = rootOfKey(key);
		const [file = "", ...codes] = fileOfKey(key).split("\0");
		const scopes = codes.map((code) => env.scopeOf(root, code));
		return (read: Read) => scopes.map((scope) => severityAtFile(read, read(scope), () => env.conceptPaths(root), file));
	});

	const hold = <A>(root: string, family: { readonly remove: (key: string) => boolean }, key: string, fact: Fact<A>) => {
		const ofRoot = held.get(root) ?? new Map<string, () => void>();
		held.set(root, ofRoot);
		const id = FactGraph.nodeId(fact);
		if (!ofRoot.has(id)) ofRoot.set(id, () => family.remove(key));
		return fact;
	};

	const sweep: FileFacts["sweep"] = (root, isRead, ids) => {
		const ofRoot = held.get(root);
		if (ofRoot === undefined) return;
		for (const id of ids ?? [...ofRoot.keys()]) {
			const drop = ofRoot.get(id);
			if (drop === undefined || isRead(id)) continue;
			ofRoot.delete(id);
			drop();
		}
	};

	return {
		levels: (root, codes, file) => {
			const key = memberKey(root, [file, ...codes].join("\0"));
			return hold(root, levels, key, levels.get(key));
		},
		sweep,
		release: (root) => {
			sweep(root, () => false);
			held.delete(root);
		},
		size: () => [...held.values()].reduce((sum, ofRoot) => sum + ofRoot.size, 0),
	};
};
