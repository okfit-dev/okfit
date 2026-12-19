import type { MarkdownOutline, OutlineShape } from "@effected/markdown";
import type { DateTime, Option } from "effect";
import type { LoadedBundle, ParsedFile } from "./Bundle.js";
import type { CheckScope } from "./Check.js";
import type { Diagnostic } from "./Diagnostic.js";
import type { LinkTargets } from "./Graph.js";
import type { OkfitConfig } from "./OkfitConfig.js";
import type { ResolvedShape } from "./Shape.js";

/**
 * The name of one fact a check reads: a typed handle, never a value. `scope` is the widest unit the fact
 * covers, so a document-scope check may read a bundle-scope fact and a bundle-scope check may not read a
 * document-scope one. `A` is the type of the fact's value.
 *
 * @public
 */
export interface FactKey<A> {
	readonly _tag: "FactKey";
	readonly name: string;
	readonly scope: CheckScope;
	/** Type-level only: carries `A` so a read's value type can be inferred from its key. Never present at run time. */
	readonly _A?: A;
}

/**
 * What the type rules of a bundle read from its config: the concept types it declares and the requirements every
 * concept meets. A type's `shape` is not here: it is {@link Facts.Shapes}, so a shape edit moves no reader of the rules.
 *
 * @public
 */
export interface TypeRules {
	readonly types: { readonly [type: string]: Omit<NonNullable<OkfitConfig["types"]>[string], "shape"> } | undefined;
	readonly concepts: OkfitConfig["concepts"];
}

/**
 * The resolved shape of each concept type that declares one, by type name: what {@link Facts.Shapes} holds. A type with
 * no shape, or whose shape is `false`, has no entry. Read an entry with `Object.hasOwn`, since a type may be named
 * `constructor`.
 *
 * @public
 */
export type ResolvedShapes = Readonly<Record<string, ResolvedShape>>;

/**
 * What a check says about the config file itself: the top-level keys it did not recognise, in file order, the
 * `okf_version` it states and the path it was read from.
 *
 * @public
 */
export interface ConfigFileFacts {
	/**
	 * The unknown keys: those of `OkfitConfig.extensions` (top-level, in file order), then the dotted paths of the keys a
	 * decode dropped from a shape table (`OkfitConfig.unknownKeys`, `types.Decision.shape.sections.context.requried`).
	 */
	readonly extensionKeys: ReadonlyArray<string>;
	readonly okfVersion: string | undefined;
	/** The config file's path, printed in messages that name it; `undefined` when no file is known. */
	readonly path: string | undefined;
}

/**
 * What `missing-index` reads of a bundle's layout.
 *
 * @public
 */
export interface BundleLayout {
	/** Every walked file that survived the link checks, Markdown or not, sorted. */
	readonly files: ReadonlyArray<string>;
	/** Each directory that owes an `index.md`: one holding a concept, and its ancestors below the root. */
	readonly indexDirs: ReadonlySet<string>;
	/** The `index.md` paths a read refused as `read-changed`: left out of the load, so not missing. */
	readonly readChangedIndexes: ReadonlySet<string>;
}

const key = <A>(name: string, scope: CheckScope): FactKey<A> => ({ _tag: "FactKey", name, scope });

/**
 * The facts the engine always supplies to a check.
 *
 * @public
 */
export const Facts = {
	/** One document's parse: its concept (when it is one), its parse findings, its index or log. */
	Document: key<ParsedFile>("Document", "document"),
	/**
	 * One concept's heading outline, with the source range and the counts of every section: what a check reads to place a
	 * finding or to insert a missing section. `undefined` when the file is no concept. It is a new value on every edit
	 * that reparses the document, so a check that reads it reruns on each; a check that reads only what a section holds
	 * reads {@link Facts.OutlineShape}.
	 */
	Outline: key<MarkdownOutline | undefined>("Outline", "document"),
	/**
	 * The same outline without its ranges and counts, compared with `Equal.equals`: an edit that changes prose or moves
	 * offsets leaves it equal, so a check that reads it does not rerun. `undefined` when the file is no concept.
	 */
	OutlineShape: key<OutlineShape | undefined>("OutlineShape", "document"),
	/** What every document's links resolve against: the bundle's files, concept ids and heading slugs. */
	LinkTargets: key<LinkTargets>("LinkTargets", "bundle"),
	/** The assembled bundle. */
	Bundle: key<LoadedBundle>("Bundle", "bundle"),
	/**
	 * The engine's clock: committed on every `full` event and on the first event that validates something, whatever its tier. A
	 * check that reads it reruns when a `full` event moves the clock and not on an `edit` event.
	 */
	Now: key<DateTime.Utc>("Now", "set"),
	/** The concept types and concept-level requirements the config declares. */
	TypeRules: key<TypeRules>("TypeRules", "bundle"),
	/**
	 * The resolved shape of every concept type that declares one, for the whole bundle: each `[types.<Name>.shape]`
	 * resolved (`Shape.resolve`), the resolution's notes included. Two values are equal when every shape is, so a config
	 * rebuilt from the same declarations and an edit of any other key leave it.
	 */
	Shapes: key<ResolvedShapes>("Shapes", "bundle"),
	/**
	 * The resolved shape of one document's type: the entry of {@link Facts.Shapes} for the type of the document's concept,
	 * `undefined` for a type with no shape and for a file that is no concept. It moves when the document changes type or
	 * when that type's shape changes, so a check that reads it reruns, for a shape edit, only for the documents of that type.
	 */
	DocumentShape: key<ResolvedShape | undefined>("DocumentShape", "document"),
	/** The config's actor identities. */
	Actors: key<OkfitConfig["actors"]>("Actors", "bundle"),
	/** The config file's own state: its unknown keys, its `okf_version` and its path. */
	ConfigFile: key<ConfigFileFacts>("ConfigFile", "bundle"),
	/** The globs of `[bundle] non_concepts`, or `undefined` when the key is absent. */
	NonConcepts: key<ReadonlyArray<string> | undefined>("NonConcepts", "bundle"),
	/** The bundle's layout, enough for `missing-index`. */
	Layout: key<BundleLayout>("Layout", "bundle"),
	/** The `okf_version` the bundle-root `index.md` declares, as written (`OkfVersion.declared`). */
	DeclaredVersion: key<Option.Option<string>>("DeclaredVersion", "bundle"),
	/**
	 * What the walk and the reads of the bundle's files found, in load order: the walk's own findings (`walk-unreadable`,
	 * `symlink-escape`), then the finding of each read that was refused (`read-changed`, `symlink-escape`). The findings a
	 * file's parse gives are the document's (`Facts.Document`).
	 */
	Walk: key<ReadonlyArray<Diagnostic>>("Walk", "bundle"),
} as const;
