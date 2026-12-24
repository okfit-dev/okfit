import type { Change, Recomputed, SnapshotNode, Source } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import type { Git } from "@effected/git";
import type { AppDirs, Xdg } from "@effected/xdg";
import type { AnyCheck, BundleLoadError, Diagnostic, LinkGraph, LoadedBundle } from "@okfit/core";
import { Bundle, Graph, OkfitConfig, Profile } from "@okfit/core";
import type { ConceptSignal, GitHistory } from "@okfit/profiles";
import type { Duration, Graph as EffectGraph, PlatformError, Scope } from "effect";
import { Context, DateTime, Effect, Exit, FileSystem, Option, Path, Result, Semaphore, Tracer } from "effect";
import type { Digest } from "effect/crypto";
import { BUILTIN_CHECKS, unknownDisabled, withoutDisabled } from "../checks/registry.js";
import type { RunnerStats } from "../checks/runner.js";
import { makeRunner } from "../checks/runner.js";
import type { CheckStatusEntry } from "../checks/status.js";
import { describeChecksOver } from "../checks/status.js";
import { repositoryTrustFor } from "../config/repositoryTrust.js";
import type { BundleEntry } from "../config/set.js";
import type { FixableFile } from "../fixes/plan.js";
import type { MigrationFixKind } from "../migrate/findings.js";
import { readsOlderThan } from "../migrate/findings.js";
import type { MigrationFixPlan } from "../migrate/fix.js";
import { planMigrationFixes } from "../migrate/fix.js";
import { OverlayDocuments, makeOverlayFileSystem } from "../overlay/layer.js";
import { ProfileResolver } from "../profiles/resolver.js";
import type { RenderedDiagnostic } from "../render/sort.js";
import { SecretEngine } from "../secrets/engine.js";
import type { SecretsStatus } from "../secrets/scanner.js";
import { makeSecrets } from "../secrets/scanner.js";
import type { DiagnosticsByFile } from "../session/diff.js";
import { diffDiagnostics, groupByFile } from "../session/diff.js";
import { relativeInside } from "../targets/inside.js";
import type { ReferenceContext } from "../validate/references.js";
import type { RunResult } from "../validate/run.js";
import type { SetRunResult } from "../validate/runSet.js";
import { makeBoundedReads } from "./boundedReads.js";
import type { StepResult } from "./bundleStep.js";
import { entryIssueCount, makeValidateSpan, reportedCount } from "./bundleStep.js";
import type { ConfigDelta, SourceState } from "./configFiles.js";
import { makeDocumentReads, makeDocuments } from "./documents.js";
import type {
	BundleInputs,
	BundleOutcome,
	CheckRun,
	EngineBundle,
	EngineChange,
	EngineEvent,
	EngineOutcome,
	EventOutcome,
	FolderState,
} from "./events.js";
import type { FolderPlan, FoldersShape } from "./folders.js";
import { NO_PLAN, isFolderChange, makeFolders } from "./folders.js";
import { renderDiagnostics } from "./render.js";
import { makeReportFacts } from "./reportFacts.js";
import { identical, sameOption } from "./same.js";
import type { PinnedLoad, RootPrep, StepOutcome } from "./setStep.js";
import { makeSetSteps } from "./setStep.js";

/**
 * What the engine is built with.
 *
 * @public
 */
export interface EngineOptions {
	/**
	 * The ids of the checks a front end switches off: a disabled check is not run and reports nothing, and its codes are
	 * not reported by anything else. `config-local-tracked`, the set step's finding that the local config file is tracked
	 * by git, and `private-concept-named`, its finding that a public file names a private bundle's concept, are read from
	 * the same set. The language server passes `untracked` and those two, leaving all three to a save-time
	 * `okfit validate`. Absent, every check runs.
	 */
	readonly disabledChecks?: ReadonlySet<string>;
	/** The migration target of every folder bundle; a pinned bundle carries its own. */
	readonly migrationTarget?: string;
	/**
	 * How long one event waits, in all, for the files its folders are resolved from (their config files, a profile, what
	 * git says of a checkout), however many folders it resolves. A folder that was not read by then is on the outcome's
	 * `stalled`, and the event goes on without it, so a mount that does not answer never holds the step queue for good.
	 * While the read of a folder is still under way the folder is `stalled` at once in every later event, and at most
	 * three such reads are under way at a time, one fewer than the threads Node reads files with: at three, every folder
	 * an event asks for is `stalled` at once. The wait can be interrupted even in a fiber that is not interruptible;
	 * nothing has been applied then. Absent, an event waits as long as the reads take, which is what a run that ends with
	 * its one event wants.
	 */
	readonly configReadLimit?: Duration.Input;
	/**
	 * Called when a read that outlasted `configReadLimit` has ended, once for each: a folder an outcome left `stalled` can
	 * be asked for again. It runs inside the engine, outside any event, so it must return at once, throw nothing and
	 * leave the asking to a fiber of the caller's. Never called after the engine is closed.
	 */
	readonly onLateReadEnd?: () => void;
}

/**
 * What the engine captures once, when it is built: the services its checks and document reads need in their
 * environment.
 *
 * @public
 */
export type EngineServices = FileSystem.FileSystem | Path.Path | Git | GitHistory | Digest.Digest;

/**
 * What an engine that resolves project folders captures once, when it is built: the engine's own services and the
 * directories config discovery reads.
 *
 * @public
 */
export type EngineFolderServices =
	FileSystem.FileSystem | Path.Path | Git | GitHistory | Digest.Digest | AppDirs | Xdg | ProfileResolver;

/**
 * The services an engine captures when it is built, minus the span the building fiber was in. A step later runs under
 * this context, and a context that held the builder's `ParentSpan` would put every step's spans under that span (a tool
 * call, a command) in place of the `Engine.dispatch` that asked for the step. Everything else the fiber had is kept.
 *
 * That includes its references: every fiber reference but the parent span (the Clock, the loggers and the minimum log
 * level among them) is frozen at build for the engine's steps, whatever the fiber that dispatches an event has set by
 * then. This is intended: a front end builds its engine inside the services it wants every step to run under (the
 * language server's stderr logger, an MCP call's), and the engine itself reads no clock.
 */
const capturedServices = <R>() => Effect.map(Effect.context<R>(), Context.omit(Tracer.ParentSpan));

/**
 * The engine: events in, committed state out. Build one with {@link makeEngine}.
 *
 * @public
 */
export interface Engine {
	/**
	 * Handles one event. Steps run one at a time, in arrival order, except that an event whose changes are all document
	 * changes (or none) and that validates nothing does not wait for a step in flight, so an editor's keystroke never
	 * waits for a validation. The changes of every event, on either path, are applied one event at a time in the order
	 * the events reach that point, and `EngineOutcome.sequence` numbers them in that order. Never fails: a failure is a
	 * value on the outcome.
	 *
	 * An interrupted dispatch may have applied none or all of its changes, and validated any prefix of its roots. The
	 * changes are applied in one turn that cannot be interrupted, and the sequence number is taken inside it, so the
	 * numbers stay consecutive; a folder or config change still being resolved when the interruption comes is lost, not
	 * half applied (the resolution records nothing until the turn, a config file that has vanished included, so an
	 * interrupted `ConfigRemoved` leaves the record and the folder's state as they were). A front end therefore sends its
	 * changes from a fiber it never interrupts (`validate: "none"`) and interrupts only events that validate.
	 *
	 * An event on the step queue opens an `Engine.dispatch` span, a pin included; a buffer edit (document
	 * changes only, validating nothing: the event that does not wait for a step) opens none, so a document session's
	 * `open`, `change` and `close` add no span of their own.
	 */
	readonly dispatch: (event: EngineEvent) => Effect.Effect<EngineOutcome>;
	readonly bundle: (root: string) => Effect.Effect<Option.Option<LoadedBundle>>;
	readonly graph: (root: string) => Effect.Effect<Option.Option<LinkGraph>>;
	readonly signals: (root: string) => Effect.Effect<Option.Option<ReadonlyMap<string, ConceptSignal>>>;
	/**
	 * Every file's current diagnostics for a bundle, keyed by bundle-relative posix path (`""` is bundle-level). Like
	 * `result`, it reflects the last step that succeeded, not the bundle's current pin.
	 */
	readonly bundleDiagnostics: (root: string) => Effect.Effect<DiagnosticsByFile>;
	/**
	 * The last step result of a bundle, as `run` returned it. It reflects the last step that succeeded, not the
	 * bundle's current pin: a pin whose bundle has not been validated since leaves the earlier result in place.
	 */
	readonly result: (root: string) => Effect.Effect<Option.Option<RunResult>>;
	/**
	 * A number that moves forward each time the bundle's inputs change, `0` for a root never pinned; only ever compared.
	 */
	readonly configRevision: (root: string) => Effect.Effect<number>;
	/**
	 * Whether the bundle was checked for secrets, as of the last event that validated it. `None` before that, and when its
	 * config turns the check off.
	 */
	readonly secretsStatus: (root: string) => Effect.Effect<Option.Option<SecretsStatus>>;
	/**
	 * Every check the engine registers for the bundle (the built-in ones and its profile's) with its resolved severity
	 * and whether it runs, as `describeChecks` gives for the engine's own registry and `disabledChecks`, plus `last_run`
	 * (the age of the newest stored result at the engine's clock, and the reason its run was owed) for each check that
	 * has run for the root. A root nobody pinned is described over the defaults with no profile. Reads committed state.
	 */
	readonly checkStatus: (root: string) => Effect.Effect<ReadonlyArray<CheckStatusEntry>>;
	/**
	 * Plans the safe migration fixes of one bundle toward its `migrationTarget`, reading the open buffers rather than
	 * disk and waiting its turn in the event queue. `None` for a root with no inputs, no `migrationTarget` (a pin's own,
	 * or the engine's for a folder bundle), or a bundle that does not read as older than it. Writes nothing. The one
	 * query with a failure channel: `PlatformError | BundleLoadError`.
	 */
	readonly planMigration: (
		root: string,
		options: {
			readonly files?: ReadonlyArray<string>;
			readonly only?: ReadonlyArray<MigrationFixKind>;
			readonly now: DateTime.Utc;
		},
	) => Effect.Effect<Option.Option<MigrationFixPlan>, PlatformError.PlatformError | BundleLoadError>;
	/**
	 * The files of a bundle with a diagnostic that carries a fix, as of its last validation, each with the text its
	 * diagnostics are of. None is suppressed and none is `off`. It waits its turn in the event queue, so it answers what one
	 * whole validation left; a bundle that was never validated has none.
	 */
	readonly fixes: (root: string) => Effect.Effect<ReadonlyArray<FixableFile>>;
	/**
	 * The diagnostics of one document that carry a fix, as they would be if the bundle-relative `file` held `text`. The
	 * caller holds `text`, and every edit is an offset into it, so a front end that pairs it with its buffer's version sends
	 * an edit that is never older than what it was made from. Waits for no validation and moves no result. The checks that
	 * run on an edit are run over `text`; a diagnostic of any other check is there only while `text` is what the file held
	 * when that check ran. `text` has no byte order mark. Empty for a bundle that was never validated, for a file the bundle
	 * does not load (one that was not on disk when it was last read, too), and for one that is a link or under one.
	 */
	readonly fixesIn: (root: string, file: string, text: string) => Effect.Effect<ReadonlyArray<Diagnostic>>;
	/** What a project folder resolves to now; `None` for a folder the engine does not know. */
	readonly folder: (folder: string) => Effect.Effect<Option.Option<FolderState>>;
	/**
	 * Every bundle root the engine knows: those the folders reach, with the folders that reach each and the narrowest of
	 * their access, then those only a pin names (no folder, no entry, `read-write`). `loaded` is whether the root has a
	 * result; resolving a folder never loads a bundle.
	 */
	readonly bundles: () => Effect.Effect<ReadonlyArray<EngineBundle>>;
	/**
	 * Every config file on record as the last commit left it (a resolution under way is not seen), with the revision it
	 * is at and its rejection, and one `documents` entry at the revision of the documents source.
	 *
	 * A rejection's text and message quote the file: for a mounted bundle's config that is another repository's content,
	 * held as it was read. The message of a rejection for a set that cannot exist may quote another repository's content
	 * too, whatever the role of the file it is recorded against (even the consumer's own project file), because it names
	 * directories and bundles from mounted checkouts. Nothing here is sanitised: a front end sanitises every rejection
	 * message and text where it places it.
	 */
	readonly sources: () => Effect.Effect<ReadonlyArray<SourceState>>;
	/**
	 * Whether something is on disk at each of `paths`, asked within `EngineOptions.configReadLimit` for all of them and
	 * counted among the reads under way there. A path that cannot be asked about, or did not answer in time, is not in the
	 * answer. Waits for no event.
	 */
	readonly present: (paths: ReadonlyArray<string>) => Effect.Effect<ReadonlyMap<string, boolean>>;
	/**
	 * The folder's last run in `runSet`'s shape, for the entries asked for, in order: each bundle's last result with the
	 * entry's own issues appended to `report.lint`, `None` for an entry that is not `present`, was refused, or has not
	 * run; and the set's own findings. What `collectSet` and `setEnvelope` take. `None` for a folder that is unknown or
	 * not `Resolved`. A read of what the last steps published: it runs nothing, but it waits its turn in the event queue,
	 * so it never answers in the middle of a step event (the new set beside the old findings, a root with no result yet,
	 * or some bundles' new results beside the rest's old ones): it answers what the event in flight published, or what
	 * the last one did. A bundle's result is the last that succeeded: it is served after a later step `Failed` too (a
	 * front end reads `outcome.bundles` for that), and a bundle that a pin owns is never `Refused`.
	 *
	 * A bundle reached by several folders has one result, from the folder that decides (`decidingView`) of those that hold it present, so another
	 * folder's run carries that result with its own entry's issues. A bundle a pin owns keeps the pin's inputs and step:
	 * the folder's run for its entry carries the pin's result, whatever the folder's own config would have said.
	 *
	 * The set's findings are those of the last event that ran the set step: an edit-tier event publishes `set.issues`
	 * alone, so it drops a `config-local-tracked` finding a full-tier event published, as `runSet` does
	 * on the `edit` tier.
	 */
	readonly setRun: (folder: string, entries: ReadonlyArray<BundleEntry>) => Effect.Effect<Option.Option<SetRunResult>>;
	/**
	 * The current diagnostics of one file by absolute path: those of the nearest bundle root that encloses it (its `file`
	 * is bundle-relative), then the rejection of a config file at that path, served only while a last good value is in
	 * force for it (a file with none is reported by the folder's or the entry's own failure; its `file` is the absolute
	 * path). A run's findings are bundle-relative and seldom name a config file (the config's own findings are
	 * bundle-level; an `okfit.toml` that is a link leaving the bundle is the exception, and `Bundle.load` reports it
	 * bundle-relative), so a path ordinarily carries one list or the other. The list is empty when the nearest root has
	 * no result: it does not fall back to an outer root. The rejection quotes the file, and the message of one for a set
	 * that cannot exist may quote another repository's content whatever the file's role, so a front end sanitises it
	 * where it places it.
	 */
	readonly diagnosticsFor: (file: string) => Effect.Effect<ReadonlyArray<RenderedDiagnostic>>;
}

/**
 * The engine as its own tests see it: the public {@link Engine}, whose `dispatch` also answers the facts the event
 * recomputed, and the live fact graph.
 *
 * @internal
 */
export interface EngineShape extends Engine {
	readonly dispatch: (event: EngineEvent) => Effect.Effect<EventOutcome>;
	/** The live graph, for tests and debugging. */
	readonly snapshot: () => Effect.Effect<EffectGraph.DirectedGraph<SnapshotNode, "feeds">>;
	/** What the check runner has examined so far (stored results looked at, never time), for tests that pin an event's cost. */
	readonly runnerStats: () => Effect.Effect<RunnerStats>;
}

/**
 * What only the engine's own tests choose: the checks an engine runs, in place of the built-in ones.
 *
 * @internal
 */
export interface EngineExtra {
	readonly checks?: ReadonlyArray<AnyCheck>;
	/** The runner to build in place of the engine's own: the fuzz test passes the scan it compares the real one with. */
	readonly runner?: typeof makeRunner;
}

/**
 * The two sources one bundle owns.
 *
 * @internal
 */
export interface BundleSources {
	readonly inputs: Source<Option.Option<BundleInputs>>;
	readonly result: Source<Option.Option<StepResult>>;
}

/** What `apply` leaves for the rest of the event. */
interface Applied {
	/** The event's number among the events whose changes were applied. */
	readonly sequence: number;
	readonly recomputed: ReadonlyArray<Recomputed>;
	/** The absolute path of every document this event opened, changed or closed, in order. */
	readonly touched: ReadonlyArray<string>;
	/** The folders this event resolved to a new state. */
	readonly folders: ReadonlyMap<string, FolderState>;
	/** What the config files on record did in this event. */
	readonly delta: ConfigDelta;
}

const NO_DELTA: ConfigDelta = { accepted: [], rejected: [], decoded: [], removed: [] };

/** Whether a change is not an edit of a document: a pin, or a config or folder change. */
const isStructural = (change: EngineChange): boolean =>
	change._tag !== "DocumentOpened" && change._tag !== "DocumentChanged" && change._tag !== "DocumentClosed";

/**
 * An event whose changes are all document changes (an event with none counts) and that validates nothing. It touches
 * the overlay and the document source, and no step's result, so it can land while a step is in flight: that step reads
 * each file when it reaches it, and the next step reads the new text. It still takes its turn to apply its changes.
 */
const isBufferEdit = (event: EngineEvent): boolean => event.validate === "none" && !event.changes.some(isStructural);

/**
 * The engine over one fact graph; `folderContext` is `Some` for an engine that resolves project folders. Two lanes
 * and two locks keep its state in order:
 *
 * - `queue`: one step event at a time. Everything only a step event touches (the config files on record, the
 *   folders' bookkeeping read by a resolution) stays under it.
 * - `applying`: held by either lane while an event applies its changes, and by nothing else. Every mutation of the
 *   overlay, the `documents` source, the bundle and source maps, the pins, the folders' bookkeeping and the counters
 *   is made under it, inside `apply`.
 *
 * The set step and each folder bundle's step (`setStep.ts`) run under `queue` and outside `applying`, like a pinned
 * bundle's step. What they remember for themselves is written under `queue` alone and read by no query; what a query
 * reads (`setFindings:<folder>`, `refusal:<root>`, the results) is published in one synchronous graph commit.
 */
const build = (
	options: EngineOptions,
	folderContext: Option.Option<Context.Context<EngineFolderServices>>,
	allChecks: ReadonlyArray<AnyCheck>,
	runnerOf: typeof makeRunner = makeRunner,
): Effect.Effect<EngineShape, never, EngineServices | Scope.Scope> =>
	Effect.gen(function* () {
		// A front end that switches a check off (the language server leaves the git-backed one to a save-time `okfit
		// validate`) marks it `disabled-by-front-end`: it never runs, and its codes still count as the check's, so nothing else
		// reports them.
		const checks = withoutDisabled(allChecks, options.disabledChecks);
		// An id no check has leaves every check running: say so once, naming the ids (front-end constants, never user text).
		// The built-in profiles' check ids come from the resolver when the caller provides one (a folder engine always does; a
		// pinned engine, which resolves no profile, only when asked): without one, only the registry's ids are known.
		const resolver = yield* Effect.serviceOption(ProfileResolver);
		const profileChecks =
			options.disabledChecks === undefined || options.disabledChecks.size === 0 || Option.isNone(resolver)
				? new Set<string>()
				: yield* resolver.value.checkIds;
		const unknown = unknownDisabled(allChecks, options.disabledChecks, profileChecks);
		if (unknown.length > 0) yield* Effect.logWarning(`disabledChecks names no check: ${unknown.join(", ")}`);
		const path = yield* Path.Path;
		const underlying = yield* FileSystem.FileSystem;
		const context = yield* capturedServices<EngineServices>();
		const warnedWithoutProject = new Set<string>();
		const overlay = OverlayDocuments.make();
		const fileSystem = makeOverlayFileSystem(underlying, overlay);
		/**
		 * The engine's services with the overlay as the file system: what a document read and a check's `run` are served
		 * from.
		 */
		const overlayContext = Context.add(context, FileSystem.FileSystem, fileSystem);
		/** Held by an event for the whole of its step: one validation at a time. */
		const queue = yield* Semaphore.make(1);
		/**
		 * Held by an event while it applies its changes, on either path, and never while a step runs. A step event takes
		 * it after `queue`, never before, so the two cannot wait on each other.
		 */
		const applying = yield* Semaphore.make(1);

		const facts = FactGraph.make();
		yield* Effect.addFinalizer(() => Effect.sync(() => facts.dispose()));

		/** The documents of every bundle, and the reads that keep them current through the overlay. */
		const documentFacts = makeDocuments(facts);
		const documentReads = makeDocumentReads({ facts, documents: documentFacts, path, context: overlayContext });

		/** Every source, by name: a family's `build(key)` finds the source of its key here. */
		const sources = new Map<string, Source<unknown>>();
		const sourceNamed = <A>(name: string, initial: A, equals: (previous: A, next: A) => boolean): Source<A> => {
			const source = facts.source(name, initial, { equals });
			sources.set(name, source as Source<unknown>);
			return source;
		};
		const lookup = <A>(name: string): Source<A> => {
			const source = sources.get(name);
			if (source === undefined) throw new Error(`no source named "${name}"`);
			return source as Source<A>;
		};

		/** Open document, by absolute path, to a counter that moves on every open or change. */
		const documents = sourceNamed<ReadonlyMap<string, number>>("documents", new Map(), identical);
		const bundles = new Map<string, BundleSources>();
		const sourcesOf = (root: string): BundleSources => {
			const held = bundles.get(root);
			if (held !== undefined) return held;
			const created: BundleSources = {
				inputs: sourceNamed<Option.Option<BundleInputs>>(`inputs:${root}`, Option.none(), sameOption),
				result: sourceNamed<Option.Option<StepResult>>(`result:${root}`, Option.none(), sameOption),
			};
			bundles.set(root, created);
			return created;
		};

		const rendered = facts.family<ReadonlyArray<RenderedDiagnostic>>("rendered", (key) => {
			const result = lookup<Option.Option<StepResult>>(`result:${key}`);
			return (read) => Option.match(read(result), { onNone: () => [], onSome: renderDiagnostics });
		});
		const byFile = facts.family<DiagnosticsByFile>("byFile", (key) => {
			const list = rendered.get(key);
			return (read) => groupByFile(read(list));
		});

		/** What each bundle last reported, so the next validation says only what moved. */
		const published = new Map<string, DiagnosticsByFile>();
		const linkGraphs = new WeakMap<LoadedBundle, LinkGraph>();
		let documentCounter = 0;
		let sequence = 0;
		/** Whether any event has committed the clock yet. */
		let clockCommitted = false;

		/** The roots a `BundlePinned` owns the inputs of. A folder never replaces or clears the inputs of one. */
		const pinSet = new Set<string>();
		/** The roots that have inputs, from a pin or from a folder: the ones a step can validate. */
		const rootsWithInputs = (): ReadonlyArray<string> =>
			[...bundles].filter(([, held]) => Option.isSome(facts.current(held.inputs))).map(([root]) => root);
		const resultOf = (root: string): Option.Option<StepResult> => {
			const held = bundles.get(path.resolve(root));
			return held === undefined ? Option.none() : facts.current(held.result);
		};
		const configReads = makeBoundedReads(options.configReadLimit, options.onLateReadEnd);
		// A read that does not answer is left behind: closing the engine waits for none.
		yield* Effect.addFinalizer(() => Effect.sync(configReads.abandon));
		const folders: FoldersShape | undefined = Option.match(folderContext, {
			onNone: () => undefined,
			onSome: (captured) =>
				makeFolders({
					facts,
					context: captured,
					path,
					migrationTarget: options.migrationTarget,
					reads: configReads,
					sourcesOf,
					isPinned: (root) => pinSet.has(root),
					resultOf,
				}),
		});
		/** Whether `file` lies strictly inside `root`: the root itself is not a file it owns. */
		const owns = (root: string, file: string): boolean => {
			const relative = relativeInside(path, root, file);
			return relative !== undefined && relative !== "";
		};
		/** Every root with inputs that encloses the file, in the order the roots were first seen. */
		const ownersOf = (file: string): ReadonlyArray<string> => rootsWithInputs().filter((root) => owns(root, file));
		const secrets = makeSecrets({
			facts,
			engine: yield* SecretEngine,
			fileSystem,
			disk: underlying,
			path,
			inputsOf: (root) => facts.current(sourcesOf(root).inputs),
			scope: yield* Effect.scope,
		});
		const runner = runnerOf({
			facts,
			documents: documentFacts,
			checks,
			context: overlayContext,
			inputsOf: (root) => sourcesOf(root).inputs,
			disabledChecks: options.disabledChecks,
			secrets,
		});
		const report = makeReportFacts(facts, documentFacts, (root) => sourcesOf(root).inputs);
		const steps = makeSetSteps({
			facts,
			reads: documentReads,
			report,
			path,
			fileSystem,
			context,
			options,
			isPinned: (root) => pinSet.has(root),
			owners: () => folders?.owners() ?? new Map(),
			references: runner.references,
			stateOf: (folder) => folders?.folder(folder) ?? Option.none(),
			resultOf,
			secretsOf: runner.secretsStatus,
		});

		/**
		 * Puts the event's changes into the overlay and commits every source change in one batch. Not interruptible, so a
		 * commit and the overlay it mirrors never part, and the event's sequence number, taken first, is never taken for
		 * changes that do not land.
		 */
		const apply = (event: EngineEvent, plan: FolderPlan): Effect.Effect<Applied> =>
			Effect.uninterruptible(
				Effect.gen(function* () {
					const number = ++sequence;
					const changes: Array<Change> = [];
					const touched: Array<string> = [];
					const openDocuments = new Map(facts.current(documents));
					let documentsMoved = false;
					const unpinned: Array<string> = [];
					const withoutProject: Array<string> = [];
					for (const change of event.changes) {
						switch (change._tag) {
							case "DocumentOpened":
							case "DocumentChanged": {
								const file = path.resolve(change.path);
								yield* change._tag === "DocumentOpened"
									? overlay.open(file, change.text, change.version)
									: overlay.change(file, change.text, change.version);
								openDocuments.set(file, ++documentCounter);
								documentsMoved = true;
								touched.push(file);
								break;
							}
							case "DocumentClosed": {
								const file = path.resolve(change.path);
								yield* overlay.close(file);
								openDocuments.delete(file);
								documentsMoved = true;
								touched.push(file);
								break;
							}
							default:
								break;
						}
					}
					// Pins come after the overlay, with no yield between them and the commit, so a query never sees a pin set
					// that no commit produced.
					for (const change of event.changes) {
						switch (change._tag) {
							case "BundlePinned": {
								const root = path.resolve(change.inputs.root);
								// A project root of nothing stays nothing: resolved, it would be the working directory, and the engine's
								// lints would judge every cited file against wherever the process happens to run.
								const projectRoot = change.inputs.projectRoot === "" ? "" : path.resolve(change.inputs.projectRoot);
								const inputs =
									root === change.inputs.root && projectRoot === change.inputs.projectRoot
										? change.inputs
										: { ...change.inputs, root, projectRoot };
								changes.push(FactGraph.set(sourcesOf(root).inputs, Option.some(inputs)));
								if (projectRoot === "") withoutProject.push(root);
								pinSet.add(root);
								break;
							}
							case "BundleUnpinned": {
								const root = path.resolve(change.root);
								const held = bundles.get(root);
								if (held !== undefined && pinSet.delete(root)) {
									// A folder that reaches the root takes its inputs over in this event's folder commit.
									const adopted = folders?.adopt(root) ?? false;
									changes.push(FactGraph.set(held.result, Option.none()));
									if (!adopted) changes.push(FactGraph.set(held.inputs, Option.none()));
									unpinned.push(root);
								}
								break;
							}
							// The folders component answers for these: the plan holds what they came to.
							default:
								break;
						}
					}
					if (documentsMoved) changes.push(FactGraph.set(documents, openDocuments));
					// Pins and folder changes reach the roots the folders own; a document edit never does, so the hot path skips
					// it.
					const folderCommit =
						folders !== undefined && event.changes.some(isStructural) ? folders.commit(plan) : undefined;
					if (folderCommit !== undefined) {
						changes.push(...folderCommit.changes);
						changes.push(
							...steps.clearing({
								retired: folderCommit.retired,
								resolved: folderCommit.folders,
								removed: plan.removed,
							}),
						);
						unpinned.push(...folderCommit.retired);
					}
					// The clock is a fact (`Facts.Now`): a `full` event moves it, and the first event that validates something
					// still gets one at any tier, so a check that reads it has a time to run with. An event that validates
					// nothing (the language server's first, which commits its folders at an epoch it has no time for) leaves it
					// alone, and so does a keystroke after that. Last, so the revisions of the event's own changes are numbered
					// as they were before the clock was a source.
					if (event.tier === "full" || (!clockCommitted && event.validate !== "none")) {
						changes.push(FactGraph.set(runner.clock, event.now));
						clockCommitted = true;
					}
					// The disk is read again on a `full` event, and by no other: a check that requires `disk` reruns then.
					if (event.tier === "full") changes.push(FactGraph.set(runner.diskRevision, number));
					const committed = changes.length === 0 ? { changed: [], recomputed: [] } : facts.commit(changes);
					folderCommit?.afterCommit();
					// Said once per root, after the commit (no yield sits between the pins and it): the three lints that judge a file
					// against the project it sits in report nothing for such a bundle, and a caller that meant otherwise would not know.
					for (const root of withoutProject) {
						if (warnedWithoutProject.has(root)) continue;
						warnedWithoutProject.add(root);
						yield* Effect.logWarning(
							`the bundle at ${root} is pinned with an empty project root: the resources, surfaces and untracked checks judge nothing for it`,
						);
					}
					// A bundle pinned again in the same event is still pinned: only the ones left unpinned lose their facts.
					// A root no folder reaches any more (it was owned by the folders, and no pin holds it) loses its sources too:
					// its inputs and result, and with them the facts derived from them, and its refusal. Nothing below reads them
					// again, because the root leaves `bundles` in the same turn. A root a pin ended while no folder reaches it
					// keeps its sources: a pin comes and goes by the caller's own roots, and its revision goes on counting.
					const retired = new Set(folderCommit?.retired);
					const released: Array<string> = [];
					for (const root of unpinned) {
						const held = bundles.get(root);
						if (held === undefined || pinSet.has(root)) continue;
						published.delete(root);
						steps.forget(root);
						// The report facts read the bundle and the inputs, so they go before either.
						report.release(root);
						// The runner's levels for one file may read which files are concepts, so they go before the documents.
						runner.release(root);
						// Its documents go with its result: the next step reads the bundle afresh.
						documentReads.forget(root);
						if (!retired.has(root) || Option.isSome(facts.current(held.inputs))) {
							byFile.remove(root);
							rendered.remove(root);
							continue;
						}
						// `removeSource` refuses before it removes anything, and only while a node outside the source's own family
						// members still reads it. `rendered[root]` (and `byFile[root]` through it) read `result` alone and go with
						// it, and nothing reads `inputs` but this engine, through `current`. So the second call cannot be refused
						// once the first has gone through: a root is never half released.
						facts.removeSource(held.result);
						facts.removeSource(held.inputs);
						bundles.delete(root);
						sources.delete(`inputs:${root}`);
						sources.delete(`result:${root}`);
						released.push(root);
					}
					steps.release({ roots: released, folders: plan.removed });
					// Every root that encloses a touched document reads it again on its next edit-tier step.
					for (const file of touched) for (const root of bundles.keys()) documentReads.touch(root, file);
					return {
						sequence: number,
						recomputed: committed.recomputed,
						touched,
						folders: folderCommit?.folders ?? new Map(),
						delta: folderCommit?.delta ?? NO_DELTA,
					};
				}),
			);

		/** The bundles with inputs that an event validates, in order. */
		const selectRoots = (
			event: EngineEvent,
			touched: ReadonlyArray<string>,
			resolvedFolders: boolean,
		): ReadonlyArray<string> => {
			const choice = event.validate ?? "touched";
			if (choice === "none") return [];
			const withInputs = rootsWithInputs();
			if (choice === "touched") {
				// A config or folder change that resolved a folder may have moved the inputs of any bundle that has run or
				// failed.
				const reached = resolvedFolders ? withInputs.filter((root) => steps.attempted(root)) : [];
				return [...new Set([...touched.flatMap(ownersOf), ...reached])];
			}
			return [...new Set(choice.map((root) => path.resolve(root)))].filter((root) => withInputs.includes(root));
		};

		/**
		 * Runs the checks a step's event owes for the root, stores their results and answers the step with their
		 * diagnostics as its lint. The results are committed here, and the answer is built from them in the same
		 * synchronous run. The step is published after `withChecks` returns, which is an interruption point: an event
		 * interrupted between the two leaves results one step ahead of what was published, and the next event reuses them
		 * and publishes.
		 */
		const withChecks = (
			root: string,
			event: EngineEvent,
			inputs: BundleInputs,
			prepared: ReadonlyMap<string, RootPrep>,
			step: Extract<StepOutcome, { readonly _tag: "Stepped" }>,
			recomputed: Array<Recomputed>,
			checkRuns: Array<CheckRun>,
		): Effect.Effect<StepOutcome> =>
			Effect.gen(function* () {
				const known = documentFacts.files(root);
				const files = known === undefined ? [] : [...known].filter((file) => file.endsWith(".md"));
				runner.prune(root, files);
				// The checks read git as the step did: under the trust of the repository the bundle sits in.
				const underTrust = repositoryTrustFor(
					inputs.checkout === undefined ? undefined : { checkout: inputs.checkout },
				);
				// A `full` event reads the git revision a git result was made at, when there is one, before asking what is
				// owed.
				const refreshed = yield* runner
					.refreshServices(root, event.tier, event.refresh === true)
					.pipe(underTrust, Effect.result);
				// A refused repository config fails the bundle, or refuses its declared checkout, as it did the step.
				if (Result.isFailure(refreshed)) return steps.failed(prepared.get(root), refreshed.failure);
				if (refreshed.success.length > 0) recomputed.push(...facts.commit(refreshed.success).recomputed);
				const owed = runner.due(root, event.tier, files, { now: event.now, refresh: event.refresh === true });
				const ran = yield* runner.run(owed, event.now, underTrust).pipe(Effect.result);
				if (Result.isFailure(ran)) return steps.failed(prepared.get(root), ran.failure);
				const stored = ran.success;
				for (const { check, file, refresh, reason } of owed)
					checkRuns.push({ id: check.id, root, file, refresh, reason });
				recomputed.push(...facts.takeLog());
				// Settled in the block that commits: a result not yet committed is not current.
				if (stored.length > 0) recomputed.push(...facts.commit(stored).recomputed);
				runner.settle(owed);
				const diagnostics = runner.diagnosticsOf(root, event.tier);
				recomputed.push(...facts.takeLog());
				if (diagnostics.length === 0) return step;
				const { run } = step.step;
				// A finding whose code is a profile's reports under source `profile`: it is the run's `profileDiagnostics`, and
				// every other finding is core's `lint`.
				const ownedByProfile = (diagnostic: Diagnostic): boolean => Profile.reportSource(diagnostic.code) === "profile";
				return {
					_tag: "Stepped",
					step: {
						...step.step,
						run: {
							...run,
							report: { ...run.report, lint: diagnostics.filter((diagnostic) => !ownedByProfile(diagnostic)) },
							profileDiagnostics: diagnostics.filter(ownedByProfile),
						},
					},
				};
			});

		/** Validates one bundle and, when its step succeeds, commits its result. */
		const validate = (
			root: string,
			event: EngineEvent,
			references: ReadonlyMap<string, ReferenceContext> | undefined,
			pinned: PinnedLoad | undefined,
			prepared: ReadonlyMap<string, RootPrep>,
			recomputed: Array<Recomputed>,
			checkRuns: Array<CheckRun>,
		): Effect.Effect<BundleOutcome> =>
			Effect.gen(function* () {
				const held = bundles.get(root);
				const inputs = held === undefined ? Option.none() : facts.current(held.inputs);
				if (held === undefined || Option.isNone(inputs)) {
					return yield* Effect.die(new Error(`bundle "${root}" is not pinned`));
				}
				// The step's `Validate.run` span is opened by the step and owned from there: it stays open across the checks
				// and ends with what the step came to and the count of what the bundle reports, or, when the event leaves any
				// other way (a defect, an interruption, wherever it lands), with that exit. It ends once.
				const span = makeValidateSpan();
				return yield* Effect.gen(function* () {
					const step = yield* steps.run({
						root,
						inputs: inputs.value,
						event,
						references: references?.get(root),
						pinned,
						prepared,
						recomputed,
						span,
					});
					// Facts a query computed since the last take are not this event's: drop them, so the log read below is the
					// step's own.
					facts.takeLog();
					const stepped =
						step._tag === "Stepped"
							? yield* withChecks(root, event, inputs.value, prepared, step, recomputed, checkRuns)
							: step;
					// A bundle that failed or was refused ends the span as a failure; the count is the report's, so it is left
					// off then.
					yield* stepped._tag === "Stepped"
						? span.end(Exit.void, reportedCount(stepped.step.run) + entryIssueCount(inputs.value))
						: span.end(Exit.fail(stepped.error));
					return yield* publishOutcome(root, held, stepped, recomputed);
				}).pipe(Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : span.end(exit))));
			});

		/** Publishes what a step came to and answers the bundle's outcome. */
		const publishOutcome = (
			root: string,
			held: BundleSources,
			stepped: StepOutcome,
			recomputed: Array<Recomputed>,
		): Effect.Effect<BundleOutcome> =>
			Effect.gen(function* () {
				const changes = steps.publish(root, held, stepped);
				if (changes.length > 0) recomputed.push(...facts.commit(changes).recomputed);
				// A failed step leaves the last result as it was.
				if (stepped._tag === "Failed") return { _tag: "Failed", error: stepped.error } as const;
				if (stepped._tag === "Refused") {
					published.delete(root);
					return { _tag: "Refused", finding: stepped.finding } as const;
				}
				const fact = byFile.get(root);
				const read = facts.get(fact);
				recomputed.push(...facts.takeLog());
				// A compute that threw is a bug in the engine, not a result.
				if (Result.isFailure(read)) return yield* Effect.die(read.failure);
				const current = read.success;
				const changed = diffDiagnostics(published.get(root) ?? new Map(), current);
				published.set(root, current);
				return { _tag: "Validated", changed, current, bundle: stepped.step.run.bundle } as const;
			});

		const dispatchNow = Effect.fnUntraced(function* (event: EngineEvent): Effect.fn.Return<EventOutcome> {
			// A validate root is resolved, so the references are looked up by the same resolved root whatever the caller
			// wrote.
			const references =
				event.references === undefined
					? undefined
					: new Map([...event.references].map(([root, context]) => [path.resolve(root), context] as const));
			// A folder or config change is a step event, so this runs under `queue`: the resolution reads the disk (never the
			// overlay) outside `applying`, and answers a plan that holds no effect. The one apply turn below puts it in.
			if (folders === undefined && event.changes.some(isFolderChange)) {
				return yield* Effect.die(new Error("a folder or config change needs an engine built by makeEngine"));
			}
			const plan = folders === undefined ? NO_PLAN : yield* folders.resolve(event.changes);
			// Applying changes reads shared state, yields, and commits, so no two events apply at once. The number is taken
			// inside the apply, which cannot be interrupted, so the order of the numbers is the order the changes landed.
			const applied = yield* applying.withPermit(apply(event, plan));
			const recomputed: Array<Recomputed> = [...applied.recomputed];
			const outcomes = new Map<string, BundleOutcome>();
			const checkRuns: Array<CheckRun> = [];
			const roots = selectRoots(event, applied.touched, applied.folders.size > 0);
			// The set step: once per folder that this event resolved or whose bundles it validates, before any of them runs.
			const prepared = yield* steps.prepare({ event, roots, resolved: applied.folders, recomputed });
			// The pinned bundles' own set, when the event names one: read before any of them runs, as a folder's is.
			const pinned =
				event.pinnedSet === undefined
					? undefined
					: yield* steps.loadPinned({ set: event.pinnedSet, roots, tier: event.tier, recomputed });
			for (const root of roots) {
				outcomes.set(root, yield* validate(root, event, references, pinned, prepared, recomputed, checkRuns));
			}
			const outcome: EventOutcome = {
				sequence: applied.sequence,
				bundles: outcomes,
				accepted: applied.delta.accepted,
				rejected: applied.delta.rejected,
				decoded: applied.delta.decoded,
				folders: applied.folders,
				stalled: plan.stalled,
				overran: plan.overran,
				recomputed,
				checkRuns,
			};
			return outcome;
		});

		/**
		 * `dispatchNow` in an `Engine.dispatch` span, for an event on the step queue. A buffer edit opens none: a language
		 * server sends one per keystroke, and a root span for each would flood its trace, where a revalidation is the unit.
		 * The event's own attributes are set when the span opens, so a defect in a step still leaves the span with what the
		 * event asked for; the outcome's are added when it ends well.
		 */
		const dispatchTraced = (event: EngineEvent): Effect.Effect<EventOutcome> =>
			dispatchNow(event).pipe(
				Effect.tap((outcome) =>
					Effect.annotateCurrentSpan({
						"okfit.bundles.count": outcome.bundles.size,
						"okfit.recomputed.count": outcome.recomputed.length,
						"okfit.rejected.count": outcome.rejected.length,
					}),
				),
				Effect.withSpan("Engine.dispatch", {
					attributes: { "okfit.tier": event.tier, "okfit.changes.count": event.changes.length },
				}),
			);

		/**
		 * Every file's current diagnostics for a root that has a result. A compute that threw is a bug in the engine: a
		 * defect.
		 */
		const readByFile = (root: string): DiagnosticsByFile => facts.getOrThrow(byFile.get(root));

		const linkGraphOf = (bundle: LoadedBundle): LinkGraph => {
			const held = linkGraphs.get(bundle);
			if (held !== undefined) return held;
			const created = Graph.fromBundle(bundle);
			linkGraphs.set(bundle, created);
			return created;
		};

		return {
			dispatch: (event) => (isBufferEdit(event) ? dispatchNow(event) : queue.withPermit(dispatchTraced(event))),
			bundle: (root) => Effect.sync(() => Option.map(resultOf(root), (step) => step.run.bundle)),
			graph: (root) => Effect.sync(() => Option.map(resultOf(root), (step) => linkGraphOf(step.run.bundle))),
			signals: (root) => Effect.sync(() => Option.map(resultOf(root), (step) => step.run.signals)),
			bundleDiagnostics: (root) =>
				Effect.sync((): DiagnosticsByFile => {
					const key = path.resolve(root);
					return Option.isNone(resultOf(key)) ? new Map() : readByFile(key);
				}),
			result: (root) => Effect.sync(() => Option.map(resultOf(root), (step) => step.run)),
			configRevision: (root) =>
				Effect.sync(() => {
					const held = bundles.get(path.resolve(root));
					return held === undefined ? 0 : facts.revision(held.inputs);
				}),
			secretsStatus: (root) => Effect.sync(() => Option.fromUndefinedOr(runner.secretsStatus(path.resolve(root)))),
			checkStatus: (root) =>
				Effect.sync((): ReadonlyArray<CheckStatusEntry> => {
					const key = path.resolve(root);
					const held = bundles.get(key);
					const inputs = held === undefined ? Option.none() : facts.current(held.inputs);
					const entries = describeChecksOver(allChecks, {
						config: Option.match(inputs, { onNone: () => OkfitConfig.DEFAULTS, onSome: (found) => found.config }),
						profile: Option.flatMap(inputs, (found) => found.profile),
						disabledChecks: options.disabledChecks,
						secretsPolicy: Option.getOrUndefined(inputs)?.secretsPolicy,
						ruleModules: Option.getOrUndefined(inputs)?.ruleModules,
						secrets: runner.secretsStatus(key),
					});
					const ran = runner.lastRuns(key);
					const now = facts.current(runner.clock);
					return entries.map((entry): CheckStatusEntry => {
						const last = ran.get(entry.id);
						return last === undefined
							? entry
							: {
									...entry,
									last_run: {
										age_seconds: Math.max(
											0,
											Math.floor((DateTime.toEpochMillis(now) - DateTime.toEpochMillis(last.ranAt)) / 1000),
										),
										reason: last.reason ?? null,
									},
								};
					});
				}),
			planMigration: (root, plan) =>
				queue.withPermit(
					Effect.gen(function* () {
						const held = bundles.get(path.resolve(root));
						const inputs = held === undefined ? Option.none() : facts.current(held.inputs);
						if (Option.isNone(inputs)) return Option.none<MigrationFixPlan>();
						const { migrationTarget: target, config } = inputs.value;
						if (target === undefined) return Option.none<MigrationFixPlan>();
						// Loaded here, not taken from the last step: the sources the plan reads come from the live overlay.
						const bundle = yield* Bundle.load({ root: inputs.value.root });
						if (!readsOlderThan(bundle, target)) return Option.none<MigrationFixPlan>();
						return Option.some(
							yield* planMigrationFixes({
								bundle,
								config,
								target,
								now: plan.now,
								...(plan.files === undefined ? {} : { files: plan.files }),
								...(plan.only === undefined ? {} : { only: plan.only }),
							}),
						);
					}).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem), Effect.provideContext(context)),
				),
			fixes: (root) =>
				queue.withPermit(
					Effect.sync((): ReadonlyArray<FixableFile> => {
						const key = path.resolve(root);
						if (Option.isNone(resultOf(key))) return [];
						const byName = Map.groupBy(
							runner.diagnosticsOf(key, "edit").filter((entry) => entry.fix !== undefined),
							(entry) => entry.file,
						);
						return [...byName].flatMap(([file, diagnostics]) => {
							const entry = facts.current(documentFacts.text(key, file));
							return "text" in entry ? [{ file, text: entry.text, diagnostics }] : [];
						});
					}),
				),
			fixesIn: (root, file, text) =>
				Effect.suspend(() => {
					const key = path.resolve(root);
					return bundles.has(key) ? runner.fixesIn(key, file, text) : Effect.succeed([]);
				}),
			folder: (folder) => Effect.sync(() => folders?.folder(folder) ?? Option.none()),
			bundles: () =>
				Effect.sync((): ReadonlyArray<EngineBundle> => {
					const reached = folders?.reached() ?? [];
					const known = new Set(reached.map((bundle) => bundle.root));
					const pinnedOnly = [...pinSet]
						.filter((root) => !known.has(root))
						.map(
							(root): EngineBundle => ({
								root,
								folders: [],
								access: "read-write",
								entry: Option.none(),
								loaded: Option.isSome(resultOf(root)),
							}),
						);
					return [...reached, ...pinnedOnly];
				}),
			sources: () =>
				Effect.sync(
					(): ReadonlyArray<SourceState> => [
						...(folders?.configStates() ?? []),
						{ kind: "documents", path: "", revision: facts.revision(documents), rejection: Option.none() },
					],
				),
			present: (paths) =>
				Effect.gen(function* () {
					const reads = yield* configReads.begin;
					const answers = new Map<string, boolean>();
					yield* reads.each(new Set(paths), (file) =>
						Effect.gen(function* () {
							const there = yield* reads.run(`present:${file}`, Effect.option(underlying.exists(file)));
							if (Option.isSome(there) && Option.isSome(there.value)) answers.set(file, there.value.value);
						}),
					);
					return answers;
				}),
			setRun: (folder, entries) => queue.withPermit(Effect.sync(() => steps.setRun(folder, entries))),
			diagnosticsFor: (file) =>
				Effect.sync((): ReadonlyArray<RenderedDiagnostic> => {
					const absolute = path.resolve(file);
					// The nearest enclosing root owns the file; a root with no result has nothing to say about it.
					const [root] = ownersOf(absolute).toSorted((a, b) => b.length - a.length);
					const inside = root === undefined ? undefined : relativeInside(path, root, absolute);
					// A file that is not inside the root has no diagnostics of the bundle (never the bundle-level ones).
					const inBundle =
						root === undefined || inside === undefined || Option.isNone(resultOf(root))
							? []
							: (readByFile(root).get(inside) ?? []);
					return [...inBundle, ...(folders?.rejectionDiagnostics(absolute) ?? [])];
				}),
			snapshot: () => Effect.sync(() => facts.snapshot()),
			runnerStats: () => Effect.sync(() => runner.stats()),
		};
	});

/**
 * Builds an engine for bundles with fixed inputs (`BundlePinned`) over one fact graph, with no folder component and so
 * no `AppDirs` or `Xdg` to provide. No front end builds one: the engine's own tests do, to drive a bundle layer with no
 * config discovery. The scope's finalizer disposes the graph. A folder or config change dispatched to it is a defect:
 * build it with {@link makeEngine}.
 *
 * @internal
 */
export const make = (
	options: EngineOptions,
	extra: EngineExtra = {},
): Effect.Effect<EngineShape, never, EngineServices | Scope.Scope> =>
	build(options, Option.none(), extra.checks ?? BUILTIN_CHECKS, extra.runner);

/**
 * Builds an engine that also takes `FolderAdded`, `FolderRemoved` and project and local config changes: it resolves
 * each folder's bundle set from the last good values of its config files, and keeps the roots the sets reach as
 * bundles.
 *
 * @internal
 */
export const makeForFolders = (
	options: EngineOptions,
	extra: EngineExtra = {},
): Effect.Effect<EngineShape, never, EngineFolderServices | Scope.Scope> =>
	Effect.gen(function* () {
		const captured = yield* capturedServices<EngineFolderServices>();
		return yield* build(options, Option.some(captured), extra.checks ?? BUILTIN_CHECKS, extra.runner);
	});

/**
 * Builds the engine a front end runs on: it takes every change, `FolderAdded`, `FolderRemoved` and project and local
 * config changes included, resolves each folder's bundle set from the last good values of its config files, and keeps
 * the roots the sets reach as bundles. It captures the services it needs once, when it is built, and the scope's
 * finalizer disposes its fact graph.
 *
 * @public
 */
export const makeEngine = (options: EngineOptions): Effect.Effect<Engine, never, EngineFolderServices | Scope.Scope> =>
	makeForFolders(options);
