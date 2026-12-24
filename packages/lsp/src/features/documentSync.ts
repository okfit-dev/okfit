/**
 * The four `textDocument/did*` notifications as {@link DocumentEvent}s.
 *
 * @packageDocumentation
 */

import { LspUri } from "@effected/lsp";
import { Effect, Option } from "effect";
import { URI_OPTIONS } from "../convert/platform.js";
import type { LspTransportShape } from "../protocol/LspTransport.js";
import type {
	DidChangeTextDocumentParams,
	DidCloseTextDocumentParams,
	DidOpenTextDocumentParams,
	DidSaveTextDocumentParams,
} from "../protocol/types.js";

/**
 * One document-sync notification, with its `file:` URI already converted to
 * an absolute path. `change` carries the whole document (Full sync).
 *
 * @internal
 */
export type DocumentEvent =
	| { readonly kind: "open"; readonly path: string; readonly text: string; readonly version: number }
	| { readonly kind: "change"; readonly path: string; readonly text: string; readonly version: number }
	| { readonly kind: "save"; readonly path: string }
	| { readonly kind: "close"; readonly path: string };

/**
 * The notification method each {@link DocumentEvent} kind comes from. The one spelling of the four methods: the
 * handlers below are registered under them and `serve` names its notification span by them.
 *
 * @internal
 */
export const DOCUMENT_EVENT_METHOD = {
	open: "textDocument/didOpen",
	change: "textDocument/didChange",
	save: "textDocument/didSave",
	close: "textDocument/didClose",
} as const;

/** `onEvent(make(path))` for a `file:` URI; nothing for any other scheme or a malformed URI. */
const forPath = (
	uri: string,
	onEvent: (event: DocumentEvent) => Effect.Effect<void>,
	make: (path: string) => DocumentEvent,
): Effect.Effect<void> =>
	Option.match(LspUri.toPath(uri, URI_OPTIONS), { onNone: () => Effect.void, onSome: (path) => onEvent(make(path)) });

/**
 * Registers the four textDocument/did* handlers; non-file URIs are dropped.
 * A `didChange` uses its last content change (Full sync sends exactly one
 * whole-document change); one with no content changes is ignored.
 *
 * @internal
 */
export const registerDocumentSync = (
	transport: LspTransportShape,
	onEvent: (event: DocumentEvent) => Effect.Effect<void>,
): Effect.Effect<void> =>
	Effect.gen(function* () {
		yield* transport.onNotification<DidOpenTextDocumentParams>(DOCUMENT_EVENT_METHOD.open, ({ textDocument }) =>
			forPath(textDocument.uri, onEvent, (path) => ({
				kind: "open",
				path,
				text: textDocument.text,
				version: textDocument.version,
			})),
		);
		yield* transport.onNotification<DidChangeTextDocumentParams>(
			DOCUMENT_EVENT_METHOD.change,
			({ textDocument, contentChanges }) => {
				const last = contentChanges.at(-1);
				if (last === undefined) return Effect.void;
				return forPath(textDocument.uri, onEvent, (path) => ({
					kind: "change",
					path,
					text: last.text,
					version: textDocument.version,
				}));
			},
		);
		yield* transport.onNotification<DidSaveTextDocumentParams>(DOCUMENT_EVENT_METHOD.save, ({ textDocument }) =>
			forPath(textDocument.uri, onEvent, (path) => ({ kind: "save", path })),
		);
		yield* transport.onNotification<DidCloseTextDocumentParams>(DOCUMENT_EVENT_METHOD.close, ({ textDocument }) =>
			forPath(textDocument.uri, onEvent, (path) => ({ kind: "close", path })),
		);
	});
