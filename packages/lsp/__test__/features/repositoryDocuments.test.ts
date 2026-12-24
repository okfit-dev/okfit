import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { GitFixture } from "@effected/git/testing";
import { Effect } from "effect";
import type { CodeAction, LspDiagnostic } from "../../src/protocol/types.js";
import type { ServeHarness } from "../utils/harness.js";
import { makeServeHarness, notify, request } from "../utils/harness.js";
import { testPlatformListing, testPlatformWithRealGit } from "../utils/platform.js";
import { applyDocumentEdits } from "../utils/textEdits.js";

/** The language server over Markdown files that lie in no bundle, which it answers only when `[markdown] files` selects them. */

const RULES = '\n[lint.markdown]\nno_trailing_spaces = "warn"\n';
const SCOPE = '\n[markdown]\nfiles = ["**/*.md"]\nexclude = ["CHANGELOG.md"]\n';
const DIRTY = "# T\n\nText. \n";
const CLEAN = "# T\n\nText.\n";
const TRAILING = "markdown/no-trailing-spaces";

const started = (scope = SCOPE, platform = testPlatformWithRealGit()) =>
	Effect.gen(function* () {
		const h = yield* makeServeHarness({ platform });
		const config = join(h.root, ".okfit.toml");
		const base = yield* Effect.promise(() => readFile(config, "utf8"));
		const configure = (more: string) => Effect.promise(() => writeFile(config, `${base}${RULES}${more}`));
		yield* configure(scope);
		yield* Effect.promise(() => mkdir(join(h.root, "docs"), { recursive: true }));
		for (const file of ["README.md", "CHANGELOG.md", "docs/a.md"])
			yield* Effect.promise(() => writeFile(join(h.root, file), DIRTY));
		yield* h.initialize;
		return { h, configure };
	});

const codesAt = (h: ServeHarness, file: string, isWanted = (codes: ReadonlyArray<unknown>) => codes.length > 0) =>
	Effect.map(
		h.drainUntil(({ uri, diagnostics }) => uri === h.uriOf(file) && isWanted(diagnostics.map(({ code }) => code))),
		({ diagnostics }) => diagnostics as unknown as ReadonlyArray<LspDiagnostic>,
	);
const emptied = (h: ServeHarness, file: string) => codesAt(h, file, (codes) => codes.length === 0);

const actionsAt = (h: ServeHarness, file: string, diagnostics: ReadonlyArray<LspDiagnostic>, only?: string) =>
	request<ReadonlyArray<CodeAction>>(h.client, "textDocument/codeAction", {
		textDocument: { uri: h.uriOf(file) },
		range: { start: { line: 2, character: 0 }, end: { line: 2, character: 0 } },
		context: { diagnostics, ...(only === undefined ? {} : { only: [only] }) },
	});

describe("a Markdown document outside every bundle", () => {
	it.live("is linted on open and on each change, and cleared on close", () =>
		Effect.gen(function* () {
			const { h } = yield* started();
			yield* h.open("README.md");
			const [found] = yield* codesAt(h, "README.md");
			assert.deepStrictEqual(
				[found?.code, found?.severity, found?.range.start],
				[TRAILING, 2, { line: 2, character: 5 }],
			);
			yield* h.change("README.md", CLEAN);
			yield* emptied(h, "README.md");
			yield* h.change("README.md", DIRTY, 3);
			yield* codesAt(h, "README.md");
			yield* h.close("README.md");
			yield* emptied(h, "README.md");
		}).pipe(Effect.scoped),
	);

	it.live("gets nothing when no glob selects it, or when the config names no files", () =>
		Effect.gen(function* () {
			for (const [scope, file] of [
				[SCOPE, "CHANGELOG.md"],
				["", "README.md"],
			] as const) {
				const { h } = yield* started(scope);
				yield* h.open(file);
				yield* h.open("okf/index.md");
				yield* h.change(file, `${DIRTY}\n`);
				// The answer to a request comes after the queued work; the wait covers the debounce.
				yield* Effect.sleep("300 millis");
				assert.deepStrictEqual(
					(yield* h.drainPublished).filter(({ uri }) => uri === h.uriOf(file)),
					[],
				);
				const sent = {
					code: TRAILING,
					message: "x",
					range: { start: { line: 2, character: 5 }, end: { line: 2, character: 6 } },
				};
				assert.deepStrictEqual(yield* actionsAt(h, file, [sent as LspDiagnostic]), []);
			}
		}).pipe(Effect.scoped),
	);

	it.live("asks git when it is opened and saved, and never on a change, and is nothing to a file git ignores", () =>
		Effect.gen(function* () {
			const recorder = GitFixture.recorder();
			const { h } = yield* started(SCOPE, testPlatformListing(recorder, ["README.md"]));
			yield* h.open("docs/a.md");
			yield* h.open("README.md");
			yield* codesAt(h, "README.md");
			const listings = () => recorder.callsTo("untrackedFiles").length;
			const before = listings();
			assert.isAtLeast(before, 1);
			yield* h.change("README.md", CLEAN);
			yield* emptied(h, "README.md");
			yield* h.change("README.md", DIRTY, 3);
			yield* codesAt(h, "README.md");
			assert.strictEqual(listings(), before);
			yield* h.save("README.md");
			while (listings() === before) yield* Effect.sleep("10 millis");
			assert.deepStrictEqual(
				(yield* h.drainPublished).filter(({ uri }) => uri === h.uriOf("docs/a.md")),
				[],
			);
		}).pipe(Effect.scoped),
	);

	it.live("offers the quick fix, both suppressions and fix all, over the buffer with its byte order mark", () =>
		Effect.gen(function* () {
			const { h } = yield* started();
			const text = `\uFEFF${DIRTY}`;
			yield* h.open("docs/a.md", text);
			const diagnostics = yield* codesAt(h, "docs/a.md");
			const actions = yield* actionsAt(h, "docs/a.md", diagnostics);
			assert.deepStrictEqual(
				actions.map(({ title }) => title),
				[`Fix ${TRAILING}`, `Suppress ${TRAILING} on this line`, `Suppress ${TRAILING} in this file`],
			);
			const uri = h.uriOf("docs/a.md");
			assert.strictEqual(applyDocumentEdits(text, actions[0]?.edit, uri), `\uFEFF${CLEAN}`);
			assert.include(
				applyDocumentEdits(text, actions[1]?.edit, uri),
				`okfit-disable-next-line ${TRAILING} -->\nText. `,
			);
			const [all] = yield* actionsAt(h, "docs/a.md", [], "source.fixAll.okfit");
			assert.strictEqual(applyDocumentEdits(text, all?.edit, uri), `\uFEFF${CLEAN}`);
		}).pipe(Effect.scoped),
	);

	it.live("follows the config: cleared when the files are taken out, back when they are named again", () =>
		Effect.gen(function* () {
			const { h, configure } = yield* started();
			yield* h.open("README.md");
			yield* codesAt(h, "README.md");
			const touched = notify(h.client, "workspace/didChangeWatchedFiles", {
				changes: [{ uri: h.uriOf(".okfit.toml"), type: 2 }],
			});
			yield* configure("");
			yield* touched;
			yield* emptied(h, "README.md");
			yield* configure(SCOPE);
			yield* touched;
			yield* codesAt(h, "README.md");
			yield* notify(h.client, "workspace/didChangeWorkspaceFolders", {
				event: { added: [], removed: [{ uri: h.uriOf(""), name: "project" }] },
			});
			yield* emptied(h, "README.md");
		}).pipe(Effect.scoped),
	);
});
