import type { ConceptId, LoadedBundle, LogDocument } from "@okfit/core";
import { Derive } from "@okfit/core";
import { DateTime, Effect, Path } from "effect";
import { escapesBundle } from "./index.js";
import type { PendingWrite } from "./write.js";
import { loadedBaseline, readOptionalOrSkip, toLf, withNewline, writeConfined } from "./write.js";

/**
 * One log item sync would add: `date` is the addition's UTC calendar date
 * (`YYYY-MM-DD`), `title` is the concept's rendered title, `added` is
 * `true` for "Added <title>" and `false` for "Updated <title>".
 *
 * @internal
 */
export interface LogAddition {
	readonly date: string;
	readonly title: string;
	readonly added: boolean;
}

/** One pending date's accumulated state while merging. */
interface DateBucket {
	/** The existing group's verbatim source slice, or `undefined` for a brand-new date. */
	readonly verbatim: string | undefined;
	/**
	 * The text after the existing group that is not part of any date group: the `## ` sections whose heading is not a
	 * date, as the author wrote them (LF), up to the next date group or the end. Empty for a new date.
	 */
	readonly tail: string;
	/** Additions not yet rendered into text, kept structured so sorting is by `title` (S-10, judge note 4). */
	readonly pending: Array<{ readonly title: string; readonly added: boolean }>;
}

const byTitle = (a: { readonly title: string }, b: { readonly title: string }): number =>
	a.title < b.title ? -1 : a.title > b.title ? 1 : 0;

const renderItem = (item: { readonly title: string; readonly added: boolean }): string =>
	item.added ? `Added ${item.title}` : `Updated ${item.title}`;

/**
 * S-10: takes STRUCTURED additions (`{date, title, added}`), not
 * pre-rendered strings -- this is the corrected shape of CP §2's own
 * proposal (contract §14 note 4): rendering "Added <title>"/
 * "Updated <title>" happens INSIDE `mergeLog`, so "sort by title" (design
 * §5 step 4) sorts the actual title field, never a substring of a
 * pre-rendered line. Renders a NEW group's items via
 * `Derive.renderLogEntry` (S-11's per-group renderer); an EXISTING
 * group's text (heading and items) is re-emitted verbatim by slicing
 * `existing.source` on the group's own `LogGroup.range` -- never
 * re-serialised, so a hand-written item, comment, or unusual formatting
 * inside an existing group survives byte-for-byte (its line endings aside:
 * `mergeLog` works in LF and `syncLog` writes the file's own newline, #505).
 *
 * A `## ` section whose heading is not a `YYYY-MM-DD` date is an author's text and is never dropped, reordered or
 * rewritten. The rule: it belongs to the dated group above it and is emitted verbatim right after that group's text, so it
 * keeps its place among the dated groups around it whatever is added or re-sorted; one before the first dated group is
 * part of the text under the title (the preamble, #523), and new groups follow it. A group newer or older than every
 * existing one is placed before the first group or after the last group's own sections; a new date between two groups
 * goes after the sections of the group above it.
 *
 * @internal
 */
export const mergeLog = (
	existing: { readonly doc: LogDocument; readonly source: string } | undefined,
	additions: ReadonlyArray<LogAddition>,
): string => {
	const title = existing?.doc.title ?? "Log";
	// #523: everything before the first date group (the title as written, and any prose an author put under it) is not
	// text sync wrote, so it is kept verbatim, in LF like the groups. A log with no group yet is all preamble.
	const firstGroup = existing?.doc.groups.reduce<number | undefined>(
		(least, group) => (least === undefined || group.range.offset < least ? group.range.offset : least),
		undefined,
	);
	const preamble = existing === undefined ? "" : toLf(existing.source.slice(0, firstGroup ?? existing.source.length));
	const byDate = new Map<string, DateBucket>();

	if (existing !== undefined) {
		const groups = existing.doc.groups.toSorted((a, b) => a.range.offset - b.range.offset);
		for (const [index, group] of groups.entries()) {
			// The raw slice exactly as `LogGroup.range` spans it. A non-last group's range spans through the blank
			// line (or lines, however many an author wrote) separating it from the
			// next `## ` heading (internal/reserved.ts's own `flush`); that trailer
			// is preserved untouched here and dealt with only where it matters,
			// at assembly time below (S-10: existing groups are copied, in LF, #505).
			// Its line endings are normalised to LF (#505): `mergeLog` works in LF throughout and `syncLog`
			// converts the result to the file's own newline, so the `/\n+$/` trailer below sees LF.
			const verbatim = toLf(existing.source.slice(group.range.offset, group.range.offset + group.range.length));
			// A group ends where the next `## ` heading begins, a non-date one included: what lies between its end and the
			// next group's start is the non-date sections that followed it.
			const end = group.range.offset + group.range.length;
			const tail = toLf(existing.source.slice(end, groups[index + 1]?.range.offset ?? existing.source.length));
			byDate.set(group.date, { verbatim, tail, pending: [] });
		}
	}

	for (const addition of additions) {
		const bucket = byDate.get(addition.date) ?? { verbatim: undefined, tail: "", pending: [] };
		bucket.pending.push({ title: addition.title, added: addition.added });
		byDate.set(addition.date, bucket);
	}

	// Newest first: ISO YYYY-MM-DD strings sort lexically (S-21).
	const dates = [...byDate.keys()].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));

	const pieces = dates.map((date, index) => {
		const bucket = byDate.get(date);
		let piece: string;
		if (bucket === undefined) {
			piece = "";
		} else if (bucket.verbatim === undefined) {
			// A brand-new date: no existing text to preserve, rendered fresh
			// (S-11's per-group renderer). Ends in exactly one trailing newline.
			const items = [...bucket.pending].sort(byTitle).map(renderItem);
			piece = Derive.renderLogEntry({ date, items });
		} else if (bucket.pending.length === 0) {
			// Untouched: the raw slice (LF, #505), whatever its trailing
			// whitespace (one blank line, several, or none) happens to be.
			piece = bucket.verbatim;
		} else {
			// Existing text passes through verbatim; new items are appended as
			// "* <item>" lines immediately after the last existing one. Dedupe
			// happens upstream in `wantsLogEntry`, on the two mechanical spellings
			// only -- hand-written prose is never compared here or there. BEFORE
			// any trailing blank-line whitespace the original slice
			// carries (its separator from the next heading, or end-of-document),
			// which is preserved rather than collapsed.
			const trailingNewlines = /\n+$/.exec(bucket.verbatim)?.[0] ?? "";
			const base = bucket.verbatim.slice(0, bucket.verbatim.length - trailingNewlines.length);
			// One of the trailing newlines belongs to the last existing item's own
			// line ending, now supplied by the last appended item instead; the
			// rest (zero or more) are the original trailer, kept as-is.
			const trailer = trailingNewlines.slice(1);
			const appended = [...bucket.pending]
				.sort(byTitle)
				.map((item) => `* ${renderItem(item)}\n`)
				.join("");
			piece = `${base}\n${appended}${trailer}`;
		}
		// Every piece above ends in a single trailing newline UNLESS it is an
		// untouched raw slice that already carries its own separator (one or
		// more blank lines) through to the next heading. A rendered piece (new
		// group, or an appended existing one) needs a blank line inserted
		// before whatever follows it -- except when it is the last piece, where
		// no trailing blank line belongs at the end of the document.
		// The group's non-date sections follow it, set off by a blank line like any group.
		const blankLineAfter = (text: string): string =>
			text.endsWith("\n\n") ? text : text.endsWith("\n") ? `${text}\n` : `${text}\n\n`;
		const unit = bucket === undefined || bucket.tail === "" ? piece : `${blankLineAfter(piece)}${bucket.tail}`;
		const isLast = index === dates.length - 1;
		return isLast ? unit : blankLineAfter(unit);
	});

	// The preamble's own trailing blank lines are the separator before the first group: kept as the author left them
	// when there is at least one blank line, else one is added. A log without a title gets sync's own.
	const lead = preamble.replace(/\n+$/, "");
	const head = lead === "" ? `# ${title}` : existing?.doc.title === undefined ? `# ${title}\n\n${lead}` : lead;
	if (dates.length === 0) return `${head}\n`;
	const separator = lead === "" ? "" : (/\n*$/.exec(preamble)?.[0] ?? "");
	return `${head}${separator.length >= 2 ? separator : "\n\n"}${pieces.join("")}`;
};

/**
 * Issue #18: the window log mode adds into. `since` is inclusive; its
 * default is the newest logged date, so a concept committed on a day that
 * already has a group is appended into that group rather than dropped.
 * `named` is the dedupe index: only the two mechanical spellings
 * (`Added <title>` / `Updated <title>`) are ever compared, so hand-written
 * prose is neither parsed nor matched.
 *
 * @internal
 */
export interface LogWindow {
	readonly since: string | undefined;
	readonly named: ReadonlyMap<string, ReadonlySet<string>>;
}

/** @internal */
export const logWindow = (doc: LogDocument | undefined, since: string | undefined): LogWindow => {
	const groups = doc?.groups ?? [];
	const newest = groups
		.map((entryGroup) => entryGroup.date)
		.reduce<string | undefined>((max, date) => (max === undefined || date > max ? date : max), undefined);
	const named = new Map<string, ReadonlySet<string>>();
	for (const entryGroup of groups) {
		named.set(entryGroup.date, new Set(entryGroup.items.map((item) => item.text)));
	}
	return { since: since ?? newest, named };
};

/** @internal */
export const wantsLogEntry = (window: LogWindow, date: string, title: string): boolean => {
	if (window.since !== undefined && date < window.since) return false;
	const items = window.named.get(date);
	return items === undefined || !(items.has(`Added ${title}`) || items.has(`Updated ${title}`));
};

/**
 * The slice of a concept's provenance log mode reads: a committed concept's
 * date and whether that commit created it. `Derivation.generatedAt`'s
 * `BodyProvenance` satisfies it; so does the index-derived provenance
 * `--staged` builds (#295), which has no commit sha yet.
 *
 * @internal
 */
export type LogProvenance =
	| { readonly _tag: "committed"; readonly at: DateTime.Utc; readonly creating: boolean }
	| { readonly _tag: "uncommitted" };

/** @internal */
export interface SyncLogResult {
	readonly selected: true;
	readonly written: ReadonlyArray<string>;
	readonly unchanged: ReadonlyArray<string>;
	readonly skipped: ReadonlyArray<{
		readonly id: string;
		readonly reason: "log-unparseable" | "dirty" | "symlink-escape" | "symlinked" | "changed-during-read";
	}>;
}

/**
 * Contract §8.2. Only the root `log.md`; `bundle.concepts` is the only
 * thing scanned -- `index.md`/`log.md` are reserved files, never concepts
 * (S-22, contract §14 note 8 -- closes PB's Open question 1 outright: an
 * `Updated index`/`Updated log` line can never occur). Issue #18: the
 * selection window defaults to the newest logged date (inclusive), so a
 * concept committed the same day as an existing group is appended into it
 * rather than dropped; an explicit `since` replaces that default floor.
 *
 * @internal
 */
export const syncLog = Effect.fn("Sync.syncLog")(function* (
	bundle: LoadedBundle,
	provenance: ReadonlyMap<ConceptId, LogProvenance>,
	dryRun: boolean,
	since?: string,
	pending?: Array<PendingWrite>,
	loadedFiles?: ReadonlySet<string>,
) {
	const path = yield* Path.Path;
	const logPath = path.join(bundle.root, "log.md");

	// OKF 0.3 section 3.2: a log.md linked out of the bundle is never read and never written.
	if (yield* escapesBundle(bundle, "log.md")) {
		return {
			selected: true,
			written: [],
			unchanged: [],
			skipped: [{ id: "log.md", reason: "symlink-escape" as const }],
		} satisfies SyncLogResult;
	}

	// Step 1: missing file -> undefined source (empty document, design §5 step 1).
	// The BOM is kept (#492, D8): merge and compare on the stripped text, write `bom + merged`.
	// The file's line ending is kept too (#505): merge in LF, write in the file's first newline.
	// The read is confined (opened, resolved, identity-compared): a log.md swapped for a link out after the check
	// above is skipped as `symlink-escape`, an alias that stays inside the bundle as `symlinked`, one that changed under
	// the read as `changed-during-read` (transient: sync again); none is read. The write is confined too.
	const read = yield* readOptionalOrSkip(bundle.root, logPath);
	if ("skip" in read) {
		return {
			selected: true,
			written: [],
			unchanged: [],
			skipped: [{ id: "log.md", reason: read.skip }],
		} satisfies SyncLogResult;
	}
	const { text: source, bom, newline } = read;

	// Step 2.
	const existingDoc = bundle.logs.get("");

	// A log.md the load never saw but that exists now appeared after the load: its text is not what the plan would
	// merge into, so it is not rewritten (transient: sync again). Never `log-unparseable`; the file may be fine.
	if (source !== undefined && existingDoc === undefined && loadedFiles !== undefined && !loadedFiles.has("log.md")) {
		return {
			selected: true,
			written: [],
			unchanged: [],
			skipped: [{ id: "log.md", reason: "changed-during-read" as const }],
		} satisfies SyncLogResult;
	}

	// Step 3: a fatal parse failure -- validate already reports this as
	// log-frontmatter/conformance; this mode returns early with one skip.
	if (source !== undefined && existingDoc === undefined) {
		return {
			selected: true,
			written: [],
			unchanged: [],
			skipped: [{ id: "log.md", reason: "log-unparseable" as const }],
		} satisfies SyncLogResult;
	}

	// Step 4 (#18): the inclusive floor and the per-day dedupe index.
	const window = logWindow(existingDoc, since);

	// Step 5.
	const additions: Array<LogAddition> = [];
	for (const [id, concept] of bundle.concepts) {
		const derived = provenance.get(id);
		if (derived === undefined || derived._tag !== "committed") continue;
		const date = DateTime.formatIsoDate(derived.at);
		const title = Derive.title(concept);
		if (!wantsLogEntry(window, date, title)) continue;
		additions.push({ date, title, added: derived.creating });
	}

	// Step 6.
	// Step 3's early return already ruled out `source !== undefined &&
	// existingDoc === undefined`, so `existingDoc` is defined whenever
	// `source` is.
	const merged = mergeLog(
		source === undefined || existingDoc === undefined ? undefined : { doc: existingDoc, source },
		additions,
	);

	// Step 7: compare; a missing file compares against "". Only line endings differing is not a change (#505), so
	// an untouched file keeps its bytes, mixed endings included.
	if (merged === toLf(source ?? "")) {
		return { selected: true, written: [], unchanged: ["log.md"], skipped: [] } satisfies SyncLogResult;
	}
	if (dryRun) {
		// `before` is the text the load read, `null` when the load saw no log.md, never this plan-time read (see
		// syncIndex): a later edit, or a log.md created since the load, trips the stale check.
		const before = loadedBaseline(existingDoc?.source, "log.md", loadedFiles);
		pending?.push({
			target: logPath,
			contents: bom + withNewline(merged, newline),
			...(before === undefined ? {} : { before }),
		});
		return { selected: true, written: ["log.md"], unchanged: [], skipped: [] } satisfies SyncLogResult;
	}

	// Step 8: one shared atomic writer across all three sync modes (S-33).
	const refused = yield* writeConfined(bundle.root, logPath, bom + withNewline(merged, newline));
	if (refused !== undefined) {
		return {
			selected: true,
			written: [],
			unchanged: [],
			skipped: [{ id: "log.md", reason: refused }],
		} satisfies SyncLogResult;
	}

	return { selected: true, written: ["log.md"], unchanged: [], skipped: [] } satisfies SyncLogResult;
});
