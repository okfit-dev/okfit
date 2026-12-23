import type { Fact, Read } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import type { FileSelector, FileSubject, MarkdownSettings, ResolvedSeverity } from "@okfit/core";
import { markdownSettingsAt, severityAt } from "@okfit/core";
import { fileOfKey, memberKey, rootOfKey } from "../facts/keys.js";
import type { MarkdownScope } from "./configFacts.js";
import type { CodeScope } from "./severity.js";
import { kindOf, scopesOf, stricterOf } from "./severity.js";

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
	scopesOf(scoped)
		.map((scope) =>
			file === "" || scope.overrides.length === 0
				? scope.severity
				: severityAt(scope, subjectOf(read, scope, conceptPaths, file)),
		)
		.reduce(stricterOf);

/** What the facts for one file are made from: facts of the root, none of them of the file itself. */
interface FileFactsEnv {
	/** What the config gives one code of the root. */
	readonly scopeOf: (root: string, code: string) => Fact<CodeScope>;
	/** The settings of the markdown rules over the root. */
	readonly markdownScope: (root: string) => Fact<MarkdownScope>;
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
	/** `Facts.MarkdownSettings`: the settings of each markdown rule at `file`. */
	readonly markdownSettings: (root: string, file: string) => Fact<MarkdownSettings>;
	/**
	 * Drops each of the root's facts whose node id `isRead` answers false for, of `ids` and of those made since the last
	 * sweep. A fact is made before anything is listed as reading it, and what it was made for may never come to be (a run
	 * that is interrupted), so a new one is asked about whether or not the caller names it.
	 */
	readonly sweep: (root: string, isRead: (id: string) => boolean, ids: Iterable<string>) => void;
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
	/** Each root's facts: what drops each, by node id, and the ids made since the last sweep. */
	const held = new Map<string, { readonly drops: Map<string, () => void>; readonly made: Set<string> }>();

	const levels = facts.family<ReadonlyArray<ResolvedSeverity>>("levels", (key) => {
		const root = rootOfKey(key);
		const [file = "", ...codes] = fileOfKey(key).split("\0");
		const scopes = codes.map((code) => env.scopeOf(root, code));
		return (read: Read) => scopes.map((scope) => severityAtFile(read, read(scope), () => env.conceptPaths(root), file));
	});

	const markdownSettings = facts.family<MarkdownSettings>("markdownSettings", (key) => {
		const root = rootOfKey(key);
		const scope = env.markdownScope(root);
		return (read: Read) => {
			const scoped = read(scope);
			// Every file no override can reach holds the one map of the root.
			if (scoped.overrides.length === 0) return scoped.rules;
			return markdownSettingsAt(
				scoped,
				subjectOf(read, scoped, () => env.conceptPaths(root), fileOfKey(key)),
			);
		};
	});

	const hold = <A>(root: string, family: { readonly remove: (key: string) => boolean }, key: string, fact: Fact<A>) => {
		const ofRoot = held.get(root) ?? { drops: new Map<string, () => void>(), made: new Set<string>() };
		held.set(root, ofRoot);
		const id = FactGraph.nodeId(fact);
		if (!ofRoot.drops.has(id)) {
			ofRoot.drops.set(id, () => family.remove(key));
			ofRoot.made.add(id);
		}
		return fact;
	};

	const sweep: FileFacts["sweep"] = (root, isRead, ids) => {
		const ofRoot = held.get(root);
		if (ofRoot === undefined) return;
		for (const id of [...ids, ...ofRoot.made]) {
			const drop = ofRoot.drops.get(id);
			if (drop === undefined || isRead(id)) continue;
			ofRoot.drops.delete(id);
			drop();
		}
		ofRoot.made.clear();
	};

	return {
		levels: (root, codes, file) => {
			const key = memberKey(root, [file, ...codes].join("\0"));
			return hold(root, levels, key, levels.get(key));
		},
		markdownSettings: (root, file) => {
			const key = memberKey(root, file);
			return hold(root, markdownSettings, key, markdownSettings.get(key));
		},
		sweep,
		release: (root) => {
			for (const drop of held.get(root)?.drops.values() ?? []) drop();
			held.delete(root);
		},
		size: () => [...held.values()].reduce((sum, ofRoot) => sum + ofRoot.drops.size, 0),
	};
};
