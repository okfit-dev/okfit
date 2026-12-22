/**
 * `registerCodeActions`: `textDocument/codeAction` over the concept's
 * current text (`edits.ts`'s {@link EditTarget}: the open buffer, else the
 * file as last loaded), resolved once per request and never a trigger or a
 * wait.
 *
 * Three groups of actions (plus the migration quick fixes below, offered before the editTarget lookup so a non-concept file gets them), each computed by `features/edits.ts` and sent as a
 * versioned `WorkspaceEdit` (`versionedEdit`):
 *
 * - **Quick fixes.** When `context.diagnostics` carries a `status-missing`
 *   diagnostic (`code === "status-missing"` and, when it carries `data`,
 *   `data.source === "core.lint"` -- `convert/diagnostic.ts`'s own shape):
 *   `Set status: draft` (`isPreferred`) and `Set status: stable`, kind
 *   `quickfix`, each carrying that diagnostic. Offered wherever the request
 *   range sits, since the client only sends the diagnostic when it overlaps.
 *   When it carries a `verified-drift` diagnostic (same shape check):
 *   `Re-verify as <actor>` (`isPreferred`), the same edit as Mark verified; a
 *   draft or deprecated concept, or an unresolvable actor, gets none. When it
 *   is offered, the identical `Mark verified by` action is skipped.
 *   For each `shape-section-missing` diagnostic (same shape check) whose
 *   message, its depth clause aside, is still one the current text earns: `Insert section "<Name>"`,
 *   which inserts the empty section where the type's shape orders it. A
 *   section with no place gets none. Not preferred: the author still has to
 *   write it. In a read-only bundle it is disabled, as the migration ones are.
 * - **Status actions** (kind `okfit.status`). `Set status: <status>` for each
 *   status the raw frontmatter `status` is not already (all three when it has
 *   no explicit status), in `Status`'s literal order, minus any a quick fix
 *   already offers.
 * - **Verify actions** (kind `okfit.verify`). `Mark verified by <actor>` when
 *   a human actor resolves and the concept is neither a draft, deprecated nor
 *   already verified by that actor (bound, current, covering the current content); on a draft instead,
 *   `Mark verified by <actor> and set status: stable` (one edit, the same
 *   write `okfit verify --stable` performs) when that actor has not yet
 *   verified it.
 *
 * When the client sent `textDocument.codeAction.disabledSupport: true`
 * ({@link CodeActionOptions.disabledSupport}), a verify action that would be
 * offered but for an unknown status or a `generated.at` the entry would not
 * count against (`NotCurrent`) is instead returned as a disabled action: the
 * same title and kind, no `edit` and no `command`, and `disabled.reason` the
 * text `describeFailure` gives that failure. Every other failure still omits
 * the action, and a client without `disabledSupport` gets exactly the set above.
 *
 * The status and verify actions are offered only when the request range
 * intersects the frontmatter block, or `context.only` names their kind; the
 * quick fixes only when `context.only` is absent or names `quickfix`. The
 * resolved actor is cached per session handle (a changed entry installs a fresh
 * handle, so it gets a fresh lookup); a failed resolution is not cached, and
 * is logged at `logDebug` once per session handle.
 *
 * @packageDocumentation
 */

import type { Git } from "@effected/git";
import { LspUri } from "@effected/lsp";
import { ConceptId, Status } from "@okfit/core";
import { untrustedLine } from "@okfit/engine";
import { DateTime, Effect, Option, Result } from "effect";
import type { Digest } from "effect/crypto";
import { URI_OPTIONS } from "../convert/platform.js";
import type { LspTransportShape } from "../protocol/LspTransport.js";
import type { CodeAction, CodeActionParams, Position, Range, TextEdit } from "../protocol/types.js";
import { CODE_ACTION_KIND_QUICKFIX } from "../protocol/types.js";
import type { OpenDocuments } from "../session/documents.js";
import type { SessionHandle, SessionRegistryShape } from "../session/registry.js";
import type { EditFailure, EditTarget } from "./edits.js";
import {
	derivedStatusOf,
	describeFailure,
	editTarget,
	resolveActor,
	sectionInsertions,
	statusTextEdits,
	verifiedStableTextEdits,
	verifiedTextEdits,
	versionedEdit,
} from "./edits.js";
import { MIGRATION_TITLES } from "./names.js";
import { readOnlyReason } from "./refusals.js";

/** `Status`'s own literal order: `draft`, `stable`, `deprecated` (D-28's `Schema.Literals` declaration order). */
const STATUSES: ReadonlyArray<Status> = Status.literals;

/** The statuses a `status-missing` quick fix offers, the first preferred. */
const QUICK_FIX_STATUSES: ReadonlyArray<Status> = ["draft", "stable"];

type ContextDiagnostics = CodeActionParams["context"]["diagnostics"];

/** `diagnostics`' own entries for `code`, `convert/diagnostic.ts`'s exact shape (`code`, `data.source`). */
const diagnosticsWith = (diagnostics: ContextDiagnostics, code: string): ContextDiagnostics =>
	diagnostics.filter(
		(diagnostic) =>
			diagnostic.code === code &&
			(diagnostic.data === undefined || (diagnostic.data as { readonly source?: unknown }).source === "core.lint"),
	);

/**
 * A `shape-section-missing` message without the depth it says the heading was found at. A heading typed or removed at
 * another depth since the diagnostic changes that clause, and the section is still missing.
 */
const withoutDepth = (message: string): string => message.replace(/ \(found at depth \d+\)$/, "");

/** Whether `kind` is one of `only`'s kinds or nested under one (LSP code action kinds are dot-hierarchical). */
const named = (only: ReadonlyArray<string>, kind: string): boolean =>
	only.some((requested) => kind === requested || kind.startsWith(`${requested}.`));

/** `a` before `b` in document order. */
const before = (a: Position, b: Position): boolean =>
	a.line < b.line || (a.line === b.line && a.character < b.character);

/** Whether `request` touches `block` (half-open at `block.end`, the start of the first body line). */
const intersects = (request: Range, block: Range): boolean =>
	before(request.start, block.end) && !before(request.end, block.start);

/**
 * Options for {@link registerCodeActions}.
 *
 * @public
 */
export interface CodeActionOptions {
	/**
	 * Whether the client declared `textDocument.codeAction.disabledSupport`,
	 * read on every request (the capability arrives in `initialize`, after the
	 * feature is registered). Absent means `false`: no disabled action is sent.
	 */
	readonly disabledSupport?: () => boolean;
}

/**
 * Wires `textDocument/codeAction` onto `transport`, answering from the
 * concept's current text (`documents`' open buffer, else `registry`'s
 * last-loaded snapshot). A missing session, an unloaded bundle, a non-`file:`
 * URI, a path outside every bundle root, or unparseable frontmatter all
 * answer `[]` -- never a hang. See the file header for the action set.
 *
 * @public
 */
export const registerCodeActions = (
	transport: LspTransportShape,
	registry: SessionRegistryShape,
	documents: OpenDocuments,
	options?: CodeActionOptions,
): Effect.Effect<void, never, Git | Digest.Digest> =>
	Effect.gen(function* () {
		const context = yield* Effect.context<Git | Digest.Digest>();
		// Keyed by handle identity: a changed entry installs a new handle, so its actor is looked up afresh,
		// and a disposed handle's entry is collected with it.
		const actors = new WeakMap<SessionHandle, string>();
		const loggedFailures = new WeakSet<SessionHandle>();

		const actorFor = (handle: SessionHandle): Effect.Effect<Option.Option<string>, never, Git> =>
			Effect.gen(function* () {
				const cached = actors.get(handle);
				if (cached !== undefined) return Option.some(cached);
				// `Effect.result` converts only the typed `ActorUnresolved` channel; a defect or an interrupt
				// still propagates rather than being read as "no actor".
				const resolved = yield* Effect.result(resolveActor(handle));
				if (Result.isSuccess(resolved)) {
					actors.set(handle, resolved.success);
					return Option.some(resolved.success);
				}
				if (!loggedFailures.has(handle)) {
					loggedFailures.add(handle);
					yield* Effect.logDebug(
						`okfit-lsp: could not resolve a human actor for ${handle.folder}: ${describeFailure(resolved.failure)}`,
					);
				}
				return Option.none<string>();
			});

		const statusAction = (uri: string, target: EditTarget, status: Status): Effect.Effect<Option.Option<CodeAction>> =>
			Effect.map(Effect.option(statusTextEdits(target, status)), (edits) =>
				Option.map(edits, (value) => ({
					title: `Set status: ${status}`,
					kind: "okfit.status",
					edit: versionedEdit(uri, target, value),
				})),
			);

		/**
		 * The verify action `edits` yields. A failure the editor can explain (an unknown status, or a `generated.at` the
		 * entry would not count against) becomes, with `disabledSupport`, a disabled action: no `edit`, no `command`, and
		 * the failure's own text as the reason. Any other failure yields no action.
		 */
		const verifyAction = (
			uri: string,
			target: EditTarget,
			title: string,
			edits: Effect.Effect<ReadonlyArray<TextEdit>, EditFailure, Digest.Digest>,
			disabledSupport: boolean,
		): Effect.Effect<Option.Option<CodeAction>, never, Digest.Digest> =>
			Effect.map(Effect.result(edits), (result): Option.Option<CodeAction> => {
				if (Result.isSuccess(result)) {
					return Option.some({ title, kind: "okfit.verify", edit: versionedEdit(uri, target, result.success) });
				}
				const { failure } = result;
				return disabledSupport && (failure._tag === "UnknownStatusCannotBeVerified" || failure._tag === "NotCurrent")
					? Option.some({ title, kind: "okfit.verify", disabled: { reason: describeFailure(failure) } })
					: Option.none();
			});

		/**
		 * One `quickfix` per fix kind among the request's `migrate` diagnostics, each carrying a command (never an edit:
		 * a command's `workspace/applyEdit` is versioned, a code action's edit is not). Offered in any bundle file, a
		 * concept or not; a concept whose integrity is `current` has ` (then re-verify)` appended to the title.
		 */
		const migrationActions = (
			params: CodeActionParams,
			uri: string,
			path: string,
			disabledSupport: boolean,
		): Effect.Effect<ReadonlyArray<CodeAction>> =>
			Effect.gen(function* () {
				const only = params.context.only;
				if (only !== undefined && !named(only, CODE_ACTION_KIND_QUICKFIX)) return [];
				const byKind = new Map<keyof typeof MIGRATION_TITLES, Array<ContextDiagnostics[number]>>();
				for (const diagnostic of params.context.diagnostics) {
					const data = diagnostic.data as { readonly source?: unknown; readonly fix?: unknown } | undefined;
					if (data?.source !== "migrate" || typeof data.fix !== "string" || !(data.fix in MIGRATION_TITLES)) continue;
					const kind = data.fix as keyof typeof MIGRATION_TITLES;
					byKind.set(kind, [...(byKind.get(kind) ?? []), diagnostic]);
				}
				if (byKind.size === 0) return [];
				const owner = yield* registry.sessionAt(path);
				if (Option.isNone(owner)) return [];
				if (owner.value.access === "read") {
					// A read-only bundle gets no fix, only (for a client that can show them) the reason.
					if (!disabledSupport) return [];
					const reason = readOnlyReason(owner.value);
					return [...byKind].map(
						([kind, diagnostics]): CodeAction => ({
							title: MIGRATION_TITLES[kind],
							kind: CODE_ACTION_KIND_QUICKFIX,
							diagnostics,
							disabled: { reason },
						}),
					);
				}
				const signals = Option.getOrUndefined(yield* owner.value.session.signals());
				const relative = path.slice(owner.value.bundleRoot.length + 1);
				const id = ConceptId.fromPath(relative);
				const current = Option.isSome(id) && signals?.get(id.value)?.integrity === "current";
				return [...byKind].map(([kind, diagnostics]): CodeAction => {
					const title = `${MIGRATION_TITLES[kind]}${current ? " (then re-verify)" : ""}`;
					return {
						title,
						kind: CODE_ACTION_KIND_QUICKFIX,
						diagnostics,
						command: { title, command: "okfit.lsp.applyMigrationFix", arguments: [uri, kind] },
					};
				});
			});

		/**
		 * One `quickfix` per section a `shape-section-missing` diagnostic of the request is about. A diagnostic names its
		 * section only in its message, so it is matched by the message the current text earns, as the publisher sent it, the
		 * depth clause aside: a finding the buffer no longer has matches nothing and gets no action.
		 */
		const insertSectionActions = (
			params: CodeActionParams,
			uri: string,
			target: EditTarget,
			disabledSupport: boolean,
		): Effect.Effect<ReadonlyArray<CodeAction>> =>
			Effect.gen(function* () {
				const only = params.context.only;
				if (only !== undefined && !named(only, CODE_ACTION_KIND_QUICKFIX)) return [];
				const reported = diagnosticsWith(params.context.diagnostics, "shape-section-missing");
				const { handle } = target;
				const readOnly = handle.access === "read";
				if (reported.length === 0 || (readOnly && !disabledSupport)) return [];
				const shown = handle.own ? (text: string) => text : untrustedLine;
				return (yield* sectionInsertions(target)).flatMap(({ heading, message, edits }): ReadonlyArray<CodeAction> => {
					const earned = withoutDepth(shown(message));
					const diagnostics = reported.filter(
						({ message: sent }) => typeof sent === "string" && withoutDepth(sent) === earned,
					);
					if (diagnostics.length === 0) return [];
					return [
						{
							title: `Insert section "${shown(heading)}"`,
							kind: CODE_ACTION_KIND_QUICKFIX,
							diagnostics,
							...(readOnly
								? { disabled: { reason: readOnlyReason(handle) } }
								: { edit: versionedEdit(uri, target, edits) }),
						},
					];
				});
			});

		yield* transport.onRequest<CodeActionParams, ReadonlyArray<CodeAction>>("textDocument/codeAction", (params) =>
			Effect.gen(function* () {
				const uri = params.textDocument.uri;
				const path = LspUri.toPath(uri, URI_OPTIONS);
				if (Option.isNone(path)) return [];
				const disabledSupport = options?.disabledSupport?.() === true;
				const migration = yield* migrationActions(params, uri, path.value, disabledSupport);
				const found = yield* editTarget(registry, documents, path.value);
				if (Option.isNone(found)) return migration;
				const target = found.value;
				const insertSections = yield* insertSectionActions(params, uri, target, disabledSupport);
				// The derived status: an unknown one offers every Set status (choosing one fixes it) and no enabled verify action
				// (only a disabled one, when the client supports it).
				const derived = derivedStatusOf(target.status);
				const only = params.context.only;
				const inFrontmatter = intersects(params.range, target.frontmatter);
				const offer = (kind: string): boolean => (only === undefined ? inFrontmatter : named(only, kind));

				if (target.handle.access === "read") {
					// Nothing is offered into a read-only bundle, and the actor is never resolved. A client that can show
					// disabled actions is told why, once per kind the request would have reached.
					if (!disabledSupport) return migration;
					const reason = readOnlyReason(target.handle);
					return [
						...migration,
						...insertSections,
						...(offer("okfit.status") ? [{ title: "Set status", kind: "okfit.status", disabled: { reason } }] : []),
						...(offer("okfit.verify") ? [{ title: "Mark verified", kind: "okfit.verify", disabled: { reason } }] : []),
					];
				}
				const actions: Array<CodeAction> = [...migration, ...insertSections];
				const statusMissing = diagnosticsWith(params.context.diagnostics, "status-missing")[0];
				const quickFixes =
					statusMissing !== undefined && (only === undefined || named(only, CODE_ACTION_KIND_QUICKFIX))
						? QUICK_FIX_STATUSES
						: [];
				for (const status of quickFixes) {
					const action = yield* statusAction(uri, target, status);
					if (Option.isNone(action)) continue;
					actions.push({
						...action.value,
						kind: CODE_ACTION_KIND_QUICKFIX,
						diagnostics: [statusMissing as NonNullable<typeof statusMissing>],
						isPreferred: status === "draft",
					});
				}

				let reverifyOffered = false;
				const verifiedDrift = diagnosticsWith(params.context.diagnostics, "verified-drift")[0];
				if (verifiedDrift !== undefined && (only === undefined || named(only, CODE_ACTION_KIND_QUICKFIX))) {
					const actor = yield* actorFor(target.handle);
					if (Option.isSome(actor)) {
						const now = yield* DateTime.now;
						// Draft and deprecated concepts fail here and so get no action.
						const edits = yield* Effect.option(verifiedTextEdits(target, actor.value, now));
						if (Option.isSome(edits)) {
							reverifyOffered = true;
							actions.push({
								title: `Re-verify as ${actor.value}`,
								kind: CODE_ACTION_KIND_QUICKFIX,
								diagnostics: [verifiedDrift],
								isPreferred: true,
								edit: versionedEdit(uri, target, edits.value),
							});
						}
					}
				}

				if (offer("okfit.status")) {
					for (const status of STATUSES) {
						if (status === target.status || quickFixes.includes(status)) continue;
						const action = yield* statusAction(uri, target, status);
						if (Option.isSome(action)) actions.push(action.value);
					}
				}

				if (offer("okfit.verify") && derived === "draft") {
					const actor = yield* actorFor(target.handle);
					if (Option.isSome(actor)) {
						const now = yield* DateTime.now;
						const action = yield* verifyAction(
							uri,
							target,
							`Mark verified by ${actor.value} and set status: stable`,
							verifiedStableTextEdits(target, actor.value, now),
							disabledSupport,
						);
						if (Option.isSome(action)) actions.push(action.value);
					}
				}

				// The Re-verify quick fix carries the identical edit, so it replaces Mark verified.
				// An unknown status has no verify branch of its own: it is offered only as a disabled action.
				if (
					offer("okfit.verify") &&
					!reverifyOffered &&
					(derived === "stable" || (derived === "unknown" && disabledSupport))
				) {
					const actor = yield* actorFor(target.handle);
					if (Option.isSome(actor)) {
						const now = yield* DateTime.now;
						const action = yield* verifyAction(
							uri,
							target,
							`Mark verified by ${actor.value}`,
							verifiedTextEdits(target, actor.value, now),
							disabledSupport,
						);
						if (Option.isSome(action)) actions.push(action.value);
					}
				}

				return actions;
			}).pipe(Effect.provideContext(context)),
		);
	});
