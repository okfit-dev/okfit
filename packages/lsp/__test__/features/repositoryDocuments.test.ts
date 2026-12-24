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

/** What was published for the file since the last read. */
const publishedFor = (h: ServeHarness, file: string) =>
	Effect.map(h.drainPublished, (all) => all.filter(({ uri }) => uri === h.uriOf(file)));
const watched = (h: ServeHarness, file: string) =>
	notify(h.client, "workspace/didChangeWatchedFiles", { changes: [{ uri: h.uriOf(file), type: 2 }] });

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
				assert.deepStrictEqual(yield* publishedFor(h, file), []);
				const sent = {
					code: TRAILING,
					message: "x",
					range: { start: { line: 2, character: 5 }, end: { line: 2, character: 6 } },
				};
				assert.deepStrictEqual(yield* actionsAt(h, file, [sent as LspDiagnostic]), []);
			}
		}).pipe(Effect.scoped),
	);

	it.live("asks git when it is opened and saved, and never on a change", () =>
		Effect.gen(function* () {
			const recorder = GitFixture.recorder();
			const { h } = yield* started(SCOPE, testPlatformListing(recorder, ["README.md"]));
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
		}).pipe(Effect.scoped),
	);

	it.live("is nothing to a file git ignores, until git lists it", () =>
		Effect.gen(function* () {
			const recorder = GitFixture.recorder();
			const files: Array<string> = [];
			const { h } = yield* started(SCOPE, testPlatformListing(recorder, files));
			yield* h.open("docs/a.md");
			while (recorder.callsTo("untrackedFiles").length === 0) yield* Effect.sleep("10 millis");
			yield* Effect.sleep("300 millis");
			assert.deepStrictEqual(yield* publishedFor(h, "docs/a.md"), []);
			assert.deepStrictEqual(yield* actionsAt(h, "docs/a.md", [], "source.fixAll.okfit"), []);
			files.push("docs/a.md");
			yield* watched(h, ".gitignore");
			yield* codesAt(h, "docs/a.md");
		}).pipe(Effect.scoped),
	);

	it.live("is left alone past the size the command line reads, and linted once it is below it", () =>
		Effect.gen(function* () {
			const { h } = yield* started();
			yield* h.open("README.md");
			yield* codesAt(h, "README.md");
			// Two bytes a character: fewer characters than the limit, and more bytes.
			yield* h.change("README.md", `${DIRTY}${"\u00e9".repeat(80)}\n`.repeat(7000));
			yield* emptied(h, "README.md");
			assert.deepStrictEqual(yield* actionsAt(h, "README.md", [], "source.fixAll.okfit"), []);
			yield* h.change("README.md", DIRTY, 3);
			yield* codesAt(h, "README.md");
		}).pipe(Effect.scoped),
	);

	it.live("says nothing of an .mdx or .markdown file that no scope takes in, outside a bundle and in one", () =>
		Effect.gen(function* () {
			const { h } = yield* started("");
			yield* h.open("README.md");
			yield* h.drainPublished;
			const files = ["docs/a.mdx", "docs/a.markdown", "okf/a.mdx", "okf/a.markdown"];
			for (const file of files) {
				yield* Effect.promise(() => writeFile(join(h.root, file), DIRTY));
				yield* watched(h, file);
				yield* h.open(file, `${DIRTY}[gone](gone.md) \n`);
				yield* h.save(file);
				assert.deepStrictEqual(yield* actionsAt(h, file, []), []);
			}
			yield* Effect.sleep("500 millis");
			const told = (yield* h.drainPublished).filter(
				({ uri, diagnostics }) => diagnostics.length > 0 && files.some((file) => uri === h.uriOf(file)),
			);
			assert.deepStrictEqual(told, []);
		}).pipe(Effect.scoped),
	);

	it.live("offers no suppression in an .mdx file, whose comments are not HTML", () =>
		Effect.gen(function* () {
			const { h } = yield* started('\n[markdown]\nfiles = ["**/*.mdx"]\n');
			yield* h.open("docs/a.mdx", DIRTY);
			yield* Effect.promise(() => writeFile(join(h.root, "docs/a.mdx"), DIRTY));
			yield* h.save("docs/a.mdx");
			const diagnostics = yield* codesAt(h, "docs/a.mdx");
			assert.deepStrictEqual(
				(yield* actionsAt(h, "docs/a.mdx", diagnostics)).map(({ title }) => title),
				[`Fix ${TRAILING}`],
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

describe("an open document that moves between a bundle and the files outside it", () => {
	/** The project's bundle at `okf`, or at `kb` with everything in `okf` outside it. */
	const moving = Effect.gen(function* () {
		const { h } = yield* started();
		const config = join(h.root, ".okfit.toml");
		yield* Effect.promise(async () => {
			await mkdir(join(h.root, "kb"));
			await writeFile(join(h.root, "kb/index.md"), '---\nokf_version: "0.3"\n---\n\n# I\n');
			await writeFile(join(h.root, "okf/x.md"), DIRTY);
		});
		const bundleAt = (path: string) =>
			Effect.andThen(
				Effect.promise(() => writeFile(config, `[bundle]\npath = "${path}"\nprofile = "none"\n${RULES}${SCOPE}`)),
				watched(h, ".okfit.toml"),
			);
		return { h, bundleAt };
	});
	/** `x.md` is no concept, which only its bundle says. */
	const byBundle = (codes: ReadonlyArray<unknown>) => codes.some((code) => code !== TRAILING);
	const byProject = (codes: ReadonlyArray<unknown>) => codes.length > 0 && !byBundle(codes);

	it.live("has the findings of where it is now, from its buffer, with no edit", () =>
		Effect.gen(function* () {
			const { h, bundleAt } = yield* moving;
			// The buffer has a line the disk does not.
			yield* h.open("okf/x.md", `${DIRTY}\nMore. \n`);
			yield* codesAt(h, "okf/x.md", byBundle);
			yield* bundleAt("kb");
			assert.lengthOf(yield* codesAt(h, "okf/x.md", byProject), 2);
			yield* bundleAt("okf");
			const back = yield* codesAt(h, "okf/x.md", byBundle);
			assert.lengthOf(
				back.filter(({ code }) => code === TRAILING),
				2,
			);
		}).pipe(Effect.scoped),
	);

	it.live("has none once it is closed, wherever it lay when it was opened", () =>
		Effect.gen(function* () {
			const { h, bundleAt } = yield* moving;
			yield* bundleAt("kb");
			yield* h.open("okf/x.md");
			yield* codesAt(h, "okf/x.md", byProject);
			yield* bundleAt("okf");
			yield* codesAt(h, "okf/x.md", byBundle);
			yield* h.close("okf/x.md");
			yield* bundleAt("kb");
			yield* emptied(h, "okf/x.md");
			yield* Effect.sleep("300 millis");
			assert.deepStrictEqual(yield* publishedFor(h, "okf/x.md"), []);
		}).pipe(Effect.scoped),
	);
});

describe("a Markdown document under two workspace folders", () => {
	/** Writes `sub`, a project below the harness's own, whose level is `error` where the outer one's is `warn`. */
	const withSub = (scope: string) =>
		Effect.gen(function* () {
			const { h, configure } = yield* started();
			yield* Effect.promise(async () => {
				await mkdir(join(h.root, "sub/okf"), { recursive: true });
				await writeFile(join(h.root, "sub/okf/index.md"), '---\nokf_version: "0.3"\n---\n\n# I\n');
				await writeFile(join(h.root, "sub/okf/x.md"), DIRTY);
				await writeFile(join(h.root, "sub/a.md"), DIRTY);
				await writeFile(
					join(h.root, "sub/.okfit.toml"),
					`[bundle]\nprofile = "none"\n${RULES.replace("warn", "error")}${scope}`,
				);
			});
			const add = notify(h.client, "workspace/didChangeWorkspaceFolders", {
				event: { added: [{ uri: h.uriOf("sub"), name: "sub" }], removed: [] },
			});
			return { h, add, configure };
		});
	const nested = (scope: string) =>
		Effect.gen(function* () {
			const { h, add } = yield* withSub(scope);
			yield* add;
			return h;
		});
	const severityAt = (h: ServeHarness) => Effect.map(codesAt(h, "sub/a.md"), ([found]) => found?.severity);

	it.live("is linted by the outer project when the nearer one lints no files, whichever file was opened first", () =>
		Effect.gen(function* () {
			for (const first of [[], ["README.md"]]) {
				const h = yield* nested("");
				for (const file of first) {
					yield* h.open(file);
					yield* codesAt(h, file);
				}
				yield* h.open("sub/a.md");
				assert.strictEqual(yield* severityAt(h), 2);
			}
		}).pipe(Effect.scoped),
	);

	it.live("is linted by the nearer project when both lint it", () =>
		Effect.gen(function* () {
			for (const first of [[], ["README.md"]]) {
				const h = yield* nested(SCOPE);
				for (const file of first) {
					yield* h.open(file);
					yield* codesAt(h, file);
				}
				yield* h.open("sub/a.md");
				assert.strictEqual(yield* severityAt(h), 1);
			}
		}).pipe(Effect.scoped),
	);

	it.live("belongs to the bundle of a folder added after it was opened, and to no project any more", () =>
		Effect.gen(function* () {
			const { h, add, configure } = yield* withSub("");
			yield* h.open("sub/okf/x.md");
			assert.deepStrictEqual(
				(yield* codesAt(h, "sub/okf/x.md")).map(({ code, severity }) => [code, severity]),
				[[TRAILING, 2]],
			);
			yield* add;
			const isByBundle = (codes: ReadonlyArray<unknown>) => codes.some((code) => code !== TRAILING);
			yield* codesAt(h, "sub/okf/x.md", isByBundle);
			// The outer project's globs select the file still: a new config of it must not publish over the bundle's findings.
			yield* configure(`${SCOPE}\n[markdown.rules.line-length]\nline_length = 1\n`);
			yield* watched(h, ".okfit.toml");
			yield* Effect.sleep("500 millis");
			assert.deepStrictEqual(
				(yield* publishedFor(h, "sub/okf/x.md")).filter(
					({ diagnostics }) => !isByBundle(diagnostics.map(({ code }) => code)),
				),
				[],
			);
		}).pipe(Effect.scoped),
	);
});
