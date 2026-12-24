import type { Change, Fact, Read, Recomputed, Source } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import type { OutlineShape } from "@effected/markdown";
import { MarkdownOutline } from "@effected/markdown";
import type {
	BundleLayout,
	BundleLoadError,
	BundleRead,
	BundleReadEntry,
	Diagnostic,
	DocumentProse,
	LinkResolution,
	LoadedBundle,
	MarkdownFile,
	ParsedFile,
	Suppression,
} from "@okfit/core";
import { Bundle, Derive, Graph, LinkTargets, LoadedConcept, OkfVersion, Prose, Suppressions } from "@okfit/core";
import type { Context, FileSystem, Path } from "effect";
import { Effect, Equal, Option, Result } from "effect";
import { fileOfKey, inRoot, memberKey, rootOfKey } from "../facts/keys.js";
import type { RevalidateTier } from "../session/tier.js";
import { relativeInside } from "../targets/inside.js";
import type { EngineServices } from "./Engine.js";
import { identical } from "./same.js";

/** The bundle-relative path of a bundle's root index, the file the OKF version is declared in. */
const ROOT_INDEX = "index.md";

/** What the walk of one bundle found, as the graph holds it: the set of walked files and the walk's own findings. */
interface WalkState {
	readonly root: string;
	/** Every walked file that survived the link checks, Markdown or not, sorted. */
	readonly files: ReadonlyArray<string>;
	readonly fileSet: ReadonlySet<string>;
	/** The `walk-unreadable` and `symlink-escape` findings of the walk and the link scan, in load order. */
	readonly walk: ReadonlyArray<Diagnostic>;
}

const EMPTY_FILES: ReadonlySet<string> = new Set();

const NO_SUPPRESSIONS: ReadonlyArray<Suppression> = [];

const sameSet = <A>(a: ReadonlySet<A>, b: ReadonlySet<A>): boolean =>
	a.size === b.size && [...a].every((value) => b.has(value));

const sameList = <A>(a: ReadonlyArray<A>, b: ReadonlyArray<A>, same: (x: A, y: A) => boolean): boolean =>
	a.length === b.length && a.every((value, at) => same(value, b[at] as A));

const sameWalk = (a: WalkState, b: WalkState): boolean =>
	a.root === b.root &&
	sameList(a.files, b.files, (x, y) => x === y) &&
	sameList(a.walk, b.walk, (x, y) => Equal.equals(x, y));

const sameLayout = (a: BundleLayout, b: BundleLayout): boolean =>
	sameList(a.files, b.files, (x, y) => x === y) &&
	sameSet(a.indexDirs, b.indexDirs) &&
	sameSet(a.readChangedIndexes, b.readChangedIndexes);

/** Two resolutions of a link are the same when they land on the same node, or both on nothing to resolve. */
const sameResolution = (a: LinkResolution | undefined, b: LinkResolution | undefined): boolean => {
	if (a === b) return true;
	if (a === undefined || b === undefined || a._tag !== b._tag) return false;
	return a._tag !== "node" || (b._tag === "node" && a.id === b.id && a.kind === b.kind && a.via === b.via);
};

/** Two reads of one file are the same when they hold the same text, or the same refusal. */
const sameEntry = (a: BundleReadEntry, b: BundleReadEntry): boolean => {
	if (a.file !== b.file) return false;
	if ("text" in a) return "text" in b && a.text === b.text;
	return "refused" in b && Equal.equals(a.refused, b.refused);
};

/** Two values are the same when their text is: the parse is made from the text and nothing else. */
const sameMarkdown = (a: MarkdownFile | undefined, b: MarkdownFile | undefined): boolean =>
	a === b || (a !== undefined && b !== undefined && a.text === b.text);

/**
 * The documents of every bundle as sources and facts: the walk and the text of each Markdown file are sources, each
 * file's parse is a fact, and the bundle assembled from them is a fact, so an edit reparses only the edited file.
 *
 * @internal
 */
export interface Documents {
	/**
	 * The changes that set `walk[root]` (the walked files and the walk's findings) and one `text` member per entry of
	 * `read` (key `<root>\0<file>`). A member that is not there is created first, outside any compute. The members of
	 * files that are gone stay until {@link Documents.release} drops them, which is called after the commit.
	 */
	readonly commitRead: (root: string, read: BundleRead) => ReadonlyArray<Change>;
	/** The changes that set only the `text` members of `entries`: the edit-tier path. The walk is left as it is. */
	readonly commitFiles: (root: string, entries: ReadonlyArray<BundleReadEntry>) => ReadonlyArray<Change>;
	/**
	 * One file's parse: `undefined` for an entry whose read was refused. It reads the text and, for a concept, the
	 * root's reading of the spec, and re-applies the current computation reading when the bundle does not use the legacy
	 * fallbacks, as `Bundle.assemble` does.
	 */
	readonly parsed: (root: string, file: string) => Fact<ParsedFile | undefined>;
	/**
	 * One concept's heading outline, with ranges and counts: `undefined` for a file that is no concept, or whose read was
	 * refused. It is computed from the file's parse, so every edit that reparses the document gives a new value; a reader
	 * of what a section holds reads {@link Documents.outlineShape}.
	 */
	readonly outline: (root: string, file: string) => Fact<MarkdownOutline | undefined>;
	/**
	 * The outline's `shape`, compared with `Equal.equals`: two values are equal when no section was added, renamed,
	 * moved or changed in what it holds, so an edit of prose, or one that only moves offsets, leaves it and the readers
	 * of it where they were.
	 */
	readonly outlineShape: (root: string, file: string) => Fact<OutlineShape | undefined>;
	/**
	 * One concept's prose (`Facts.Prose`): `undefined` for a file that is no concept, or whose read was refused. The value is
	 * lazy, so computing the fact builds none. It moves with the file's parse, as its ranges do.
	 */
	readonly prose: (root: string, file: string) => Fact<DocumentProse | undefined>;
	/** One Markdown file as the last read left it, its text or its refusal (`EngineFacts.FileText`): reading it parses nothing. */
	readonly text: (root: string, file: string) => Source<BundleReadEntry>;
	/**
	 * The text and the parse of one Markdown file, concept or not (`Facts.Markdown`): `undefined` for a file whose read
	 * was refused. A concept's document is the one its parse holds when the value is first made; a file that is no concept
	 * is parsed here, on first read, so a bundle with no reader of the fact pays nothing. Two values are equal when their
	 * text is, so after an `okf_version` edit, which reparses every concept, the kept value may hold the older document,
	 * equal to the one the parse holds now.
	 */
	readonly markdown: (root: string, file: string) => Fact<MarkdownFile | undefined>;
	/**
	 * The suppression comments of one Markdown file, concept or not (`Facts.Suppressions`), compared by what they say and
	 * where. A file whose text holds none is not parsed for it.
	 */
	readonly suppressions: (root: string, file: string) => Fact<ReadonlyArray<Suppression>>;
	/** `Bundle.assemble` over the root's walk and every file's parse; what `Bundle.load` gives for the same reads. */
	readonly bundle: (root: string) => Fact<LoadedBundle>;
	/**
	 * The bundle-relative paths of the files that are concepts. Two values are equal as sets, so an edit that makes no file
	 * a concept, and stops none being one, leaves it.
	 */
	readonly conceptPaths: (root: string) => Fact<ReadonlySet<string>>;
	/** What a document's links resolve against; two values are equal when no link could resolve differently. */
	readonly linkTargets: (root: string) => Fact<LinkTargets>;
	/**
	 * How one document's `superseded_by` resolves in the bundle's link targets (`Graph.supersededBy`): `undefined` for a
	 * document that is not a deprecated concept with one. A document that has none reads no link target, so only a
	 * deprecated one is recomputed when the targets move, and the value is equal while the resolution is.
	 */
	readonly supersededBy: (root: string, file: string) => Fact<LinkResolution | undefined>;
	/** `OkfVersion.legacyFallbacks` of the bundle, read from the root index's parse alone. */
	readonly rootFallback: (root: string) => Fact<boolean>;
	/** `OkfVersion.declared` of the bundle, read from the root index's parse alone; equal while the version is. */
	readonly declaredVersion: (root: string) => Fact<Option.Option<string>>;
	/**
	 * What `missing-index` reads of the bundle: its files, the directories that owe an `index.md` and the index files a
	 * read refused as `read-changed`. Two values are equal when none of the three differs, so an edit that moves no file
	 * and no directory leaves it.
	 */
	readonly layout: (root: string) => Fact<BundleLayout>;
	/**
	 * What the walk and the reads found (`Facts.Walk`): the walk's findings, then the finding of each file whose read was
	 * refused, in load order. Two values are equal when their findings are, so an edit that refuses nothing leaves it.
	 */
	readonly walkFindings: (root: string) => Fact<ReadonlyArray<Diagnostic>>;
	/**
	 * Removes the members of the files not in `keep` and their facts; with no `keep`, every member of the root, the
	 * walk and the root's own facts. Call it after the commit that stopped the bundle reading them: a source a fact still
	 * reads is refused.
	 */
	readonly release: (root: string, keep?: ReadonlySet<string>) => void;
	/** The files the root's last walk found, or `undefined` before the root's first read. */
	readonly files: (root: string) => ReadonlySet<string> | undefined;
	/**
	 * What the facts of one Markdown file would be if it held `text`, against the rest of the bundle as it is. Nothing is
	 * committed.
	 */
	readonly over: (root: string, file: string, text: string) => DocumentValues;
}

/**
 * The values of one Markdown file's facts over a text the graph does not hold, each as the fact of the same name on
 * {@link Documents} gives it.
 *
 * @internal
 */
export interface DocumentValues {
	readonly parsed: ParsedFile;
	readonly outline: MarkdownOutline | undefined;
	readonly prose: DocumentProse | undefined;
	readonly markdown: MarkdownFile;
	readonly suppressions: ReadonlyArray<Suppression>;
	readonly supersededBy: LinkResolution | undefined;
}

/**
 * Builds the documents component over one fact graph.
 *
 * @internal
 */
export const makeDocuments = (facts: FactGraph): Documents => {
	const walks = facts.sourceFamily<WalkState>("walk", (root) => ({ root, files: [], fileSet: EMPTY_FILES, walk: [] }), {
		equals: sameWalk,
	});
	const texts = facts.sourceFamily<BundleReadEntry>("text", (key) => ({ file: fileOfKey(key), text: "" }), {
		equals: sameEntry,
	});

	/** One file's parse; `fallbacks` says whether the bundle uses the legacy ones, and is asked of a concept alone. */
	const parseOf = (file: string, text: string, fallbacks: () => boolean): ParsedFile => {
		const parsed = Bundle.parseFile(file, text);
		// Only a concept carries the reading, and the root index (which decides it) is never one, so no loop.
		if (parsed.concept === undefined || fallbacks()) return parsed;
		return {
			...parsed,
			concept: LoadedConcept.make({
				...parsed.concept,
				computationBody: Bundle.inlineComputation(parsed.concept.document, "current"),
			}),
		};
	};

	const parsedFamily = facts.family<ParsedFile | undefined>(
		"parsed",
		(key) => (read) => {
			const root = rootOfKey(key);
			const file = fileOfKey(key);
			const entry = read(texts.get(key));
			if (!("text" in entry)) return undefined;
			return parseOf(file, entry.text, () => read(rootFallbackFamily.get(root)));
		},
		{ equals: identical },
	);

	// The ranged outline is never kept across an edit: it holds its document, and an edit it builds reads that document's
	// text, so a value that was cut off would build an edit against text that is gone. Its `shape` is the cutoff.
	const outlineFamily = facts.family<MarkdownOutline | undefined>(
		"outline",
		(key) => (read) => {
			const document = read(parsedFamily.get(key))?.concept?.document;
			return document === undefined ? undefined : MarkdownOutline.of(document);
		},
		{ equals: identical },
	);

	const outlineShapeFamily = facts.family<OutlineShape | undefined>(
		"outlineShape",
		(key) => (read) => read(outlineFamily.get(key))?.shape,
		{ equals: Equal.equals },
	);

	const proseFamily = facts.family<DocumentProse | undefined>(
		"prose",
		(key) => (read) => {
			const document = read(parsedFamily.get(key))?.concept?.document;
			return document === undefined ? undefined : Prose.of(document);
		},
		{ equals: identical },
	);

	const markdownFamily = facts.family<MarkdownFile | undefined>(
		"markdown",
		(key) => (read) => {
			const entry = read(texts.get(key));
			if (!("text" in entry)) return undefined;
			const own = read(parsedFamily.get(key))?.concept?.document;
			// A concept's document is taken only when it is this text's: a run early in a commit can see the parse before last,
			// and the equality above would then keep the wrong pair.
			const document = own?.source === entry.text ? own : Result.getOrUndefined(Bundle.parseDocument(entry.text));
			return { text: entry.text, document };
		},
		{ equals: sameMarkdown },
	);

	const suppressionsFamily = facts.family<ReadonlyArray<Suppression>>(
		"suppressions",
		(key) => (read) => {
			const entry = read(texts.get(key));
			if (!("text" in entry) || !Suppressions.mayHold(entry.text)) return NO_SUPPRESSIONS;
			const document = read(markdownFamily.get(key))?.document;
			return document === undefined ? NO_SUPPRESSIONS : Suppressions.of(document);
		},
		{ equals: Equal.equals },
	);

	/** What the root index's parse declares as `okf_version`, as written; `None` without a root index or a declaration. */
	const declaredIn = (read: Read, root: string): Option.Option<string> => {
		const walked = read(walks.get(root));
		if (!walked.fileSet.has(ROOT_INDEX)) return Option.none();
		const index = read(parsedFamily.get(memberKey(root, ROOT_INDEX)));
		return Option.fromNullishOr(index?.index?.okfVersion);
	};

	const rootFallbackFamily = facts.family<boolean>(
		"rootFallback",
		(root) => (read) => OkfVersion.allowsLegacyFallbacks(declaredIn(read, root)),
	);

	const declaredVersionFamily = facts.family<Option.Option<string>>(
		"declaredVersion",
		(root) => (read) => declaredIn(read, root),
	);

	const bundleFamily = facts.family<LoadedBundle>(
		"bundle",
		(root) => (read) => {
			const walked = read(walks.get(root));
			const entries: Array<BundleReadEntry> = [];
			const parsed = new Map<string, ParsedFile>();
			for (const file of walked.files) {
				if (!file.endsWith(".md")) continue;
				const entry = read(texts.get(memberKey(root, file)));
				entries.push(entry);
				if (!("text" in entry)) continue;
				const found = read(parsedFamily.get(memberKey(root, file)));
				if (found !== undefined) parsed.set(file, found);
			}
			return Bundle.assemble({ root: walked.root, files: walked.files, walk: walked.walk, entries }, parsed);
		},
		{ equals: identical },
	);

	const conceptPathsFamily = facts.family<ReadonlySet<string>>(
		"conceptPaths",
		(root) => (read) => new Set([...read(bundleFamily.get(root)).concepts.values()].map((concept) => concept.path)),
		{ equals: sameSet },
	);

	const linkTargetsFamily = facts.family<LinkTargets>(
		"linkTargets",
		(root) => (read) => Graph.linkTargets(read(bundleFamily.get(root))),
		{ equals: LinkTargets.equals },
	);

	const supersededByFamily = facts.family<LinkResolution | undefined>(
		"supersededBy",
		(key) => (read) => {
			const concept = read(parsedFamily.get(key))?.concept;
			return concept === undefined
				? undefined
				: Graph.supersededBy(concept, () => read(linkTargetsFamily.get(rootOfKey(key))));
		},
		{ equals: sameResolution },
	);

	const layoutFamily = facts.family<BundleLayout>(
		"layout",
		(root) => (read) => Derive.layout(read(bundleFamily.get(root))),
		{
			equals: sameLayout,
		},
	);

	const walkFindingsFamily = facts.family<ReadonlyArray<Diagnostic>>(
		"walkFindings",
		(root) => (read) => {
			const walked = read(walks.get(root));
			const refused: Array<Diagnostic> = [];
			for (const file of walked.files) {
				if (!file.endsWith(".md")) continue;
				const entry = read(texts.get(memberKey(root, file)));
				if ("refused" in entry) refused.push(entry.refused);
			}
			return [...walked.walk, ...refused];
		},
		{ equals: (a, b) => sameList(a, b, (x, y) => Equal.equals(x, y)) },
	);

	const entryChanges = (root: string, entries: ReadonlyArray<BundleReadEntry>): Array<Change> =>
		entries.map((entry) => FactGraph.set(texts.get(memberKey(root, entry.file)), entry));

	return {
		commitRead: (root, read) => [
			FactGraph.set(walks.get(root), {
				root: read.root,
				files: read.files,
				fileSet: new Set(read.files),
				walk: read.walk,
			}),
			...entryChanges(root, read.entries),
		],
		commitFiles: entryChanges,
		parsed: (root, file) => parsedFamily.get(memberKey(root, file)),
		outline: (root, file) => outlineFamily.get(memberKey(root, file)),
		outlineShape: (root, file) => outlineShapeFamily.get(memberKey(root, file)),
		prose: (root, file) => proseFamily.get(memberKey(root, file)),
		text: (root, file) => texts.get(memberKey(root, file)),
		markdown: (root, file) => markdownFamily.get(memberKey(root, file)),
		suppressions: (root, file) => suppressionsFamily.get(memberKey(root, file)),
		bundle: (root) => bundleFamily.get(root),
		conceptPaths: (root) => conceptPathsFamily.get(root),
		linkTargets: (root) => linkTargetsFamily.get(root),
		supersededBy: (root, file) => supersededByFamily.get(memberKey(root, file)),
		rootFallback: (root) => rootFallbackFamily.get(root),
		declaredVersion: (root) => declaredVersionFamily.get(root),
		layout: (root) => layoutFamily.get(root),
		walkFindings: (root) => walkFindingsFamily.get(root),
		release: (root, keep) => {
			// A fact first, then the source it reads: a source a fact still reads is refused. The root's own facts read the
			// walk and every file, so they go before any of them.
			const gone = texts.keys().filter((key) => inRoot(key, root) && keep?.has(fileOfKey(key)) !== true);
			// A document's resolution reads its parse and the root's link targets, so it goes before either.
			for (const key of gone) supersededByFamily.remove(key);
			// The outline and the prose read the parse and the outline's shape reads the outline, so each goes before what it reads.
			for (const key of gone) outlineShapeFamily.remove(key);
			for (const key of gone) outlineFamily.remove(key);
			for (const key of gone) proseFamily.remove(key);
			// The comments read the Markdown value and the text, so they go before both.
			for (const key of gone) suppressionsFamily.remove(key);
			// The Markdown value reads the parse and the text, so it goes before both.
			for (const key of gone) markdownFamily.remove(key);
			if (keep === undefined) {
				layoutFamily.remove(root);
				walkFindingsFamily.remove(root);
				linkTargetsFamily.remove(root);
				conceptPathsFamily.remove(root);
				bundleFamily.remove(root);
				rootFallbackFamily.remove(root);
				declaredVersionFamily.remove(root);
			}
			// Every parse before any text: a parse still held reads the root index through `rootFallback`, so the index's text
			// stays in use until the last parse is gone, whatever order the members were created in.
			for (const key of gone) parsedFamily.remove(key);
			for (const key of gone) texts.remove(key);
			if (keep === undefined) walks.remove(root);
		},
		files: (root) => Option.getOrUndefined(Option.map(walks.current(root), (walked) => walked.fileSet)),
		over: (root, file, text) => {
			const parsed = parseOf(file, text, () => facts.getOrThrow(rootFallbackFamily.get(root)));
			const { concept } = parsed;
			const document = concept?.document ?? Result.getOrUndefined(Bundle.parseDocument(text));
			return {
				parsed,
				outline: concept === undefined ? undefined : MarkdownOutline.of(concept.document),
				prose: concept === undefined ? undefined : Prose.of(concept.document),
				markdown: { text, document },
				suppressions:
					document === undefined || !Suppressions.mayHold(text) ? NO_SUPPRESSIONS : Suppressions.of(document),
				supersededBy:
					concept === undefined
						? undefined
						: Graph.supersededBy(concept, () => facts.getOrThrow(linkTargetsFamily.get(root))),
			};
		},
	};
};

/**
 * What reading a bundle's documents needs besides the graph: the services the loader runs under, with the overlay as
 * their file system, so a read sees the open buffers and never the bare disk.
 *
 * @internal
 */
export interface DocumentReadsEnv {
	readonly facts: FactGraph;
	readonly documents: Documents;
	readonly path: Path.Path;
	readonly context: Context.Context<EngineServices>;
}

/**
 * The effectful half of the documents component: what each root has had touched since it was last read, and the read
 * that brings the graph up to date.
 *
 * @internal
 */
export interface DocumentReads {
	/** Notes that `file` (absolute) was opened, changed or closed, for every root that encloses it. */
	readonly touch: (root: string, file: string) => void;
	/**
	 * Brings the root's documents up to date and answers the bundle they assemble to. The `full` tier walks and reads
	 * the whole bundle. The `edit` tier re-reads only the files touched since the root was last read, and keeps the
	 * rest; it reads the whole bundle when it has nothing to go on (the root was never read, nothing was touched under
	 * it, or a touched file is not one the walk knew, so the walk itself may have changed). Every fact the commit and the
	 * read computed is appended to `recomputed`. Fails as `Bundle.load` does.
	 */
	readonly refresh: (request: {
		readonly root: string;
		readonly tier: RevalidateTier;
		readonly recomputed: Array<Recomputed>;
	}) => Effect.Effect<LoadedBundle, BundleLoadError>;
	/** Drops what is remembered of the root's touched files, and releases its documents. */
	readonly forget: (root: string) => void;
}

/**
 * Builds the reads over one documents component.
 *
 * @internal
 */
export const makeDocumentReads = (env: DocumentReadsEnv): DocumentReads => {
	const { facts, documents, path } = env;
	/** Per root, the files (bundle-relative) touched since its last read, each with a count that moves on every touch. */
	const pending = new Map<string, Map<string, number>>();

	const provided = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>): Effect.Effect<A, E> =>
		Effect.provideContext(effect, env.context);

	/** Commits `changes`, releases what `keep` leaves out, and answers the root's bundle. One synchronous turn. */
	const land = (
		root: string,
		changes: ReadonlyArray<Change>,
		keep: ReadonlySet<string> | undefined,
		recomputed: Array<Recomputed>,
	): LoadedBundle => {
		// A fact a query computed since the last take is not this event's: drop it, so the log read below is this read's.
		facts.takeLog();
		recomputed.push(...facts.commit(changes).recomputed);
		if (keep !== undefined) documents.release(root, keep);
		const bundle = facts.get(documents.bundle(root));
		recomputed.push(...facts.takeLog());
		// A compute that threw is a bug in the engine, not a result.
		if (Result.isFailure(bundle)) throw bundle.failure;
		return bundle.success;
	};

	const refresh: DocumentReads["refresh"] = ({ root, tier, recomputed }) =>
		Effect.gen(function* () {
			const touched = new Map(pending.get(root));
			const known = documents.files(root);
			const incremental =
				tier === "edit" &&
				known !== undefined &&
				touched.size > 0 &&
				[...touched.keys()].every((file) => known.has(file));
			const forgetTouched = () => {
				const held = pending.get(root);
				if (held === undefined) return;
				// A file touched again while this read was under way keeps its mark: the next read takes it.
				for (const [file, count] of touched) if (held.get(file) === count) held.delete(file);
				if (held.size === 0) pending.delete(root);
			};
			if (incremental) {
				const files = [...touched.keys()].filter((file) => file.endsWith(".md"));
				const entries = yield* Effect.result(provided(Effect.forEach(files, (file) => Bundle.readFile(root, file))));
				// A touched file that cannot be read (deleted under an open buffer, say) leaves the walk to the full read.
				if (Result.isSuccess(entries)) {
					const bundle = land(root, documents.commitFiles(root, entries.success), undefined, recomputed);
					forgetTouched();
					return bundle;
				}
			}
			const read = yield* provided(Bundle.read({ root }));
			const keep = new Set(read.entries.map((entry) => entry.file));
			const bundle = land(root, documents.commitRead(root, read), keep, recomputed);
			forgetTouched();
			return bundle;
		});

	return {
		touch: (root, file) => {
			const relative = relativeInside(path, root, file);
			if (relative === undefined || relative === "") return;
			const held = pending.get(root) ?? new Map<string, number>();
			pending.set(root, held);
			held.set(relative, (held.get(relative) ?? 0) + 1);
		},
		refresh,
		forget: (root) => {
			pending.delete(root);
			documents.release(root);
		},
	};
};
