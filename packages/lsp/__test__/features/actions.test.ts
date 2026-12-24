import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { GitFixture } from "@effected/git/testing";
import { Effect } from "effect";
import { describeFailure } from "../../src/features/edits.js";
import type { CodeAction, CodeActionParams, LspDiagnostic, Range } from "../../src/protocol/types.js";
import { withBinding } from "../utils/digest.js";
import type { ServeHarness } from "../utils/harness.js";
import { makeServeHarness, request } from "../utils/harness.js";
import {
	identityReads,
	testPlatform,
	testPlatformCountingIdentity,
	testPlatformWithIdentity,
} from "../utils/platform.js";
import { applyDocumentEdits, applyTextEdit, documentVersion, singleDocumentEdit } from "../utils/textEdits.js";

/**
 * `registerCodeActions`, task 3 of the LSP-actions plan. Against a full
 * `serve()` harness (`makeServeHarness`) rather than a fake transport: the
 * `status-missing` case needs a real `RenderedDiagnostic` off a real publish,
 * not a hand-built stand-in. `it.live`, matching `server.test.ts`'s own
 * classification -- the harness's scheduler runs on real elapsed time, not
 * the virtual clock.
 */

const identityPlatform = testPlatformWithIdentity();
const noIdentityPlatform = testPlatform();

/** `"human:fixture-author"`, `testPlatformWithIdentity`'s resolved actor (email local part). */
const FIXTURE_ACTOR = "human:fixture-author";

const GENERATED = `generated:\n  by: "${FIXTURE_ACTOR}"\n  at: "2026-01-01T00:00:00Z"`;

const STABLE_SOURCE = `---
type: Module
title: Stable Concept
description: A concept with no status field, defaulting to stable.
${GENERATED}
---

# Stable Concept

Used only by \`registerCodeActions\`'s own tests.
`;

const DRAFT_SOURCE = `---
type: Module
title: Draft Concept
description: A draft concept.
status: draft
${GENERATED}
---

# Draft Concept
`;

const DEPRECATED_SOURCE = DRAFT_SOURCE.replace("status: draft", "status: deprecated").replaceAll("Draft", "Deprecated");

/** `Derivation.contentDigest` of ALREADY_VERIFIED_SOURCE's authored frontmatter and body (the bookkeeping keys are excluded). */
const VERIFIED_CONTENT = "e204c9c4ef935430";

const ALREADY_VERIFIED_SOURCE = `---
type: Module
title: Verified Concept
description: Already verified by the fixture actor.
status: stable
verified:
  - by: "${FIXTURE_ACTOR}"
    at: "2026-01-01T00:00:00Z"
x-okfit-integrity:
  verified:
    by: "${FIXTURE_ACTOR}"
    at: "2026-01-01T00:00:00Z"
    content: ${VERIFIED_CONTENT}
${GENERATED}
---

# Verified Concept
`;

/** A top-level flow mapping: `locateTopLevelScalar` reports `"flow-mapping"`, so no status edit exists. */
const FLOW_SOURCE = `---
{type: Module, title: Flow Concept, description: "Flow-mapping frontmatter.", generated: {by: "${FIXTURE_ACTOR}", at: "2026-01-01T00:00:00Z"}}
---

# Flow Concept
`;

/** A leading BOM: every offset `FrontmatterEdits` returns is a whole-file offset into the BOM'd source, which is the editor's buffer. */
const BOM_SOURCE = `﻿---
type: Module
title: Bom Concept
description: A concept whose on-disk bytes open with a UTF-8 BOM.
${GENERATED}
---

# Bom Concept
`;

/** Line 0, character 0: inside every fixture's frontmatter (the opening fence). */
const FRONTMATTER: Range = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };

/** A position inside every fixture's body, well past the closing fence. */
const BODY: Range = { start: { line: 9, character: 0 }, end: { line: 9, character: 0 } };

const requestCodeAction = (
	client: Parameters<typeof request>[0],
	uri: string,
	options: {
		readonly range?: Range;
		readonly diagnostics?: ReadonlyArray<LspDiagnostic>;
		readonly only?: ReadonlyArray<string>;
	} = {},
) =>
	request<ReadonlyArray<CodeAction>>(client, "textDocument/codeAction", {
		textDocument: { uri },
		range: options.range ?? FRONTMATTER,
		context: {
			diagnostics: [...(options.diagnostics ?? [])],
			...(options.only === undefined ? {} : { only: [...options.only] }),
		},
	} satisfies CodeActionParams);

const titleOf = (action: CodeAction): string => action.title;

/** `action`'s one versioned document change for `uri`. */
const changeOf = (action: CodeAction, uri: string) => singleDocumentEdit(action.edit, uri);

/** `[title, kind, isPreferred]` per action, in order: the whole observable action set at a glance. */
const shapeOf = (actions: ReadonlyArray<CodeAction>) =>
	actions.map((action) => [action.title, action.kind, action.isPreferred === true] as const);

/** Opens `relative` (written with `source` first) and waits for its first publish. */
const openConcept = (h: ServeHarness, relative: string, source: string) =>
	Effect.gen(function* () {
		yield* Effect.promise(() => writeFile(join(h.root, relative), source, "utf8"));
		yield* h.initialize;
		yield* h.open(relative);
		yield* h.nextPublish();
		return h.uriOf(relative);
	});

const ARCHIVED_SOURCE = DRAFT_SOURCE.replace("status: draft", "status: archived").replaceAll("Draft", "Archived");
const NUMBER_SOURCE = DRAFT_SOURCE.replace("status: draft", "status: 5").replaceAll("Draft", "Number");

describe("registerCodeActions on a status outside the vocabulary (OKF 0.3 5.4, R11)", () => {
	it.live("offers exactly the three `Set status` actions and no verify action, for a string and a number", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			yield* h.initialize;
			for (const [name, source] of [
				["archived", ARCHIVED_SOURCE],
				["number", NUMBER_SOURCE],
			] as const) {
				yield* Effect.promise(() => writeFile(join(h.root, `okf/modules/${name}.md`), source, "utf8"));
			}
			const uris: Array<string> = [];
			for (const name of ["archived", "number"]) {
				yield* h.open(`okf/modules/${name}.md`);
				yield* h.nextPublish();
				uris.push(h.uriOf(`okf/modules/${name}.md`));
			}
			for (const uri of uris) {
				const actions = yield* requestCodeAction(h.client, uri);
				assert.deepStrictEqual(actions.map(titleOf), [
					"Set status: draft",
					"Set status: stable",
					"Set status: deprecated",
				]);
			}
		}).pipe(Effect.scoped),
	);

	it.live("control: a concept with status stable offers `Mark verified by <actor>`", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			const uri = yield* openConcept(
				h,
				"okf/modules/stable.md",
				DRAFT_SOURCE.replace("status: draft", "status: stable").replaceAll("Draft", "Stable"),
			);
			const actions = yield* requestCodeAction(h.client, uri);
			assert.isTrue(actions.some((action) => action.title === "Mark verified by human:fixture-author"));
		}).pipe(Effect.scoped),
	);
});

describe("registerCodeActions on a concept last changed in the future (OKF 0.3 5.3, R33)", () => {
	it.live("offers no verify action, while a concept changed in the past still does (control)", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			const stable = DRAFT_SOURCE.replace("status: draft", "status: stable").replaceAll("Draft", "Stable");
			const future = yield* openConcept(
				h,
				"okf/modules/future.md",
				stable.replace(/at: "[^"]*"/, 'at: "2999-01-01T00:00:00Z"'),
			);
			const refused = yield* requestCodeAction(h.client, future);
			assert.isFalse(refused.some((action) => action.title.startsWith("Mark verified")));
			assert.isTrue(refused.some((action) => action.title.startsWith("Set status")));
			const past = yield* openConcept(h, "okf/modules/past.md", stable);
			const offered = yield* requestCodeAction(h.client, past);
			assert.isTrue(offered.some((action) => action.title === "Mark verified by human:fixture-author"));
		}).pipe(Effect.scoped),
	);
});

describe("registerCodeActions", () => {
	it.live(
		"a concept with no explicit status offers all three statuses and `Mark verified by <actor>`, each a versioned edit (positive control for the verify action)",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness({ platform: identityPlatform });
				const uri = yield* openConcept(h, "okf/modules/stable.md", STABLE_SOURCE);
				const actions = yield* requestCodeAction(h.client, uri);

				assert.deepStrictEqual(shapeOf(actions), [
					["Set status: draft", "okfit.status", false],
					["Set status: stable", "okfit.status", false],
					["Set status: deprecated", "okfit.status", false],
					["Mark verified by human:fixture-author", "okfit.verify", false],
				]);
				for (const action of actions) assert.strictEqual(changeOf(action, uri).version, 1);

				const stable = changeOf(actions[1] as CodeAction, uri);
				assert.strictEqual(
					applyTextEdit(STABLE_SOURCE, stable.edit),
					STABLE_SOURCE.replace("title: Stable Concept\n", "title: Stable Concept\nstatus: stable\n"),
				);
				const verify = changeOf(actions[3] as CodeAction, uri);
				assert.include(applyTextEdit(STABLE_SOURCE, verify.edit), FIXTURE_ACTOR);
			}).pipe(Effect.scoped),
	);

	it.live("git identity absent: the three status actions, no `Mark verified` (the default case)", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: noIdentityPlatform });
			const uri = yield* openConcept(h, "okf/modules/stable.md", STABLE_SOURCE);
			const actions = yield* requestCodeAction(h.client, uri);
			assert.deepStrictEqual(actions.map(titleOf), [
				"Set status: draft",
				"Set status: stable",
				"Set status: deprecated",
			]);
		}).pipe(Effect.scoped),
	);

	it.live("a draft concept offers `stable`/`deprecated`, never `Mark verified`", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			const uri = yield* openConcept(h, "okf/modules/draft.md", DRAFT_SOURCE);
			const actions = yield* requestCodeAction(h.client, uri);
			assert.deepStrictEqual(actions.map(titleOf), [
				"Set status: stable",
				"Set status: deprecated",
				"Mark verified by human:fixture-author and set status: stable",
			]);
			assert.isFalse(actions.some((action) => action.title === "Mark verified by human:fixture-author"));
		}).pipe(Effect.scoped),
	);

	it.live("a draft concept's combined action sets `status: stable` before `verified:` in one versioned edit", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			const uri = yield* openConcept(h, "okf/modules/draft.md", DRAFT_SOURCE);
			const actions = yield* requestCodeAction(h.client, uri);
			const combined = actions.find((action) => action.title.endsWith("and set status: stable")) as CodeAction;
			assert.strictEqual(combined.kind, "okfit.verify");
			const version = documentVersion(combined.edit);
			assert.strictEqual(version, 1);
			const out = applyDocumentEdits(DRAFT_SOURCE, combined.edit, uri);
			assert.include(out, "status: stable\n");
			assert.notInclude(out, "status: draft");
			assert.include(out, `verified:\n  - by: ${FIXTURE_ACTOR}\n`);
		}).pipe(Effect.scoped),
	);

	it.live("the combined action is not offered on stable, deprecated, no-status or already-verified concepts", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			for (const [name, source] of [
				["stable.md", STABLE_SOURCE],
				["deprecated.md", DEPRECATED_SOURCE],
				["verified.md", ALREADY_VERIFIED_SOURCE],
			] as const) {
				yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", name), source, "utf8"));
			}
			yield* h.initialize;
			for (const name of ["stable.md", "deprecated.md", "verified.md"]) {
				yield* h.open(`okf/modules/${name}`);
				yield* h.nextPublish();
				const actions = yield* requestCodeAction(h.client, h.uriOf(`okf/modules/${name}`));
				assert.isFalse(actions.some((action) => action.title.includes("and set status: stable")));
			}
		}).pipe(Effect.scoped),
	);

	it.live("a draft already verified by the actor is not offered the combined action", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			const source = ALREADY_VERIFIED_SOURCE.replace("status: stable", "status: draft");
			const uri = yield* openConcept(h, "okf/modules/verified.md", source);
			const actions = yield* requestCodeAction(h.client, uri);
			assert.isFalse(actions.some((action) => action.title.includes("and set status: stable")));
		}).pipe(Effect.scoped),
	);

	it.live("a human outside a non-empty [actors].humans is offered no `Mark verified` or `Re-verify as`", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			yield* Effect.promise(() =>
				appendFile(join(h.root, ".okfit.toml"), '\n[actors]\nhumans = ["human:grace"]\n', "utf8"),
			);
			for (const [name, source] of [
				["stable.md", STABLE_SOURCE],
				["draft.md", DRAFT_SOURCE],
				["verified.md", ALREADY_VERIFIED_SOURCE],
			] as const) {
				yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", name), source, "utf8"));
			}
			yield* h.initialize;
			for (const name of ["stable.md", "draft.md", "verified.md"]) {
				yield* h.open(`okf/modules/${name}`);
				yield* h.nextPublish();
				const actions = yield* requestCodeAction(h.client, h.uriOf(`okf/modules/${name}`));
				assert.isFalse(actions.some((action) => action.title.startsWith("Mark verified")));
				assert.isFalse(actions.some((action) => action.title.startsWith("Re-verify as")));
			}
		}).pipe(Effect.scoped),
	);

	it.live("a deprecated concept offers `draft`/`stable`, never `Mark verified`", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			const uri = yield* openConcept(h, "okf/modules/deprecated.md", DEPRECATED_SOURCE);
			const actions = yield* requestCodeAction(h.client, uri);
			assert.deepStrictEqual(actions.map(titleOf), ["Set status: draft", "Set status: stable"]);
		}).pipe(Effect.scoped),
	);

	it.live("a drifted verification (no binding) is offered `Mark verified` again", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			const unbound = ALREADY_VERIFIED_SOURCE.replace(/x-okfit-integrity:\n {2}verified:\n(?: {4}.*\n){3}/u, "");
			assert.notInclude(unbound, "x-okfit-integrity:");
			const uri = yield* openConcept(h, "okf/modules/verified.md", unbound);
			const actions = yield* requestCodeAction(h.client, uri);
			assert.include(actions.map(titleOf), `Mark verified by ${FIXTURE_ACTOR}`);
			const verify = actions.find((action) => action.title.startsWith("Mark verified"));
			const out = applyDocumentEdits(unbound, (verify as CodeAction).edit, uri);
			assert.include(out, `x-okfit-integrity:\n  verified:\n    by: ${FIXTURE_ACTOR}\n`);
		}).pipe(Effect.scoped),
	);

	it.live("a concept already verified by the resolved actor offers no `Mark verified` action", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			const uri = yield* openConcept(h, "okf/modules/verified.md", ALREADY_VERIFIED_SOURCE);
			const actions = yield* requestCodeAction(h.client, uri);
			assert.deepStrictEqual(actions.map(titleOf), ["Set status: draft", "Set status: deprecated"]);
		}).pipe(Effect.scoped),
	);

	it.live(
		"a `status-missing` diagnostic: quick fixes `draft` (preferred) and `stable` anywhere, plus `deprecated` as a status action in the frontmatter",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness({ platform: noIdentityPlatform });
				yield* Effect.promise(() =>
					writeFile(
						join(h.root, ".okfit.toml"),
						'[lint]\ngenerated_at_drift = "off"\nstatus_missing = "warn"\n',
						"utf8",
					),
				);
				yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "stable.md"), STABLE_SOURCE, "utf8"));
				yield* h.initialize;
				yield* h.open("okf/modules/stable.md");
				const published = yield* h.drainUntil((entry) => entry.uri === h.uriOf("okf/modules/stable.md"));
				const statusMissing = published.diagnostics.find((entry) => entry.code === "status-missing");
				assert.isDefined(statusMissing);
				assert.strictEqual(
					(statusMissing as { readonly data?: { readonly source?: string } }).data?.source,
					"core.lint",
				);
				const diagnostics = [statusMissing as unknown as LspDiagnostic];
				const uri = h.uriOf("okf/modules/stable.md");

				const inFrontmatter = yield* requestCodeAction(h.client, uri, { diagnostics });
				assert.deepStrictEqual(shapeOf(inFrontmatter), [
					["Set status: draft", "quickfix", true],
					["Set status: stable", "quickfix", false],
					["Set status: deprecated", "okfit.status", false],
					["Suppress status-missing in this file", "quickfix", false],
				]);
				for (const action of inFrontmatter.slice(0, 2)) assert.deepStrictEqual(action.diagnostics, diagnostics);

				const inBody = yield* requestCodeAction(h.client, uri, { diagnostics, range: BODY });
				assert.deepStrictEqual(shapeOf(inBody), [
					["Set status: draft", "quickfix", true],
					["Set status: stable", "quickfix", false],
					["Suppress status-missing in this file", "quickfix", false],
				]);
			}).pipe(Effect.scoped),
	);

	it.live(
		"a body-range request with no diagnostics answers `[]`; `context.only` naming a kind offers it anywhere (frontmatter-range positive control above)",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness({ platform: identityPlatform });
				const uri = yield* openConcept(h, "okf/modules/stable.md", STABLE_SOURCE);

				assert.deepStrictEqual(yield* requestCodeAction(h.client, uri, { range: BODY }), []);
				assert.deepStrictEqual(
					(yield* requestCodeAction(h.client, uri, { range: BODY, only: ["okfit.verify"] })).map(titleOf),
					["Mark verified by human:fixture-author"],
				);
				assert.deepStrictEqual(
					(yield* requestCodeAction(h.client, uri, { range: BODY, only: ["okfit"] })).map(titleOf),
					[
						"Set status: draft",
						"Set status: stable",
						"Set status: deprecated",
						"Mark verified by human:fixture-author",
					],
				);
				assert.deepStrictEqual(yield* requestCodeAction(h.client, uri, { only: ["quickfix"] }), []);
			}).pipe(Effect.scoped),
	);

	it.live(
		"the human actor is resolved once for the first frontmatter request, cached after, and never for a body request",
		() =>
			Effect.gen(function* () {
				const recorder = GitFixture.recorder();
				const h = yield* makeServeHarness({ platform: testPlatformCountingIdentity(recorder) });
				const uri = yield* openConcept(h, "okf/modules/stable.md", STABLE_SOURCE);
				const before = identityReads(recorder);

				yield* requestCodeAction(h.client, uri, { range: BODY });
				assert.strictEqual(identityReads(recorder) - before, 0);
				const first = yield* requestCodeAction(h.client, uri);
				assert.isTrue(first.some((action) => action.kind === "okfit.verify"));
				assert.strictEqual(identityReads(recorder) - before, 1);
				yield* requestCodeAction(h.client, uri);
				assert.strictEqual(identityReads(recorder) - before, 1);
			}).pipe(Effect.scoped),
	);

	it.live(
		"a buffer changed within the debounce window: edits are computed against the new text and carry its version",
		() =>
			Effect.gen(function* () {
				// A debounce far longer than the test: the change below is never revalidated, so the session's
				// snapshot still holds the opened text while the buffer has moved on.
				const h = yield* makeServeHarness({ platform: identityPlatform, delay: "400 millis" });
				const uri = yield* openConcept(h, "okf/modules/stable.md", STABLE_SOURCE);

				// One new line above `title:` (shifting the status insert down a line) and a `verified` entry
				// by the resolved actor (which the stale snapshot does not have).
				const changed = yield* withBinding(
					STABLE_SOURCE.replace(
						"type: Module\n",
						`type: Module\nresource: stable.md\nverified:\n  - by: "${FIXTURE_ACTOR}"\n    at: "2026-01-01T00:00:00Z"\n`,
					),
					FIXTURE_ACTOR,
					"2026-01-01T00:00:00Z",
				);
				yield* h.change("okf/modules/stable.md", changed, 2);
				yield* Effect.sleep("50 millis");

				const actions = yield* requestCodeAction(h.client, uri);
				assert.deepStrictEqual(actions.map(titleOf), [
					"Set status: draft",
					"Set status: stable",
					"Set status: deprecated",
				]);
				const draft = changeOf(actions[0] as CodeAction, uri);
				assert.strictEqual(draft.version, 2);
				assert.strictEqual(
					applyTextEdit(changed, draft.edit),
					changed.replace("title: Stable Concept\n", "title: Stable Concept\nstatus: draft\n"),
				);
			}).pipe(Effect.scoped),
	);

	it.live(
		"an unrevalidated buffer is hit-tested against its own text: a frontmatter line that exists only in the buffer offers the actions",
		() =>
			Effect.gen(function* () {
				// A debounce far longer than the test: the session's loaded document keeps the opened text, whose frontmatter
				// ends at line 7, while the buffer's frontmatter now runs to line 27.
				const h = yield* makeServeHarness({ platform: identityPlatform, delay: "400 millis" });
				const uri = yield* openConcept(h, "okf/modules/stable.md", STABLE_SOURCE);
				const changed = STABLE_SOURCE.replace("type: Module\n", `type: Module\n${"#\n".repeat(20)}`);
				yield* h.change("okf/modules/stable.md", changed, 2);
				yield* Effect.sleep("50 millis");

				// Line 12 is a comment inside the buffer's frontmatter; the loaded document has no such line, and the offset
				// that ends its own frontmatter block maps to a line well before it.
				const inBuffer: Range = { start: { line: 12, character: 0 }, end: { line: 12, character: 0 } };
				assert.strictEqual(changed.split("\n")[12], "#");
				const actions = yield* requestCodeAction(h.client, uri, { range: inBuffer });
				assert.deepStrictEqual(actions.map(titleOf), [
					"Set status: draft",
					"Set status: stable",
					"Set status: deprecated",
					`Mark verified by ${FIXTURE_ACTOR}`,
				]);
				const draft = changeOf(actions[0] as CodeAction, uri);
				assert.strictEqual(draft.version, 2);
				const after = changed.split("\n").findIndex((line) => line.startsWith("title:")) + 1;
				assert.deepStrictEqual(draft.edit.range, {
					start: { line: after, character: 0 },
					end: { line: after, character: 0 },
				});
				assert.strictEqual(
					applyTextEdit(changed, draft.edit),
					changed.replace("title: Stable Concept\n", "title: Stable Concept\nstatus: draft\n"),
				);

				// Line 29 is body text in the buffer, so the same request there offers nothing (positive control above).
				const body: Range = { start: { line: 29, character: 0 }, end: { line: 29, character: 0 } };
				assert.deepStrictEqual(yield* requestCodeAction(h.client, uri, { range: body }), []);
			}).pipe(Effect.scoped),
	);

	it.live("a non-concept file under the folder answers `[]` (positive control above)", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: noIdentityPlatform });
			yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "notes.txt"), "not a concept\n", "utf8"));
			yield* h.initialize;
			yield* h.open("okf/modules/notes.txt");

			const uri = h.uriOf("okf/modules/notes.txt");
			const actions = yield* requestCodeAction(h.client, uri);
			assert.deepStrictEqual(actions, []);
		}).pipe(Effect.scoped),
	);

	it.live(
		"a flow-mapping frontmatter concept: status actions absent, no error (`Mark verified` is a separate locator -- positive control above)",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness({ platform: noIdentityPlatform });
				const uri = yield* openConcept(h, "okf/modules/flow.md", FLOW_SOURCE);
				const actions = yield* requestCodeAction(h.client, uri);
				assert.deepStrictEqual(
					actions.filter((action) => action.title.startsWith("Set status:")),
					[],
				);
			}).pipe(Effect.scoped),
	);

	for (const [eolName, eol] of [
		["LF", "\n"],
		["CRLF", "\r\n"],
	] as const) {
		it.live(
			`a leading BOM (${eolName}): the buffer is a concept, every status action is offered, and applying one keeps the BOM`,
			() =>
				Effect.gen(function* () {
					const h = yield* makeServeHarness({ platform: noIdentityPlatform });
					const source = BOM_SOURCE.replaceAll("\n", eol);
					const uri = yield* openConcept(h, "okf/modules/bom.md", source);
					// Line 0, character 1: just after the BOM, where the opening fence starts in the editor.
					const actions = yield* requestCodeAction(h.client, uri, {
						range: { start: { line: 0, character: 1 }, end: { line: 0, character: 1 } },
					});
					assert.deepStrictEqual(actions.map(titleOf), [
						"Set status: draft",
						"Set status: stable",
						"Set status: deprecated",
					]);
					const draft = changeOf(actions[0] as CodeAction, uri);
					const applied = applyTextEdit(source, draft.edit);
					assert.isTrue(applied.startsWith("\uFEFF"));
					assert.include(applied, `status: draft${eol}`);
					// no edit the server sends covers the BOM.
					for (const action of actions) {
						const { edit } = changeOf(action, uri);
						assert.isTrue(edit.range.start.line > 0 || edit.range.start.character >= 1);
					}
					// a request range on the BOM itself still intersects the frontmatter block.
					const onBom = yield* requestCodeAction(h.client, uri, {
						range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
					});
					assert.strictEqual(onBom.length, actions.length);
					// a collapsed request at 0:0, the cursor at the very start of a raw-text BOM file, is inside the block too.
					const collapsed = yield* requestCodeAction(h.client, uri, { range: FRONTMATTER });
					assert.deepStrictEqual(collapsed.map(titleOf), actions.map(titleOf));
				}).pipe(Effect.scoped),
		);
	}

	it.live(
		"a `verified-drift` diagnostic: a preferred `Re-verify as <actor>` quick fix, and applying it clears the drift",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness({ platform: identityPlatform });
				const drifted = ALREADY_VERIFIED_SOURCE.replace(
					"Verified Concept\ndescription",
					"Altered Concept\ndescription",
				);
				assert.notStrictEqual(drifted, ALREADY_VERIFIED_SOURCE);
				yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "verified.md"), drifted, "utf8"));
				yield* h.initialize;
				yield* h.open("okf/modules/verified.md");
				const uri = h.uriOf("okf/modules/verified.md");
				const published = yield* h.drainUntil((entry) => entry.uri === uri);
				const drift = published.diagnostics.find((entry) => entry.code === "verified-drift");
				assert.isDefined(drift);
				const diagnostics = [drift as unknown as LspDiagnostic];

				const actions = yield* requestCodeAction(h.client, uri, { diagnostics });
				const reverify = actions.find((action) => action.title === `Re-verify as ${FIXTURE_ACTOR}`);
				assert.isDefined(reverify);
				assert.strictEqual((reverify as CodeAction).kind, "quickfix");
				assert.isTrue((reverify as CodeAction).isPreferred);

				// Control: without the diagnostic there is no Re-verify action.
				const without = yield* requestCodeAction(h.client, uri);
				assert.isFalse(without.some((action) => action.title.startsWith("Re-verify")));

				const fixed = applyDocumentEdits(drifted, (reverify as CodeAction).edit, uri);
				yield* h.change("okf/modules/verified.md", fixed, 2);
				const after = yield* h.drainUntil(
					(entry) => entry.uri === uri && !entry.diagnostics.some((d) => d.code === "verified-drift"),
				);
				assert.isFalse(after.diagnostics.some((d) => d.code === "verified-drift"));
			}).pipe(Effect.scoped),
	);

	it.live("a drifted concept offers Re-verify as the quick fix and no duplicate Mark verified action", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			const drifted = ALREADY_VERIFIED_SOURCE.replace("Verified Concept\ndescription", "Altered Concept\ndescription");
			const uri = yield* openConcept(h, "okf/modules/verified.md", drifted);
			const fake = {
				range: FRONTMATTER,
				message: "drift",
				code: "verified-drift",
				data: { source: "core.lint" },
			} as unknown as LspDiagnostic;
			const withDiagnostic = yield* requestCodeAction(h.client, uri, { diagnostics: [fake] });
			assert.isTrue(withDiagnostic.some((action) => action.title.startsWith("Re-verify")));
			assert.isFalse(withDiagnostic.some((action) => action.title.startsWith("Mark verified by")));
			// Control: with the lint off (no diagnostic) Mark verified is still offered.
			const without = yield* requestCodeAction(h.client, uri);
			assert.isTrue(without.some((action) => action.title.startsWith("Mark verified by")));
		}).pipe(Effect.scoped),
	);

	it.live("a draft concept with a `verified-drift` diagnostic gets no Re-verify action", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			const source = ALREADY_VERIFIED_SOURCE.replace("status: stable", "status: draft").replace(
				"Verified Concept\ndescription",
				"Altered Concept\ndescription",
			);
			const uri = yield* openConcept(h, "okf/modules/verified.md", source);
			const fake = {
				range: FRONTMATTER,
				message: "drift",
				code: "verified-drift",
				data: { source: "core.lint" },
			} as unknown as LspDiagnostic;
			const actions = yield* requestCodeAction(h.client, uri, { diagnostics: [fake] });
			assert.isFalse(actions.some((action) => action.title.startsWith("Re-verify")));
		}).pipe(Effect.scoped),
	);
});

describe("registerCodeActions says why it offers no verify action (#473)", () => {
	const DISABLED_SUPPORT = { textDocument: { codeAction: { disabledSupport: true } } } as const;
	const FUTURE_AT = "2999-01-01T00:00:00Z";
	const futureReason = describeFailure({ _tag: "NotCurrent", generatedAt: FUTURE_AT, kind: "future" });
	const stableSource = DRAFT_SOURCE.replace("status: draft", "status: stable").replaceAll("Draft", "Stable");
	const inFuture = (source: string) => source.replace(/at: "[^"]*"/, `at: "${FUTURE_AT}"`);

	it.live("an unknown status gets a disabled Mark verified that says why (#473)", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform, clientCapabilities: DISABLED_SUPPORT });
			const uri = yield* openConcept(h, "okf/modules/archived.md", ARCHIVED_SOURCE);
			const actions = yield* requestCodeAction(h.client, uri);
			assert.deepStrictEqual(actions.map(titleOf), [
				"Set status: draft",
				"Set status: stable",
				"Set status: deprecated",
				"Mark verified by human:fixture-author",
			]);
			const disabled = actions.filter((action) => action.disabled !== undefined);
			assert.strictEqual(disabled.length, 1);
			assert.deepStrictEqual(disabled[0], {
				title: "Mark verified by human:fixture-author",
				kind: "okfit.verify",
				disabled: {
					reason:
						'the status "archived" is not draft, stable or deprecated; set the status first, as okfit verify refuses it',
				},
			});
			assert.isUndefined(disabled[0]?.edit);
			assert.isUndefined(disabled[0]?.command);
		}).pipe(Effect.scoped),
	);

	it.live("a future generated.at gets a disabled Mark verified that names okfit sync", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform, clientCapabilities: DISABLED_SUPPORT });
			const uri = yield* openConcept(h, "okf/modules/future.md", inFuture(stableSource));
			const actions = yield* requestCodeAction(h.client, uri);
			const verify = actions.filter((action) => action.kind === "okfit.verify");
			assert.deepStrictEqual(verify, [
				{ title: "Mark verified by human:fixture-author", kind: "okfit.verify", disabled: { reason: futureReason } },
			]);
			assert.include(futureReason, "okfit sync");
			assert.include(futureReason, FUTURE_AT);
		}).pipe(Effect.scoped),
	);

	it.live("a draft with a future stamp gets the disabled combined action", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform, clientCapabilities: DISABLED_SUPPORT });
			const uri = yield* openConcept(h, "okf/modules/futuredraft.md", inFuture(DRAFT_SOURCE));
			const actions = yield* requestCodeAction(h.client, uri);
			assert.deepStrictEqual(
				actions.filter((action) => action.kind === "okfit.verify"),
				[
					{
						title: "Mark verified by human:fixture-author and set status: stable",
						kind: "okfit.verify",
						disabled: { reason: futureReason },
					},
				],
			);
		}).pipe(Effect.scoped),
	);

	it.live("control: a past stamp is offered enabled, with an edit and no disabled", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform, clientCapabilities: DISABLED_SUPPORT });
			const uri = yield* openConcept(h, "okf/modules/past.md", stableSource);
			const actions = yield* requestCodeAction(h.client, uri);
			const verify = actions.filter((action) => action.kind === "okfit.verify");
			assert.strictEqual(verify.length, 1);
			assert.isDefined(verify[0]?.edit);
			assert.isUndefined(verify[0]?.disabled);
			assert.isTrue(actions.every((action) => action.disabled === undefined));
		}).pipe(Effect.scoped),
	);

	it.live("an already-verified concept still omits the action with disabledSupport (no enabled, no disabled)", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform, clientCapabilities: DISABLED_SUPPORT });
			const uri = yield* openConcept(h, "okf/modules/verified.md", ALREADY_VERIFIED_SOURCE);
			const actions = yield* requestCodeAction(h.client, uri);
			assert.isFalse(actions.some((action) => action.kind === "okfit.verify"));
			assert.isTrue(actions.every((action) => action.disabled === undefined));
		}).pipe(Effect.scoped),
	);

	it.live("a stamp less than five minutes ahead gets a disabled action with the near-future text", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform, clientCapabilities: DISABLED_SUPPORT });
			const soon = new Date(Date.now() + 120_000).toISOString().replace(/\.\d+Z$/, "Z");
			const uri = yield* openConcept(h, "okf/modules/soon.md", stableSource.replace(/at: "[^"]*"/, `at: "${soon}"`));
			const actions = yield* requestCodeAction(h.client, uri);
			assert.deepStrictEqual(
				actions.filter((action) => action.kind === "okfit.verify"),
				[
					{
						title: "Mark verified by human:fixture-author",
						kind: "okfit.verify",
						disabled: { reason: describeFailure({ _tag: "NotCurrent", generatedAt: soon, kind: "near-future" }) },
					},
				],
			);
		}).pipe(Effect.scoped),
	);

	it.live("a future stamp with a verification dated in between gets a disabled action with the blocked text", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform, clientCapabilities: DISABLED_SUPPORT });
			const between = "2998-01-01T00:00:00Z";
			const source = inFuture(stableSource).replace(
				"status: stable\n",
				`status: stable\nverified:\n  - by: "human:someone-else"\n    at: "${between}"\n`,
			);
			const uri = yield* openConcept(h, "okf/modules/blocked.md", source);
			const actions = yield* requestCodeAction(h.client, uri);
			assert.deepStrictEqual(
				actions.filter((action) => action.kind === "okfit.verify"),
				[
					{
						title: "Mark verified by human:fixture-author",
						kind: "okfit.verify",
						disabled: {
							reason: describeFailure({
								_tag: "NotCurrent",
								generatedAt: FUTURE_AT,
								kind: "blocked",
								blockedBy: between,
							}),
						},
					},
				],
			);
		}).pipe(Effect.scoped),
	);

	it.live("context.only filters a disabled action like an enabled one", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform, clientCapabilities: DISABLED_SUPPORT });
			const uri = yield* openConcept(h, "okf/modules/archived.md", ARCHIVED_SOURCE);
			const statusOnly = yield* requestCodeAction(h.client, uri, { only: ["okfit.status"] });
			assert.isFalse(statusOnly.some((action) => action.kind === "okfit.verify"));
			const verifyOnly = yield* requestCodeAction(h.client, uri, { only: ["okfit.verify"] });
			assert.deepStrictEqual(verifyOnly.map(titleOf), ["Mark verified by human:fixture-author"]);
			assert.isDefined(verifyOnly[0]?.disabled);
			const inBody = yield* requestCodeAction(h.client, uri, { range: BODY });
			assert.isFalse(inBody.some((action) => action.kind === "okfit.verify"));
		}).pipe(Effect.scoped),
	);

	it.live("an actor that cannot resolve still omits the action, disabledSupport or not", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: noIdentityPlatform, clientCapabilities: DISABLED_SUPPORT });
			const uri = yield* openConcept(h, "okf/modules/archived.md", ARCHIVED_SOURCE);
			const actions = yield* requestCodeAction(h.client, uri);
			assert.isFalse(actions.some((action) => action.kind === "okfit.verify"));
		}).pipe(Effect.scoped),
	);

	it.live("without disabledSupport the set is today's: no disabled action for an unknown or future stamp", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			const archived = yield* openConcept(h, "okf/modules/archived.md", ARCHIVED_SOURCE);
			const future = yield* openConcept(h, "okf/modules/future.md", inFuture(stableSource));
			for (const uri of [archived, future]) {
				const actions = yield* requestCodeAction(h.client, uri);
				assert.isFalse(actions.some((action) => action.kind === "okfit.verify"));
				assert.isTrue(actions.every((action) => action.disabled === undefined));
			}
		}).pipe(Effect.scoped),
	);
});

describe("registerCodeActions: the migrate quick fixes (#489)", () => {
	const migrateDiagnostic = (fix: string | undefined, code = "root-relative-path"): LspDiagnostic => ({
		range: { start: { line: 9, character: 0 }, end: { line: 9, character: 4 } },
		severity: 2,
		code,
		source: "okfit",
		message: "resolves only from the bundle root",
		data: fix === undefined ? { source: "migrate" } : { source: "migrate", fix },
	});
	const COMMAND = "okfit.lsp.applyMigrationFix";

	it.live(
		"a fixable migrate diagnostic gets one quick fix per kind, carrying a command and no edit, in a non-concept file too",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness({ platform: noIdentityPlatform, okfVersion: "0.2" });
				yield* Effect.promise(() => writeFile(join(h.root, "okf", "log.md"), "# Log\n\nNothing yet.\n", "utf8"));
				yield* h.initialize;
				yield* h.open("okf/modules/alpha.md");
				yield* h.nextPublish();
				const alpha = h.uriOf("okf/modules/alpha.md");
				const two = [migrateDiagnostic("root-relative-path"), migrateDiagnostic("root-relative-path")];
				const alphaActions = yield* requestCodeAction(h.client, alpha, { diagnostics: two, only: ["quickfix"] });
				assert.strictEqual(alphaActions.length, 1);
				const [fix] = alphaActions;
				assert.strictEqual(fix?.kind, "quickfix");
				assert.strictEqual(fix?.title, "Root the references in this file that resolve only from the bundle root");
				assert.deepStrictEqual(fix?.diagnostics, two);
				assert.deepStrictEqual(fix?.command, {
					title: fix?.title,
					command: COMMAND,
					arguments: [alpha, "root-relative-path"],
				});
				assert.isUndefined(fix?.edit);
				const log = h.uriOf("okf/log.md");
				yield* h.open("okf/log.md");
				const logActions = yield* requestCodeAction(h.client, log, { diagnostics: two });
				assert.deepStrictEqual(
					logActions.map((action) => action.command?.arguments),
					[[log, "root-relative-path"]],
				);
				const both = yield* requestCodeAction(h.client, alpha, {
					diagnostics: [migrateDiagnostic("okf-version", "okf-version-older"), ...two],
					only: ["quickfix"],
				});
				assert.deepStrictEqual(both.map((action) => action.command?.arguments?.[1]).toSorted(), [
					"okf-version",
					"root-relative-path",
				]);
				const version = both.find((action) => action.command?.arguments?.[1] === "okf-version");
				assert.strictEqual(version?.title, 'Declare okf_version "0.3"');
			}).pipe(Effect.scoped),
	);

	it.live("a concept whose integrity is current gets ' (then re-verify)'", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform, okfVersion: "0.2" });
			const uri = yield* openConcept(h, "okf/modules/verified.md", ALREADY_VERIFIED_SOURCE);
			const actions = yield* requestCodeAction(h.client, uri, {
				diagnostics: [migrateDiagnostic("root-relative-path")],
				only: ["quickfix"],
			});
			assert.strictEqual(
				actions[0]?.title,
				"Root the references in this file that resolve only from the bundle root (then re-verify)",
			);
			const plain = yield* requestCodeAction(h.client, h.uriOf("okf/modules/alpha.md"), {
				diagnostics: [migrateDiagnostic("root-relative-path")],
				only: ["quickfix"],
			});
			assert.isFalse(plain[0]?.title.includes("re-verify"));
		}).pipe(Effect.scoped),
	);

	it.live("a migrate diagnostic without fix gets no quick fix, and only okfit.status gets none", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: noIdentityPlatform, okfVersion: "0.2" });
			yield* h.initialize;
			yield* h.open("okf/modules/alpha.md");
			yield* h.nextPublish();
			const alpha = h.uriOf("okf/modules/alpha.md");
			const without = yield* requestCodeAction(h.client, alpha, {
				diagnostics: [migrateDiagnostic(undefined, "computation-locator")],
				only: ["quickfix"],
			});
			assert.deepStrictEqual(without, []);
			const narrowed = yield* requestCodeAction(h.client, alpha, {
				diagnostics: [migrateDiagnostic("root-relative-path")],
				only: ["okfit.status"],
			});
			assert.isFalse(narrowed.some((action) => action.command?.command === COMMAND));
		}).pipe(Effect.scoped),
	);
});

describe("registerCodeActions: the source action that migrates a bundle (#535)", () => {
	const KIND = "source.okfit.migrate";
	const at = (h: ServeHarness, only?: ReadonlyArray<string>) =>
		Effect.map(
			requestCodeAction(h.client, h.uriOf("okf/modules/alpha.md"), {
				diagnostics: [],
				...(only === undefined ? {} : { only: [...only] }),
			}),
			(actions) => actions.filter(({ kind }) => kind === KIND),
		);

	it.live("is offered by name or as a source action, in a bundle that reads as older than OKF 0.3 only", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: noIdentityPlatform, okfVersion: "0.2" });
			yield* h.initialize;
			yield* h.open("okf/modules/alpha.md");
			yield* h.nextPublish();
			const title = "Apply every safe OKF 0.3 fix in this bundle";
			const action = {
				title,
				kind: KIND,
				command: { title, command: "okfit.lsp.applyMigrationFixes", arguments: [h.uriOf("okf/modules/alpha.md")] },
			};
			assert.deepStrictEqual(yield* at(h, ["source"]), [action]);
			assert.deepStrictEqual(yield* at(h, [KIND]), [action]);
			// Not in the light bulb's list, and not what a fix-all on save asks for.
			assert.deepStrictEqual(yield* at(h), []);
			assert.deepStrictEqual(yield* at(h, ["source.fixAll"]), []);

			const current = yield* makeServeHarness({ platform: noIdentityPlatform, okfVersion: "0.3" });
			yield* current.initialize;
			yield* current.open("okf/modules/alpha.md");
			yield* request(current.client, "workspace/executeCommand", { command: "okfit.lsp.revalidate", arguments: [] });
			assert.deepStrictEqual(yield* at(current, ["source"]), []);
		}).pipe(Effect.scoped),
	);
});
