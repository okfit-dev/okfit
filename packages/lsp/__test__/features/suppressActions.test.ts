import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { CodeAction, LspDiagnostic } from "../../src/protocol/types.js";
import type { ServeHarness } from "../utils/harness.js";
import { makeServeHarness, request } from "../utils/harness.js";
import type { SetHarness } from "../utils/setHarness.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";
import { applyDocumentEdits, singleDocumentEdit } from "../utils/textEdits.js";

/**
 * The `Suppress <code> on this line` and `Suppress <code> in this file` quick fixes over a real server: the diagnostics are
 * the ones it published, and an applied edit takes them out of what it publishes next. Where each comment goes is
 * `suppressEdits.test.ts`.
 */

const FILE = "okf/modules/play.md";
const CODE = "broken-links";
const LINE = `Suppress ${CODE} on this line`;
const WHOLE = `Suppress ${CODE} in this file`;
const DISABLED = { textDocument: { codeAction: { disabledSupport: true } } } as const;

const TEXT =
	"---\ntype: Module\ntitle: Play\ndescription: A play.\nkind: package\n---\n\n# Play\n\nSee [gone](gone.md).\n";

const actionsFor = (
	h: Pick<ServeHarness | SetHarness, "client" | "uriOf">,
	diagnostics: ReadonlyArray<LspDiagnostic>,
	options: { readonly file?: string; readonly only?: ReadonlyArray<string> } = {},
) =>
	Effect.map(
		request<ReadonlyArray<CodeAction>>(h.client, "textDocument/codeAction", {
			textDocument: { uri: h.uriOf(options.file ?? FILE) },
			range: { start: { line: 9, character: 0 }, end: { line: 9, character: 0 } },
			context: { diagnostics, ...(options.only === undefined ? {} : { only: options.only }) },
		}),
		(actions) => actions.filter((action) => action.title.startsWith("Suppress")),
	);

const withCode = (diagnostics: ReadonlyArray<unknown>, code: string) =>
	(diagnostics as ReadonlyArray<LspDiagnostic>).filter((entry) => entry.code === code);

/** A server with `text` open at `file`, and the diagnostics of `code` it published for it. */
const opened = (
	text = TEXT,
	options: { readonly file?: string; readonly code?: string; readonly config?: string } = {},
) =>
	Effect.gen(function* () {
		const { file = FILE, code = CODE, config = "" } = options;
		const h = yield* makeServeHarness();
		yield* Effect.promise(() => appendFile(join(h.root, ".okfit.toml"), config));
		yield* Effect.promise(() => writeFile(join(h.root, file), text, "utf8"));
		yield* h.initialize;
		yield* h.open(file, text);
		const uri = h.uriOf(file);
		const published = yield* h.drainUntil((entry) => entry.uri === uri && withCode(entry.diagnostics, code).length > 0);
		return { h, uri, diagnostics: withCode(published.diagnostics, code) };
	});

const titles = (actions: ReadonlyArray<CodeAction>) => actions.map(({ title }) => title);

describe("the suppress quick fixes", () => {
	it.live("write a comment in a versioned edit that takes the diagnostic away", () =>
		Effect.gen(function* () {
			const { h, uri, diagnostics } = yield* opened();
			const actions = yield* actionsFor(h, diagnostics);
			assert.deepStrictEqual(titles(actions), [LINE, WHOLE]);
			for (const action of actions) {
				assert.strictEqual(action.kind, "quickfix");
				assert.isUndefined(action.isPreferred);
				assert.isUndefined(action.disabled);
				assert.deepStrictEqual(action.diagnostics, [...diagnostics]);
				assert.strictEqual(singleDocumentEdit(action.edit, uri).version, 1);
			}
			const [line, whole] = actions.map((action) => applyDocumentEdits(TEXT, action.edit, uri));
			assert.strictEqual(line, TEXT.replace("See", `<!-- okfit-disable-next-line ${CODE} -->\nSee`));
			assert.strictEqual(whole, TEXT.replace("# Play", `<!-- okfit-disable-file ${CODE} -->\n\n# Play`));
			yield* h.change(FILE, line ?? "", 2);
			const after = yield* h.drainUntil((entry) => entry.uri === uri && withCode(entry.diagnostics, CODE).length === 0);
			assert.lengthOf(withCode(after.diagnostics, "suppression-unused"), 0);
		}).pipe(Effect.scoped),
	);

	it.live("offer one action for each code and line, carrying every diagnostic of it", () =>
		Effect.gen(function* () {
			const text = `${TEXT.trimEnd()} And [lost](lost.md).\n\nThen [gone](gone.md).\n`;
			const { h, diagnostics } = yield* opened(text);
			assert.lengthOf(diagnostics, 3);
			assert.deepStrictEqual(
				(yield* actionsFor(h, diagnostics)).map((action) => [action.title, action.diagnostics?.length]),
				[
					[LINE, 2],
					[LINE, 1],
					[WHOLE, 3],
				],
			);
		}).pipe(Effect.scoped),
	);

	it.live("follow context.only, and need a diagnostic a comment can cover", () =>
		Effect.gen(function* () {
			const { h, diagnostics } = yield* opened();
			assert.lengthOf(yield* actionsFor(h, diagnostics, { only: ["quickfix"] }), 2);
			assert.deepStrictEqual(yield* actionsFor(h, diagnostics, { only: ["okfit.status"] }), []);
			assert.deepStrictEqual(yield* actionsFor(h, []), []);
			for (const code of ["frontmatter-unclosed", "index-malformed", "suppression-unused", "no-such-code"]) {
				const other = diagnostics.map((entry) => ({ ...entry, code }));
				assert.deepStrictEqual(yield* actionsFor(h, other), [], code);
			}
			const migration = diagnostics.map((entry) => ({ ...entry, data: { source: "migrate" } }));
			assert.deepStrictEqual(yield* actionsFor(h, migration), []);
		}).pipe(Effect.scoped),
	);

	it.live("offer only the whole file for a finding that names no place, or the frontmatter", () =>
		Effect.gen(function* () {
			const { h, diagnostics } = yield* opened();
			const at = (line: number) =>
				diagnostics.map((entry) => ({
					...entry,
					range: { start: { line, character: 0 }, end: { line, character: 0 } },
				}));
			assert.deepStrictEqual(titles(yield* actionsFor(h, at(0))), [WHOLE]);
			assert.deepStrictEqual(titles(yield* actionsFor(h, at(2))), [WHOLE]);
		}).pipe(Effect.scoped),
	);

	it.live("reach a file that is no concept, and offer only the whole file in an index", () =>
		Effect.gen(function* () {
			const bare = "markdown/no-bare-urls";
			const config = '\n[lint.markdown]\nno_bare_urls = "warn"\n';
			const notes = "# Notes\n\nSee https://example.com/a.\n";
			const plain = yield* opened(notes, { file: "okf/notes.md", code: bare, config });
			const inPlain = yield* actionsFor(plain.h, plain.diagnostics, { file: "okf/notes.md" });
			assert.deepStrictEqual(titles(inPlain), [`Suppress ${bare} on this line`, `Suppress ${bare} in this file`]);
			assert.strictEqual(
				applyDocumentEdits(notes, inPlain[1]?.edit, plain.uri),
				`<!-- okfit-disable-file ${bare} -->\n\n${notes}`,
			);
			const index = "# Modules\n\n* [Play](play.md) - See https://example.com/a.\n";
			const listed = yield* opened(index, { file: "okf/modules/index.md", code: bare, config });
			const inIndex = yield* actionsFor(listed.h, listed.diagnostics, { file: "okf/modules/index.md" });
			assert.deepStrictEqual(titles(inIndex), [`Suppress ${bare} in this file`]);
		}).pipe(Effect.scoped),
	);

	it.live("are not offered for a finding about the bundle, which the root index only shows", () =>
		Effect.gen(function* () {
			const file = "okf/index.md";
			const config = '\n[overrides.gone]\nfiles = ["okf/none/**"]\n[overrides.gone.lint]\nstale = "off"\n';
			const { h, diagnostics } = yield* opened("# Bundle\n", { file, code: "override-unmatched", config });
			assert.deepStrictEqual(yield* actionsFor(h, diagnostics, { file }), []);
		}).pipe(Effect.scoped),
	);

	it.live("offer only the whole file for a finding that names no place, past a BOM", () =>
		Effect.gen(function* () {
			const file = "okf/notes.md";
			const { h, diagnostics } = yield* opened("\uFEFF# Notes\n\nText.\n", { file, code: "frontmatter-missing" });
			assert.deepStrictEqual(titles(yield* actionsFor(h, diagnostics, { file })), [
				"Suppress frontmatter-missing in this file",
			]);
		}).pipe(Effect.scoped),
	);

	it.live("place their edits past a BOM", () =>
		Effect.gen(function* () {
			const text = `\uFEFF${TEXT}`;
			const { h, uri, diagnostics } = yield* opened(text);
			assert.deepStrictEqual(
				(yield* actionsFor(h, diagnostics)).map((action) => applyDocumentEdits(text, action.edit, uri)),
				[
					text.replace("See", `<!-- okfit-disable-next-line ${CODE} -->\nSee`),
					text.replace("# Play", `<!-- okfit-disable-file ${CODE} -->\n\n# Play`),
				],
			);
			const bare = "\uFEFFSee https://example.com/a.\n";
			const config = '\n[lint.markdown]\nno_bare_urls = "warn"\n';
			const first = yield* opened(bare, { file: "okf/notes.md", code: "markdown/no-bare-urls", config });
			const [action] = yield* actionsFor(first.h, first.diagnostics, { file: "okf/notes.md" });
			assert.strictEqual(
				applyDocumentEdits(bare, action?.edit, first.uri),
				"\uFEFF<!-- okfit-disable-next-line markdown/no-bare-urls -->\nSee https://example.com/a.\n",
			);
		}).pipe(Effect.scoped),
	);
});

describe("the suppress quick fixes in a mounted bundle", () => {
	const mounted = (bundle: string, clientCapabilities = {}) =>
		Effect.gen(function* () {
			const file = `${bundle}/play.md`;
			const h = yield* makeSetHarnessWith({
				clientCapabilities,
				prepare: (root) => Effect.promise(() => writeFile(join(root, file), TEXT, "utf8")),
			});
			yield* h.open(file);
			const published = yield* h.drainUntil(
				(entry) => entry.uri === h.uriOf(file) && withCode(entry.diagnostics, CODE).length > 0,
			);
			return { h, actions: yield* actionsFor(h, withCode(published.diagnostics, CODE), { file }) };
		});

	it.live("are disabled with the read-only reason, and without disabledSupport are not offered", () =>
		Effect.gen(function* () {
			const { actions } = yield* mounted("mounts/knowledge/infra", DISABLED);
			assert.deepStrictEqual(titles(actions), [LINE, WHOLE]);
			for (const action of actions) {
				assert.isUndefined(action.edit);
				assert.include(action.disabled?.reason ?? "", "read-only");
			}
			assert.deepStrictEqual((yield* mounted("mounts/knowledge/infra")).actions, []);
		}).pipe(Effect.scoped),
	);

	it.live("carry their edits in a read-write one", () =>
		Effect.gen(function* () {
			const { actions } = yield* mounted("mounts/notes/api", DISABLED);
			assert.deepStrictEqual(titles(actions), [LINE, WHOLE]);
			for (const action of actions) assert.isDefined(action.edit);
		}).pipe(Effect.scoped),
	);
});
