import type { MarkdownDocument, MarkdownOutline, OutlineShape } from "@effected/markdown";
import type { DateTime, Option, Result } from "effect";
import type { LoadedBundle, ParsedFile } from "./Bundle.js";
import type { CheckScope } from "./Check.js";
import type { Diagnostic } from "./Diagnostic.js";
import type { UnknownLintKey } from "./FamilyConfig.js";
import type { FileSelector } from "./FileScope.js";
import type { LinkResolution, LinkTargets } from "./Graph.js";
import type { MarkdownSettings } from "./MarkdownSettings.js";
import type { OkfitConfig } from "./OkfitConfig.js";
import type { DocumentProse } from "./Prose.js";
import type { ScaffoldDefinition, ScaffoldOptionUnknown } from "./Scaffold.js";
import type { ResolvedShape } from "./Shape.js";
import type { ResolvedStyle } from "./StyleBook.js";
import type { Suppression } from "./Suppressions.js";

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
 * The keys of a concept type that `Facts.TypeRules` carries: the ones checks read (`required` and `fields` for the
 * required-key and field-value lints, `require_verified` for `require-verified-unmet`). An allow-list: a key a later family
 * adds under `[types.<Name>]` (`scaffold` now, a shape or a style later) is left out of it by default and gets a projection
 * of its own, so editing it, or the type's prose (`description`, `guidance`), reruns no check that reads the type rules.
 *
 * @public
 */
export const TYPE_RULE_KEYS = ["required", "require_verified", "fields"] as const;

/**
 * One concept type as the type rules hold it: the {@link TYPE_RULE_KEYS}, a key that is not set left out. Derived from that
 * list, so a key added to a type's declaration is not in it until the list says so.
 *
 * @public
 */
export type TypeRule = Pick<NonNullable<OkfitConfig["types"]>[string], (typeof TYPE_RULE_KEYS)[number]>;

/**
 * What the type rules of a bundle read from its config: the concept types it declares, each as a {@link TypeRule}, and
 * the requirements every concept meets.
 *
 * @public
 */
export interface TypeRules {
	readonly types: Readonly<Record<string, TypeRule>> | undefined;
	readonly concepts: OkfitConfig["concepts"];
	/** `true` when a plugin the bundle declares did not load, so a type that is not here may be one of that plugin's. */
	readonly incomplete?: true;
}

/**
 * What the tags of a bundle read from its config: the tag definitions (name to description) and the tags every concept
 * must carry (`[concepts.tags] required`; `undefined` when none are set).
 *
 * @public
 */
export interface TagRules {
	readonly tags: OkfitConfig["tags"];
	readonly required: ReadonlyArray<string> | undefined;
	/** `true` when a plugin the bundle declares did not load, so a tag that is not here may be one of that plugin's. */
	readonly incomplete?: true;
}

/**
 * The scaffold of each declared concept type, as `Scaffold.of` resolved it: the type's `[types.<Name>.scaffold]` over its
 * derived scaffold, or the typed failure when the merged pieces do not fit (`ScaffoldOptionUnknown`). Keyed by type name.
 *
 * @public
 */
export type Scaffolds = Readonly<Record<string, Result.Result<ScaffoldDefinition, ScaffoldOptionUnknown>>>;

/**
 * The resolved shape of each concept type that declares one, by type name: what {@link Facts.Shapes} holds. A type with
 * no shape, or whose shape is `false`, has no entry. A map, so a type named `constructor` or `__proto__` is an entry like
 * any other and a type named `toString` is not one.
 *
 * @public
 */
export type ResolvedShapes = ReadonlyMap<string, ResolvedShape>;

/**
 * What a check says about the config file itself: the top-level keys it did not recognise (in the order the file gave
 * them), the dotted paths of the keys it ignored under a known table (sorted, one record across every layer), what it says in a form no longer read, the
 * `okf_version` it states and the path it was read from.
 *
 * @public
 */
export interface ConfigFileFacts {
	/** The keys of `OkfitConfig.extensions`: the unknown top-level keys. */
	readonly extensionKeys: ReadonlyArray<string>;
	/** `OkfitConfig.unknownPaths`: the dotted paths of keys under a known table that okfit ignored (`lint.brokn_links`). */
	readonly unknownPaths: ReadonlyArray<string>;
	/** What to write instead of each thing the config says in a form okfit no longer reads (`replacedKeyMessages`). */
	readonly replaced: ReadonlyArray<string>;
	readonly okfVersion: string | undefined;
	/** The config file's path, printed in messages that name it; `undefined` when no file is known. */
	readonly path: string | undefined;
}

/**
 * What `override-unmatched` reads of a config: which files each `[overrides.<id>]` selects, and how a path of the bundle
 * is spelt for its globs.
 *
 * @public
 */
export interface OverrideSelectors {
	/** What turns a bundle-relative path into one the globs are written against. */
	readonly prefix: string;
	/**
	 * Sorted by id. One whose `files` are the profile's is left out, whatever else the project adds to it: the project did
	 * not write the globs and cannot fix them.
	 */
	readonly entries: ReadonlyArray<FileSelector & { readonly id: string }>;
	/**
	 * Set when the project also lints files outside every bundle (`[markdown] files`): a glob may then be written for one of
	 * those, which a bundle's check does not see.
	 */
	readonly outside?: boolean;
}

/**
 * What `missing-index`, `override-unmatched` and `path-hidden-character` read of a bundle's layout.
 *
 * @public
 */
export interface BundleLayout {
	/** Every walked file that survived the link checks, Markdown or not, sorted. */
	readonly files: ReadonlyArray<string>;
	/** Each directory that owes an `index.md`: one holding a concept, and its ancestors below the root. */
	readonly indexDirs: ReadonlySet<string>;
	/** The `index.md` paths a read refused (`read-changed`, or `walk-unreadable` for no regular file): left out of the load, so not missing. */
	readonly readChangedIndexes: ReadonlySet<string>;
}

/**
 * A concept of another bundle that a named reference of the bundle resolves to, as {@link Facts.ReferencedConcepts} holds
 * it: which concept it is, and a digest of its body. It holds no text, no frontmatter and no path on disk of that bundle.
 *
 * @public
 */
export interface ReferencedConcept {
	/** The name of the bundle that holds the concept, as the consumer's config names it. */
	readonly bundle: string;
	/** The concept's id in that bundle. */
	readonly id: string;
	/**
	 * The digest of the concept's body: the first 16 lowercase hexadecimal characters of its SHA-256, the frontmatter left
	 * out, so a change of the frontmatter alone leaves it.
	 */
	readonly body: string;
}

/**
 * What {@link Facts.ReferencedConcepts} holds: each {@link ReferencedConcept} by the reference as written, without the
 * space around it (`kit:modules/core.md`). Two spellings of one concept are two entries.
 *
 * @public
 */
export type ReferencedConcepts = ReadonlyMap<string, ReferencedConcept>;

/**
 * One Markdown file as {@link Facts.Markdown} holds it, whatever the file is to the bundle: its text and the parse of
 * that text.
 *
 * @public
 */
export interface MarkdownFile {
	/** The file as the load read it, frontmatter included. */
	readonly text: string;
	/**
	 * The parse of `text` as `Bundle.parseDocument` gives it, so every offset is an offset into `text`. `undefined` only
	 * when the kit cannot parse the file (nesting past its limit). A file whose frontmatter fence never closes has a parse
	 * in which the fence is ordinary text.
	 */
	readonly document: MarkdownDocument | undefined;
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
	/**
	 * The text and the parse of any Markdown file the walk loads: a concept, an index, a log or none of these. `undefined`
	 * when the read was refused. Two values are equal when the text is, so a check that reads it reruns for a file only
	 * when that file's text changes. It is core's own and not in {@link ProfileFacts}.
	 */
	Markdown: key<MarkdownFile | undefined>("Markdown", "document"),
	/**
	 * The settings of the markdown rules for one file: `[markdown.rules.<rule>]`, with the tables of each override that
	 * selects the file merged over it. Two values are equal when every setting is, so an edit of a rule's settings or of an
	 * override reruns a reader only for the files it changes a setting of. Which rules report there, and how, is not in it: a
	 * run is told which of its codes are `off`. It is core's own and not in {@link ProfileFacts}.
	 */
	MarkdownSettings: key<MarkdownSettings>("MarkdownSettings", "document"),
	/**
	 * The suppression comments of one Markdown file ({@link Suppressions.of}), concept or not, in order; none when the read
	 * was refused or the file cannot be parsed. Two values are equal when every comment says the same at the same place. It
	 * is core's own and not in {@link ProfileFacts}.
	 */
	Suppressions: key<ReadonlyArray<Suppression>>("Suppressions", "document"),
	/**
	 * One concept's prose: its paragraphs, list items and headings as sentences, with their names and ranges ({@link Prose}).
	 * `undefined` when the file is no concept. The value is lazy, so reading the fact builds nothing until the prose is
	 * looked at, and it is a new one on every edit that reparses the document. It is core's own and not in
	 * {@link ProfileFacts}.
	 */
	Prose: key<DocumentProse | undefined>("Prose", "document"),
	/** The writing style the bundle's own config selects ({@link Style}), `undefined` for none. Core's own, as `Prose` is. */
	Style: key<ResolvedStyle | undefined>("Style", "bundle"),
	/** What every document's links resolve against: the bundle's files, concept ids and heading slugs. */
	LinkTargets: key<LinkTargets>("LinkTargets", "bundle"),
	/**
	 * How one document's `superseded_by` value resolves against the bundle's links, the one resolution `superseded-by-unresolved`
	 * needs: `undefined` for a document that is no concept or sets none. It moves when that resolution does (a target appears,
	 * goes, or becomes a concept), not when a heading or a file the document does not name changes.
	 */
	SupersededByTarget: key<LinkResolution | undefined>("SupersededByTarget", "document"),
	/** The assembled bundle. */
	Bundle: key<LoadedBundle>("Bundle", "bundle"),
	/**
	 * The engine's clock: committed on every `full` event and on the first event that validates something, whatever its tier. A
	 * check that reads it reruns when a `full` event moves the clock and not on an `edit` event.
	 */
	Now: key<DateTime.Utc>("Now", "set"),
	/** The concept types and concept-level requirements the config declares, without a type's scaffold. */
	TypeRules: key<TypeRules>("TypeRules", "bundle"),
	/**
	 * The resolved shape of every concept type that declares one, for the whole bundle: each `[types.<Name>.shape]`
	 * resolved (`Shape.resolve`), the resolution's notes included. Two values are equal when every shape is, so a config
	 * rebuilt from the same declarations and an edit of any other key leave it.
	 */
	Shapes: key<ResolvedShapes>("Shapes", "bundle"),
	/** The tag definitions the config declares and the tags every concept must carry. */
	Tags: key<TagRules>("Tags", "bundle"),
	/** The scaffold of each declared type, resolved: what `okfit new` makes a concept of the type with. */
	Scaffolds: key<Scaffolds>("Scaffolds", "bundle"),
	/** The config's actor identities. */
	Actors: key<OkfitConfig["actors"]>("Actors", "bundle"),
	/** The config file's own state: its unknown keys, its `okf_version` and its path. */
	ConfigFile: key<ConfigFileFacts>("ConfigFile", "bundle"),
	/**
	 * The keys of `[lint]` and of each override's `lint` that set nothing under the bundle's plugins (`unknownFamilyKeys`).
	 * Two values are equal when they name the same keys in the same words, so an edit of a level leaves it.
	 */
	UnknownLintKeys: key<ReadonlyArray<UnknownLintKey>>("UnknownLintKeys", "bundle"),
	/**
	 * What each override of the config selects. Two values are equal when they select by the same globs and kinds, so an edit
	 * of what an override sets leaves it.
	 */
	OverrideSelectors: key<OverrideSelectors>("OverrideSelectors", "bundle"),
	/** The globs of `[bundle] non_concepts`, or `undefined` when the key is absent. */
	NonConcepts: key<ReadonlyArray<string> | undefined>("NonConcepts", "bundle"),
	/** The bundle's layout, enough for `missing-index`, `override-unmatched` and `path-hidden-character`. */
	Layout: key<BundleLayout>("Layout", "bundle"),
	/** The `okf_version` the bundle-root `index.md` declares, as written (`OkfVersion.declared`). */
	DeclaredVersion: key<Option.Option<string>>("DeclaredVersion", "bundle"),
	/**
	 * What the walk and the reads of the bundle's files found, in load order: the walk's own findings (`walk-unreadable`,
	 * `symlink-escape`), then the finding of each read that was refused (`read-changed`, `symlink-escape`, `walk-unreadable`). The findings a
	 * file's parse gives are the document's (`Facts.Document`).
	 */
	Walk: key<ReadonlyArray<Diagnostic>>("Walk", "bundle"),
	/**
	 * The named references (`<name>:<path>`) in the bundle's path fields and body links that resolve to a concept of a
	 * loaded bundle: the one way a check reads another bundle. A reference that is not declared, not mounted or missing, that
	 * could not be read, or that is a plain file is left out, and the map is empty for a bundle that declares no reference.
	 * Two values are equal when they hold the same keys with the same bundle, id and digest, so an edit elsewhere in the
	 * other bundle reruns no reader. On an `edit` event the other bundles are as the last load left them.
	 */
	ReferencedConcepts: key<ReferencedConcepts>("ReferencedConcepts", "bundle"),
} as const;

/**
 * The facts a plugin's code may read: the plugin contract's own list, handed to `checks(okfit)` as `okfit.Facts`. Each is
 * the same handle as in {@link Facts}. A new key of {@link Facts} is left out on purpose, so core can add a fact without
 * promising it to profiles; adding a key here widens the profile contract.
 *
 * @public
 */
export const ProfileFacts = Object.freeze({
	Document: Facts.Document,
	LinkTargets: Facts.LinkTargets,
	SupersededByTarget: Facts.SupersededByTarget,
	Bundle: Facts.Bundle,
	Now: Facts.Now,
	TypeRules: Facts.TypeRules,
	Tags: Facts.Tags,
	Scaffolds: Facts.Scaffolds,
	Actors: Facts.Actors,
	ConfigFile: Facts.ConfigFile,
	NonConcepts: Facts.NonConcepts,
	Layout: Facts.Layout,
	DeclaredVersion: Facts.DeclaredVersion,
	Walk: Facts.Walk,
	ReferencedConcepts: Facts.ReferencedConcepts,
});
