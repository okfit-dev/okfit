import type { MarkdownDocument } from "@effected/markdown";
import { MarkdownVisitor } from "@effected/markdown";
import { CORE_CODE_NAMESPACES, coreNamespaceOf } from "./CoreCode.js";
import { ConformanceCode, DiagnosticRange } from "./Diagnostic.js";
import { shown } from "./internal/unsafeText.js";

/**
 * What a suppression comment does: `disable` covers what follows it, up to a matching `enable` or the end of the file;
 * `disable-next-line` one line; `disable-file` the whole file.
 *
 * @public
 */
export type SuppressionKind = "disable" | "disable-next-line" | "disable-file" | "enable";

/**
 * One code a suppression comment names, as written: a code, or a namespace (`markdown/*`).
 *
 * @public
 */
export interface SuppressionTarget {
	readonly text: string;
	readonly range: DiagnosticRange;
}

/**
 * One `<!-- okfit-disable... -->` or `<!-- okfit-enable... -->` comment of a document.
 *
 * @public
 */
export interface Suppression {
	/** `undefined` for a comment whose name starts like a directive's and is none (`okfit-disable-line`). */
	readonly kind: SuppressionKind | undefined;
	/** The name as written, `okfit-` included. */
	readonly name: string;
	/** The codes it names, each once, in the order written. */
	readonly codes: ReadonlyArray<SuppressionTarget>;
	/** The whole comment. */
	readonly range: DiagnosticRange;
	/** The zero-based line a `disable-next-line` covers; `undefined` for any other kind, and when no line follows. */
	readonly line: number | undefined;
}

/**
 * What {@link Suppressions.apply} needs to know of the file the comments are in.
 *
 * @public
 */
export interface SuppressionRules {
	/** Every lint code a finding of the bundle may have. */
	readonly codes: ReadonlySet<string>;
	/** Whether a code's level is `off` at the file. */
	readonly isOff: (code: string) => boolean;
	/** Whether every check that reports a code has a current result for the file. */
	readonly isSettled: (code: string) => boolean;
	/** Whether the bundle names a profile that is not loaded, so which codes a profile's namespace holds is not known. */
	readonly profileMissing: boolean;
	/** Whether a module of the project's own markdown rules is not loaded, so which `markdown/` codes there are is not known. */
	readonly rulesMissing?: boolean;
}

/**
 * One finding about a suppression comment.
 *
 * @public
 */
export interface SuppressionIssue {
	readonly code: "suppression-unused" | "suppression-invalid";
	readonly message: string;
	readonly range: DiagnosticRange;
}

const KINDS: ReadonlyMap<string, SuppressionKind> = new Map([
	["okfit-disable", "disable"],
	["okfit-disable-next-line", "disable-next-line"],
	["okfit-disable-file", "disable-file"],
	["okfit-enable", "enable"],
]);

const CONFORMANCE: ReadonlySet<string> = new Set(ConformanceCode.literals);

/**
 * The lint codes no comment covers: the findings about the comments themselves, and a detected secret, which only
 * Betterleaks's own marker or config allows. Their level is set in the config.
 */
const UNCOVERABLE: ReadonlySet<string> = new Set(["suppression-unused", "suppression-invalid", "secret-detected"]);

const OPEN = "<!--";
const CLOSE = "-->";

/** Where a comment starts and ends in the source, its delimiters included. */
interface Span {
	readonly start: number;
	readonly end: number;
}

/** Every HTML comment of the document, in order. Code and frontmatter hold none: only an `html` node is looked in. */
const commentsOf = (document: MarkdownDocument): ReadonlyArray<Span> => {
	const { source } = document;
	const spans: Array<Span> = [];
	for (const event of MarkdownVisitor.walk(document.root)) {
		if (event._tag !== "Enter" || event.node.type !== "html") continue;
		const limit = event.node.position.end.offset;
		// The node's own text, so a search that finds nothing ends with it.
		const text = source.slice(0, limit);
		let from = event.node.position.start.offset;
		for (;;) {
			const start = text.indexOf(OPEN, from);
			// `<!-->` and `<!--->` are whole comments.
			const close = start < 0 ? -1 : text.indexOf(CLOSE, start + 2);
			if (close < 0) break;
			from = close + CLOSE.length;
			spans.push({ start, end: from });
		}
	}
	return spans;
};

/**
 * For each line, the first line at or after it that holds more than blanks, quote markers and comments; `undefined` when
 * none does.
 */
const contentLines = (source: string, comments: ReadonlyArray<Span>): ReadonlyArray<number | undefined> => {
	const starts = [0];
	for (const { 0: found, index } of source.matchAll(/\r\n|\n|\r/g)) starts.push(index + found.length);
	let comment = 0;
	const holds = starts.map((start, line) => {
		const end = starts[line + 1] ?? source.length;
		for (let at = start; at < end; ) {
			while (comment < comments.length && (comments[comment] as Span).end <= at) comment++;
			const span = comments[comment];
			if (span !== undefined && span.start <= at) at = span.end;
			else if (/[\s>]/.test(source[at] as string)) at++;
			else return true;
		}
		return false;
	});
	const targets: Array<number | undefined> = [];
	for (let line = starts.length - 1; line >= 0; line--) targets[line] = holds[line] ? line : targets[line + 1];
	return targets;
};

const of = (document: MarkdownDocument): ReadonlyArray<Suppression> => {
	const { source } = document;
	const comments = commentsOf(document);
	let targets: ReadonlyArray<number | undefined> | undefined;
	return comments.flatMap(({ start, end }): ReadonlyArray<Suppression> => {
		// The quote markers of a comment's later lines are no part of what it says; blanked, every offset stays.
		const inside = source
			.slice(start + OPEN.length, end - CLOSE.length)
			.replace(/(?<=[\r\n])[ \t]*>[ \t>]*/g, (markers) => " ".repeat(markers.length));
		const [lead = "", name = ""] = /^\s*(okfit-(?:disable|enable)\S*)/.exec(inside) ?? [];
		if (name === "") return [];
		const rest = inside.slice(lead.length);
		const reason = rest.search(/\s--(?=\s|$)/);
		const codes = new Map<string, SuppressionTarget>();
		for (const { 0: text, index } of (reason < 0 ? rest : rest.slice(0, reason)).matchAll(/[^\s,]+/g)) {
			if (codes.has(text)) continue;
			const offset = start + OPEN.length + lead.length + index;
			codes.set(text, { text, range: DiagnosticRange.fromDocument(document, offset, text.length) });
		}
		const kind = KINDS.get(name);
		let line: number | undefined;
		if (kind === "disable-next-line") {
			targets ??= contentLines(source, comments);
			line = targets[document.lineIndex.positionAt(end).line + 1];
		}
		return [
			{
				kind,
				name,
				codes: [...codes.values()],
				range: DiagnosticRange.fromDocument(document, start, end - start),
				line,
			},
		];
	});
};

/** Whether `target`, a code or a namespace (`markdown/*`), names `code`. */
const names = (target: string, code: string): boolean =>
	target.endsWith("/*") ? code.startsWith(target.slice(0, -1)) : target === code;

/**
 * How `target` is spelt as a code of `codes`, when only its underscores, its missing namespace or its wrong one keep it from
 * being one. A wrong namespace is told only when one code alone has the name after it.
 */
const respelt = (target: string, codes: ReadonlySet<string>): string | undefined => {
	const dashed = target.replaceAll("_", "-");
	const near = [dashed, ...CORE_CODE_NAMESPACES.map(({ name }) => `${name}/${dashed}`)].find((code) => codes.has(code));
	if (near !== undefined || !isForeign(target)) return near;
	const local = dashed.slice(dashed.indexOf("/"));
	const named = [...codes].filter((code) => isForeign(code) && code.endsWith(local));
	return named.length === 1 ? named[0] : undefined;
};

/** Whether `target` is in a namespace core does not own. */
const isForeign = (target: string): boolean => {
	const slash = target.indexOf("/");
	return slash > 0 && !CORE_CODE_NAMESPACES.some(({ name }) => name === target.slice(0, slash));
};

/** Why a comment may not name `target`, or `undefined` when it may. */
const problemOf = (target: string, rules: SuppressionRules): string | undefined => {
	if (CONFORMANCE.has(target)) return "a conformance error, which nothing suppresses";
	if (UNCOVERABLE.has(target)) return "which only the config can switch off";
	if ([...rules.codes].some((code) => names(target, code))) return undefined;
	if (rules.profileMissing && isForeign(target)) return undefined;
	if (rules.rulesMissing === true && coreNamespaceOf(target)?.name === "markdown") return undefined;
	const spelling = respelt(target, rules.codes);
	return spelling === undefined ? "which is no lint code here" : `which is no lint code; write it "${spelling}"`;
};

const canCover = (code: string): boolean => !CONFORMANCE.has(code) && !UNCOVERABLE.has(code);

/** One code of one disabling comment, and whether it suppressed a finding. */
interface Disable {
	readonly by: Suppression;
	readonly target: SuppressionTarget;
	used: boolean;
}

/** The disabling comments that name one code or namespace, by what they cover, each list in document order. */
interface Disables {
	readonly file: Array<Disable>;
	readonly lines: Map<number, Array<Disable>>;
	readonly spans: Array<Disable>;
	/** For each of `spans`, how many findings start being covered at it less how many stop: see {@link cover}. */
	readonly spanUses: Array<number>;
}

/** The position of the first of `sorted` that is not before `offset`. */
const firstFrom = <A>(sorted: ReadonlyArray<A>, offsetOf: (entry: A) => number, offset: number): number => {
	let low = 0;
	let high = sorted.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if (offsetOf(sorted[middle] as A) < offset) low = middle + 1;
		else high = middle;
	}
	return low;
};

const addTo = <K, V>(lists: Map<K, Array<V>>, key: K, value: V): void => {
	const held = lists.get(key);
	if (held === undefined) lists.set(key, [value]);
	else held.push(value);
};

/** The texts a comment may name `code` by: the code, and its namespace. */
const spellingsOf = (code: string): ReadonlyArray<string> => {
	const slash = code.indexOf("/");
	return slash < 0 ? [code] : [code, `${code.slice(0, slash)}/*`];
};

const spanOffset = ({ by }: Disable): number => by.range.offset;

const apply = <A extends { readonly code: string; readonly range?: DiagnosticRange | undefined }>(
	comments: ReadonlyArray<Suppression>,
	findings: ReadonlyArray<A>,
	rules: SuppressionRules,
): { readonly suppressed: ReadonlySet<A>; readonly issues: ReadonlyArray<SuppressionIssue> } => {
	const issues: Array<SuppressionIssue> = [];
	const invalid = (range: DiagnosticRange, message: string) =>
		issues.push({ code: "suppression-invalid", range, message });

	// A file may hold thousands of comments, so each question about a code is asked once, and a finding looks its comments
	// up by code and place.
	const problems = new Map<string, string | undefined>();
	const problemWith = (target: string): string | undefined => {
		if (!problems.has(target)) problems.set(target, problemOf(target, rules));
		return problems.get(target);
	};
	const all: Array<Disable> = [];
	const byTarget = new Map<string, Disables>();
	const enables = new Map<string, Array<number>>();
	for (const comment of comments) {
		if (comment.kind === undefined) {
			invalid(
				comment.range,
				`${shown(comment.name)} is no okfit comment: the names are ${[...KINDS.keys()].join(", ")}`,
			);
			continue;
		}
		if (comment.codes.length === 0) invalid(comment.range, `${comment.name} names no code`);
		for (const target of comment.codes) {
			const problem = problemWith(target.text);
			if (problem !== undefined) {
				invalid(target.range, `${comment.name} names ${shown(target.text)}, ${problem}`);
				continue;
			}
			if (comment.kind === "enable") {
				addTo(enables, target.text, comment.range.offset);
				continue;
			}
			const disable: Disable = { by: comment, target, used: false };
			all.push(disable);
			const held: Disables = byTarget.get(target.text) ?? { file: [], lines: new Map(), spans: [], spanUses: [] };
			byTarget.set(target.text, held);
			if (comment.kind === "disable-file") held.file.push(disable);
			else if (comment.kind === "disable") held.spans.push(disable);
			else if (comment.line !== undefined) addTo(held.lines, comment.line, disable);
		}
	}

	const usedLists = new Set<Array<Disable>>();
	/** Marks every comment that covers the finding as used, and says whether one does. */
	const cover = ({ code, range }: A): boolean => {
		if (!canCover(code)) return false;
		const spellings = spellingsOf(code);
		// The last comment before the finding that ends an earlier `disable` of its code.
		const enabled = Math.max(
			-1,
			...spellings.map((spelling) => {
				const offsets = enables.get(spelling) ?? [];
				return offsets[firstFrom(offsets, (offset) => offset, range?.offset ?? 0) - 1] ?? -1;
			}),
		);
		let covered = false;
		for (const spelling of spellings) {
			const held = byTarget.get(spelling);
			if (held === undefined) continue;
			for (const list of [held.file, range === undefined ? undefined : held.lines.get(range.line)]) {
				if (list === undefined || list.length === 0) continue;
				usedLists.add(list);
				covered = true;
			}
			if (range === undefined) continue;
			const from = firstFrom(held.spans, spanOffset, enabled);
			const to = firstFrom(held.spans, spanOffset, range.offset);
			if (from >= to) continue;
			held.spanUses[from] = (held.spanUses[from] ?? 0) + 1;
			held.spanUses[to] = (held.spanUses[to] ?? 0) - 1;
			covered = true;
		}
		return covered;
	};
	const suppressed = new Set(findings.filter(cover));
	for (const list of usedLists) for (const disable of list) disable.used = true;
	for (const { spans, spanUses } of byTarget.values()) {
		let covering = 0;
		spans.forEach((disable, at) => {
			covering += spanUses[at] ?? 0;
			disable.used = covering > 0;
		});
	}

	// Nothing to judge a target by: every code it names is off here, or a check that could report one has not answered.
	const judged = new Map<string, boolean>();
	const canJudge = (target: string): boolean => {
		const held = judged.get(target);
		if (held !== undefined) return held;
		const on = [...rules.codes].filter((code) => names(target, code) && !rules.isOff(code));
		const answer = on.length > 0 && on.every(rules.isSettled);
		judged.set(target, answer);
		return answer;
	};
	for (const { by, target, used } of all) {
		if (used || !canJudge(target.text)) continue;
		issues.push({
			code: "suppression-unused",
			range: target.range,
			message: `${by.name} names ${shown(target.text)}, and it covers no such finding`,
		});
	}
	return { suppressed, issues: issues.toSorted((a, b) => a.range.offset - b.range.offset) };
};

/**
 * okfit's suppression comments: `<!-- okfit-disable-next-line broken-links, markdown/* -- the reason -->` and its three
 * siblings, which keep a lint finding of any family out of a report. A conformance error, a detected secret and a
 * finding about a comment cannot be suppressed.
 *
 * @public
 */
export const Suppressions: {
	/** Whether `text` may hold a suppression comment. One that may not needs no parse. */
	readonly mayHold: (text: string) => boolean;
	/** The suppression comments of a document, in order. A comment in code or in the frontmatter is text. */
	readonly of: (document: MarkdownDocument) => ReadonlyArray<Suppression>;
	/** Whether a comment can cover a finding of `code`. */
	readonly canCover: (code: string) => boolean;
	/**
	 * Which of one file's findings its comments suppress, and what is wrong with the comments: `suppression-invalid` for a
	 * name that is no directive and for a code that is missing, unknown or not suppressible, `suppression-unused` for a code
	 * that suppressed none of `findings`, unless it is `off` at the file or not every check of it has answered.
	 */
	readonly apply: <A extends { readonly code: string; readonly range?: DiagnosticRange | undefined }>(
		comments: ReadonlyArray<Suppression>,
		findings: ReadonlyArray<A>,
		rules: SuppressionRules,
	) => { readonly suppressed: ReadonlySet<A>; readonly issues: ReadonlyArray<SuppressionIssue> };
} = {
	mayHold: (text) => /<!--[\s>]*okfit-(?:disable|enable)/.test(text),
	of,
	canCover,
	apply,
};
