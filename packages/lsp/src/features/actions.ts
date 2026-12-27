/**
 * `registerCodeActions`: `textDocument/codeAction` over the concept's
 * current text (`edits.ts`'s {@link EditTarget}: the open buffer, else the
 * file as last loaded), resolved once per request and never a trigger or a
 * wait.
 *
 * Four groups of actions (plus the migration and suppress quick fixes, computed apart from the editTarget lookup so a non-concept file gets them), each computed by `features/edits.ts` and sent as a
 * versioned `WorkspaceEdit` (`versionedEdit`):
 *
 * - **Quick fixes.** When `context.diagnostics` carries a `status-missing`
 *   diagnostic (`code === "status-missing"` and, when it carries `data`,
 *   `data.source === "core.lint"` -- `convert/diagnostic.ts`'s own shape):
 *   `Set status: draft` (`isPreferred`) and `Set status: stable`, kind
 *   `quickfix`, each carrying that diagnostic. Offered wherever the request
 *   range sits, since the client only sends the diagnostic when it overlaps.
 *   When it carries a `verified-drift` or a `resource-changed` diagnostic (same shape check):
 *   `Re-verify as <actor>` (`isPreferred`), the same edit as Mark verified; a
 *   draft or deprecated concept, or an unresolvable actor, gets none. When it
 *   is offered, the identical `Mark verified by` action is skipped.
 *   For each diagnostic whose finding the current text still has and that carries a fix, in any Markdown file of a
 *   bundle: that fix, under its own title (`features/fixActions.ts`). A safe one is preferred; a suggestion (`Insert
 *   section "<Name>"` for a `shape-section-missing`) is not. In a read-only bundle it is disabled, as the migration ones
 *   are.
 *   For each lint code among the diagnostics, in any Markdown file of a bundle: `Suppress <code> on this line` and
 *   `Suppress <code> in this file`, which write an `okfit-disable-next-line` or an `okfit-disable-file` comment
 *   (`features/suppressEdits.ts`), after every other quick fix and never preferred. The first is left out in the
 *   frontmatter, for a finding that names no place, where no comment can cover the line, and in an `index.md` or a
 *   `log.md`, whose lists may hold no comment between them. Also disabled in a read-only bundle.
 * - **Status actions** (kind `okfit.status`). `Set status: <status>` for each
 *   status the raw frontmatter `status` is not already (all three when it has
 *   no explicit status), in `Status`'s literal order, minus any a quick fix
 *   already offers.
 * - **Verify actions** (kind `okfit.verify`; for a concept that cites a resource each carries the command that reads the cited
 *   files when it is chosen, else the edit itself). `Mark verified by <actor>` when
 *   a human actor resolves and the concept is neither a draft, deprecated nor
 *   already verified by that actor (bound, current, covering the current content); on a draft instead,
 *   `Mark verified by <actor> and set status: stable` (one edit, the same
 *   write `okfit verify --stable` performs) when that actor has not yet
 *   verified it.
 *
 * - **Fix all** (kind `source.fixAll.okfit`), only when `context.only` names the kind: every safe fix over the current
 *   text (`features/fixActions.ts`).
 *
 * - **Migrate the bundle** (kind `source.okfit.migrate`), only when `context.only` names the kind, in any Markdown file of a
 *   loaded bundle that reads as older than OKF 0.3: a command that applies every safe migration fix of the bundle as one
 *   edit.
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
import { ConceptId, OkfVersion, Profile, Status, Suppressions, coreNamespaceOf, isLintCode } from "@okfit/core";
import type { FileSystem, Path } from "effect";
import { DateTime, Effect, Option, Result } from "effect";
import type { Digest } from "effect/crypto";
import { fromBufferPosition, hasBom, withoutBom } from "../convert/bom.js";
import { URI_OPTIONS } from "../convert/platform.js";
import type { LspTransportShape } from "../protocol/LspTransport.js";
import type { CodeAction, CodeActionParams, Position, Range, TextEdit } from "../protocol/types.js";
import { CODE_ACTION_KIND_QUICKFIX } from "../protocol/types.js";
import type { OpenDocuments } from "../session/documents.js";
import type { SessionHandle, SessionRegistryShape } from "../session/registry.js";
import type { RepositoryDocuments } from "../session/repository.js";
import type { EditFailure, EditTarget } from "./edits.js";
import {
	conceptIn,
	derivedStatusOf,
	describeFailure,
	editTarget,
	resolveActor,
	statusTextEdits,
	toBufferEdits,
	verifiedStableTextEdits,
	verifiedTextEdits,
	versionedEdit,
} from "./edits.js";
import { fixActions, named } from "./fixActions.js";
import { MIGRATE_BUNDLE_KIND, MIGRATE_BUNDLE_TITLE, MIGRATION_TITLES } from "./names.js";
import { heldReason, readOnlyReason } from "./refusals.js";
import { suppressInFile, suppressOnLine } from "./suppressEdits.js";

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

/** Whether a comment in a document may suppress `code`: a lint code of core, of a family core owns or of a profile. */
const isSuppressible = (code: string): boolean =>
	Suppressions.canCover(code) &&
	(isLintCode(code) || coreNamespaceOf(code) !== undefined || Profile.isProfileCode(code));

/** Whether a diagnostic's `data` leaves it one a comment can cover: not a migration's, nor one about the whole bundle. */
const isAboutFile = (data: { readonly source?: unknown; readonly bundle?: unknown } | undefined): boolean =>
	data?.source !== "migrate" && data?.bundle !== true;

/** Whether `range` is the empty one at a file's start, where a finding that names no place is shown in a file with no frontmatter. */
const isFileStart = ({ start, end }: Range): boolean =>
	start.line === 0 && start.character === 0 && end.line === 0 && end.character === 0;

/** `a` before `b` in document order. */
const before = (a: Position, b: Position): boolean =>
	a.line < b.line || (a.line === b.line && a.character < b.character);

/** Whether `request` touches `block` (half-open at `block.end`, the start of the first body line). */
const intersects = (request: Range, block: Range): boolean =>
	before(request.start, block.end) && !before(request.end, block.start);

/**
 * Options for {@link registerCodeActions}.
 *
 * @internal
 */
export interface CodeActionOptions {
	/**
	 * Whether the client declared `textDocument.codeAction.disabledSupport`,
	 * read on every request (the capability arrives in `initialize`, after the
	 * feature is registered). Absent means `false`: no disabled action is sent.
	 */
	readonly disabledSupport?: () => boolean;
	/** The open documents outside every bundle, whose fix and suppress actions are offered for those the project lints. */
	readonly outside?: RepositoryDocuments;
}

/**
 * Wires `textDocument/codeAction` onto `transport`, answering from the
 * concept's current text (`documents`' open buffer, else `registry`'s
 * last-loaded snapshot). A missing session, an unloaded bundle, a non-`file:`
 * URI, a path outside every bundle root, or unparseable frontmatter all
 * answer `[]` -- never a hang. See the file header for the action set.
 *
 * @internal
 */
export const registerCodeActions = (
	transport: LspTransportShape,
	registry: SessionRegistryShape,
	documents: OpenDocuments,
	options?: CodeActionOptions,
): Effect.Effect<void, never, Git | Digest.Digest | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const context = yield* Effect.context<Git | Digest.Digest | FileSystem.FileSystem | Path.Path>();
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
		 * What a verify action does when chosen: the edit, or for a concept that cites something, the command that reads the
		 * cited files then and makes the same edit with their digests. A request for the actions comes with every move of the
		 * cursor, so it reads no cited file, and a digest taken here could be old by the time the action is chosen.
		 */
		const verifying = (
			uri: string,
			target: EditTarget,
			title: string,
			command: "okfit.lsp.markVerified" | "okfit.lsp.verifyAndMarkStable",
			edits: ReadonlyArray<TextEdit>,
		): Pick<CodeAction, "edit" | "command"> => {
			const { resource, sources = [] } = conceptIn(target)?.frontmatter ?? {};
			return resource === undefined && sources.length === 0
				? { edit: versionedEdit(uri, target, edits) }
				: { command: { title, command, arguments: [uri] } };
		};

		/**
		 * The verify action `edits` yields. A failure the editor can explain (an unknown status, or a `generated.at` the
		 * entry would not count against) becomes, with `disabledSupport`, a disabled action: no `edit`, no `command`, and
		 * the failure's own text as the reason. Any other failure yields no action.
		 */
		const verifyAction = (
			uri: string,
			target: EditTarget,
			title: string,
			command: "okfit.lsp.markVerified" | "okfit.lsp.verifyAndMarkStable",
			edits: Effect.Effect<ReadonlyArray<TextEdit>, EditFailure, Digest.Digest>,
			disabledSupport: boolean,
		): Effect.Effect<Option.Option<CodeAction>, never, Digest.Digest> =>
			Effect.map(Effect.result(edits), (result): Option.Option<CodeAction> => {
				if (Result.isSuccess(result)) {
					return Option.some({
						title,
						kind: "okfit.verify",
						...verifying(uri, target, title, command, result.success),
					});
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

		/** The source action that migrates the whole bundle, when the request names its kind and the bundle reads as older. */
		const migrateBundleActions = (
			params: CodeActionParams,
			uri: string,
			path: string,
			disabledSupport: boolean,
		): Effect.Effect<ReadonlyArray<CodeAction>> =>
			Effect.gen(function* () {
				const { only } = params.context;
				if (only === undefined || !named(only, MIGRATE_BUNDLE_KIND) || !path.endsWith(".md")) return [];
				const owner = Option.getOrUndefined(yield* registry.sessionAt(path));
				if (owner === undefined) return [];
				const bundle = Option.getOrUndefined(yield* owner.session.bundle());
				if (bundle === undefined || !OkfVersion.legacyFallbacks(bundle)) return [];
				const action = { title: MIGRATE_BUNDLE_TITLE, kind: MIGRATE_BUNDLE_KIND };
				if (owner.access === "read") {
					return disabledSupport ? [{ ...action, disabled: { reason: readOnlyReason(owner) } }] : [];
				}
				return [
					{
						...action,
						command: { title: action.title, command: "okfit.lsp.applyMigrationFixes", arguments: [uri] },
					},
				];
			});

		/**
		 * The suppress quick fixes for the lint diagnostics of the request: one for each code and line, then one for each code
		 * over the file. They are computed from the open buffer alone, so a file that is no concept gets them too.
		 */
		const suppressActions = (
			params: CodeActionParams,
			uri: string,
			path: string,
			disabledSupport: boolean,
		): Effect.Effect<ReadonlyArray<CodeAction>> =>
			Effect.gen(function* () {
				const only = params.context.only;
				if (!/\.(?:md|markdown)$/i.test(path) || (only !== undefined && !named(only, CODE_ACTION_KIND_QUICKFIX)))
					return [];
				const reported = params.context.diagnostics.flatMap((diagnostic) =>
					typeof diagnostic.code === "string" &&
					isSuppressible(diagnostic.code) &&
					isAboutFile(diagnostic.data as { readonly source?: unknown; readonly bundle?: unknown } | undefined)
						? [{ code: diagnostic.code, diagnostic }]
						: [],
				);
				if (reported.length === 0) return [];
				const owner = Option.getOrUndefined(yield* registry.sessionAt(path));
				if (owner !== undefined && (!path.endsWith(".md") || Option.isNone(yield* owner.session.bundle()))) return [];
				const open = yield* owner === undefined
					? (options?.outside?.at(path) ?? Effect.succeedNone)
					: documents.get(path);
				if (Option.isNone(open)) return [];
				const refusal = owner?.access === "read" ? readOnlyReason(owner) : undefined;
				if (refusal !== undefined && !disabledSupport) return [];

				const { text } = open.value;
				const bom = hasBom(text);
				const source = withoutBom(text);
				const reserved = owner !== undefined && /(?:^|[\\/])(?:index|log)\.md$/.test(path);
				const wanted = new Map<
					string,
					{
						readonly title: string;
						readonly edit: ReturnType<typeof suppressInFile>;
						readonly diagnostics: Array<ContextDiagnostics[number]>;
					}
				>();
				const want = (
					key: string,
					title: string,
					diagnostic: ContextDiagnostics[number],
					edit: () => ReturnType<typeof suppressInFile>,
				): void => {
					const held = wanted.get(key);
					if (held === undefined) wanted.set(key, { title, edit: edit(), diagnostics: [diagnostic] });
					else held.diagnostics.push(diagnostic);
				};
				for (const { code, diagnostic } of reserved ? [] : reported) {
					const { start, end } = diagnostic.range;
					if (isFileStart({ start: fromBufferPosition(start, bom), end: fromBufferPosition(end, bom) })) continue;
					const { line } = diagnostic.range.start;
					want(`${line} ${code}`, `Suppress ${code} on this line`, diagnostic, () =>
						suppressOnLine(source, line, code),
					);
				}
				for (const { code, diagnostic } of reported)
					want(code, `Suppress ${code} in this file`, diagnostic, () => suppressInFile(source, code));
				return [...wanted.values()].flatMap(({ title, edit, diagnostics }): ReadonlyArray<CodeAction> => {
					if (Option.isNone(edit)) return [];
					return [
						{
							title,
							kind: CODE_ACTION_KIND_QUICKFIX,
							diagnostics,
							...(refusal !== undefined
								? { disabled: { reason: refusal } }
								: { edit: versionedEdit(uri, open.value, toBufferEdits(source, [edit.value], bom)) }),
						},
					];
				});
			});

		/** Every action but the suppress ones, in the order the file header lists them. */
		const otherActions = (
			params: CodeActionParams,
			uri: string,
			path: string,
			disabledSupport: boolean,
		): Effect.Effect<ReadonlyArray<CodeAction>, never, Git | Digest.Digest> =>
			Effect.gen(function* () {
				const migration = [
					...(yield* migrationActions(params, uri, path, disabledSupport)),
					...(yield* migrateBundleActions(params, uri, path, disabledSupport)),
				];
				const found = yield* editTarget(registry, documents, path);
				const fixes = yield* fixActions({
					registry,
					documents,
					outside: options?.outside,
					params,
					uri,
					path,
					disabledSupport,
				});
				if (Option.isNone(found)) return [...migration, ...fixes];
				const target = found.value;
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
						...fixes,
						...(offer("okfit.status") ? [{ title: "Set status", kind: "okfit.status", disabled: { reason } }] : []),
						...(offer("okfit.verify") ? [{ title: "Mark verified", kind: "okfit.verify", disabled: { reason } }] : []),
					];
				}
				const actions: Array<CodeAction> = [...migration, ...fixes];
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
				const drifted = diagnosticsWith(params.context.diagnostics, "verified-drift").slice(0, 1);
				const changed = diagnosticsWith(params.context.diagnostics, "resource-changed");
				if (drifted.length + changed.length > 0 && (only === undefined || named(only, CODE_ACTION_KIND_QUICKFIX))) {
					const actor = yield* actorFor(target.handle);
					if (Option.isSome(actor)) {
						const now = yield* DateTime.now;
						const title = `Re-verify as ${actor.value}`;
						// Draft and deprecated concepts fail here and so get no action.
						const edits = yield* Effect.result(verifiedTextEdits(target, actor.value, now));
						// The concept's own text is verified and the code it cites changed: the command reads that code and decides.
						const codeOnly = changed.length > 0 && Result.isFailure(edits) && edits.failure._tag === "AlreadyVerified";
						if (Result.isSuccess(edits) || codeOnly) {
							reverifyOffered = true;
							actions.push({
								title,
								kind: CODE_ACTION_KIND_QUICKFIX,
								diagnostics: [...drifted, ...changed],
								isPreferred: true,
								...verifying(
									uri,
									target,
									title,
									"okfit.lsp.markVerified",
									Result.isSuccess(edits) ? edits.success : [],
								),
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
							"okfit.lsp.verifyAndMarkStable",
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
							"okfit.lsp.markVerified",
							verifiedTextEdits(target, actor.value, now),
							disabledSupport,
						);
						if (Option.isSome(action)) actions.push(action.value);
					}
				}

				return actions;
			});

		yield* transport.onRequest<CodeActionParams, ReadonlyArray<CodeAction>>("textDocument/codeAction", (params) =>
			Effect.gen(function* () {
				const uri = params.textDocument.uri;
				const path = LspUri.toPath(uri, URI_OPTIONS);
				if (Option.isNone(path)) return [];
				const disabledSupport = options?.disabledSupport?.() === true;
				const others = yield* otherActions(params, uri, path.value, disabledSupport);
				const all = [...others, ...(yield* suppressActions(params, uri, path.value, disabledSupport))];
				const owner = Option.getOrUndefined(yield* registry.sessionAt(path.value));
				if (all.length === 0 || owner?.access === "read") return all;
				// The bundle may be written, or there is none, but the file can lie in one that is read-only all the same.
				const reason = yield* heldReason(registry, owner, path.value);
				if (reason === undefined) return all;
				if (!disabledSupport) return [];
				return all.map(({ edit: _edit, command: _command, isPreferred: _isPreferred, ...action }) => ({
					...action,
					disabled: { reason },
				}));
			}).pipe(Effect.provideContext(context)),
		);
	});
