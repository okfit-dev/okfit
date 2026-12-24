/**
 * `registerCommands`: `workspace/executeCommand` for the six okfit commands
 * `features/names.ts`'s `OKFIT_COMMANDS` advertises -- `okfit.lsp.setStatus`,
 * `okfit.lsp.markVerified`, `okfit.lsp.verifyAndMarkStable`,
 * `okfit.lsp.revalidate`, `okfit.lsp.refresh`, `okfit.lsp.applyMigrationFix`.
 *
 * `okfit.lsp.setStatus`, `okfit.lsp.markVerified` and `okfit.lsp.verifyAndMarkStable`
 * (a draft's verify-and-promote, one edit) compute a `TextEdit` with
 * `features/edits.ts` against the concept's current text (the open buffer,
 * else the file as last loaded) and send it, versioned with that buffer's
 * version (`versionedEdit`), to the client with
 * `transport.sendRequest<ApplyWorkspaceEditParams,
 * ApplyWorkspaceEditResult>("workspace/applyEdit", ...)`, and answer with the
 * client's own result verbatim -- a transport failure of that request already
 * fails as an `LspError` (`LspTransportShape.sendRequest`'s own contract).
 * `okfit.lsp.revalidate` schedules a `full` revalidate (`handle.scheduler.schedule("full")`
 * then `.settle`, the same warm-up path `features/concepts.ts` uses) on one
 * named bundle root or, with no argument, every live session, and answers
 * with the root URIs it revalidated. `okfit.lsp.refresh` is the same with a refresh request (`RootSession.requestRefresh`
 * first), so that revalidate runs every opaque check again.
 *
 * `okfit.lsp.applyMigrationFix` runs one at a time per server, from its revalidate through the client's
 * `workspace/applyEdit` answer, so two fixes on an unopened file (which carries no version for the client to check)
 * never insert the same `/` twice.
 *
 * Every command's arguments are decoded through a small `Schema.Tuple`; a
 * decode failure fails as an `LspError` naming the expected shape. An
 * `EditFailure` from `edits.ts` fails as an `LspError` whose message is
 * `describeFailure(...)`; an unrecognized command id fails as an `LspError`
 * naming it.
 *
 * @packageDocumentation
 */

import { AtomicFile } from "@effected/files";
import type { Git } from "@effected/git";
import { LspEdit, LspUri } from "@effected/lsp";
import { Status } from "@okfit/core";
import { classifyLink } from "@okfit/engine";
import type { FileSystem, Path } from "effect";
import { DateTime, Effect, Option, Result, Schema, Semaphore } from "effect";
import type { Digest } from "effect/crypto";
import { hasBom, withoutBom } from "../convert/bom.js";
import { URI_OPTIONS } from "../convert/platform.js";
import { LspError } from "../errors.js";
import type { LspTransportShape } from "../protocol/LspTransport.js";
import type {
	ApplyWorkspaceEditParams,
	ApplyWorkspaceEditResult,
	ExecuteCommandParams,
	TextEdit,
	WorkspaceEdit,
} from "../protocol/types.js";
import type { OpenDocuments } from "../session/documents.js";
import type { SessionRegistryShape } from "../session/registry.js";
import type { EditFailure, EditTarget } from "./edits.js";
import {
	derivedStatusOf,
	describeFailure,
	editTarget,
	rawStatusText,
	resolveActor,
	statusTextEdits,
	verifiedStableTextEdits,
	verifiedTextEdits,
	versionedEdit,
} from "./edits.js";
import { MIGRATION_TITLES } from "./names.js";
import { fileRefusal } from "./refusals.js";

/** `[uri, status]` for `okfit.lsp.setStatus`. */
const SetStatusArgs = Schema.Tuple([Schema.String, Status]);
/** `[uri]` for `okfit.lsp.markVerified`. */
const MarkVerifiedArgs = Schema.Tuple([Schema.String]);
/** `[uri]` for `okfit.lsp.verifyAndMarkStable`. */
const VerifyAndMarkStableArgs = Schema.Tuple([Schema.String]);
/** `[uri, kind]` for `okfit.lsp.applyMigrationFix`. */
const ApplyMigrationFixArgs = Schema.Tuple([Schema.String, Schema.Literals(["okf-version", "root-relative-path"])]);
/** `[rootUri?]` for `okfit.lsp.revalidate` and `okfit.lsp.refresh`: the array may be empty. */
const RevalidateArgs = Schema.Tuple([Schema.optionalKey(Schema.String)]);

/** `params.arguments` (`undefined` when the client sent none) decoded through `schema`, or `LspError` naming `expected`. */
const decodeArgs = <S extends Schema.ConstraintDecoder<unknown>>(
	schema: S,
	args: ReadonlyArray<unknown> | undefined,
	expected: string,
): Effect.Effect<S["Type"], LspError> => {
	const result = Schema.decodeUnknownResult(schema)(args ?? []);
	return Result.isFailure(result)
		? Effect.fail(new LspError({ code: -32602, message: expected }))
		: Effect.succeed(result.success);
};

/** `failure` as an `LspError`, `describeFailure`'s message under the "request failed" JSON-RPC code. */
const toLspError = (failure: EditFailure): LspError =>
	new LspError({ code: -32803, message: describeFailure(failure) });

/** `LspError` for a `uri` that is not a `file:` URI: mirrors `describeFailure`'s `NotAConcept` wording. */
const notAConcept: LspError = toLspError({ _tag: "NotAConcept" });

/**
 * Send `edits` to the client as a single-file, versioned `workspace/applyEdit`
 * under `label`, and answer its result verbatim -- the round trip
 * `okfit.lsp.setStatus` and `okfit.lsp.markVerified` both make, differing
 * only in which edits they compute and what they label the edit.
 */
const applyConceptEdit = (
	transport: LspTransportShape,
	uri: string,
	target: EditTarget,
	label: string,
	edits: ReadonlyArray<TextEdit>,
): Effect.Effect<ApplyWorkspaceEditResult, LspError> =>
	transport.sendRequest<ApplyWorkspaceEditParams, ApplyWorkspaceEditResult>("workspace/applyEdit", {
		label,
		edit: versionedEdit(uri, target, edits),
	});

/**
 * Resolves the file's bundle set fresh and fails with the refusal (`refusals.ts`) when its bundle cannot be written: a
 * read-only, invalid or absent bundle, a file in none, or a set that did not resolve. Runs before anything else a
 * write command does.
 */
const guardWrite = (
	registry: SessionRegistryShape,
	uri: string,
): Effect.Effect<void, LspError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = LspUri.toPath(uri, URI_OPTIONS);
		if (Option.isNone(path)) return yield* Effect.fail(notAConcept);
		const refusal = yield* fileRefusal(yield* registry.sessionFor(path.value, { resolve: true }), path.value);
		if (refusal !== null) return yield* Effect.fail(refusal);
	});

/** The concept at `uri` as the editor currently holds it, or `notAConcept`. */
const targetFor = (
	registry: SessionRegistryShape,
	documents: OpenDocuments,
	uri: string,
): Effect.Effect<EditTarget, LspError> =>
	Effect.gen(function* () {
		const path = LspUri.toPath(uri, URI_OPTIONS);
		if (Option.isNone(path)) return yield* Effect.fail(notAConcept);
		// A session built a moment ago (a fresh handle after a config change, a set that just recovered) has no snapshot until
		// its first full revalidate: run it now and wait, rather than answering that nothing there is a concept.
		const owner = yield* registry.sessionAt(path.value);
		if (Option.isSome(owner) && Option.isNone(yield* owner.value.session.bundle())) {
			yield* Effect.andThen(owner.value.scheduler.schedule("full"), owner.value.scheduler.settle);
		}
		const target = yield* editTarget(registry, documents, path.value);
		if (Option.isNone(target)) return yield* Effect.fail(notAConcept);
		return target.value;
	});

const handleSetStatus = (
	registry: SessionRegistryShape,
	documents: OpenDocuments,
	transport: LspTransportShape,
	args: ReadonlyArray<unknown> | undefined,
): Effect.Effect<ApplyWorkspaceEditResult, LspError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const [uri, status] = yield* decodeArgs(SetStatusArgs, args, "okfit.lsp.setStatus expects [uri, status]");
		yield* guardWrite(registry, uri);
		const target = yield* targetFor(registry, documents, uri);
		const edits = yield* statusTextEdits(target, status).pipe(Effect.mapError(toLspError));
		return yield* applyConceptEdit(transport, uri, target, `Set status: ${status}`, edits);
	});

const handleMarkVerified = (
	registry: SessionRegistryShape,
	documents: OpenDocuments,
	transport: LspTransportShape,
	args: ReadonlyArray<unknown> | undefined,
): Effect.Effect<ApplyWorkspaceEditResult, LspError, Git | Digest.Digest | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const [uri] = yield* decodeArgs(MarkVerifiedArgs, args, "okfit.lsp.markVerified expects [uri]");
		yield* guardWrite(registry, uri);
		const target = yield* targetFor(registry, documents, uri);
		const derived = derivedStatusOf(target.status);
		if (derived === "draft") return yield* Effect.fail(toLspError({ _tag: "DraftCannotBeVerified" }));
		if (derived === "deprecated") return yield* Effect.fail(toLspError({ _tag: "DeprecatedCannotBeVerified" }));
		if (derived === "unknown") {
			return yield* Effect.fail(
				toLspError({ _tag: "UnknownStatusCannotBeVerified", status: rawStatusText(target.status) }),
			);
		}
		const actor = yield* resolveActor(target.handle).pipe(Effect.mapError(toLspError));
		const now = yield* DateTime.now;
		const edits = yield* verifiedTextEdits(target, actor, now).pipe(Effect.mapError(toLspError));
		return yield* applyConceptEdit(transport, uri, target, "Mark verified", edits);
	});

const handleVerifyAndMarkStable = (
	registry: SessionRegistryShape,
	documents: OpenDocuments,
	transport: LspTransportShape,
	args: ReadonlyArray<unknown> | undefined,
): Effect.Effect<ApplyWorkspaceEditResult, LspError, Git | Digest.Digest | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const [uri] = yield* decodeArgs(VerifyAndMarkStableArgs, args, "okfit.lsp.verifyAndMarkStable expects [uri]");
		yield* guardWrite(registry, uri);
		const target = yield* targetFor(registry, documents, uri);
		const derived = derivedStatusOf(target.status);
		if (derived === "unknown") {
			return yield* Effect.fail(
				toLspError({ _tag: "UnknownStatusCannotBeVerified", status: rawStatusText(target.status) }),
			);
		}
		if (derived !== "draft") return yield* Effect.fail(toLspError({ _tag: "NotADraft" }));
		const actor = yield* resolveActor(target.handle).pipe(Effect.mapError(toLspError));
		const now = yield* DateTime.now;
		const edits = yield* verifiedStableTextEdits(target, actor, now).pipe(Effect.mapError(toLspError));
		return yield* applyConceptEdit(transport, uri, target, "Mark verified and stable", edits);
	});

/** Result of `okfit.lsp.revalidate` and `okfit.lsp.refresh`. @public */
export interface RevalidateResult {
	/** The root URIs of every session the command scheduled a `full` revalidate for. */
	readonly roots: ReadonlyArray<string>;
}

/**
 * `okfit.lsp.revalidate` and `okfit.lsp.refresh`: one `full` revalidate on the named root or every live session; the
 * refresh one first asks each session for a refresh, so that revalidate runs every opaque check again.
 */
const handleRevalidate = (
	registry: SessionRegistryShape,
	args: ReadonlyArray<unknown> | undefined,
	command: "okfit.lsp.revalidate" | "okfit.lsp.refresh",
): Effect.Effect<RevalidateResult, LspError> =>
	Effect.gen(function* () {
		const [rootUri] = yield* decodeArgs(RevalidateArgs, args, `${command} expects [rootUri?]`);
		const handles = yield* registry.sessions;
		const rootPath = rootUri === undefined ? Option.none<string>() : LspUri.toPath(rootUri, URI_OPTIONS);
		const targets =
			rootUri === undefined ? handles : handles.filter((handle) => Option.contains(rootPath, handle.bundleRoot));
		yield* Effect.forEach(
			targets,
			(handle) =>
				Effect.andThen(
					command === "okfit.lsp.refresh" ? handle.session.requestRefresh() : Effect.void,
					Effect.andThen(handle.scheduler.schedule("full"), handle.scheduler.settle),
				),
			{ discard: true, concurrency: "unbounded" },
		);
		return { roots: targets.map((handle) => LspUri.fromPath(handle.bundleRoot, URI_OPTIONS)) };
	});

/**
 * Why a confined re-read of `relative` was refused, by asking the engine's `classifyLink` (the write's own rule, sorted by the file's full real path) what stands there now: a
 * link that leaves the bundle (or dangles), a link that stays inside it, or no link at all (the file changed under the
 * read, or vanished).
 */
const refusedReadReason = (root: string, relative: string) =>
	classifyLink(root, relative).pipe(
		Effect.map((classified) =>
			classified._tag === "Confined"
				? `${relative} changed while it was read; try again`
				: classified._tag === "Outside"
					? `${relative} links out of the bundle, so it is not edited`
					: `${relative} is a link to ${classified.inside}, so it is not edited`,
		),
		Effect.orElseSucceed(() => `${relative} changed while it was read; try again`),
	);

/**
 * `okfit.lsp.applyMigrationFix [uri, kind]`: plan one fix kind for one file over the editor's buffers and send it as
 * one versioned `workspace/applyEdit`. The session revalidates and settles first (the plan runs against the last
 * revalidated bundle), a refusal is surfaced as the engine's own text, and a buffer that moved meanwhile is refused
 * rather than overwritten. Nothing is written by the server.
 */
const handleApplyMigrationFix = (
	registry: SessionRegistryShape,
	documents: OpenDocuments,
	transport: LspTransportShape,
	args: ReadonlyArray<unknown> | undefined,
): Effect.Effect<ApplyWorkspaceEditResult, LspError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const [uri, kind] = yield* decodeArgs(
			ApplyMigrationFixArgs,
			args,
			"okfit.lsp.applyMigrationFix expects [uri, kind]",
		);
		const failWith = (message: string) => Effect.fail(new LspError({ code: -32803, message }));
		yield* guardWrite(registry, uri);
		const path = LspUri.toPath(uri, URI_OPTIONS);
		const owner = Option.isSome(path) ? yield* registry.sessionFor(path.value) : Option.none();
		if (Option.isNone(path) || Option.isNone(owner)) return yield* failWith("the file is not in a bundle");
		const handle = owner.value;
		const relative = path.value.slice(handle.bundleRoot.length + 1);
		const opened = yield* documents.get(path.value);
		const startVersion = Option.isSome(opened) ? opened.value.version : null;
		yield* Effect.andThen(handle.scheduler.schedule("edit"), handle.scheduler.settle);
		const now = yield* DateTime.now;
		const planned = yield* handle.session
			.planMigration({ files: [relative], only: [kind], now })
			.pipe(Effect.mapError((error) => new LspError({ code: -32803, message: error.message })));
		if (Option.isNone(planned)) return yield* failWith("the bundle already reads as OKF 0.3; nothing to migrate");
		const refusals = planned.value.refused.filter((entry) => entry.file === relative);
		if (refusals.length > 0) return yield* failWith(refusals.map((entry) => entry.reason).join("; "));
		const edit = planned.value.edits.find((entry) => entry.path === relative);
		if (edit === undefined) return yield* failWith("nothing left to fix");
		const current = yield* documents.get(path.value);
		const version = Option.isSome(current) ? current.value.version : null;
		if (version !== startVersion || Option.isSome(current) !== Option.isSome(opened)) {
			return yield* failWith("the document changed while the fix was planned; try again");
		}
		// An unopened file carries no version for the client to check, so re-read it now: a disk change since the
		// revalidate would land the range on different text. The engine's write-time recheck does not run here, because
		// the client performs the write, so the read asks the write's own rule: `AtomicFile.readText` with `confineTo`
		// refuses a link at the file or above it (the plan never edits one) and checks again after the read. A refusal
		// is sorted by what stands at the path now.
		if (Option.isNone(current)) {
			const onDisk = yield* AtomicFile.readText(path.value, { confineTo: handle.bundleRoot }).pipe(
				Effect.catchTag("AtomicFileReadError", (error) =>
					error.isConfinementRefusal
						? refusedReadReason(handle.bundleRoot, relative).pipe(Effect.flatMap((message) => failWith(message)))
						: failWith(error.cause.message),
				),
			);
			if (withoutBom(onDisk.text) !== edit.before) {
				return yield* failWith("the file changed on disk while the fix was planned; try again");
			}
		}
		// The buffer as the client holds it, else the file as the plan read it (no BOM). The plan's text restores a file's
		// BOM from its raw bytes, so both texts are put on the same BOM footing and the edit never covers it.
		const before = Option.isSome(current) ? current.value.text : edit.before;
		const after = `${hasBom(before) ? "\uFEFF" : ""}${withoutBom(edit.text)}`;
		const title = MIGRATION_TITLES[kind];
		// One minimal edit; identical texts give none, and an empty edit list changes nothing.
		const workspaceEdit: WorkspaceEdit = LspEdit.workspace(
			uri,
			version,
			Option.toArray(LspEdit.replacement(before, after)),
		);
		return yield* transport.sendRequest<ApplyWorkspaceEditParams, ApplyWorkspaceEditResult>("workspace/applyEdit", {
			label: title,
			edit: workspaceEdit,
		});
	});

/** `LspError` naming an unrecognized command id. */
const unknownCommand = (command: string): LspError =>
	new LspError({ code: -32601, message: `Unknown command ${command}` });

const dispatch = (
	migrationLock: Semaphore.Semaphore,
	registry: SessionRegistryShape,
	documents: OpenDocuments,
	transport: LspTransportShape,
	params: ExecuteCommandParams,
): Effect.Effect<unknown, LspError, Git | Digest.Digest | FileSystem.FileSystem | Path.Path> => {
	switch (params.command) {
		case "okfit.lsp.setStatus":
			return handleSetStatus(registry, documents, transport, params.arguments);
		case "okfit.lsp.markVerified":
			return handleMarkVerified(registry, documents, transport, params.arguments);
		case "okfit.lsp.verifyAndMarkStable":
			return handleVerifyAndMarkStable(registry, documents, transport, params.arguments);
		case "okfit.lsp.revalidate":
		case "okfit.lsp.refresh":
			return handleRevalidate(registry, params.arguments, params.command);
		case "okfit.lsp.applyMigrationFix":
			// One at a time, from the revalidate through the client's applyEdit answer: a second fix on an unopened file
			// (no version to check) would otherwise be planned from the same text and insert its `/` again.
			return migrationLock.withPermits(1)(handleApplyMigrationFix(registry, documents, transport, params.arguments));
		default:
			return Effect.fail(unknownCommand(params.command));
	}
};

/**
 * Wires `workspace/executeCommand` onto `transport` for the five okfit
 * commands, computing edits against `documents`' open buffers. See the file
 * header for each command's argument shape, result and failure mapping.
 *
 * @internal
 */
export const registerCommands = (
	transport: LspTransportShape,
	registry: SessionRegistryShape,
	documents: OpenDocuments,
): Effect.Effect<void, never, Git | Digest.Digest | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const context = yield* Effect.context<Git | Digest.Digest | FileSystem.FileSystem | Path.Path>();
		const migrationLock = yield* Semaphore.make(1);
		yield* transport.onRequest<ExecuteCommandParams, unknown>("workspace/executeCommand", (params) =>
			dispatch(migrationLock, registry, documents, transport, params).pipe(Effect.provideContext(context)),
		);
	});
