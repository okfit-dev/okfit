import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { CodeAction, LspDiagnostic } from "../../src/protocol/types.js";
import type { Published, ServeHarness } from "../utils/harness.js";
import { makeServeHarness, request } from "../utils/harness.js";
import type { SetHarness } from "../utils/setHarness.js";
import { makeSetHarnessWith } from "../utils/setHarness.js";
import { applyDocumentEdits, singleDocumentEdit } from "../utils/textEdits.js";

/**
 * The `Insert section "<Name>"` quick fix for `shape-section-missing`, over a real server: the diagnostics are the ones
 * it published. The shape is declared here, on a type no profile knows, so nothing depends on what a profile ships; the
 * last block is the exception, and is about the shapes `software-project` ships.
 */

/** The TOML of a type and its shape; `type` is a TOML key. */
const shapeOfType = (type: string): string => `
[types.${type}]
description = "Steps for a task."

[types.${type}.shape]
order = ["trigger", "steps", "end-state"]

[types.${type}.shape.sections.trigger]
heading = "Trigger"

[types.${type}.shape.sections.steps]
heading = "Steps"

[types.${type}.shape.sections.end-state]
heading = "End state"
`;

/** What a config adds inside its `[lint]` table to see the diagnostic: the fixture's default profile sets the key off. */
const MISSING_ON = 'shape_section_missing = "warn"\n';

const FILE = "okf/modules/play.md";
const DISABLED = { textDocument: { codeAction: { disabledSupport: true } } } as const;

const doc = (body: string, type = "Playbook"): string =>
	`---\ntype: ${type}\ntitle: Play\ndescription: A play.\n---\n\n${body}`;

const NO_STEPS = doc("# Play\n\n## Trigger\n\nA tag.\n\n## End state\n\nLive.\n");

const missingOf = (published: Published): ReadonlyArray<LspDiagnostic> =>
	published.diagnostics.filter(
		(entry) => entry.code === "shape-section-missing",
	) as unknown as ReadonlyArray<LspDiagnostic>;

const actionsFor = (
	h: Pick<ServeHarness | SetHarness, "client" | "uriOf">,
	diagnostics: ReadonlyArray<LspDiagnostic>,
	options: { readonly file?: string; readonly only?: ReadonlyArray<string> } = {},
) =>
	Effect.map(
		request<ReadonlyArray<CodeAction>>(h.client, "textDocument/codeAction", {
			textDocument: { uri: h.uriOf(options.file ?? FILE) },
			// A cursor in the body: no status or verify action is in the way.
			range: { start: { line: 6, character: 0 }, end: { line: 6, character: 0 } },
			context: { diagnostics, ...(options.only === undefined ? {} : { only: options.only }) },
		}),
		(actions) => actions.filter((action) => action.title.startsWith("Insert section")),
	);

/**
 * A server over a project whose config declares the shape, `text` open, with the missing-section diagnostics published.
 * The lint key is on; `config` is what the project's config gains after it.
 */
const opened = (text: string, clientCapabilities = {}, config = shapeOfType("Playbook")) =>
	Effect.gen(function* () {
		const h = yield* makeServeHarness({ clientCapabilities });
		yield* Effect.promise(() => appendFile(join(h.root, ".okfit.toml"), `${MISSING_ON}${config}`));
		yield* Effect.promise(() => writeFile(join(h.root, FILE), text, "utf8"));
		yield* h.initialize;
		yield* h.open(FILE, text);
		const published = yield* h.drainUntil((entry) => entry.uri === h.uriOf(FILE) && missingOf(entry).length > 0);
		return { h, uri: h.uriOf(FILE), diagnostics: missingOf(published) };
	});

/** The text each offered action leaves behind, by title. */
const resultsOf = (text: string, uri: string, actions: ReadonlyArray<CodeAction>) =>
	Object.fromEntries(actions.map((action) => [action.title, applyDocumentEdits(text, action.edit, uri)]));

const STEPS = 'Insert section "Steps"';
const END_STATE = 'Insert section "End state"';

describe("the Insert section quick fix", () => {
	it.live("puts an empty section after Trigger, in a versioned edit carrying its diagnostic", () =>
		Effect.gen(function* () {
			const { h, uri, diagnostics } = yield* opened(NO_STEPS);
			const [action, ...rest] = yield* actionsFor(h, diagnostics);
			assert.lengthOf(rest, 0);
			assert.strictEqual(action?.title, STEPS);
			assert.strictEqual(action.kind, "quickfix");
			assert.deepStrictEqual(action.diagnostics, [...diagnostics]);
			assert.isUndefined(action.disabled);
			assert.strictEqual(singleDocumentEdit(action.edit, uri).version, 1);
			assert.strictEqual(
				applyDocumentEdits(NO_STEPS, action.edit, uri),
				doc("# Play\n\n## Trigger\n\nA tag.\n\n## Steps\n\n## End state\n\nLive.\n"),
			);
		}).pipe(Effect.scoped),
	);

	// Each row: the document, then the text each offered action leaves.
	const rows: ReadonlyArray<readonly [string, string, Readonly<Record<string, string>>]> = [
		[
			"a section missing at the end",
			doc("# Play\n\n## Trigger\n\nA tag.\n\n## Steps\n\n1. Go.\n"),
			{ [END_STATE]: doc("# Play\n\n## Trigger\n\nA tag.\n\n## Steps\n\n1. Go.\n\n## End state\n") },
		],
		[
			"a file with no trailing newline, an astral character on its last line",
			doc("# Play\n\n## Trigger\n\nA tag.\n\n## Steps\n\n1. Go \u{1F680}\u{1F680}."),
			{ [END_STATE]: doc("# Play\n\n## Trigger\n\nA tag.\n\n## Steps\n\n1. Go \u{1F680}\u{1F680}.\n\n## End state") },
		],
		[
			"a CRLF file",
			NO_STEPS.replaceAll("\n", "\r\n"),
			{
				[STEPS]: doc("# Play\n\n## Trigger\n\nA tag.\n\n## Steps\n\n## End state\n\nLive.\n").replaceAll("\n", "\r\n"),
			},
		],
		[
			"two missing sections, one action each",
			doc("# Play\n\n## Trigger\n\nA tag.\n"),
			{
				[STEPS]: doc("# Play\n\n## Trigger\n\nA tag.\n\n## Steps\n"),
				[END_STATE]: doc("# Play\n\n## Trigger\n\nA tag.\n\n## End state\n"),
			},
		],
		[
			"a concept with no sections",
			doc("# Play\n\nProse.\n"),
			{
				'Insert section "Trigger"': doc("# Play\n\nProse.\n\n## Trigger\n"),
				[STEPS]: doc("# Play\n\nProse.\n\n## Steps\n"),
				[END_STATE]: doc("# Play\n\nProse.\n\n## End state\n"),
			},
		],
		[
			"a heading inside a code fence, which is no section and no place",
			doc("# Play\n\n## Trigger\n\n```md\n## Steps\n\n## End state\n```\n\n## End state\n\nLive.\n"),
			{
				[STEPS]: doc(
					"# Play\n\n## Trigger\n\n```md\n## Steps\n\n## End state\n```\n\n## Steps\n\n## End state\n\nLive.\n",
				),
			},
		],
		[
			"a buffer that starts with a BOM",
			`\uFEFF${NO_STEPS}`,
			{ [STEPS]: `\uFEFF${doc("# Play\n\n## Trigger\n\nA tag.\n\n## Steps\n\n## End state\n\nLive.\n")}` },
		],
	];
	for (const [name, text, expected] of rows) {
		it.live(`places the section in ${name}`, () =>
			Effect.gen(function* () {
				const { h, uri, diagnostics } = yield* opened(text);
				assert.deepStrictEqual(resultsOf(text, uri, yield* actionsFor(h, diagnostics)), expected);
			}).pipe(Effect.scoped),
		);
	}

	it.live("offers only the section a sent diagnostic is about, each action with its own diagnostic", () =>
		Effect.gen(function* () {
			const { h, diagnostics } = yield* opened(doc("# Play\n\n## Trigger\n\nA tag.\n"));
			const [steps, endState] = diagnostics;
			if (steps === undefined || endState === undefined) return assert.fail("expected two diagnostics");
			const both = yield* actionsFor(h, diagnostics);
			assert.deepStrictEqual(
				both.map((action) => [action.title, action.diagnostics]),
				[
					[STEPS, [steps]],
					[END_STATE, [endState]],
				],
			);
			const one = yield* actionsFor(h, [endState]);
			assert.deepStrictEqual(
				one.map((action) => action.title),
				[END_STATE],
			);
		}).pipe(Effect.scoped),
	);

	it.live("computes the edit from the buffer as it is now, with its version, when the text moved", () =>
		Effect.gen(function* () {
			const { h, uri, diagnostics } = yield* opened(NO_STEPS);
			const moved = NO_STEPS.replace("# Play\n", "# Play\n\nMore words,\n\non more lines.\n");
			yield* h.change(FILE, moved, 7);
			const [action] = yield* actionsFor(h, diagnostics);
			assert.strictEqual(singleDocumentEdit(action?.edit, uri).version, 7);
			assert.strictEqual(
				applyDocumentEdits(moved, action?.edit, uri),
				moved.replace("## End state", "## Steps\n\n## End state"),
			);
		}).pipe(Effect.scoped),
	);

	it.live("offers nothing once the buffer has the section, or its finding is another one", () =>
		Effect.gen(function* () {
			const { h, diagnostics } = yield* opened(NO_STEPS);
			yield* h.change(FILE, NO_STEPS.replace("## End state", "## Steps\n\n1. Go.\n\n## End state"), 2);
			assert.deepStrictEqual(yield* actionsFor(h, diagnostics), []);
			yield* h.change(FILE, NO_STEPS.replace("type: Playbook", "type: Module"), 3);
			assert.deepStrictEqual(yield* actionsFor(h, diagnostics), []);
			yield* h.change(FILE, NO_STEPS, 4);
			assert.lengthOf(yield* actionsFor(h, diagnostics), 1);
		}).pipe(Effect.scoped),
	);

	it.live("still offers the section when its heading at another depth came or went since the diagnostic", () =>
		Effect.gen(function* () {
			const deeper = NO_STEPS.replace("## End state", "### Steps\n\n1. Go.\n\n## End state");
			const typed = yield* opened(NO_STEPS);
			yield* typed.h.change(FILE, deeper, 2);
			assert.deepStrictEqual(resultsOf(deeper, typed.uri, yield* actionsFor(typed.h, typed.diagnostics)), {
				[STEPS]: deeper.replace("## End state", "## Steps\n\n## End state"),
			});
			const removed = yield* opened(deeper);
			assert.include(removed.diagnostics[0]?.message, "(found at depth 3)");
			yield* removed.h.change(FILE, NO_STEPS, 2);
			assert.deepStrictEqual(resultsOf(NO_STEPS, removed.uri, yield* actionsFor(removed.h, removed.diagnostics)), {
				[STEPS]: NO_STEPS.replace("## End state", "## Steps\n\n## End state"),
			});
		}).pipe(Effect.scoped),
	);

	it.live("offers nothing when the section has no place: the document ends in an unclosed HTML comment", () =>
		Effect.gen(function* () {
			const open = "# Play\n\n## Trigger\n\nA tag.\n\n## End state\n\n<!-- unfinished\n";
			const { h, uri, diagnostics } = yield* opened(doc(open.replace("## End state", "## Steps")), DISABLED);
			assert.lengthOf(diagnostics, 1);
			assert.deepStrictEqual(yield* actionsFor(h, diagnostics), []);
			// Control: the same comment, closed, leaves a place.
			const closed = doc(open.replace("## End state", "## Steps").replace("unfinished", "finished -->"));
			yield* h.change(FILE, closed, 2);
			assert.deepStrictEqual(resultsOf(closed, uri, yield* actionsFor(h, diagnostics)), {
				[END_STATE]: `${closed}\n## End state\n`,
			});
		}).pipe(Effect.scoped),
	);

	it.live("follows context.only and needs the diagnostic", () =>
		Effect.gen(function* () {
			const { h, diagnostics } = yield* opened(NO_STEPS);
			assert.lengthOf(yield* actionsFor(h, diagnostics, { only: ["quickfix"] }), 1);
			assert.deepStrictEqual(yield* actionsFor(h, diagnostics, { only: ["okfit.status"] }), []);
			assert.deepStrictEqual(yield* actionsFor(h, []), []);
		}).pipe(Effect.scoped),
	);
});

describe("the Insert section quick fix in a mounted bundle", () => {
	const RUNBOOK = doc("# Play\n\n## Trigger\n\nA tag.\n\n## End state\n\nLive.\n", "Runbook");

	/** The set served with `bundle`'s config declaring the shape and `<bundle>/play.md` open, its diagnostics published. */
	const mounted = (bundle: string, clientCapabilities = {}, type = "Runbook", text = RUNBOOK) =>
		Effect.gen(function* () {
			const file = `${bundle}/play.md`;
			const h = yield* makeSetHarnessWith({
				clientCapabilities,
				prepare: (root) =>
					Effect.promise(async () => {
						await appendFile(join(root, bundle, "okfit.toml"), shapeOfType(type));
						await writeFile(join(root, file), text, "utf8");
					}),
			});
			yield* h.open(file);
			const published = yield* h.drainUntil((entry) => entry.uri === h.uriOf(file) && missingOf(entry).length > 0);
			return { h, file, diagnostics: missingOf(published) };
		});

	it.live("is disabled with the read-only reason, and without disabledSupport is not offered", () =>
		Effect.gen(function* () {
			const { h, file, diagnostics } = yield* mounted("mounts/knowledge/infra", DISABLED);
			const actions = yield* actionsFor(h, diagnostics, { file });
			assert.deepStrictEqual(
				actions.map((action) => [action.title, action.kind, action.edit, action.command, action.diagnostics]),
				[[STEPS, "quickfix", undefined, undefined, [...diagnostics]]],
			);
			assert.include(actions[0]?.disabled?.reason ?? "", "read-only");
			const plain = yield* mounted("mounts/knowledge/infra");
			assert.deepStrictEqual(yield* actionsFor(plain.h, plain.diagnostics, { file }), []);
		}).pipe(Effect.scoped),
	);

	it.live("is offered with its edit in a read-write one", () =>
		Effect.gen(function* () {
			const { h, file, diagnostics } = yield* mounted("mounts/notes/api", DISABLED);
			assert.deepStrictEqual(resultsOf(RUNBOOK, h.uriOf(file), yield* actionsFor(h, diagnostics, { file })), {
				[STEPS]: RUNBOOK.replace("## End state", "## Steps\n\n## End state"),
			});
		}).pipe(Effect.scoped),
	);

	it.live("knows its diagnostic when the published message is a cleaned one: a type name with a bidi override", () =>
		Effect.gen(function* () {
			const name = "Run\\u202Ebook";
			const { h, file, diagnostics } = yield* mounted(
				"mounts/notes/api",
				{},
				`"${name}"`,
				RUNBOOK.replace("type: Runbook", `type: "${name}"`),
			);
			assert.notInclude(diagnostics[0]?.message ?? "", "\u202E");
			assert.deepStrictEqual(
				(yield* actionsFor(h, diagnostics, { file })).map((action) => action.title),
				[STEPS],
			);
		}).pipe(Effect.scoped),
	);
});

describe("the Insert section quick fix for a shape software-project ships", () => {
	it.live("needs only the lint key: the project declares no shape and no profile", () =>
		Effect.gen(function* () {
			// "End state" is an alias the profile's Runbook shape gives "Observable end state", so only Steps is missing.
			const runbook = NO_STEPS.replace("type: Playbook", "type: Runbook");
			const { h, uri, diagnostics } = yield* opened(runbook, {}, "");
			assert.deepStrictEqual(
				diagnostics.map((entry) => entry.message),
				['Type "Runbook" requires a section "Steps"'],
			);
			assert.deepStrictEqual(resultsOf(runbook, uri, yield* actionsFor(h, diagnostics)), {
				[STEPS]: runbook.replace("## End state", "## Steps\n\n## End state"),
			});
		}).pipe(Effect.scoped),
	);

	it.live("adds a section under the profile's own heading, not an alias", () =>
		Effect.gen(function* () {
			const decision = doc("# Play\n\n## Context\n\nA.\n\n## Decision\n\nB.\n\n## Consequences\n\nC.\n", "Decision");
			const { h, uri, diagnostics } = yield* opened(decision, {}, "");
			assert.deepStrictEqual(resultsOf(decision, uri, yield* actionsFor(h, diagnostics)), {
				'Insert section "Alternatives rejected"': decision.replace(
					"## Consequences",
					"## Alternatives rejected\n\n## Consequences",
				),
			});
		}).pipe(Effect.scoped),
	);
});
