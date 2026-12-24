/**
 * The command ids and code action kinds `server.ts` advertises in
 * `INITIALIZE_RESULT.capabilities`, shared with the features that implement
 * them (code actions, execute-command, inlay hints -- LSP roadmap phase 5)
 * and copied into the VS Code extension so both sides agree on the exact
 * strings without either importing the other.
 *
 * @packageDocumentation
 */

/** Command ids the server advertises in `executeCommandProvider.commands`. @public */
export const OKFIT_COMMANDS = [
	"okfit.lsp.setStatus",
	"okfit.lsp.markVerified",
	"okfit.lsp.verifyAndMarkStable",
	"okfit.lsp.revalidate",
	"okfit.lsp.refresh",
	"okfit.lsp.applyMigrationFix",
	"okfit.lsp.applyMigrationFixes",
] as const;

/** The kind of the action that applies every safe fix of a document, under the standard `source.fixAll`. @internal */
export const FIX_ALL_KIND = "source.fixAll.okfit";

/** The title of that action. @internal */
export const FIX_ALL_TITLE = "Fix all safe okfit problems in this file";

/** The kind of the action that applies every safe migration fix of a bundle: a source action, never run by a fix-all on save. @internal */
export const MIGRATE_BUNDLE_KIND = "source.okfit.migrate";

/** The title of that action, and the label of its `workspace/applyEdit`. @internal */
export const MIGRATE_BUNDLE_TITLE = "Apply every safe OKF 0.3 fix in this bundle";

/** Code action kinds the server advertises in `codeActionProvider.codeActionKinds`. @public */
export const OKFIT_CODE_ACTION_KINDS = [
	"quickfix",
	FIX_ALL_KIND,
	MIGRATE_BUNDLE_KIND,
	"okfit.status",
	"okfit.verify",
] as const;

/** The quick fix title and `workspace/applyEdit` label for each migration fix kind, shared by the code action and the command. @internal */
export const MIGRATION_TITLES = {
	"okf-version": 'Declare okf_version "0.3"',
	"root-relative-path": "Root the references in this file that resolve only from the bundle root",
} as const;
