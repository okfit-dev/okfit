/**
 * `serve`: the okfit language server program over an {@link LspTransportShape}.
 *
 * @packageDocumentation
 */

import { LspTrace, LspUri } from "@effected/lsp";
import type { Distribution } from "@okfit/engine";
import { HostRestriction, machineConfigPaths, profileGrantsPath } from "@okfit/engine";
import type { Duration } from "effect";
import { Cause, Deferred, Effect, Exit, Option, Queue, Scope } from "effect";
import { URI_OPTIONS } from "./convert/platform.js";
import { registerCodeActions } from "./features/actions.js";
import { registerBundles } from "./features/bundles.js";
import { registerCommands } from "./features/commands.js";
import { notifyBundleChanged, registerConcepts } from "./features/concepts.js";
import { makeDiagnosticsFeature, makeRevalidatePublisher } from "./features/diagnostics.js";
import { DOCUMENT_EVENT_METHOD, registerDocumentSync } from "./features/documentSync.js";
import { registerHover } from "./features/hover.js";
import { registerInlayHints } from "./features/inlayHints.js";
import { OKFIT_CODE_ACTION_KINDS, OKFIT_COMMANDS } from "./features/names.js";
import { registerNavigation } from "./features/navigation.js";
import { makeProfileWatchers } from "./features/profileWatchers.js";
import { registerWorkspaceSymbols } from "./features/symbols.js";
import { logLine } from "./internal/logLine.js";
import type { ListenOutcome, LspTransportShape } from "./protocol/LspTransport.js";
import { withMessageSpans } from "./protocol/messageSpans.js";
import type {
	DidChangeWatchedFilesParams,
	DidChangeWorkspaceFoldersParams,
	InitializeParams,
	InitializeResult,
} from "./protocol/types.js";
import { makeCoalescer } from "./session/coalesce.js";
import type { OpenDocuments } from "./session/documents.js";
import type { SessionRegistryServices, SessionRegistryShape } from "./session/registry.js";
import { makeSessionRegistry } from "./session/registry.js";
import { makeRepositoryDocuments } from "./session/repository.js";
import { makeUserFiles } from "./session/userFiles.js";
import { CONFIG_READ_LIMIT } from "./session/window.js";
import { LSP_VERSION } from "./version.js";

/**
 * Options for {@link serve}.
 *
 * @public
 */
export interface ServeOptions {
	/** The revalidate debounce; default `"150 millis"`. */
	readonly delay?: Duration.Input;
	/**
	 * Upper bound on how long a steady stream of edits can defer a
	 * revalidate; default `"1 second"`. See `SchedulerOptions.maxWait`
	 * (`session/scheduler.ts`).
	 */
	readonly maxWait?: Duration.Input;
	/** The distribution embedding this server, named in the startup log line. */
	readonly distribution?: Distribution;
}

/**
 * Every service {@link serve} needs: exactly the session registry's.
 *
 * @public
 */
export type ServeServices = SessionRegistryServices;

/** Absolute paths of the `file:` URIs in `uris`; any other URI is dropped. */
const pathsOf = (uris: ReadonlyArray<string>): ReadonlyArray<string> =>
	uris.flatMap((uri) => Option.toArray(LspUri.toPath(uri, URI_OPTIONS)));

/** The workspace folders `initialize` names: `workspaceFolders` when the client sent it, else `rootUri`. */
const initialFolders = (params: InitializeParams): ReadonlyArray<string> => {
	if (params.workspaceFolders !== null && params.workspaceFolders !== undefined) {
		return pathsOf(params.workspaceFolders.map((folder) => folder.uri));
	}
	return params.rootUri === null ? [] : pathsOf([params.rootUri]);
};

/** `MessageType.Warning`; the enum lives in the library, which features never import. */
const MESSAGE_WARNING = 2;

/**
 * What the user is told, once, of a folder whose files do not answer. `kept` is whether it has a config to go on with; a
 * folder without one was never read, or was last read with an error, which its config file shows.
 */
const stalledMessage = (folder: string, kept: boolean): string =>
	logLine(
		`okfit could not read the config of ${folder} in time (it waits ${CONFIG_READ_LIMIT} at most). ${
			kept
				? "It keeps the config it read last, but does not check that folder in full until it can read it again, so what it shows there may be missing or out of date."
				: "It has no config to use for that folder, so it checks nothing there until it can read one."
		} It tries again by itself when the read that is taking so long ends, up to three times in a row, and whenever you open or save a document there or change a config file.`,
	);

const DID_CHANGE_WORKSPACE_FOLDERS = "workspace/didChangeWorkspaceFolders";
const DID_CHANGE_WATCHED_FILES = "workspace/didChangeWatchedFiles";

/**
 * How long the events for a profile's files stay quiet before they are read (a build tool rewrites a file as a burst), and
 * the longest they wait: a burst that never goes quiet is read then.
 */
const PROFILE_FILE_WAIT = { quiet: "200 millis", maxWait: "2 seconds" } as const;

/** The methods whose work `serve` queues: the four document events and the two workspace notifications. The compiler holds the span attribute to this bounded set. */
type QueuedMethod =
	| (typeof DOCUMENT_EVENT_METHOD)[keyof typeof DOCUMENT_EVENT_METHOD]
	| typeof DID_CHANGE_WORKSPACE_FOLDERS
	| typeof DID_CHANGE_WATCHED_FILES;

/**
 * The one queued notification that opens no span: a keystroke must add no root. A `didChange` arrives per edit, so a
 * span for each would put a root in the trace for every keystroke, and the work a `didChange` causes (a buffer edit,
 * then a debounced revalidate) is already traced where it matters: the revalidate's own `Engine.dispatch`, which no
 * message span parents (a debounce coalesces several messages, so it has no single cause).
 */
const UNSPANNED_NOTIFICATION = DOCUMENT_EVENT_METHOD.change;

const INITIALIZE_RESULT: InitializeResult = {
	capabilities: {
		// TextDocumentSyncKind.Full is 1; the enum lives in the library, which features never import.
		textDocumentSync: { openClose: true, change: 1, save: true },
		workspace: { workspaceFolders: { supported: true, changeNotifications: true } },
		documentLinkProvider: { resolveProvider: false },
		definitionProvider: true,
		referencesProvider: true,
		hoverProvider: true,
		workspaceSymbolProvider: true,
		codeActionProvider: { codeActionKinds: [...OKFIT_CODE_ACTION_KINDS] },
		executeCommandProvider: { commands: [...OKFIT_COMMANDS] },
		inlayHintProvider: true,
		experimental: { okfitConcepts: true, okfitBundles: true },
	},
	serverInfo: { name: "okfit-lsp", version: LSP_VERSION },
};

/**
 * Wires lifecycle, sync and diagnostics onto the transport, then listens.
 *
 * Every notification handler enqueues its work on one queue that a single
 * fiber drains in order, so document events and workspace-folder changes
 * apply in the order the client sent them even though the transport runs
 * each handler on its own fiber. A defect in one unit of work is logged and
 * the queue keeps draining. `shutdown` first waits for the queue to drain
 * up to its own arrival, then for every session's scheduler to settle, so
 * work the client sent before `shutdown` is revalidated and published
 * before the response. It waits for that work no longer than for a
 * folder's files (`CONFIG_READ_LIMIT`), then answers without it.
 *
 * Every request and notification runs under one `LspTrace` span naming its
 * method and nothing from its params: a request's handler (`withMessageSpans`),
 * a notification's queued unit, so the span covers the work and not the
 * enqueue. A debounced revalidate is a root, never a child of the message
 * that scheduled it. These messages get no span: `textDocument/didChange` (a
 * keystroke adds no root), `exit`, the `$/` protocol messages the JSON-RPC
 * library handles itself, the transport's own input-ended sentinel, and a
 * `didOpen`, `didSave` or `didClose` whose URI is not `file:` (it enqueues
 * nothing).
 *
 * The client's `initializationOptions.workspaceTrusted` set to anything but `true` (a restricted-mode workspace sends
 * `false`; absent means trusted) holds the code of every path or package profile in every project, whatever the config says, and the finding says so.
 *
 * @public
 */
export const serve = (
	transport: LspTransportShape,
	options?: ServeOptions,
): Effect.Effect<ListenOutcome, never, ServeServices | Scope.Scope> =>
	Effect.suspend(() => {
		// What the client said of its workspace at `initialize`, read by the engine each time it resolves a project.
		const host: HostBox = { reason: undefined };
		return serveUnder(transport, options, host).pipe(
			Effect.provideService(HostRestriction, { reason: () => host.reason }),
		);
	});

/** What the client's `initializationOptions` said about the workspace: the reason profile code is held, once it is known. */
interface HostBox {
	reason: string | undefined;
}

/**
 * Why the host holds profile code: a `workspaceTrusted` among the client's `initializationOptions` that is anything but
 * boolean `true`. Only an absent key (no options, or options without it) or `true` is trusted, so a client that sends
 * `"false"`, `0`, `{}` or `null` holds the code instead of running it by a misreading.
 */
const restrictionOf = (params: InitializeParams): string | undefined => {
	const options = params.initializationOptions as unknown;
	if (typeof options !== "object" || options === null || !("workspaceTrusted" in options)) return undefined;
	return options.workspaceTrusted === true
		? undefined
		: "the editor is in restricted mode (the workspace is not trusted)";
};

const serveUnder = (
	transport: LspTransportShape,
	options: ServeOptions | undefined,
	host: HostBox,
): Effect.Effect<ListenOutcome, never, ServeServices | Scope.Scope> =>
	Effect.gen(function* () {
		// Every request handler (and `initialized`) is registered on this wrapped transport, so the one wrap runs each in its span.
		const traced = withMessageSpans(transport);
		const delay = options?.delay ?? "150 millis";
		const maxWait = options?.maxWait ?? "1 second";
		const distribution = options?.distribution;

		// The publisher reads each URI's BOM state from the open-document memory `makeDiagnosticsFeature` builds below,
		// after the registry the publisher is a constructor option of (the same forward reference as `conceptsBox`).
		// Until it is set nothing is open, so no URI has a BOM.
		const memoryBox: { documents: OpenDocuments | undefined } = { documents: undefined };
		// A full revalidate resolves its folder through the registry, built after the publisher: until it is set a
		// revalidate validates what the window holds.
		const linksBox: { registry: SessionRegistryShape | undefined } = { registry: undefined };
		// The profile watchers need the registry, built after the publisher whose callback asks them to sync.
		const watchersBox: { sync: Effect.Effect<void> | undefined } = { sync: undefined };
		// What moves an open document with its bundle is work like an event's, so it is queued with the events, once there is a queue.
		const readAgainBox: { queue: Effect.Effect<void> } = { queue: Effect.void };
		const setChangedBox: { queue: Effect.Effect<void> | undefined } = { queue: undefined };
		const serveScope = yield* Scope.Scope;
		const publisher = yield* makeRevalidatePublisher(
			traced,
			{ get: (path) => memoryBox.documents?.get(path) ?? Effect.succeed(Option.none()) },
			{ registry: () => linksBox.registry },
		);
		// `registerConcepts` (built below, after `registry`) needs `registry`
		// to exist first, but the registry's callbacks here need `registerConcepts`'s
		// `forgetWarmup` -- the same box-a-forward-reference pattern
		// `session/registry.ts`'s `buildSession` uses for its own scheduler
		// callback. `forgetWarmup` is set once, right after `registerConcepts`
		// resolves, before any callback can observe it unset.
		const conceptsBox: { forgetWarmup: ((root: string) => Effect.Effect<void>) | undefined } = {
			forgetWarmup: undefined,
		};
		const forgetWarmup = (root: string): Effect.Effect<void> =>
			Effect.suspend(() => conceptsBox.forgetWarmup?.(root) ?? Effect.void);
		const outside = yield* makeRepositoryDocuments(traced, { delay, maxWait });
		const registry = yield* makeSessionRegistry({
			delay,
			maxWait,
			// A resolution may have moved the profile files; the client is asked in a fiber of its own, never in the caller's.
			onResolve: (folder, resolution, rejections) =>
				Effect.andThen(
					Effect.andThen(publisher.publishSet(folder, resolution, rejections), outside.onResolve(folder, resolution)),
					Effect.forkIn(
						Effect.suspend(() => watchersBox.sync ?? Effect.void),
						serveScope,
					),
				),
			onSetChanged: (folder) =>
				Effect.andThen(
					notifyBundleChanged(traced, folder, "set"),
					Effect.suspend(() => setChangedBox.queue ?? Effect.void),
				),
			onStalled: (folder, kept) => {
				const message = stalledMessage(folder, kept);
				return Effect.andThen(
					Effect.logWarning(`okfit-lsp: ${message}`),
					traced.sendNotification("window/showMessage", { type: MESSAGE_WARNING, message }),
				);
			},
			onLateReadEnd: Effect.suspend(() => readAgainBox.queue),
			onFolderDropped: (folder) => Effect.andThen(publisher.clearSet(folder), outside.onFolderDropped(folder)),
			// A root whose entry changed, or whose config an event accepted, is warmed up afresh by the next `okfit/concepts`.
			onEntryChanged: (handle) => forgetWarmup(handle.bundleRoot),
			onConfigAccepted: (handle) => forgetWarmup(handle.bundleRoot),
			onRevalidate: (handle, tier) =>
				Effect.andThen(publisher.publish(handle, tier), notifyBundleChanged(traced, handle.bundleRoot, "revalidated")),
			onDispose: (handle) =>
				Effect.andThen(
					Effect.andThen(publisher.clear(handle.bundleRoot), notifyBundleChanged(traced, handle.bundleRoot, "dropped")),
					forgetWarmup(handle.bundleRoot),
				),
		});
		const feature = yield* makeDiagnosticsFeature(registry, outside);
		memoryBox.documents = feature.documents;
		linksBox.registry = registry;

		const work = yield* Queue.unbounded<Effect.Effect<void>>();
		yield* Effect.forkScoped(
			Effect.forever(
				Effect.gen(function* () {
					const next = yield* Queue.take(work);
					const exit = yield* Effect.exit(next);
					if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
						yield* Effect.logWarning(`okfit-lsp: a notification handler failed: ${Cause.pretty(exit.cause)}`);
					}
				}),
			),
		);
		const enqueue = (effect: Effect.Effect<void>): Effect.Effect<void> => Effect.asVoid(Queue.offer(work, effect));
		setChangedBox.queue = enqueue(feature.onSetsChanged);
		readAgainBox.queue = enqueue(feature.onReadAgain);
		// The one place a notification's work is queued: the span wraps the unit, so it opens when the worker runs the
		// work (the unit's own spans are its children) and not when the handler enqueues it. `method` is always one of
		// the server's own literals, so the attribute's values stay a bounded set.
		const enqueueNotification = (method: QueuedMethod, unit: Effect.Effect<void>): Effect.Effect<void> =>
			enqueue(method === UNSPANNED_NOTIFICATION ? unit : LspTrace.notification(unit, method));

		// Whether the client declared `textDocument.codeAction.disabledSupport`; set in `onInitialize`, read per request.
		// `watchProfiles`: whether it can register file watchers by relative pattern, which the profile files are watched by.
		const capabilityBox = { disabledSupport: false, watchProfiles: false, initialized: false };
		// The user's profile-code grants file and the user and system config files: watched with the profile files, and a change
		// to one of them judges every profile again.
		const userFiles = yield* makeUserFiles([yield* profileGrantsPath, ...(yield* machineConfigPaths())]);
		const watchers = yield* makeProfileWatchers(
			traced,
			registry,
			// A client takes no request from the server before it has sent `initialized`.
			() => capabilityBox.watchProfiles && capabilityBox.initialized,
			Effect.succeed(userFiles.paths),
			registry.mountPaths,
		);
		watchersBox.sync = watchers.sync;
		yield* traced.onInitialize((params) =>
			Effect.suspend(() => {
				host.reason = restrictionOf(params);
				capabilityBox.disabledSupport = params.capabilities.textDocument?.codeAction?.disabledSupport === true;
				const watching = params.capabilities.workspace?.didChangeWatchedFiles;
				capabilityBox.watchProfiles =
					watching?.dynamicRegistration === true && watching.relativePatternSupport === true;
				return Effect.as(registry.setFolders(initialFolders(params)), INITIALIZE_RESULT);
			}),
		);
		yield* traced.onInitialized(() =>
			Effect.andThen(
				Effect.logInfo(
					distribution === undefined
						? `okfit-lsp ${LSP_VERSION}`
						: `okfit-lsp ${LSP_VERSION} via ${distribution.name} ${distribution.version}`,
				),
				// The folders resolved during `initialize`, before the client could take a registration.
				Effect.suspend(() => {
					capabilityBox.initialized = true;
					return Effect.forkIn(watchers.sync, serveScope);
				}),
			),
		);
		yield* traced.onNotification<DidChangeWorkspaceFoldersParams>(DID_CHANGE_WORKSPACE_FOLDERS, ({ event }) =>
			enqueueNotification(
				DID_CHANGE_WORKSPACE_FOLDERS,
				Effect.gen(function* () {
					yield* registry.removeFolders(pathsOf(event.removed.map((folder) => folder.uri)));
					yield* registry.addFolders(pathsOf(event.added.map((folder) => folder.uri)));
					yield* feature.onSetsChanged;
				}),
			),
		);
		const queueWatched = (paths: ReadonlyArray<string>) =>
			enqueueNotification(DID_CHANGE_WATCHED_FILES, feature.onWatchedFiles(paths));
		// A profile's files are rewritten by the tools that build them as a run of events, and each one that reached the
		// engine would import the module again: they are gathered until the run has been quiet, then queued as one.
		const profileChanges = yield* makeCoalescer(PROFILE_FILE_WAIT, queueWatched);
		const userFileChanges = yield* makeCoalescer(PROFILE_FILE_WAIT, () =>
			enqueueNotification(DID_CHANGE_WATCHED_FILES, feature.onUserFilesChanged),
		);
		yield* traced.onNotification<DidChangeWatchedFilesParams>(DID_CHANGE_WATCHED_FILES, ({ changes }) =>
			Effect.gen(function* () {
				const paths = pathsOf(changes.map((change) => change.uri));
				// A burst of events for the user's files is one re-judging, queued once it has been quiet like a profile's files.
				const ofUser = paths.filter(userFiles.has);
				if (ofUser.length > 0) yield* userFileChanges.offer(ofUser);
				const profileFiles = new Set(yield* registry.profileFiles);
				const profile = paths.filter((path) => profileFiles.has(path));
				if (profile.length > 0) yield* profileChanges.offer(profile);
				const rest = paths.filter((path) => !profileFiles.has(path) && !userFiles.has(path));
				const onlyOfUser = paths.length > 0 && ofUser.length === paths.length;
				// A notification that names no profile file is queued as it always was, an empty one included.
				if (!onlyOfUser && (rest.length > 0 || profile.length === 0)) yield* queueWatched(rest);
			}),
		);
		yield* registerDocumentSync(traced, (event) =>
			enqueueNotification(DOCUMENT_EVENT_METHOD[event.kind], feature.onDocumentEvent(event)),
		);
		yield* registerNavigation(traced, registry, feature.documents);
		yield* registerHover(traced, registry, feature.documents);
		yield* registerWorkspaceSymbols(traced, registry, feature.documents);
		const conceptsFeature = yield* registerConcepts(traced, registry);
		conceptsBox.forgetWarmup = conceptsFeature.forgetWarmup;
		yield* registerBundles(traced, registry);
		yield* registerCodeActions(traced, registry, feature.documents, {
			disabledSupport: () => capabilityBox.disabledSupport,
			outside,
		});
		yield* registerCommands(traced, registry, feature.documents);
		yield* registerInlayHints(traced, registry, feature.documents);
		yield* traced.onShutdown(() =>
			Effect.gen(function* () {
				// What a burst of profile file events has gathered is dropped, not queued: a server that is going away does not
				// import a module version for an edit nobody will see the result of.
				yield* profileChanges.discard;
				yield* userFileChanges.discard;
				// A marker unit: once it runs, every unit queued before shutdown has run and scheduled its revalidate.
				const drained = yield* Deferred.make<void>();
				yield* enqueue(Deferred.succeed(drained, undefined));
				const settled = Effect.gen(function* () {
					yield* Deferred.await(drained);
					const handles = yield* registry.sessions;
					yield* Effect.forEach(handles, (handle) => handle.scheduler.settle, { discard: true });
					yield* outside.settle;
				});
				// The client is answered whatever a unit or a revalidate waits for: a disk that does not answer ends neither.
				yield* Effect.timeoutOption(settled, CONFIG_READ_LIMIT);
			}),
		);

		return yield* traced.listen;
	});
