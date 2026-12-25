/**
 * The LSP protocol types the seam and the features speak, re-exported as
 * types only. The library re-exports `vscode-languageserver-protocol` from
 * its root entry, which is the one this package depends on directly; nothing
 * here is a runtime value, so importing this file never loads the library.
 *
 * @packageDocumentation
 */
export type {
	/** @internal */
	ApplyWorkspaceEditParams,
	/** @internal */
	ApplyWorkspaceEditResult,
	/** @internal */
	ClientCapabilities,
	/** @internal */
	CodeAction,
	/** @internal */
	CodeActionContext,
	/** @internal */
	CodeActionParams,
	/** @internal */
	Command,
	/** @internal */
	DefinitionParams,
	/** @internal */
	Diagnostic as LspDiagnostic,
	/** @internal */
	DidChangeTextDocumentParams,
	/** @internal */
	DidChangeWatchedFilesParams,
	/** @internal */
	DidChangeWorkspaceFoldersParams,
	/** @internal */
	DidCloseTextDocumentParams,
	/** @internal */
	DidOpenTextDocumentParams,
	/** @internal */
	DidSaveTextDocumentParams,
	/** @internal */
	DocumentLink,
	/** @internal */
	DocumentLinkParams,
	/** @internal */
	ExecuteCommandParams,
	/** @internal */
	Hover,
	/** @internal */
	HoverParams,
	/** @public */
	InitializeParams,
	/** @public */
	InitializeResult,
	/** @internal */
	InlayHint,
	/** @internal */
	InlayHintParams,
	/** @internal */
	Location,
	/** @internal */
	MarkupContent,
	/** @internal */
	Position,
	/** @internal */
	Range,
	/** @internal */
	ReferenceParams,
	/** @internal */
	SymbolInformation,
	/** @internal */
	TextEdit,
	/** @internal */
	WorkspaceEdit,
	/** @internal */
	WorkspaceFolder,
	/** @internal */
	WorkspaceSymbolParams,
} from "vscode-languageserver";

/**
 * The numeric value of the library's `SymbolKind.Object` (19): a workspace
 * symbol's `kind` for every concept (decision 7 of the phase 4 plan).
 * Features never import the library's enums, so the value is spelled out
 * here as a named constant instead.
 *
 * @internal
 */
export const SYMBOL_KIND_OBJECT = 19;

/**
 * The library's `CodeActionKind.QuickFix` value: a code action kind features
 * never import the enum to spell.
 *
 * @internal
 */
export const CODE_ACTION_KIND_QUICKFIX = "quickfix";

/**
 * The library's `InlayHintKind.Type` value: an inlay hint kind features
 * never import the enum to spell.
 *
 * @internal
 */
export const INLAY_HINT_KIND_TYPE = 1;
