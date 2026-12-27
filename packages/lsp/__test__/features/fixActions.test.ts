import { appendFile, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { MarkdownEdit } from "@effected/markdown";
import { Diagnostic, DiagnosticFix } from "@okfit/core";
import { Effect, Option } from "effect";
import { fixActions } from "../../src/features/fixActions.js";
import type { CodeAction, LspDiagnostic } from "../../src/protocol/types.js";
import type { Published } from "../utils/harness.js";
import { makeServeHarness, request } from "../utils/harness.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";
import { applyDocumentEdits, singleDocumentEdit } from "../utils/textEdits.js";

/**
 * The quick fix of a finding that carries a fix, and `source.fixAll.okfit`, over a real server and the markdown rules. The
 * missing-section suggestion has its own suite (`insertSection.test.ts`).
 */

const RULES = `
[lint.markdown]
no_trailing_spaces = "warn"
no_multiple_blanks = "warn"
`;
const DISABLED = { textDocument: { codeAction: { disabledSupport: true } } } as const;
const FILE = "okf/modules/play.md";
/** Two findings of one rule with one message, and one of another rule. */
const BAD = "---\ntype: Module\ntitle: Play\ndescription: A play.\n---\n\n# Play\n\nOne.   \n\n\n\nTwo.   \n";
const FIXED = "---\ntype: Module\ntitle: Play\ndescription: A play.\n---\n\n# Play\n\nOne.\n\nTwo.\n";
const FIX_ALL = "source.fixAll.okfit";

const markdownOf = (published: Published): ReadonlyArray<LspDiagnostic> =>
	published.diagnostics.filter((entry) =>
		String(entry.code).startsWith("markdown/"),
	) as unknown as ReadonlyArray<LspDiagnostic>;

interface Client {
	readonly client: Parameters<typeof request>[0];
	readonly uriOf: (file: string) => string;
}

const ask = (
	h: Client,
	diagnostics: ReadonlyArray<LspDiagnostic>,
	options: { readonly file?: string; readonly only?: ReadonlyArray<string> } = {},
) =>
	Effect.map(
		request<ReadonlyArray<CodeAction>>(h.client, "textDocument/codeAction", {
			textDocument: { uri: h.uriOf(options.file ?? FILE) },
			range: { start: { line: 8, character: 0 }, end: { line: 8, character: 0 } },
			context: { diagnostics, ...(options.only === undefined ? {} : { only: options.only }) },
		}),
		(actions) => actions.filter(({ title }) => title.startsWith("Fix ")),
	);

/** A server over a project with the rules on, `text` open at `file` and its markdown diagnostics published. */
const opened = (text: string, file = FILE, clientCapabilities = {}) =>
	Effect.gen(function* () {
		const h = yield* makeServeHarness({ clientCapabilities });
		yield* Effect.promise(() => appendFile(join(h.root, ".okfit.toml"), RULES));
		yield* Effect.promise(() => writeFile(join(h.root, file), text, "utf8"));
		yield* h.initialize;
		yield* h.open(file, text);
		const published = yield* h.drainUntil((entry) => entry.uri === h.uriOf(file) && markdownOf(entry).length > 0);
		return { h, uri: h.uriOf(file), diagnostics: markdownOf(published) };
	});

const TRAILING = "markdown/no-trailing-spaces";
const trailing = (diagnostics: ReadonlyArray<LspDiagnostic>) => diagnostics.filter(({ code }) => code === TRAILING);

describe("the quick fix of a finding", () => {
	it.live("is one per diagnostic, preferred, titled by the check and versioned, and fixes that finding alone", () =>
		Effect.gen(function* () {
			const { h, uri, diagnostics } = yield* opened(BAD);
			const [first, second] = trailing(diagnostics);
			if (first === undefined || second === undefined) return assert.fail("expected two findings");
			const actions = yield* ask(h, [first, second]);
			assert.deepStrictEqual(
				actions.map(({ title, kind, isPreferred, diagnostics: sent }) => [title, kind, isPreferred, sent]),
				[first, second].map((one) => [`Fix ${TRAILING}`, "quickfix", true, [one]]),
			);
			assert.deepStrictEqual(
				actions.map(({ edit }) => applyDocumentEdits(BAD, edit, uri)),
				[BAD.replace("One.   ", "One."), BAD.replace("Two.   ", "Two.")],
			);
			assert.strictEqual(singleDocumentEdit(actions[0]?.edit, uri).version, 1);
			assert.lengthOf(yield* ask(h, diagnostics, { only: ["quickfix"] }), diagnostics.length);
			assert.deepStrictEqual(yield* ask(h, diagnostics, { only: ["okfit.status"] }), []);
		}).pipe(Effect.scoped),
	);

	it.live("after the buffer moved on: over the text as it is, and only while the finding can be told apart", () =>
		Effect.gen(function* () {
			const { h, uri, diagnostics } = yield* opened(BAD);
			const [first, second] = trailing(diagnostics);
			if (first === undefined || second === undefined) return assert.fail("expected two findings");
			// The two moved down by a line: neither starts where it was, and there are two.
			const moved = BAD.replace("# Play\n", "# Play\n\nIntro.\n");
			yield* h.change(FILE, moved, 5);
			assert.deepStrictEqual(yield* ask(h, [first]), []);
			// With one of them gone, the other is the only finding it can be.
			const one = moved.replace("Two.   ", "Two.");
			yield* h.change(FILE, one, 6);
			const [action] = yield* ask(h, [first]);
			assert.strictEqual(singleDocumentEdit(action?.edit, uri).version, 6);
			assert.strictEqual(applyDocumentEdits(one, action?.edit, uri), one.replace("One.   ", "One."));
			// Sent twice, it is offered once.
			assert.lengthOf(yield* ask(h, [first, second]), 1);
			yield* h.change(FILE, one.replace("One.   ", "One."), 7);
			assert.deepStrictEqual(yield* ask(h, [first]), []);
		}).pipe(Effect.scoped),
	);

	it.live("works in a file that is no concept, with CRLF line endings and a byte order mark", () =>
		Effect.gen(function* () {
			const text = "\uFEFF# Play   \r\n\r\nOne.\r\n";
			const { h, uri, diagnostics } = yield* opened(text, "okf/plain.md");
			const [action] = yield* ask(h, trailing(diagnostics), { file: "okf/plain.md" });
			assert.strictEqual(applyDocumentEdits(text, action?.edit, uri), "\uFEFF# Play\r\n\r\nOne.\r\n");
			const [all] = yield* ask(h, [], { file: "okf/plain.md", only: [FIX_ALL] });
			assert.strictEqual(applyDocumentEdits(text, all?.edit, uri), "\uFEFF# Play\r\n\r\nOne.\r\n");
		}).pipe(Effect.scoped),
	);
});

describe("the edits of a fix", () => {
	it.effect("are sent with the inserts at one place before the replacement there, in their order", () =>
		Effect.gen(function* () {
			const [uri, path, text] = ["file:///w/okf/a.md", "/w/okf/a.md", "a word\n"];
			const fix = DiagnosticFix.make({
				title: "Do it",
				edits: [
					{ offset: 2, length: 4, content: "term" },
					{ offset: 2, length: 0, content: "1" },
					{ offset: 2, length: 0, content: "2" },
				].map((edit) => MarkdownEdit.make(edit)),
				safe: true,
			});
			const found = Diagnostic.make({ file: "a.md", code: "broken-links", severity: "warning", message: "m", fix });
			const handle = {
				own: true,
				access: "read-write",
				bundleRoot: "/w/okf",
				session: { bundle: () => Effect.succeed(Option.some({})), fixesIn: () => Effect.succeed([found]) },
			};
			const [action] = yield* fixActions({
				registry: { sessionAt: () => Effect.succeed(Option.some(handle)) } as never,
				documents: { get: () => Effect.succeed(Option.some({ text, version: 1 })) } as never,
				params: {
					context: {
						diagnostics: [
							{
								code: "broken-links",
								message: "m",
								range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
							},
						],
					},
				} as never,
				uri,
				path,
				disabledSupport: false,
			});
			const [change] = action?.edit?.documentChanges ?? [];
			assert.deepStrictEqual(
				change !== undefined && "edits" in change
					? change.edits.map((edit) => ("newText" in edit ? edit.newText : undefined))
					: [],
				["1", "2", "term"],
			);
		}),
	);
});

describe("source.fixAll.okfit", () => {
	it.live("offers nothing for a link, or for a file the bundle does not load", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({});
			yield* Effect.promise(async () => {
				await appendFile(join(h.root, ".okfit.toml"), RULES);
				await writeFile(join(h.root, FILE), BAD, "utf8");
				await symlink("play.md", join(h.root, "okf/modules/link.md"));
				await mkdir(join(h.root, "okf/node_modules"));
				await writeFile(join(h.root, "okf/node_modules/x.md"), BAD, "utf8");
			});
			yield* h.initialize;
			for (const file of ["okf/modules/link.md", "okf/node_modules/x.md", FILE]) yield* h.open(file);
			yield* h.drainUntil((entry) => entry.uri === h.uriOf(FILE) && markdownOf(entry).length > 0);
			assert.lengthOf(yield* ask(h, [], { only: [FIX_ALL] }), 1);
			for (const file of ["okf/modules/link.md", "okf/node_modules/x.md"])
				assert.deepStrictEqual(yield* ask(h, [], { file, only: [FIX_ALL] }), [], file);
		}).pipe(Effect.scoped),
	);

	it.live("applies every safe fix of the buffer in one versioned edit, when it is asked for by name", () =>
		Effect.gen(function* () {
			const { h, uri, diagnostics } = yield* opened(BAD);
			for (const only of ["source", "source.fixAll", FIX_ALL]) {
				const actions = yield* ask(h, [], { only: [only] });
				assert.deepStrictEqual(
					actions.map(({ title, kind }) => [title, kind]),
					[["Fix all safe okfit problems in this file", FIX_ALL]],
				);
				assert.strictEqual(applyDocumentEdits(BAD, actions[0]?.edit, uri), FIXED);
			}
			assert.isFalse((yield* ask(h, diagnostics)).some(({ kind }) => kind === FIX_ALL));
			const longer = `${BAD}\nThree.   \n`;
			yield* h.change(FILE, longer, 3);
			const [after] = yield* ask(h, [], { only: [FIX_ALL] });
			assert.strictEqual(singleDocumentEdit(after?.edit, uri).version, 3);
			assert.strictEqual(applyDocumentEdits(longer, after?.edit, uri), `${FIXED}\nThree.\n`);
			yield* h.change(FILE, FIXED, 4);
			assert.deepStrictEqual(yield* ask(h, [], { only: [FIX_ALL] }), []);
		}).pipe(Effect.scoped),
	);

	it.live("leaves a suppressed finding and a suggestion alone", () =>
		Effect.gen(function* () {
			const quiet = BAD.replace("One.   ", `<!-- okfit-disable-next-line ${TRAILING} -->\nOne.   `);
			const { h, uri } = yield* opened(quiet);
			const [all] = yield* ask(h, [], { only: [FIX_ALL] });
			const text = applyDocumentEdits(quiet, all?.edit, uri);
			assert.include(text, "One.   \n");
			assert.include(text, "Two.\n");
		}).pipe(Effect.scoped),
	);
});

describe("the fix actions in a mounted code repository's bundle", () => {
	it.live("are disabled whatever access its checkout gives", () =>
		Effect.gen(function* () {
			const file = "mounts/lib/okf/plain.md";
			const h = yield* makeSetHarnessWith({
				clientCapabilities: DISABLED,
				prepare: (root) =>
					Effect.promise(async () => {
						await mkdir(join(root, "mounts/lib/okf"), { recursive: true });
						await mkdir(join(root, "mounts/lib/.config"), { recursive: true });
						await writeFile(
							join(root, "mounts/lib/.config/okfit.toml"),
							`[bundle]\npath = "okf"\nprofile = "none"\n${RULES}`,
						);
						await writeFile(join(root, file), BAD, "utf8");
						await appendFile(
							join(root, ".config/okfit.toml"),
							'\n[checkouts.lib]\nrepo = "acme/lib"\npath = "mounts/lib"\naccess = "read-write"\n',
						);
					}),
			});
			yield* h.open(file);
			const published = yield* h.drainUntil((entry) => entry.uri === h.uriOf(file) && markdownOf(entry).length > 0);
			const [action] = yield* ask(h, trailing(markdownOf(published)).slice(0, 1), { file });
			assert.isUndefined(action?.edit);
			assert.include(action?.disabled?.reason ?? "", "read-only");
		}).pipe(Effect.scoped),
	);
});

describe("the fix actions in a read-only bundle", () => {
	const file = "mounts/knowledge/infra/plain.md";
	const mounted = (clientCapabilities = {}) =>
		Effect.gen(function* () {
			const h = yield* makeSetHarnessWith({
				clientCapabilities,
				prepare: (root) =>
					Effect.promise(async () => {
						await appendFile(join(root, "mounts/knowledge/infra/okfit.toml"), RULES);
						await writeFile(join(root, file), BAD, "utf8");
					}),
			});
			yield* h.open(file);
			const published = yield* h.drainUntil((entry) => entry.uri === h.uriOf(file) && markdownOf(entry).length > 0);
			return { h, diagnostics: trailing(markdownOf(published)).slice(0, 1) };
		});

	it.live("are disabled with the reason, or left out for a client that cannot show that", () =>
		Effect.gen(function* () {
			const { h, diagnostics } = yield* mounted(DISABLED);
			for (const actions of [yield* ask(h, diagnostics, { file }), yield* ask(h, [], { file, only: [FIX_ALL] })]) {
				assert.lengthOf(actions, 1);
				assert.isUndefined(actions[0]?.edit);
				assert.include(actions[0]?.disabled?.reason ?? "", "read-only");
			}
			const plain = yield* mounted();
			assert.deepStrictEqual(yield* ask(plain.h, plain.diagnostics, { file }), []);
			assert.deepStrictEqual(yield* ask(plain.h, [], { file, only: [FIX_ALL] }), []);
		}).pipe(Effect.scoped),
	);
});
