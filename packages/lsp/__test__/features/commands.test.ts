import { chmodSync, mkdirSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { vi } from "vitest";
import type { ApplyWorkspaceEditParams, ApplyWorkspaceEditResult } from "../../src/protocol/types.js";
import { loadedContentDigest, withBinding } from "../utils/digest.js";
import { fullRefreshFlags, seen } from "../utils/engineEvents.js";
import type { ServeHarness } from "../utils/harness.js";
import { makeServeHarness, request } from "../utils/harness.js";
import {
	testPlatform,
	testPlatformOutsideRepository,
	testPlatformWithIdentity,
	testPlatformWithReadHook,
} from "../utils/platform.js";
import { applyDocumentEdits, applyTextEdit, documentVersion, singleDocumentEdit } from "../utils/textEdits.js";

// The engine records the events it is dispatched: no built-in check is opaque, so `okfit.lsp.refresh` is read at the event it
// dispatches, not at a check it reruns.
vi.mock("@okfit/engine", async (importOriginal) =>
	(await import("../utils/engineEvents.js")).recordingEngine(await importOriginal<typeof import("@okfit/engine")>()),
);

/**
 * `registerCommands`, task 4 of the LSP-actions plan. Against a full
 * `serve()` harness (`makeServeHarness`), same posture as
 * `actions.test.ts`: `it.live`, the harness's scheduler runs on real elapsed
 * time, not the virtual clock.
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

Used only by \`registerCommands\`'s own tests.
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

/** A stable concept whose title holds an unpaired surrogate (a YAML escape): its content cannot be hashed (okfit#327). */
const UNHASHABLE_SOURCE = STABLE_SOURCE.replace("title: Stable Concept", 'title: "x\\uD800"');

const DEPRECATED_SOURCE = DRAFT_SOURCE.replace("status: draft", "status: deprecated").replaceAll("Draft", "Deprecated");

const executeCommand = <R>(client: Parameters<typeof request>[0], command: string, args: ReadonlyArray<unknown>) =>
	request<R>(client, "workspace/executeCommand", { command, arguments: args });

/** `client.sendRequest`, but resolved as a JSON-RPC failure `{ code, message }` rather than throwing. */
const executeCommandFailure = (client: Parameters<typeof request>[0], command: string, args: ReadonlyArray<unknown>) =>
	Effect.tryPromise({
		try: () => client.sendRequest("workspace/executeCommand", { command, arguments: args }),
		catch: (error) => error as { readonly code: number; readonly message: string },
	}).pipe(Effect.flip);

/** The `WorkspaceEdit` of the `index`th `workspace/applyEdit` the harness's client received. */
const appliedEdit = (h: ServeHarness, index: number): ApplyWorkspaceEditParams["edit"] => {
	const received = h.serverRequests[index];
	if (received === undefined) throw new Error(`no server request #${index}`);
	return (received.params as ApplyWorkspaceEditParams).edit;
};

describe("registerCommands", () => {
	it.live(
		"okfit.lsp.setStatus sends one workspace/applyEdit that sets the concept's status, and answers the client's result",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness({ platform: noIdentityPlatform });
				yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "stable.md"), STABLE_SOURCE, "utf8"));
				yield* h.initialize;
				yield* h.open("okf/modules/stable.md");
				yield* h.nextPublish();

				const uri = h.uriOf("okf/modules/stable.md");
				const result = yield* executeCommand<ApplyWorkspaceEditResult>(h.client, "okfit.lsp.setStatus", [
					uri,
					"deprecated",
				]);

				assert.deepStrictEqual(result, { applied: true });
				assert.strictEqual(h.serverRequests.length, 1);
				const [applyEdit1] = h.serverRequests;
				assert.strictEqual(applyEdit1?.method, "workspace/applyEdit");
				const params = applyEdit1?.params as ApplyWorkspaceEditParams;
				const change = singleDocumentEdit(params.edit, uri);
				assert.strictEqual(change.version, 1);
				assert.strictEqual(
					applyTextEdit(STABLE_SOURCE, change.edit),
					STABLE_SOURCE.replace("title: Stable Concept\n", "title: Stable Concept\nstatus: deprecated\n"),
				);
			}).pipe(Effect.scoped),
	);

	it.live("okfit.lsp.setStatus carries the client's applyEdit failure verbatim, no error", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: noIdentityPlatform });
			yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "stable.md"), STABLE_SOURCE, "utf8"));
			h.onServerRequest("workspace/applyEdit", () => ({ applied: false, failureReason: "nope" }));
			yield* h.initialize;
			yield* h.open("okf/modules/stable.md");
			yield* h.nextPublish();

			const uri = h.uriOf("okf/modules/stable.md");
			const result = yield* executeCommand<ApplyWorkspaceEditResult>(h.client, "okfit.lsp.setStatus", [
				uri,
				"deprecated",
			]);

			assert.deepStrictEqual(result, { applied: false, failureReason: "nope" });
		}).pipe(Effect.scoped),
	);

	it.live("okfit.lsp.markVerified on a draft fails with a message naming it a draft", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "draft.md"), DRAFT_SOURCE, "utf8"));
			yield* h.initialize;
			yield* h.open("okf/modules/draft.md");
			yield* h.nextPublish();

			const uri = h.uriOf("okf/modules/draft.md");
			const failure = yield* executeCommandFailure(h.client, "okfit.lsp.markVerified", [uri]);

			assert.include(failure.message, "draft");
		}).pipe(Effect.scoped),
	);

	it.live("okfit.lsp.markVerified on a deprecated concept fails with a message naming it deprecated", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			yield* Effect.promise(() =>
				writeFile(join(h.root, "okf", "modules", "deprecated.md"), DEPRECATED_SOURCE, "utf8"),
			);
			yield* h.initialize;
			yield* h.open("okf/modules/deprecated.md");
			yield* h.nextPublish();

			const uri = h.uriOf("okf/modules/deprecated.md");
			const failure = yield* executeCommandFailure(h.client, "okfit.lsp.markVerified", [uri]);

			assert.include(failure.message, "deprecated");
		}).pipe(Effect.scoped),
	);

	it.live("okfit.lsp.markVerified on content that cannot be hashed fails naming the field, sending no applyEdit", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			yield* Effect.promise(() =>
				writeFile(join(h.root, "okf", "modules", "unhashable.md"), UNHASHABLE_SOURCE, "utf8"),
			);
			yield* h.initialize;
			yield* h.open("okf/modules/unhashable.md");
			yield* h.nextPublish();

			const uri = h.uriOf("okf/modules/unhashable.md");
			const failure = yield* executeCommandFailure(h.client, "okfit.lsp.markVerified", [uri]);

			assert.strictEqual(failure.code, -32803);
			assert.include(failure.message, "title cannot be hashed");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);

	it.live(
		"okfit.lsp.markVerified on a stable concept with a resolved identity sends one applyEdit carrying the actor (positive control)",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness({ platform: identityPlatform });
				yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "stable.md"), STABLE_SOURCE, "utf8"));
				yield* h.initialize;
				yield* h.open("okf/modules/stable.md");
				yield* h.nextPublish();

				const uri = h.uriOf("okf/modules/stable.md");
				const result = yield* executeCommand<ApplyWorkspaceEditResult>(h.client, "okfit.lsp.markVerified", [uri]);

				assert.deepStrictEqual(result, { applied: true });
				assert.strictEqual(h.serverRequests.length, 1);
				const [applyEdit1] = h.serverRequests;
				const params = applyEdit1?.params as ApplyWorkspaceEditParams;
				const change = singleDocumentEdit(params.edit, uri);
				assert.strictEqual(change.version, 1);
				assert.include(applyTextEdit(STABLE_SOURCE, change.edit), "human:");
			}).pipe(Effect.scoped),
	);

	for (const [eolName, eol] of [
		["LF", "\n"],
		["CRLF", "\r\n"],
	] as const) {
		it.live(
			`setStatus and markVerified on a BOM buffer send buffer-coordinate edits that keep the BOM (${eolName})`,
			() =>
				Effect.gen(function* () {
					const h = yield* makeServeHarness({ platform: identityPlatform });
					const plain = STABLE_SOURCE.replaceAll("\n", eol);
					const source = `\uFEFF${plain}`;
					yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "bom.md"), source, "utf8"));
					yield* h.initialize;
					yield* h.open("okf/modules/bom.md", source);
					yield* h.nextPublish();
					const uri = h.uriOf("okf/modules/bom.md");

					yield* executeCommand<ApplyWorkspaceEditResult>(h.client, "okfit.lsp.setStatus", [uri, "deprecated"]);
					const statusEdit = singleDocumentEdit(appliedEdit(h, 0), uri);
					const withStatus = applyTextEdit(source, statusEdit.edit);
					assert.isTrue(withStatus.startsWith("\uFEFF"));
					assert.include(withStatus, `status: deprecated${eol}`);

					yield* executeCommand<ApplyWorkspaceEditResult>(h.client, "okfit.lsp.markVerified", [uri]);
					const verified = applyDocumentEdits(source, appliedEdit(h, 1), uri);
					assert.isTrue(verified.startsWith("\uFEFF"));
					// the loader hashes the text without the BOM, so the binding is the BOM-less file's digest.
					const bound = /content: ([0-9a-f]+)/.exec(verified)?.[1];
					assert.strictEqual(bound, yield* loadedContentDigest(plain));
				}).pipe(Effect.scoped),
		);
	}

	it.live("okfit.lsp.verifyAndMarkStable on a draft sends one applyEdit setting status: stable and the actor", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "draft.md"), DRAFT_SOURCE, "utf8"));
			yield* h.initialize;
			yield* h.open("okf/modules/draft.md");
			yield* h.nextPublish();

			const uri = h.uriOf("okf/modules/draft.md");
			const result = yield* executeCommand<ApplyWorkspaceEditResult>(h.client, "okfit.lsp.verifyAndMarkStable", [uri]);

			assert.deepStrictEqual(result, { applied: true });
			assert.strictEqual(h.serverRequests.length, 1);
			const params = h.serverRequests[0]?.params as ApplyWorkspaceEditParams;
			assert.strictEqual(params.label, "Mark verified and stable");
			const version = documentVersion(params.edit);
			assert.strictEqual(version, 1);
			const out = applyDocumentEdits(DRAFT_SOURCE, params.edit, uri);
			assert.include(out, "status: stable\n");
			assert.notInclude(out, "status: draft");
			assert.include(out, `verified:\n  - by: ${FIXTURE_ACTOR}\n`);
		}).pipe(Effect.scoped),
	);

	it.live("okfit.lsp.verifyAndMarkStable on a non-draft concept fails NotADraft and sends nothing", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "stable.md"), STABLE_SOURCE, "utf8"));
			yield* h.initialize;
			yield* h.open("okf/modules/stable.md");
			yield* h.nextPublish();

			const failure = yield* executeCommandFailure(h.client, "okfit.lsp.verifyAndMarkStable", [
				h.uriOf("okf/modules/stable.md"),
			]);
			assert.include(failure.message, "use Mark verified");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);

	it.live("okfit.lsp.verifyAndMarkStable on a status outside the vocabulary is refused and sends nothing", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			yield* Effect.promise(() =>
				writeFile(
					join(h.root, "okf", "modules", "archived.md"),
					STABLE_SOURCE.replace("title:", "status: archived\ntitle:"),
					"utf8",
				),
			);
			yield* h.initialize;
			yield* h.open("okf/modules/archived.md");
			yield* h.nextPublish();

			const failure = yield* executeCommandFailure(h.client, "okfit.lsp.verifyAndMarkStable", [
				h.uriOf("okf/modules/archived.md"),
			]);
			assert.include(failure.message, '"archived"');
			assert.include(failure.message, "set the status first");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);

	it.live("okfit.lsp.verifyAndMarkStable on a draft already verified by the actor fails AlreadyVerified", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			const source = yield* withBinding(
				DRAFT_SOURCE.replace(
					"status: draft\n",
					`status: draft\nverified:\n  - by: "${FIXTURE_ACTOR}"\n    at: "2026-01-01T00:00:00Z"\n`,
				),
				FIXTURE_ACTOR,
				"2026-01-01T00:00:00Z",
			);
			yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "draft.md"), source, "utf8"));
			yield* h.initialize;
			yield* h.open("okf/modules/draft.md");
			yield* h.nextPublish();

			const failure = yield* executeCommandFailure(h.client, "okfit.lsp.verifyAndMarkStable", [
				h.uriOf("okf/modules/draft.md"),
			]);
			assert.strictEqual(failure.message, `already verified by ${FIXTURE_ACTOR}`);
		}).pipe(Effect.scoped),
	);

	it.live(
		"okfit.lsp.verifyAndMarkStable on a concept last changed in the future fails NotCurrent and applies nothing",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness({ platform: identityPlatform });
				yield* Effect.promise(() =>
					writeFile(
						join(h.root, "okf", "modules", "draft.md"),
						DRAFT_SOURCE.replace(/at: "[^"]*"/, 'at: "2999-01-01T00:00:00Z"'),
						"utf8",
					),
				);
				yield* h.initialize;
				yield* h.open("okf/modules/draft.md");
				yield* h.nextPublish();
				const failure = yield* executeCommandFailure(h.client, "okfit.lsp.verifyAndMarkStable", [
					h.uriOf("okf/modules/draft.md"),
				]);
				assert.include(failure.message, "2999-01-01T00:00:00Z");
				assert.include(failure.message, "would not count");
				assert.strictEqual(h.serverRequests.length, 0);
			}).pipe(Effect.scoped),
	);

	it.live("okfit.lsp.verifyAndMarkStable with bad arguments fails with the argument message", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: identityPlatform });
			yield* h.initialize;
			const failure = yield* executeCommandFailure(h.client, "okfit.lsp.verifyAndMarkStable", []);
			assert.strictEqual(failure.code, -32602);
			assert.include(failure.message, "okfit.lsp.verifyAndMarkStable expects [uri]");
		}).pipe(Effect.scoped),
	);

	it.live(
		"a buffer changed within the debounce window: setStatus then markVerified compute against the new text and carry its version, and a second markVerified sees the first",
		() =>
			Effect.gen(function* () {
				// A debounce far longer than the test: no change below is revalidated, so the session's snapshot
				// still holds the opened text throughout while the buffer moves on.
				const h = yield* makeServeHarness({ platform: identityPlatform, delay: "400 millis" });
				yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "stable.md"), STABLE_SOURCE, "utf8"));
				yield* h.initialize;
				yield* h.open("okf/modules/stable.md");
				yield* h.nextPublish();
				const uri = h.uriOf("okf/modules/stable.md");

				yield* executeCommand<ApplyWorkspaceEditResult>(h.client, "okfit.lsp.setStatus", [uri, "stable"]);
				const statusChange = singleDocumentEdit(appliedEdit(h, 0), uri);
				// The client applies the edit: the buffer gains a line above where `verified` goes.
				const afterStatus = applyTextEdit(STABLE_SOURCE, statusChange.edit);
				yield* h.change("okf/modules/stable.md", afterStatus, 2);
				yield* Effect.sleep("50 millis");

				yield* executeCommand<ApplyWorkspaceEditResult>(h.client, "okfit.lsp.markVerified", [uri]);
				const verifyChange = singleDocumentEdit(appliedEdit(h, 1), uri);
				assert.strictEqual(verifyChange.version, 2);
				const afterVerify = applyTextEdit(afterStatus, verifyChange.edit);
				assert.match(
					afterVerify,
					/\nstatus: stable\n[\s\S]*\nverified:\n {2}- by: human:fixture-author\n {4}at: \S+\nx-okfit-integrity:\n {2}verified:\n {4}by: human:fixture-author\n {4}at: \S+\n {4}content: [0-9a-f]{16}\n---\n/,
				);
				yield* h.change("okf/modules/stable.md", afterVerify, 3);
				yield* Effect.sleep("50 millis");

				const failure = yield* executeCommandFailure(h.client, "okfit.lsp.markVerified", [uri]);
				assert.strictEqual(failure.message, "already verified by human:fixture-author");
				assert.strictEqual(h.serverRequests.length, 2);
			}).pipe(Effect.scoped),
	);

	it.live('okfit.lsp.setStatus [uri, "bogus"] fails with the argument message', () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: noIdentityPlatform });
			yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "stable.md"), STABLE_SOURCE, "utf8"));
			yield* h.initialize;
			yield* h.open("okf/modules/stable.md");
			yield* h.nextPublish();

			const uri = h.uriOf("okf/modules/stable.md");
			const failure = yield* executeCommandFailure(h.client, "okfit.lsp.setStatus", [uri, "bogus"]);

			assert.strictEqual(failure.message, "okfit.lsp.setStatus expects [uri, status]");
		}).pipe(Effect.scoped),
	);

	it.live("an unknown command fails", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: noIdentityPlatform });
			yield* h.initialize;

			const failure = yield* executeCommandFailure(h.client, "okfit.doesNotExist", []);

			assert.include(failure.message, "okfit.doesNotExist");
		}).pipe(Effect.scoped),
	);

	it.live("okfit.lsp.revalidate [] revalidates every live session and lists its root URI", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: noIdentityPlatform });
			yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "stable.md"), STABLE_SOURCE, "utf8"));
			yield* h.initialize;
			yield* h.open("okf/modules/stable.md");
			// Drain `didOpen`'s own publish + bundleChanged first (the positive control that
			// a session already exists), so the assertions below are `okfit.lsp.revalidate`'s own.
			yield* h.nextPublish();
			yield* h.nextNotification((notification) => notification.method === "okfit/bundleChanged");

			const result = yield* executeCommand<{ readonly roots: ReadonlyArray<string> }>(
				h.client,
				"okfit.lsp.revalidate",
				[],
			);

			assert.deepStrictEqual(result.roots, [h.uriOf("okf")]);
			// The diagnostic set is unchanged, so no second publish fires (Publishing
			// rules: only a changed set republishes) -- but `okfit/bundleChanged` fires
			// for every completed revalidate regardless.
			yield* h.nextNotification((notification) => notification.method === "okfit/bundleChanged");
		}).pipe(Effect.scoped),
	);

	it.live("okfit.lsp.revalidate [otherRootUri] for an unknown root answers `{ roots: [] }`", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ platform: noIdentityPlatform });
			yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "stable.md"), STABLE_SOURCE, "utf8"));
			yield* h.initialize;
			yield* h.open("okf/modules/stable.md");
			yield* h.nextPublish();

			const result = yield* executeCommand<{ readonly roots: ReadonlyArray<string> }>(
				h.client,
				"okfit.lsp.revalidate",
				["file:///not/a/known/root"],
			);

			assert.deepStrictEqual(result.roots, []);
		}).pipe(Effect.scoped),
	);
});

describe("okfit.lsp.refresh", () => {
	it.live("the refresh command dispatches a refresh event, and revalidate does not", () =>
		Effect.gen(function* () {
			// The fixture keeps the provenance lint off so no test runs git; here it is on, over a platform that is no repository.
			const h = yield* makeServeHarness({ platform: testPlatformOutsideRepository() });
			yield* Effect.promise(() =>
				writeFile(
					join(h.root, ".okfit.toml"),
					'[lint]\ngenerated_at_drift = "warn"\ngenerated_at_future = "off"\nstatus_missing = "off"\n',
					"utf8",
				),
			);
			yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "stable.md"), STABLE_SOURCE, "utf8"));
			yield* h.initialize;
			yield* h.open("okf/modules/stable.md");
			yield* h.nextPublish();
			yield* h.nextNotification((notification) => notification.method === "okfit/bundleChanged");
			// The open's own full revalidate ran with nothing asking for a refresh: the control that the events are read.
			assert.isAbove(fullRefreshFlags().length, 0);
			assert.isFalse(fullRefreshFlags().includes(true));

			// A plain revalidate is one full event and no refresh.
			const beforeRevalidate = seen.length;
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			yield* h.nextNotification((notification) => notification.method === "okfit/bundleChanged");
			assert.deepStrictEqual(fullRefreshFlags(beforeRevalidate), [false]);

			const beforeRefresh = seen.length;
			const result = yield* executeCommand<{ readonly roots: ReadonlyArray<string> }>(
				h.client,
				"okfit.lsp.refresh",
				[],
			);
			assert.deepStrictEqual(result.roots, [h.uriOf("okf")]);
			yield* h.nextNotification((notification) => notification.method === "okfit/bundleChanged");
			assert.deepStrictEqual(fullRefreshFlags(beforeRefresh), [true]);

			// The request is for one revalidate: the next one is no refresh again.
			const beforeNext = seen.length;
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			yield* h.nextNotification((notification) => notification.method === "okfit/bundleChanged");
			assert.deepStrictEqual(fullRefreshFlags(beforeNext), [false]);
		}).pipe(Effect.scoped),
	);

	it.live(
		"okfit.lsp.refresh [otherRootUri] for an unknown root answers `{ roots: [] }`, and a bad argument fails",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness({ platform: noIdentityPlatform });
				yield* Effect.promise(() => writeFile(join(h.root, "okf", "modules", "stable.md"), STABLE_SOURCE, "utf8"));
				yield* h.initialize;
				yield* h.open("okf/modules/stable.md");
				yield* h.nextPublish();
				const result = yield* executeCommand<{ readonly roots: ReadonlyArray<string> }>(h.client, "okfit.lsp.refresh", [
					"file:///not/a/known/root",
				]);
				assert.deepStrictEqual(result.roots, []);
				const failure = yield* executeCommandFailure(h.client, "okfit.lsp.refresh", [1]);
				assert.strictEqual(failure.message, "okfit.lsp.refresh expects [rootUri?]");
			}).pipe(Effect.scoped),
	);
});

/**
 * The 1-based `open` of the file after the command starts that is the plan's own confined read, and then its own re-read.
 * A confined `AtomicFile.readText` opens the file (it called `readFile` before @effected/files 0.13), and the loader opens
 * it too: the command's two loads come first, then the plan's confined read (through the overlay), then the re-read. A
 * hook that lands on the wrong `open` fails its `race.fired` assertion, or the assertion on what the swap was for.
 */
const COMMAND_LOADS = 2;
const FIRE_AT_PLAN_READ = COMMAND_LOADS + 1;
const FIRE_AT_REREAD = COMMAND_LOADS + 2;

/** A path's real path, or the path itself when it cannot be resolved (so a missing file never throws in a hook). */
const realOf = (path: string): string => {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
};

/**
 * A read hook for one file: once armed, the `fireAt`-th `open` of the file (matched by REAL path, since a confined
 * read opens the real one) runs `swap` first. `fired` says whether it did, so a test whose hook never landed fails
 * loudly instead of passing vacuously.
 */
const makeReadRace = () => {
	const race = {
		target: "",
		armed: false,
		reads: 0,
		fireAt: 0,
		fired: false,
		swap: (_path: string): void => {},
		/** When set: runs once, at the first `realPath` of `root` after the swap (the verdict's first look at the root). */
		undo: undefined as (() => void) | undefined,
		undone: false,
		root: "",
	};
	const platform = testPlatformWithReadHook((path, operation) => {
		if (race.fired && operation === "realPath") {
			if (race.undo !== undefined && !race.undone && realOf(path) === race.root) {
				race.undone = true;
				race.undo();
			}
			return;
		}
		if (!race.armed || operation !== "open" || realOf(path) !== race.target) return;
		race.reads++;
		if (race.reads === race.fireAt) {
			race.fired = true;
			race.swap(path);
		}
	});
	return { race, platform };
};

describe("okfit.lsp.applyMigrationFix (#489)", () => {
	const COMMAND = "okfit.lsp.applyMigrationFix";
	const ALPHA = "okf/modules/alpha.md";
	const INDEX = "okf/index.md";
	/** `project.md` sits at the bundle root, so this bare link resolves only through the v0.2 root fallback. */
	const LINK = "See [Project](project.md).\n";

	const rootedAlpha = (disk: string): string => `${disk}\n${LINK}`;

	/** Appends a root-only link to alpha on disk and returns its text. */
	const seedAlpha = (h: ServeHarness, eol: "\n" | "\r\n" = "\n", bom = false) =>
		Effect.promise(async () => {
			const file = join(h.root, ALPHA);
			const text = rootedAlpha(await readFile(file, "utf8"))
				.replaceAll("\r\n", "\n")
				.replaceAll("\n", eol);
			const withBom = bom ? `\uFEFF${text}` : text;
			await writeFile(file, withBom, "utf8");
			return withBom;
		});

	it.live("rooting the references edits the open buffer with one versioned applyEdit, and disk is unchanged", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ okfVersion: "0.2" });
			const disk = yield* seedAlpha(h);
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			const buffer = `${disk}\nA later line.\n`;
			yield* h.change(ALPHA, buffer, 3);
			const uri = h.uriOf(ALPHA);
			const result = yield* executeCommand<ApplyWorkspaceEditResult>(h.client, COMMAND, [uri, "root-relative-path"]);
			assert.deepStrictEqual(result, { applied: true });
			assert.strictEqual(h.serverRequests.length, 1);
			assert.strictEqual(h.serverRequests[0]?.method, "workspace/applyEdit");
			const edit = appliedEdit(h, 0);
			assert.strictEqual(documentVersion(edit), 3);
			assert.strictEqual(applyDocumentEdits(buffer, edit, uri), buffer.replace("](project.md)", "](/project.md)"));
			assert.strictEqual(yield* Effect.promise(() => readFile(join(h.root, ALPHA), "utf8")), disk);
		}).pipe(Effect.scoped),
	);

	for (const [name, eol] of [
		["LF", "\n"],
		["CRLF", "\r\n"],
	] as const) {
		it.live(`${name}: an open BOM buffer keeps its BOM and the edit has no extra shift`, () =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness({ okfVersion: "0.2" });
				const disk = yield* seedAlpha(h, eol, true);
				yield* h.initialize;
				yield* h.open(ALPHA, disk);
				yield* h.nextPublish();
				const uri = h.uriOf(ALPHA);
				yield* executeCommand<ApplyWorkspaceEditResult>(h.client, COMMAND, [uri, "root-relative-path"]);
				const after = applyDocumentEdits(disk, appliedEdit(h, 0), uri);
				assert.isTrue(after.startsWith("\uFEFF---"));
				assert.strictEqual(after, disk.replace("](project.md)", "](/project.md)"));
				assert.isAbove(singleDocumentEdit(appliedEdit(h, 0), uri).edit.range.start.line, 0);
			}).pipe(Effect.scoped),
		);
	}

	it.live("a BOM'd index.md that is not open gets the version edit without touching or doubling the BOM", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ okfVersion: "0.2" });
			const index = join(h.root, INDEX);
			const text = yield* Effect.promise(() => readFile(index, "utf8"));
			yield* Effect.promise(() => writeFile(index, `\uFEFF${text}`, "utf8"));
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			const uri = h.uriOf(INDEX);
			yield* executeCommand<ApplyWorkspaceEditResult>(h.client, COMMAND, [uri, "okf-version"]);
			const edit = appliedEdit(h, 0);
			assert.strictEqual(documentVersion(edit), null);
			// the client's buffer for the file has no BOM (VS Code drops it); the edit must apply cleanly to that text.
			assert.strictEqual(applyDocumentEdits(text, edit, uri), text.replace('"0.2"', '"0.3"'));
			const change = singleDocumentEdit(edit, uri);
			assert.isFalse(change.edit.newText.includes("\uFEFF"));
		}).pipe(Effect.scoped),
	);

	it.live(
		"the version fix is refused while a root-only reference remains; after the path fix it succeeds and clears the report",
		() =>
			Effect.gen(function* () {
				const h = yield* makeServeHarness({ okfVersion: "0.2" });
				const disk = yield* seedAlpha(h);
				yield* h.initialize;
				yield* h.open(ALPHA);
				yield* h.open(INDEX);
				yield* h.nextPublish();
				const indexUri = h.uriOf(INDEX);
				const refused = yield* executeCommandFailure(h.client, COMMAND, [indexUri, "okf-version"]);
				assert.strictEqual(
					refused.message,
					"1 reference(s) in the bundle still resolve only from its root, so the version is not declared; fix them first, or apply every safe fix of the bundle at once",
				);
				assert.strictEqual(h.serverRequests.length, 0);
				yield* executeCommand(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]);
				const rooted = applyDocumentEdits(disk, appliedEdit(h, 0), h.uriOf(ALPHA));
				yield* h.change(ALPHA, rooted, 2);
				const result = yield* executeCommand<ApplyWorkspaceEditResult>(h.client, COMMAND, [indexUri, "okf-version"]);
				assert.deepStrictEqual(result, { applied: true });
				const indexText = yield* Effect.promise(() => readFile(join(h.root, INDEX), "utf8"));
				const declared = applyDocumentEdits(indexText, appliedEdit(h, 1), indexUri);
				assert.include(declared, 'okf_version: "0.3"');
				yield* h.change(INDEX, declared, 2);
				const cleared = yield* h
					.drainUntil(
						(p) =>
							p.uri === indexUri && !p.diagnostics.some((d) => (d.data as { source?: string })?.source === "migrate"),
					)
					.pipe(Effect.orDie);
				assert.isDefined(cleared);
			}).pipe(Effect.scoped),
	);

	it.live("a bundle that already reads as 0.3 refuses with 'nothing to migrate'", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			const failure = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]);
			assert.include(failure.message, "the bundle already reads as OKF 0.3; nothing to migrate");
		}).pipe(Effect.scoped),
	);

	it.live("a file with nothing left to fix says so, and a file outside every bundle says it is not in one", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ okfVersion: "0.2" });
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			const none = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]);
			assert.include(none.message, "nothing left to fix");
			const outside = yield* executeCommandFailure(h.client, COMMAND, ["file:///elsewhere/a.md", "root-relative-path"]);
			assert.include(outside.message, "is not in any bundle of this project");
			const bad = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "nope"]);
			assert.strictEqual(bad.code, -32602);
		}).pipe(Effect.scoped),
	);

	it.live("a buffer edit while the fix is planned is refused instead of overwritten", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ okfVersion: "0.2", delay: "400 millis" });
			const disk = yield* seedAlpha(h);
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			const pending = yield* Effect.forkChild(
				executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]),
			);
			yield* Effect.sleep("100 millis");
			yield* h.change(ALPHA, `${disk}\nMore.\n`, 5);
			const failure = yield* Fiber.join(pending);
			assert.include(failure.message, "the document changed while the fix was planned");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);

	it.live("an unopened file that changes on disk after the plan is refused, not edited at stale offsets", () =>
		Effect.gen(function* () {
			const { race, platform } = makeReadRace();
			const h = yield* makeServeHarness({ okfVersion: "0.2", platform });
			const disk = yield* seedAlpha(h);
			race.target = realOf(join(h.root, ALPHA));
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			yield* h.close(ALPHA);
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			// the command's own re-read is the last read of the file: change it just before that one.
			race.swap = (path) => writeFileSync(path, `${disk}\nChanged behind the editor.\n`, "utf8");
			race.fireAt = FIRE_AT_REREAD;
			race.armed = true;
			const failure = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]);
			assert.isTrue(race.fired, "the change must land at the command's own re-read");
			assert.include(failure.message, "the file changed on disk while the fix was planned; try again");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);

	it.live(
		"an unopened file that is not valid UTF-8 at the command's own re-read is refused by name, not read leniently",
		() =>
			Effect.gen(function* () {
				const { race, platform } = makeReadRace();
				const h = yield* makeServeHarness({ okfVersion: "0.2", platform });
				yield* seedAlpha(h);
				race.target = realOf(join(h.root, ALPHA));
				yield* h.initialize;
				yield* h.open(ALPHA);
				yield* h.nextPublish();
				yield* h.close(ALPHA);
				yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
				// a lone 0xFF byte can never be UTF-8; a lenient read would turn it into U+FFFD and go on
				race.swap = (path) => writeFileSync(path, Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0x0a]));
				race.fireAt = FIRE_AT_REREAD;
				race.armed = true;
				const failure = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]);
				assert.isTrue(race.fired, "the swap must land at the command's own re-read");
				assert.include(failure.message, "alpha.md");
				assert.include(failure.message, "UTF-8");
				assert.strictEqual(h.serverRequests.length, 0);
			}).pipe(Effect.scoped),
	);

	it.live("a link that leaves the bundle, swapped in at the command's own re-read, is refused as a link out", () =>
		Effect.gen(function* () {
			const { race, platform } = makeReadRace();
			const h = yield* makeServeHarness({ okfVersion: "0.2", platform });
			const disk = yield* seedAlpha(h);
			race.target = realOf(join(h.root, ALPHA));
			const outside = join(h.root, "outside.md");
			yield* Effect.promise(() => writeFile(outside, disk, "utf8"));
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			yield* h.close(ALPHA);
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			race.swap = (path) => {
				unlinkSync(path);
				symlinkSync(outside, path);
			};
			race.fireAt = FIRE_AT_REREAD;
			race.armed = true;
			const failure = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]);
			assert.isTrue(race.fired, "the swap must land at the command's own re-read, after the plan's read");
			assert.strictEqual(failure.message, "modules/alpha.md links out of the bundle, so it is not edited");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);

	// `isConfinementRefusal` is the test for a refusal: a `PermissionDenied` the file system itself raised (another
	// module) is no confinement refusal, so the re-read is not worded as a link or as a change of the file.
	it.live("a re-read the file system denies is the engine's own failure text, not a link out or a changed file", () =>
		Effect.gen(function* () {
			const { race, platform } = makeReadRace();
			const h = yield* makeServeHarness({ okfVersion: "0.2", platform });
			yield* seedAlpha(h);
			race.target = realOf(join(h.root, ALPHA));
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			yield* h.close(ALPHA);
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			race.swap = (path) => chmodSync(path, 0o000);
			race.fireAt = FIRE_AT_REREAD;
			race.armed = true;
			const failure = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]);
			assert.isTrue(race.fired, "the denial must land at the command's own re-read");
			assert.include(failure.message, "PermissionDenied", "the platform's own text is said, as for any other failure");
			assert.notInclude(failure.message, "links out of the bundle");
			assert.notInclude(failure.message, "is a link to");
			assert.notInclude(failure.message, "changed while it was read");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);

	it.live("a link that stays inside the bundle, swapped in at the command's own re-read, is named", () =>
		Effect.gen(function* () {
			const { race, platform } = makeReadRace();
			const h = yield* makeServeHarness({ okfVersion: "0.2", platform });
			yield* seedAlpha(h);
			race.target = realOf(join(h.root, ALPHA));
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			yield* h.close(ALPHA);
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			race.swap = (path) => {
				renameSync(path, join(h.root, "okf/modules/alpha2.md"));
				symlinkSync("alpha2.md", path);
			};
			race.fireAt = FIRE_AT_REREAD;
			race.armed = true;
			const failure = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]);
			assert.isTrue(race.fired, "the swap must land at the command's own re-read, after the plan's read");
			assert.strictEqual(failure.message, "modules/alpha.md is a link to modules/alpha2.md, so it is not edited");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);

	it.live("two concurrent fixes on an unopened file send one edit; the second finds nothing left to fix", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ okfVersion: "0.2" });
			const disk = yield* seedAlpha(h);
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			yield* h.close(ALPHA);
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			const uri = h.uriOf(ALPHA);
			// The client answers slowly and saves the edit to disk, as a real client applying it would.
			h.onServerRequest<ApplyWorkspaceEditParams, ApplyWorkspaceEditResult>("workspace/applyEdit", async (params) => {
				await new Promise((resolve) => setTimeout(resolve, 300));
				await writeFile(join(h.root, ALPHA), applyDocumentEdits(disk, params.edit, uri), "utf8");
				return { applied: true };
			});
			const first = yield* Effect.forkChild(
				executeCommand<ApplyWorkspaceEditResult>(h.client, COMMAND, [uri, "root-relative-path"]),
			);
			yield* Effect.sleep("50 millis");
			const second = yield* Effect.forkChild(executeCommandFailure(h.client, COMMAND, [uri, "root-relative-path"]));
			assert.deepStrictEqual(yield* Fiber.join(first), { applied: true });
			assert.include((yield* Fiber.join(second)).message, "nothing left to fix");
			assert.strictEqual(h.serverRequests.length, 1);
			assert.include(yield* Effect.promise(() => readFile(join(h.root, ALPHA), "utf8")), "](/project.md)");
			assert.notInclude(yield* Effect.promise(() => readFile(join(h.root, ALPHA), "utf8")), "//project.md");
		}).pipe(Effect.scoped),
	);

	it.live("a symlink inside the bundle is refused with the engine's text and nothing is sent", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ okfVersion: "0.2" });
			yield* seedAlpha(h);
			yield* Effect.promise(async () => symlinkSync("alpha.md", join(h.root, "okf/modules/alias.md")));
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			const failure = yield* executeCommandFailure(h.client, COMMAND, [
				h.uriOf("okf/modules/alias.md"),
				"root-relative-path",
			]);
			assert.include(failure.message, `${"okf/modules/alias.md".replace("okf/", "")} is a link to modules/alpha.md`);
			assert.strictEqual(h.serverRequests.length, 0);
			// Control: the real file is still fixable.
			const ok = yield* executeCommand<ApplyWorkspaceEditResult>(h.client, COMMAND, [
				h.uriOf(ALPHA),
				"root-relative-path",
			]);
			assert.deepStrictEqual(ok, { applied: true });
		}).pipe(Effect.scoped),
	);

	/** A re-read refused after: `modules` becomes a link to `okf/X` (inside), and `X/alpha.md` leads to `to`. */
	const nestedAtReread = (h: ServeHarness, to: string, original: string) => () => {
		const okf = join(h.root, "okf");
		mkdirSync(join(okf, "X"), { recursive: true });
		mkdirSync(join(okf, "Y"), { recursive: true });
		renameSync(join(okf, "modules"), join(okf, "Y", "modules"));
		renameSync(join(okf, "Y", "modules", "alpha.md"), original);
		symlinkSync(to, join(okf, "X", "alpha.md"));
		symlinkSync(join(okf, "X"), join(okf, "modules"));
	};

	it.live("a link under a link at the command's own re-read, the lower one leaving the bundle, is a link out", () =>
		Effect.gen(function* () {
			const { race, platform } = makeReadRace();
			const h = yield* makeServeHarness({ okfVersion: "0.2", platform });
			const disk = yield* seedAlpha(h);
			race.target = realOf(join(h.root, ALPHA));
			const outside = join(h.root, "outside.md");
			yield* Effect.promise(() => writeFile(outside, disk, "utf8"));
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			yield* h.close(ALPHA);
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			race.swap = nestedAtReread(h, outside, join(h.root, "okf", "Y", "alpha-real.md"));
			race.fireAt = FIRE_AT_REREAD;
			race.armed = true;
			const failure = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]);
			assert.isTrue(race.fired, "the swap must land at the command's own re-read");
			assert.strictEqual(failure.message, "modules/alpha.md links out of the bundle, so it is not edited");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);

	it.live("a link under a link at the command's own re-read, both staying inside, names the final location", () =>
		Effect.gen(function* () {
			const { race, platform } = makeReadRace();
			const h = yield* makeServeHarness({ okfVersion: "0.2", platform });
			yield* seedAlpha(h);
			race.target = realOf(join(h.root, ALPHA));
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			yield* h.close(ALPHA);
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			const real = join(h.root, "okf", "Y", "alpha-real.md");
			race.swap = nestedAtReread(h, real, real);
			race.fireAt = FIRE_AT_REREAD;
			race.armed = true;
			const failure = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]);
			assert.isTrue(race.fired, "the swap must land at the command's own re-read");
			assert.strictEqual(failure.message, "modules/alpha.md is a link to Y/alpha-real.md, so it is not edited");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);

	it.live("a swap undone before the verdict at the command's own re-read reads as changed while it was read", () =>
		Effect.gen(function* () {
			const { race, platform } = makeReadRace();
			const h = yield* makeServeHarness({ okfVersion: "0.2", platform });
			yield* seedAlpha(h);
			race.target = realOf(join(h.root, ALPHA));
			race.root = realOf(join(h.root, "okf"));
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			yield* h.close(ALPHA);
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			const moved = join(h.root, "okf/modules/alpha2.md");
			race.swap = (path) => {
				renameSync(path, moved);
				symlinkSync("alpha2.md", path);
			};
			race.undo = () => {
				unlinkSync(race.target);
				renameSync(moved, race.target);
			};
			race.fireAt = FIRE_AT_REREAD;
			race.armed = true;
			const failure = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]);
			assert.isTrue(race.fired, "the swap must land at the command's own re-read");
			assert.isTrue(race.undone, "the swap must be undone at the verdict's first look at the root");
			assert.strictEqual(failure.message, "modules/alpha.md changed while it was read; try again");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);

	it.live("a file that links out of the bundle by the plan is refused with the engine's text and nothing is sent", () =>
		Effect.gen(function* () {
			const { race, platform } = makeReadRace();
			const h = yield* makeServeHarness({ okfVersion: "0.2", platform });
			const disk = yield* seedAlpha(h);
			race.target = realOf(join(h.root, ALPHA));
			const outside = join(h.root, "outside.md");
			yield* Effect.promise(() => writeFile(outside, disk, "utf8"));
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			yield* h.close(ALPHA);
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			// the plan's own confined read is the first `open` of the file after the command's loads: make the file a link
			// out just before it, after the plan's own link check passed.
			race.swap = (path) => {
				unlinkSync(path);
				symlinkSync(outside, path);
			};
			race.fireAt = FIRE_AT_PLAN_READ;
			race.armed = true;
			const failure = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA), "root-relative-path"]);
			assert.isTrue(race.fired, "the swap must land at the plan's read");
			assert.include(failure.message, "links out of the bundle");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);
});

describe("okfit.lsp.applyMigrationFixes: every safe fix of a bundle as one edit (#535)", () => {
	const COMMAND = "okfit.lsp.applyMigrationFixes";
	const ALPHA = "okf/modules/alpha.md";
	const GAMMA = "okf/modules/gamma.md";
	const INDEX = "okf/index.md";
	const LINK = "\nSee [Project](project.md).\n";

	/** Gives alpha, and a new gamma beside it, a link that resolves only from the bundle root; answers their texts. */
	const seed = (h: ServeHarness) =>
		Effect.promise(async () => {
			const alpha = `${await readFile(join(h.root, ALPHA), "utf8")}${LINK}`;
			const gamma = `${STABLE_SOURCE}${LINK}`;
			await writeFile(join(h.root, ALPHA), alpha, "utf8");
			await writeFile(join(h.root, GAMMA), gamma, "utf8");
			return { alpha, gamma, index: await readFile(join(h.root, INDEX), "utf8") };
		});

	/** What one `workspace/applyEdit` changes, in its own order. */
	const changesOf = (h: ServeHarness) =>
		(appliedEdit(h, 0).documentChanges ?? []).map((change) => {
			if (!("textDocument" in change)) throw new Error("expected a TextDocumentEdit");
			return { uri: change.textDocument.uri, version: change.textDocument.version, change };
		});

	const textAfter = (h: ServeHarness, relative: string, text: string) => {
		const found = changesOf(h).find(({ uri }) => uri === h.uriOf(relative));
		if (found === undefined) throw new Error(`no change for ${relative}`);
		return applyDocumentEdits(text, { documentChanges: [found.change] }, found.uri);
	};

	const rooted = (text: string) => text.replace("](project.md)", "](/project.md)");

	const messages = (h: ServeHarness) =>
		Effect.map(h.pollNotifications, (seen) =>
			seen.flatMap(({ method, params }) =>
				method === "window/showMessage" ? [params as { readonly type: number; readonly message: string }] : [],
			),
		);

	it.live("fixes the open buffer and the files on disk in one request, the version last, and writes nothing", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ okfVersion: "0.2", platform: noIdentityPlatform });
			const disk = yield* seed(h);
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			const buffer = `${disk.alpha}\nNot saved.\n`;
			yield* h.change(ALPHA, buffer, 3);
			// Any file of the bundle names it.
			const result = yield* executeCommand<ApplyWorkspaceEditResult>(h.client, COMMAND, [h.uriOf("okf/project.md")]);
			assert.deepStrictEqual(result, { applied: true });
			assert.deepStrictEqual(
				h.serverRequests.map(({ method }) => method),
				["workspace/applyEdit"],
			);
			assert.deepStrictEqual(
				changesOf(h).map(({ uri, version }) => [uri, version]),
				[
					[h.uriOf(ALPHA), 3],
					[h.uriOf(GAMMA), null],
					[h.uriOf(INDEX), null],
				],
			);
			assert.strictEqual(textAfter(h, ALPHA, buffer), rooted(buffer));
			assert.strictEqual(textAfter(h, GAMMA, disk.gamma), rooted(disk.gamma));
			assert.strictEqual(textAfter(h, INDEX, disk.index), disk.index.replace('"0.2"', '"0.3"'));
			assert.strictEqual(yield* Effect.promise(() => readFile(join(h.root, GAMMA), "utf8")), disk.gamma);
			assert.deepStrictEqual(yield* messages(h), []);
		}).pipe(Effect.scoped),
	);

	it.live("leaves out a file that changed since the plan, then does not declare the version, and says both", () =>
		Effect.gen(function* () {
			const { race, platform } = makeReadRace();
			const h = yield* makeServeHarness({ okfVersion: "0.2", platform });
			const disk = yield* seed(h);
			race.target = realOf(join(h.root, GAMMA));
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			race.swap = (path) => writeFileSync(path, `${disk.gamma}Edited meanwhile.\n`);
			race.fireAt = FIRE_AT_REREAD;
			race.armed = true;
			yield* executeCommand<ApplyWorkspaceEditResult>(h.client, COMMAND, [h.uriOf(ALPHA)]);
			assert.isTrue(race.fired, "the change must land at the command's own re-read, after the plan's read");
			assert.deepStrictEqual(
				changesOf(h).map(({ uri }) => uri),
				[h.uriOf(ALPHA)],
			);
			const [message, ...others] = yield* messages(h);
			assert.deepStrictEqual(others, []);
			assert.strictEqual(message?.type, 2);
			assert.include(message?.message, "modules/gamma.md: the file changed on disk while the fix was planned");
			assert.include(message?.message, "index.md: 1 file(s) were not fixed");
		}).pipe(Effect.scoped),
	);

	it.live("does not declare the version while the plan refuses a fix, here of a link", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ okfVersion: "0.2", platform: noIdentityPlatform });
			yield* seed(h);
			symlinkSync("alpha.md", join(h.root, "okf/modules/alias.md"));
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* h.nextPublish();
			yield* executeCommand<ApplyWorkspaceEditResult>(h.client, COMMAND, [h.uriOf(ALPHA)]);
			assert.deepStrictEqual(
				changesOf(h).map(({ uri }) => uri),
				[h.uriOf(ALPHA), h.uriOf(GAMMA)],
			);
			const text = (yield* messages(h))[0]?.message ?? "";
			assert.include(text, "modules/alias.md is a link to modules/alpha.md");
			assert.include(text, "still resolve only from its root, so the version is not declared; fix them first");
			assert.notInclude(text, "--");
		}).pipe(Effect.scoped),
	);

	it.live("says there is nothing to migrate in a bundle that reads as OKF 0.3, and refuses a bad argument", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness({ okfVersion: "0.3", platform: noIdentityPlatform });
			yield* h.initialize;
			yield* h.open(ALPHA);
			yield* executeCommand(h.client, "okfit.lsp.revalidate", []);
			const current = yield* executeCommandFailure(h.client, COMMAND, [h.uriOf(ALPHA)]);
			assert.strictEqual(current.message, "the bundle already reads as OKF 0.3; nothing to migrate");
			const bad = yield* executeCommandFailure(h.client, COMMAND, []);
			assert.strictEqual(bad.message, "okfit.lsp.applyMigrationFixes expects [uri]");
			assert.strictEqual(h.serverRequests.length, 0);
		}).pipe(Effect.scoped),
	);
});
