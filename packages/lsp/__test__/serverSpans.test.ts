// The spans `serve` opens per message: one request span per request, one notification span per notification that
// covers the work it causes (never a `didChange`), and a debounced revalidate that is never under either. A message
// span is the kit's `LspTrace` (`effected.lsp.LspTrace.request` and `.notification`, one attribute: the method).

import { assert, describe, it } from "@effect/vitest";
import type { CapturedSpan } from "@effected/plugin/testing";
import { SpanCapture } from "@effected/plugin/testing";
import { Effect, Option } from "effect";
import { makeServeHarness, request } from "./utils/harness.js";
import { captureLogs } from "./utils/logs.js";
import { METHOD_KEY, NOTIFICATION_SPAN, REQUEST_SPAN } from "./utils/messageSpans.js";
import { OPENED, makeServedFake } from "./utils/servedFake.js";

const DISPATCH = "Engine.dispatch";

const isMessageSpan = (span: CapturedSpan): boolean => span.name === REQUEST_SPAN || span.name === NOTIFICATION_SPAN;
const methodOf = (span: CapturedSpan): unknown => span.attributes.get(METHOD_KEY);
const notificationsOf = (spans: ReadonlyArray<CapturedSpan>): ReadonlyArray<unknown> =>
	spans.filter((span) => span.name === NOTIFICATION_SPAN).map(methodOf);
const dispatches = (spans: ReadonlyArray<CapturedSpan>): ReadonlyArray<CapturedSpan> =>
	spans.filter((span) => span.name === DISPATCH);
/** What each span's ancestors are called, nearest first: `[]` is a root. */
const ancestry = (spans: ReadonlyArray<CapturedSpan>, found: ReadonlyArray<CapturedSpan>) =>
	found.map((span) => SpanCapture.ancestorNames(spans, span));

/** A message span's method, spelled with its kind, for a readable assertion. */
const labelled = (spans: ReadonlyArray<CapturedSpan>, span: CapturedSpan): string =>
	`${span.name === REQUEST_SPAN ? "request" : "notification"} ${String(methodOf(span))} <- ${SpanCapture.ancestorNames(spans, span).join(" < ")}`;

describe("serve's message spans", () => {
	it.live(
		"every request handler runs under a request span naming its method, and every message span carries only that",
		() =>
			Effect.gen(function* () {
				const served = yield* makeServedFake();
				const capture = yield* SpanCapture;
				yield* served.initialize;
				const methods = yield* served.requestMethods;
				// Every request `serve` registers, found rather than listed, so a request added later is held too; the known
				// ones are named so a registration that goes missing is not read as "nothing to wrap".
				for (const known of [
					"initialize",
					"shutdown",
					"textDocument/hover",
					"textDocument/definition",
					"textDocument/references",
					"textDocument/documentLink",
					"textDocument/codeAction",
					"textDocument/inlayHint",
					"workspace/symbol",
					"workspace/executeCommand",
					"okfit/concepts",
				]) {
					assert.include(methods, known);
				}
				for (const method of methods) {
					if (method === "initialize" || method === "shutdown") continue;
					// Params no handler wants: the answer (a failure, a defect) is not the point, the span is.
					yield* Effect.exit(served.request(method, {}));
				}
				yield* served.request("shutdown");
				const spans = yield* capture.spans;
				const requests = spans.filter((span) => span.name === REQUEST_SPAN);
				assert.deepStrictEqual([...requests.map(methodOf)].sort(), [...methods].sort());
				for (const span of requests) {
					assert.strictEqual(span.kind, "server", String(methodOf(span)));
					assert.deepStrictEqual(
						[...span.attributes.keys()].filter((key) => key !== "error.type"),
						[METHOD_KEY],
					);
				}
			}).pipe(Effect.scoped, Effect.provide(SpanCapture.layer)),
	);

	it.live("a request's own spans are its children, and two requests are siblings", () =>
		Effect.gen(function* () {
			const served = yield* makeServedFake();
			const capture = yield* SpanCapture;
			yield* served.initialize;
			// `okfit/concepts` resolves the folder (an `Engine.dispatch`) inside the request, so the request has a child
			// to point at, and warms the bundle up with a revalidate it waits for.
			yield* served.request("okfit/concepts", {});
			yield* served.request("okfit/concepts", {});
			const spans = yield* capture.spans;
			const requests = spans.filter((span) => span.name === REQUEST_SPAN);
			assert.deepStrictEqual(requests.map(methodOf), ["initialize", "okfit/concepts", "okfit/concepts"]);
			for (const span of requests) assert.isTrue(Option.isNone(span.parentSpanId), labelled(spans, span));
			const resolution = dispatches(spans).find((span) =>
				SpanCapture.ancestorNames(spans, span).includes(REQUEST_SPAN),
			);
			assert.isDefined(resolution, "the folder resolution is a child of the request that caused it");
			if (resolution === undefined) return;
			assert.deepStrictEqual(SpanCapture.ancestorNames(spans, resolution), [REQUEST_SPAN]);
			assert.strictEqual(SpanCapture.ancestors(spans, resolution)[0]?.attributes.get(METHOD_KEY), "okfit/concepts");
		}).pipe(Effect.scoped, Effect.provide(SpanCapture.layer)),
	);

	it.live("initialized runs under one notification span, a root of its own", () =>
		Effect.gen(function* () {
			const served = yield* makeServedFake();
			const capture = yield* SpanCapture;
			yield* served.initialize;
			yield* served.notify("initialized");
			const spans = yield* capture.spans;
			assert.deepStrictEqual(notificationsOf(spans), ["initialized"]);
			const span = spans.find((candidate) => candidate.name === NOTIFICATION_SPAN);
			assert.isTrue(Option.isNone(span?.parentSpanId ?? Option.some("missing")));
			assert.strictEqual(span?.kind, "server");
			assert.deepStrictEqual([...(span?.attributes.keys() ?? [])], [METHOD_KEY]);
		}).pipe(Effect.scoped, Effect.provide(SpanCapture.layer)),
	);

	it.live("didOpen: one notification span covers the folder resolution; the revalidates it schedules stay roots", () =>
		Effect.gen(function* () {
			const served = yield* makeServedFake();
			const capture = yield* SpanCapture;
			yield* served.initialize;
			yield* served.open();
			yield* served.settle;
			const spans = yield* capture.spans;
			// One span for the message, not one for the enqueue and another for the work.
			assert.deepStrictEqual(notificationsOf(spans), ["textDocument/didOpen"]);
			const notification = spans.find((span) => span.name === NOTIFICATION_SPAN);
			assert.deepStrictEqual([...(notification?.attributes.keys() ?? [])], [METHOD_KEY]);
			assert.isTrue(Option.isNone(notification?.parentSpanId ?? Option.some("missing")));
			// Two dispatches, in the order they start: the folder resolution the unit makes (a child), then the full
			// revalidate's step, which a debounce started and no message caused alone (a root). The revalidate answers from
			// the unit's resolution, so it makes none of its own.
			assert.deepStrictEqual(
				ancestry(spans, dispatches(spans)),
				[[NOTIFICATION_SPAN], []],
				dispatches(spans)
					.map((span) => labelled(spans, span))
					.join("\n"),
			);
			const first = dispatches(spans)[0];
			assert.strictEqual(
				first === undefined ? undefined : SpanCapture.ancestors(spans, first)[0]?.attributes.get(METHOD_KEY),
				"textDocument/didOpen",
			);
			// What the revalidate opens sits under its own dispatch, so no message span has a descendant it did not cause.
			const run = spans.find((span) => span.name === "Validate.run");
			assert.deepStrictEqual(run === undefined ? [] : SpanCapture.ancestorNames(spans, run), [
				"Engine.bundleStep",
				DISPATCH,
			]);
		}).pipe(Effect.scoped, Effect.provide(SpanCapture.layer)),
	);

	it.live("didChange opens no span of its own, and the edit revalidate it schedules is a root", () =>
		Effect.gen(function* () {
			const served = yield* makeServedFake();
			const capture = yield* SpanCapture;
			yield* served.initialize;
			yield* served.open();
			yield* served.settle;
			const before = (yield* capture.spans).length;
			yield* served.change();
			yield* served.settle;
			const spans = yield* capture.spans;
			const added = spans.slice(before);
			// Nothing but the shutdown's request span and what the revalidate opened: no notification span, no extra root.
			assert.deepStrictEqual(notificationsOf(spans), ["textDocument/didOpen"]);
			assert.deepStrictEqual(
				added.filter(isMessageSpan).map((span) => labelled(spans, span)),
				["request shutdown <- "],
			);
			const edit = dispatches(added);
			assert.strictEqual(edit.length, 1);
			assert.strictEqual(edit[0]?.attributes.get("okfit.tier"), "edit");
			assert.deepStrictEqual(ancestry(spans, edit), [[]]);
		}).pipe(Effect.scoped, Effect.provide(SpanCapture.layer)),
	);

	it.live("didSave and didClose each get one notification span; the revalidates they schedule are roots", () =>
		Effect.gen(function* () {
			const served = yield* makeServedFake();
			const capture = yield* SpanCapture;
			yield* served.initialize;
			yield* served.open();
			yield* served.settle;
			const afterOpen = (yield* capture.spans).length;
			yield* served.save();
			yield* served.settle;
			const afterSave = (yield* capture.spans).length;
			yield* served.close();
			yield* served.settle;
			const spans = yield* capture.spans;
			assert.deepStrictEqual(notificationsOf(spans), [
				"textDocument/didOpen",
				"textDocument/didSave",
				"textDocument/didClose",
			]);
			// A save resolves its folder in the unit (a child), as an open does; the full revalidate it schedules is a root.
			assert.deepStrictEqual(ancestry(spans, dispatches(spans.slice(afterOpen, afterSave))), [[NOTIFICATION_SPAN], []]);
			// A close resolves nothing: its edit revalidate is the only dispatch, and a root.
			assert.deepStrictEqual(ancestry(spans, dispatches(spans.slice(afterSave))), [[]]);
		}).pipe(Effect.scoped, Effect.provide(SpanCapture.layer)),
	);

	it.live(
		"okfit/concepts: the warm-up revalidate the request waits on is a root, not a child of the request span",
		() =>
			Effect.gen(function* () {
				const served = yield* makeServedFake();
				const capture = yield* SpanCapture;
				yield* served.initialize;
				yield* served.request("okfit/concepts", {});
				const spans = yield* capture.spans;
				// The request resolves the folder itself (a child); the warm-up it schedules and settles is its own chain: the
				// revalidate's step is a root, though the request is still open while it runs.
				assert.deepStrictEqual(ancestry(spans, dispatches(spans)), [[REQUEST_SPAN], []]);
				const step = dispatches(spans).find(
					(span) => span.attributes.get("okfit.tier") === "full" && span.attributes.get("okfit.bundles.count") === 1,
				);
				assert.isDefined(step, "the warm-up's full step ran");
				const request = spans.find((span) => span.name === REQUEST_SPAN && methodOf(span) === "okfit/concepts");
				assert.isDefined(request);
				if (step === undefined || request === undefined) return;
				assert.isTrue(Option.isNone(step.parentSpanId));
				assert.notInclude(
					SpanCapture.ancestors(spans, step).map((span) => span.spanId),
					request.spanId,
				);
			}).pipe(Effect.scoped, Effect.provide(SpanCapture.layer)),
	);

	it.live("a queued unit that dies ends its notification span failed, and the worker logs it once", () =>
		Effect.gen(function* () {
			const logs = captureLogs();
			const served = yield* makeServedFake({ logger: logs.layer });
			const capture = yield* SpanCapture;
			yield* served.initialize;
			// `removed` is not an array: the unit's own body throws when the worker runs it, a defect inside the span.
			yield* served.notify("workspace/didChangeWorkspaceFolders", { event: { removed: undefined, added: [] } });
			yield* served.settle;
			const spans = yield* capture.spans;
			const failed = spans.filter((span) => span.name === NOTIFICATION_SPAN);
			assert.deepStrictEqual(failed.map(methodOf), ["workspace/didChangeWorkspaceFolders"]);
			assert.notStrictEqual(failed[0]?.outcome, "success");
			assert.strictEqual(failed[0]?.outcome, "defect");
			assert.strictEqual(failed[0]?.attributes.get("error.type"), "TypeError");
			// The worker reports it once; the queue keeps draining (`settle`'s marker unit ran after it).
			const reports = logs.lines.filter((line) => line.text.includes("a notification handler failed"));
			assert.strictEqual(reports.length, 1);
			assert.strictEqual(reports[0]?.level, "Warn");
		}).pipe(Effect.scoped, Effect.provide(SpanCapture.layer)),
	);

	it.live("the workspace notifications each get one notification span", () =>
		Effect.gen(function* () {
			const served = yield* makeServedFake();
			const capture = yield* SpanCapture;
			yield* served.initialize;
			yield* served.notify("workspace/didChangeWatchedFiles", { changes: [] });
			yield* served.notify("workspace/didChangeWorkspaceFolders", { event: { added: [], removed: [] } });
			yield* served.settle;
			assert.deepStrictEqual(notificationsOf(yield* capture.spans), [
				"workspace/didChangeWatchedFiles",
				"workspace/didChangeWorkspaceFolders",
			]);
		}).pipe(Effect.scoped, Effect.provide(SpanCapture.layer)),
	);

	it.live("the reference transport runs handlers on a fiber with no span: every message span is a root", () =>
		Effect.gen(function* () {
			const h = yield* makeServeHarness();
			const capture = yield* SpanCapture;
			yield* h.initialize;
			yield* h.open(OPENED);
			yield* h.change(OPENED, "# Alpha\n\nmore\n");
			yield* h.close(OPENED);
			yield* request(h.client, "shutdown", null);
			const spans = yield* capture.spans;
			const messages = spans.filter(isMessageSpan);
			// The set, not the order: `shutdown` is answered on its own fiber while the queue still drains `didClose`.
			assert.deepStrictEqual(
				messages
					.map((span) => `${span.name === REQUEST_SPAN ? "request" : "notification"} ${String(methodOf(span))}`)
					.sort(),
				[
					"notification initialized",
					"notification textDocument/didClose",
					"notification textDocument/didOpen",
					"request initialize",
					"request shutdown",
				],
			);
			for (const span of messages) assert.isTrue(Option.isNone(span.parentSpanId), labelled(spans, span));
			for (const span of dispatches(spans).filter(
				(candidate) => SpanCapture.ancestorNames(spans, candidate).length > 0,
			)) {
				assert.deepStrictEqual(SpanCapture.ancestorNames(spans, span), [NOTIFICATION_SPAN]);
			}
		}).pipe(Effect.scoped, Effect.provide(SpanCapture.layer)),
	);
});
