/**
 * The code actions a diagnostic's own fix gives (`Diagnostic.fix`): one `quickfix` per diagnostic of the request, and the
 * `source.fixAll.okfit` action over the whole document.
 *
 * Both are computed over the current buffer by the session's `fixesIn`, never over what was last published, and sent as an
 * edit of that buffer's version. They need no frontmatter that parses and no concept, so any Markdown file of a bundle has
 * them. A fix comes from a check, which may be a profile's: its text was cleaned when the finding was admitted, and a
 * mounted bundle's title is cleaned again as its messages are.
 *
 * @packageDocumentation
 */

import { LspEdit } from "@effected/lsp";
import { LineIndex } from "@effected/source";
import type { Diagnostic } from "@okfit/core";
import { DiagnosticFix } from "@okfit/core";
import { planFixes, untrustedLine } from "@okfit/engine";
import { Effect, Option } from "effect";
import { hasBom, toBufferRange, withoutBom } from "../convert/bom.js";
import { toLspRange } from "../convert/range.js";
import type { CodeAction, CodeActionParams, Range } from "../protocol/types.js";
import { CODE_ACTION_KIND_QUICKFIX } from "../protocol/types.js";
import type { OpenDocuments } from "../session/documents.js";
import type { SessionHandle, SessionRegistryShape } from "../session/registry.js";
import type { RepositoryDocuments } from "../session/repository.js";
import { toBufferEdits, versionedEdit } from "./edits.js";
import { conceptAtPath } from "./locate.js";
import { FIX_ALL_KIND, FIX_ALL_TITLE } from "./names.js";
import { readOnlyReason } from "./refusals.js";

/** Whether `kind` is one of `only`'s kinds or nested under one (LSP code action kinds are dot-hierarchical). @internal */
export const named = (only: ReadonlyArray<string>, kind: string): boolean =>
	only.some((requested) => kind === requested || kind.startsWith(`${requested}.`));

/**
 * A `shape-section-missing` message without the depth it says the heading was found at. A heading typed or removed at
 * another depth since the diagnostic changes that clause, and the section is still missing.
 */
const withoutDepth = (message: string): string => message.replace(/ \(found at depth \d+\)$/, "");

const isSameStart = (a: Range, b: Range): boolean =>
	a.start.line === b.start.line && a.start.character === b.start.character;

/** One Markdown file as a request edits it: of a loaded bundle, or outside every one and linted by the project. */
interface FixTarget {
	readonly file: string;
	/** Another author's bundle: its texts are cleaned before they are shown. */
	readonly untrusted: boolean;
	/** Why the file may not be edited. */
	readonly refusal: string | undefined;
	/** The findings of a text of the file that carry a fix, less its byte order mark. */
	readonly fixesIn: (text: string) => Effect.Effect<ReadonlyArray<Diagnostic>>;
	/** The current text without its byte order mark, which `bom` says the buffer has. */
	readonly source: string;
	readonly bom: boolean;
	/** The open buffer's version, else `null`. */
	readonly version: number | null;
}

const inBundle = (handle: SessionHandle, file: string) => ({
	file,
	untrusted: !handle.own,
	refusal: handle.access === "read" ? readOnlyReason(handle) : undefined,
	fixesIn: (text: string) => handle.session.fixesIn(file, text),
});

/** The open document at `path` that lies in no bundle, when the project lints it. */
const repositoryTarget = (repository: RepositoryDocuments | undefined, path: string) =>
	Effect.map(repository?.at(path) ?? Effect.succeedNone, (open): FixTarget | undefined =>
		Option.isNone(open)
			? undefined
			: {
					file: open.value.file,
					untrusted: false,
					refusal: undefined,
					fixesIn: (text) =>
						Effect.map(open.value.findingsIn(text), (found) => found.filter(({ fix }) => fix !== undefined)),
					source: withoutBom(open.value.text),
					bom: hasBom(open.value.text),
					version: open.value.version,
				},
	);

/** The file at `path` in a loaded bundle: the open buffer, else a concept as the last validation loaded it. */
const bundleTarget = (registry: SessionRegistryShape, documents: OpenDocuments, path: string) =>
	Effect.gen(function* (): Effect.fn.Return<FixTarget | undefined> {
		if (!path.endsWith(".md")) return undefined;
		const owner = Option.getOrUndefined(yield* registry.sessionAt(path));
		if (owner === undefined) return undefined;
		const bundle = Option.getOrUndefined(yield* owner.session.bundle());
		if (bundle === undefined) return undefined;
		const open = Option.getOrUndefined(yield* documents.get(path));
		const text = open?.text ?? Option.getOrUndefined(conceptAtPath(bundle, path))?.document.source;
		return text === undefined
			? undefined
			: {
					...inBundle(owner, path.slice(owner.bundleRoot.length + 1).replaceAll("\\", "/")),
					source: withoutBom(text),
					bom: hasBom(text),
					version: open?.version ?? null,
				};
	});

/**
 * The diagnostics of the request each paired with the fix the current text gives for the same finding.
 *
 * @remarks
 * The client sends back what was published, maybe over an older text, so a finding is known by its code and its message
 * as the publisher sent it, and by where it starts when several have both. One whose text moved is known only when it is
 * the only finding of that code and message: with two, okfit cannot say which was meant, and gives neither. Each fix is
 * offered once.
 */
const matched = (
	{ untrusted, source, bom }: FixTarget,
	sent: CodeActionParams["context"]["diagnostics"],
	found: ReadonlyArray<Diagnostic>,
) => {
	const shown = untrusted ? untrustedLine : (text: string) => text;
	const index = LineIndex.make(source);
	const held = found.flatMap(({ code, message, range, fix }) =>
		fix === undefined
			? []
			: [
					{
						key: `${code} ${withoutDepth(shown(message))}`,
						range: range === undefined ? undefined : toBufferRange(toLspRange(index, range), bom),
						fix,
						title: shown(fix.title),
					},
				],
	);
	const taken = new Set<DiagnosticFix>();
	const pairs = new Map<(typeof sent)[number], (typeof held)[number]>();
	for (const isMeant of [
		(one: (typeof held)[number], _all: number, range: Range) =>
			one.range !== undefined && isSameStart(one.range, range),
		(_one: (typeof held)[number], all: number) => all === 1,
	])
		for (const diagnostic of sent) {
			if (pairs.has(diagnostic) || typeof diagnostic.message !== "string") continue;
			const same = held.filter(({ key }) => key === `${diagnostic.code} ${withoutDepth(diagnostic.message as string)}`);
			const one = same.find((entry) => !taken.has(entry.fix) && isMeant(entry, same.length, diagnostic.range));
			if (one === undefined) continue;
			taken.add(one.fix);
			pairs.set(diagnostic, one);
		}
	return sent.flatMap((diagnostic) => {
		const one = pairs.get(diagnostic);
		return one === undefined ? [] : [{ diagnostic, fix: one.fix, title: one.title }];
	});
};

/** The document with every safe fix applied, in rounds, or `undefined` when there is none to apply or they never settle. */
const allFixed = ({ fixesIn, file, source }: FixTarget) =>
	Effect.map(
		planFixes({
			check: (changed) => {
				const text = changed.get(file) ?? source;
				return Effect.map(fixesIn(text), (diagnostics) => [{ file, text, diagnostics }]);
			},
			applies: ({ fix }) => fix?.safe === true,
		}),
		({ edits }) => edits[0]?.text,
	);

/**
 * The fix actions of one request: a `quickfix` for each of its diagnostics whose finding carries a fix, and
 * {@link FIX_ALL_KIND} when `context.only` names it. In a read-only bundle each is disabled with the reason, or left out
 * for a client that cannot show a disabled action.
 *
 * @internal
 */
export const fixActions = (input: {
	readonly registry: SessionRegistryShape;
	readonly documents: OpenDocuments;
	readonly repository?: RepositoryDocuments | undefined;
	readonly params: CodeActionParams;
	readonly uri: string;
	readonly path: string;
	readonly disabledSupport: boolean;
}): Effect.Effect<ReadonlyArray<CodeAction>> =>
	Effect.gen(function* () {
		const { only, diagnostics } = input.params.context;
		const quick = diagnostics.length > 0 && (only === undefined || named(only, CODE_ACTION_KIND_QUICKFIX));
		// A fix-all is run by name (on save, or from the source actions), so it is no entry of the light bulb's list.
		const all = only !== undefined && named(only, FIX_ALL_KIND);
		if (!quick && !all) return [];
		const target =
			(yield* bundleTarget(input.registry, input.documents, input.path)) ??
			(yield* repositoryTarget(input.repository, input.path));
		if (target === undefined) return [];
		const { refusal, source, bom } = target;
		if (refusal !== undefined && !input.disabledSupport) return [];
		const outcome = (edits: Parameters<typeof versionedEdit>[2]): Pick<CodeAction, "disabled" | "edit"> =>
			refusal !== undefined ? { disabled: { reason: refusal } } : { edit: versionedEdit(input.uri, target, edits) };

		const actions: Array<CodeAction> = [];
		if (quick)
			for (const { diagnostic, fix, title } of matched(target, diagnostics, yield* target.fixesIn(source)))
				actions.push({
					title,
					kind: CODE_ACTION_KIND_QUICKFIX,
					diagnostics: [diagnostic],
					...(fix.safe ? { isPreferred: true } : {}),
					...outcome(toBufferEdits(source, DiagnosticFix.ordered(fix.edits), bom)),
				});
		if (all) {
			const text = yield* allFixed(target);
			if (text !== undefined)
				actions.push({
					title: FIX_ALL_TITLE,
					kind: FIX_ALL_KIND,
					...outcome(
						Option.toArray(LspEdit.replacement(source, text)).map((edit) => ({
							...edit,
							range: toBufferRange(edit.range, bom),
						})),
					),
				});
		}
		return actions;
	});
