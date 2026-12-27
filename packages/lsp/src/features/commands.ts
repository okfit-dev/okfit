/**
 * `registerCommands`: `workspace/executeCommand` for the seven okfit commands
 * `features/names.ts`'s `OKFIT_COMMANDS` advertises -- `okfit.lsp.setStatus`,
 * `okfit.lsp.markVerified`, `okfit.lsp.verifyAndMarkStable`,
 * `okfit.lsp.revalidate`, `okfit.lsp.refresh`, `okfit.lsp.applyMigrationFix`,
 * `okfit.lsp.applyMigrationFixes`.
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
 * never insert the same `/` twice. `okfit.lsp.applyMigrationFixes` takes its turn in the same line: it plans every safe
 * fix of the bundle a file is in and sends them as one `workspace/applyEdit`, the version declaration last.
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
import type { CitedRecord, MigrationFixPlan } from "@okfit/engine";
import { citedDigests, classifyLink, migrationRefusalText, notRecordedText, untrustedLine } from "@okfit/engine";
import type { FileSystem } from "effect";
import { DateTime, Effect, Option, Path, Result, Schema, Semaphore } from "effect";
import type { Digest } from "effect/crypto";
import { hasBom, withoutBom } from "../convert/bom.js";
import { URI_OPTIONS } from "../convert/platform.js";
import { LspError } from "../errors.js";
import { logLine } from "../internal/logLine.js";
import type { LspTransportShape } from "../protocol/LspTransport.js";
import type {
	ApplyWorkspaceEditParams,
	ApplyWorkspaceEditResult,
	ExecuteCommandParams,
	TextEdit,
	WorkspaceEdit,
} from "../protocol/types.js";
import type { OpenDocuments } from "../session/documents.js";
import { filePlaceOf } from "../session/places.js";
import type { SessionHandle, SessionLookup, SessionRegistryShape } from "../session/registry.js";
import type { EditFailure, EditTarget } from "./edits.js";
import {
	conceptIn,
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
import { MIGRATE_BUNDLE_TITLE, MIGRATION_TITLES } from "./names.js";
import { fileRefusal, heldRefusal, readOnlyReasonOf, writeRefusal } from "./refusals.js";

/** `[uri, status]` for `okfit.lsp.setStatus`. */
const SetStatusArgs = Schema.Tuple([Schema.String, Status]);
/** `[uri]` for `okfit.lsp.markVerified`. */
const MarkVerifiedArgs = Schema.Tuple([Schema.String]);
/** `[uri]` for `okfit.lsp.verifyAndMarkStable`. */
const VerifyAndMarkStableArgs = Schema.Tuple([Schema.String]);
/** `[uri, kind]` for `okfit.lsp.applyMigrationFix`. */
const ApplyMigrationFixArgs = Schema.Tuple([Schema.String, Schema.Literals(["okf-version", "root-relative-path"])]);
/** `[uri]` for `okfit.lsp.applyMigrationFixes`. */
const ApplyMigrationFixesArgs = Schema.Tuple([Schema.String]);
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
 * Sends `params` to the client as `workspace/applyEdit` and answers its result verbatim, unless one of `files` cannot be
 * written any more: a command waits (for a revalidate, a plan, git) after its first look at the access, and a config read
 * meanwhile can narrow it. The one way a command sends an edit.
 */
const sendEdit = (
	registry: SessionRegistryShape,
	transport: LspTransportShape,
	lookup: SessionLookup,
	files: ReadonlyArray<string>,
	params: ApplyWorkspaceEditParams,
): Effect.Effect<ApplyWorkspaceEditResult, LspError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const places = yield* Effect.forEach(files, filePlaceOf);
		for (const file of files) {
			const refusal = yield* fileRefusal(registry, lookup, file);
			if (refusal !== null) return yield* Effect.fail(refusal);
		}
		// That look reads the disk, so it waits too: the last word is the access on record now.
		const refusal = writeRefusal(lookup);
		if (refusal !== null) return yield* Effect.fail(refusal);
		const limit = yield* registry.fileLimit(places);
		if (limit !== undefined) return yield* Effect.fail(heldRefusal(lookup, readOnlyReasonOf(limit)));
		return yield* transport.sendRequest<ApplyWorkspaceEditParams, ApplyWorkspaceEditResult>(
			"workspace/applyEdit",
			params,
		);
	});

/**
 * Send `edits` to the client as a single-file, versioned `workspace/applyEdit`
 * under `label`, and answer its result verbatim -- the round trip
 * `okfit.lsp.setStatus` and `okfit.lsp.markVerified` both make, differing
 * only in which edits they compute and what they label the edit.
 */
const applyConceptEdit = (
	registry: SessionRegistryShape,
	transport: LspTransportShape,
	{ lookup, path }: Writable,
	uri: string,
	target: EditTarget,
	label: string,
	edits: ReadonlyArray<TextEdit>,
): Effect.Effect<ApplyWorkspaceEditResult, LspError, FileSystem.FileSystem | Path.Path> =>
	sendEdit(registry, transport, lookup, [path], {
		label,
		edit: versionedEdit(uri, target, edits),
	});

/** The file a write command names, and what the registry found for it. */
interface Writable {
	readonly path: string;
	readonly lookup: SessionLookup;
}

/**
 * Resolves the file's bundle set fresh and fails with the refusal (`refusals.ts`) when its bundle cannot be written: a
 * read-only, invalid or absent bundle, a file in none, or a set that did not resolve. Runs before anything else a
 * write command does; {@link sendEdit} asks again at the end.
 */
const guardWrite = (
	registry: SessionRegistryShape,
	uri: string,
): Effect.Effect<Writable, LspError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const path = LspUri.toPath(uri, URI_OPTIONS);
		if (Option.isNone(path)) return yield* Effect.fail(notAConcept);
		const lookup = yield* registry.sessionFor(path.value, { resolve: true });
		const refusal = yield* fileRefusal(registry, lookup, path.value);
		if (refusal !== null) return yield* Effect.fail(refusal);
		return { path: path.value, lookup };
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
		const writable = yield* guardWrite(registry, uri);
		const target = yield* targetFor(registry, documents, uri);
		const edits = yield* statusTextEdits(target, status).pipe(Effect.mapError(toLspError));
		return yield* applyConceptEdit(registry, transport, writable, uri, target, `Set status: ${status}`, edits);
	});

/** Reads the files the concept cites, now that the user asked: their digests go in the edit. */
const citedOf = (
	target: EditTarget,
): Effect.Effect<CitedRecord, LspError, Digest.Digest | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const bundle = yield* target.handle.session.bundle();
		const concept = conceptIn(target);
		if (Option.isNone(bundle) || concept === undefined) return yield* Effect.fail(notAConcept);
		return yield* (yield* citedDigests(target.handle.entry, bundle.value))(concept);
	});

/** Tells the user which cited files a verification that was applied did not record. */
const tellNotRecorded = (
	transport: LspTransportShape,
	answer: ApplyWorkspaceEditResult,
	{ notRecorded }: CitedRecord,
): Effect.Effect<ApplyWorkspaceEditResult> =>
	Effect.gen(function* () {
		if (answer.applied && notRecorded.length > 0)
			yield* transport.sendNotification("window/showMessage", {
				type: MESSAGE_INFO,
				message: logLine(`okfit verified the concept; ${notRecorded.map(notRecordedText).join("; ")}`),
			});
		return answer;
	});

const handleMarkVerified = (
	registry: SessionRegistryShape,
	documents: OpenDocuments,
	transport: LspTransportShape,
	args: ReadonlyArray<unknown> | undefined,
): Effect.Effect<ApplyWorkspaceEditResult, LspError, Git | Digest.Digest | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const [uri] = yield* decodeArgs(MarkVerifiedArgs, args, "okfit.lsp.markVerified expects [uri]");
		const writable = yield* guardWrite(registry, uri);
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
		const cited = yield* citedOf(target);
		const edits = yield* verifiedTextEdits(target, actor, now, cited).pipe(Effect.mapError(toLspError));
		const answer = yield* applyConceptEdit(registry, transport, writable, uri, target, "Mark verified", edits);
		return yield* tellNotRecorded(transport, answer, cited);
	});

const handleVerifyAndMarkStable = (
	registry: SessionRegistryShape,
	documents: OpenDocuments,
	transport: LspTransportShape,
	args: ReadonlyArray<unknown> | undefined,
): Effect.Effect<ApplyWorkspaceEditResult, LspError, Git | Digest.Digest | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const [uri] = yield* decodeArgs(VerifyAndMarkStableArgs, args, "okfit.lsp.verifyAndMarkStable expects [uri]");
		const writable = yield* guardWrite(registry, uri);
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
		const cited = yield* citedOf(target);
		const edits = yield* verifiedStableTextEdits(target, actor, now, cited).pipe(Effect.mapError(toLspError));
		const answer = yield* applyConceptEdit(
			registry,
			transport,
			writable,
			uri,
			target,
			"Mark verified and stable",
			edits,
		);
		return yield* tellNotRecorded(transport, answer, cited);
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
		yield* registry.newEvent;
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

/** Why the unopened file at `path` is not the one a fix was planned from (its text was `before`), or `undefined` when it is. */
const movedOnDisk = (handle: SessionHandle, path: string, relative: string, before: string) =>
	AtomicFile.readText(path, { confineTo: handle.bundleRoot }).pipe(
		Effect.map((onDisk) =>
			withoutBom(onDisk.text) === before ? undefined : "the file changed on disk while the fix was planned; try again",
		),
		Effect.catchTag("AtomicFileReadError", (error) =>
			error.isConfinementRefusal ? refusedReadReason(handle.bundleRoot, relative) : Effect.succeed(error.cause.message),
		),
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
		const { lookup, path } = yield* guardWrite(registry, uri);
		if (Option.isNone(lookup.handle)) return yield* failWith("the file is not in a bundle");
		const handle = lookup.handle.value;
		const relative = path.slice(handle.bundleRoot.length + 1);
		const opened = yield* documents.get(path);
		const startVersion = Option.isSome(opened) ? opened.value.version : null;
		yield* Effect.andThen(handle.scheduler.schedule("edit"), handle.scheduler.settle);
		const now = yield* DateTime.now;
		const planned = yield* handle.session
			.planMigration({ files: [relative], only: [kind], now })
			.pipe(Effect.mapError((error) => new LspError({ code: -32803, message: error.message })));
		if (Option.isNone(planned)) return yield* failWith("the bundle already reads as OKF 0.3; nothing to migrate");
		const refusals = planned.value.refused.filter((entry) => entry.file === relative);
		if (refusals.length > 0) return yield* failWith(refusals.map(migrationRefusalText).join("; "));
		const edit = planned.value.edits.find((entry) => entry.path === relative);
		if (edit === undefined) return yield* failWith("nothing left to fix");
		const current = yield* documents.get(path);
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
			const moved = yield* movedOnDisk(handle, path, relative, edit.before);
			if (moved !== undefined) return yield* failWith(moved);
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
		return yield* sendEdit(registry, transport, lookup, [path], {
			label: title,
			edit: workspaceEdit,
		});
	});

/** `MessageType.Warning` and `MessageType.Info`; the enum lives in the library, which features never import. */
const MESSAGE_WARNING = 2;
const MESSAGE_INFO = 3;

/** How many refusals a message to the user spells out. */
const REFUSALS_SHOWN = 5;

/** `refused` as one line, each with its file; only the first few when there are many. */
const refusalLine = (refused: ReadonlyArray<{ readonly file: string; readonly text: string }>): string => {
	const rest = refused.length - REFUSALS_SHOWN;
	const shown = refused.slice(0, REFUSALS_SHOWN).map(({ file, text }) => untrustedLine(`${file}: ${text}`));
	return [...shown, ...(rest > 0 ? [`and ${rest} more`] : [])].join("; ");
};

/**
 * `okfit.lsp.applyMigrationFixes [uri]`: every safe migration fix of the bundle `uri` is in, planned from the bundle
 * loaded fresh over the editor's buffers and sent as one `workspace/applyEdit`.
 *
 * @remarks
 * The guards are those of `okfit validate --fix`. The plan refuses a file that is a link or links out. A read-only
 * bundle, or a planned file inside a read-only bundle nested in this one, stops the whole run. A file whose buffer or
 * disk text is no longer what the plan read is left out, and then the version is not declared, since a reference may
 * still resolve only from the bundle root. The version's edit is the last of the list, so a client that stops at a
 * failed edit does not declare it. What was refused is shown to the user, since the command's own answer is the client's.
 */
const handleApplyMigrationFixes = (
	registry: SessionRegistryShape,
	documents: OpenDocuments,
	transport: LspTransportShape,
	args: ReadonlyArray<unknown> | undefined,
): Effect.Effect<ApplyWorkspaceEditResult, LspError, FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const [uri] = yield* decodeArgs(ApplyMigrationFixesArgs, args, "okfit.lsp.applyMigrationFixes expects [uri]");
		const failWith = (message: string) => Effect.fail(new LspError({ code: -32803, message }));
		const { lookup } = yield* guardWrite(registry, uri);
		if (Option.isNone(lookup.handle)) return yield* failWith("the file is not in a bundle");
		const handle = lookup.handle.value;
		yield* Effect.andThen(handle.scheduler.schedule("edit"), handle.scheduler.settle);
		const planned = yield* handle.session
			.planMigration({ now: yield* DateTime.now })
			.pipe(Effect.mapError((error) => new LspError({ code: -32803, message: error.message })));
		if (Option.isNone(planned)) return yield* failWith("the bundle already reads as OKF 0.3; nothing to migrate");
		const plan = planned.value;
		const { join } = yield* Path.Path;
		const files = plan.edits.map((edit) => join(handle.bundleRoot, edit.path));
		for (const file of files) {
			const held = yield* fileRefusal(registry, lookup, file);
			if (held !== null) return yield* Effect.fail(held);
		}

		const refused = plan.refused.map((refusal) => ({ file: refusal.file, text: migrationRefusalText(refusal) }));
		const isVersion = (edit: MigrationFixPlan["edits"][number]) => edit.fixes.includes("okf-version");
		const changes: Array<ReturnType<typeof LspEdit.workspace>["documentChanges"][number]> = [];
		let left = 0;
		for (const edit of [...plan.edits.filter((entry) => !isVersion(entry)), ...plan.edits.filter(isVersion)]) {
			if (isVersion(edit) && left > 0) {
				refused.push({
					file: edit.path,
					text: `${left} file(s) were not fixed, so references may still resolve only from the bundle root; the version is not declared; fix them first`,
				});
				continue;
			}
			const file = join(handle.bundleRoot, edit.path);
			// An open buffer is what the user sees, so it is what must still be the text the plan read.
			const open = Option.getOrUndefined(yield* documents.get(file));
			const moved =
				open === undefined
					? yield* movedOnDisk(handle, file, edit.path, edit.before)
					: withoutBom(open.text) === edit.before
						? undefined
						: "the document changed while the fix was planned; try again";
			if (moved !== undefined) {
				refused.push({ file: edit.path, text: moved });
				left += 1;
				continue;
			}
			const before = open?.text ?? edit.before;
			const after = `${hasBom(before) ? "\uFEFF" : ""}${withoutBom(edit.text)}`;
			changes.push(
				...LspEdit.workspace(
					LspUri.fromPath(file, URI_OPTIONS),
					open?.version ?? null,
					Option.toArray(LspEdit.replacement(before, after)),
				).documentChanges,
			);
		}
		if (changes.length === 0) {
			return yield* failWith(refused.length === 0 ? "nothing left to fix" : refusalLine(refused));
		}
		const answer = yield* sendEdit(registry, transport, lookup, files, {
			label: MIGRATE_BUNDLE_TITLE,
			edit: { documentChanges: changes },
		});
		if (answer.applied && (refused.length > 0 || plan.drifts.length > 0)) {
			const parts = [
				...(refused.length > 0 ? [`Not fixed: ${refusalLine(refused)}.`] : []),
				...(plan.drifts.length > 0
					? [`${plan.drifts.length} concept(s) changed since they were verified and need a human to verify them again.`]
					: []),
			];
			yield* transport.sendNotification("window/showMessage", {
				type: refused.length > 0 ? MESSAGE_WARNING : MESSAGE_INFO,
				message: logLine(`okfit fixed ${changes.length} file(s) of the bundle. ${parts.join(" ")}`),
			});
		}
		return answer;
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
		case "okfit.lsp.applyMigrationFixes":
			return migrationLock.withPermits(1)(handleApplyMigrationFixes(registry, documents, transport, params.arguments));
		default:
			return Effect.fail(unknownCommand(params.command));
	}
};

/**
 * Wires `workspace/executeCommand` onto `transport` for the okfit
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
