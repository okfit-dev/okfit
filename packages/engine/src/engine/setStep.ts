import type { Change, Recomputed, Source, SourceFamily } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import type { BundleLoadError, Diagnostic, LoadedBundle } from "@okfit/core";
import { Bundle } from "@okfit/core";
import { RepositoryConfigRefusedError } from "@okfit/profiles";
import type { Context, Path } from "effect";
import { Effect, FileSystem, Option, Result } from "effect";
import { localTrackedFindings } from "../config/localTracked.js";
import type { BundleEntry, BundleSet } from "../config/set.js";
import type { RevalidateError } from "../session/tier.js";
import type { LoadedSet, ReferenceContext } from "../validate/references.js";
import { referenceContextFor } from "../validate/references.js";
import { refusedCheckoutFinding } from "../validate/refusedCheckout.js";
import type { BundleRun, SetRunResult } from "../validate/runSet.js";
import type { StepResult, ValidateSpan } from "./bundleStep.js";
import { bundleStep } from "./bundleStep.js";
import type { DocumentReads } from "./documents.js";
import type { BundleSources, EngineOptions, EngineServices } from "./Engine.js";
import type { BundleInputs, EngineEvent, FolderState } from "./events.js";
import type { FolderOwner } from "./folders.js";
import type { ReportFacts } from "./reportFacts.js";
import { identical, sameOption } from "./same.js";

/**
 * What one bundle's step came to, before it is published: the step's result, the finding that a refused checkout
 * stands for, or the failure that left the last result as it was.
 *
 * @internal
 */
export type StepOutcome =
	| { readonly _tag: "Stepped"; readonly step: StepResult }
	| { readonly _tag: "Refused"; readonly finding: Diagnostic; readonly error: RevalidateError }
	| { readonly _tag: "Failed"; readonly error: RevalidateError };

/**
 * What the set step of an event worked out for one folder bundle that event validates.
 *
 * @internal
 */
export interface RootPrep {
	readonly owner: FolderOwner;
	/** What the bundle's references resolve against; absent when it has none to resolve. */
	readonly references: ReferenceContext | undefined;
	/**
	 * Why the set could not be loaded: on the `full` tier it fails every bundle that was to be validated; on the `edit`
	 * tier only the bundles that needed the load (the others go on with the context they have).
	 */
	readonly failure: BundleLoadError | undefined;
	/**
	 * The bundle the set load already read for this root in this event, from the documents: the step validates it instead
	 * of reading the root again.
	 */
	readonly bundle: LoadedBundle | undefined;
}

/**
 * What the engine needs of the folders and the pins to run the set step and the folder bundles' steps.
 *
 * @internal
 */
export interface SetStepEnv {
	readonly facts: FactGraph;
	/** The documents of every bundle: a step validates the bundle they assemble, never one the set load read. */
	readonly reads: DocumentReads;
	readonly path: Path.Path;
	/** The overlay file system: a step reads the open buffers, never the bare disk. */
	readonly fileSystem: FileSystem.FileSystem;
	readonly context: Context.Context<EngineServices>;
	readonly options: EngineOptions;
	/** The facts a step's report is assembled from. */
	readonly report: ReportFacts;
	readonly isPinned: (root: string) => boolean;
	readonly owners: () => ReadonlyMap<string, FolderOwner>;
	readonly stateOf: (folder: string) => Option.Option<FolderState>;
	readonly resultOf: (root: string) => Option.Option<StepResult>;
	/** What each bundle's references resolve against, as a source per root: the set step commits the contexts it builds or keeps. */
	readonly references: SourceFamily<ReferenceContext | undefined>;
}

/**
 * The set step and the step of a folder bundle, with the state only they write.
 *
 * @remarks
 * Everything here that is written outside a graph commit is written under the step queue alone (`prepare` and `run`
 * hold no other lock, and `forget` is called from an event's apply turn, which a step event takes after the queue) and
 * is read by no query: the roots a step has been attempted for, and each root's last reference context. Everything a
 * query reads is a source, replaced in one synchronous graph commit: `setFindings:<folder>` and `refusal:<root>`.
 *
 * @internal
 */
export interface SetSteps {
	/**
	 * The set step: once per folder that an event resolved or that holds a bundle the event validates, publishes the
	 * folder's own findings and, when a bundle to validate declares a reference and needs a context, loads the set once
	 * and builds the contexts. The load reads each present member into the documents (a member the engine knows) and takes
	 * the bundle they assemble, so a bundle is read once per event whether or not it is validated: a step validates the
	 * bundle its documents already hold. The `full` tier builds a context for every bundle to validate. On the `edit` tier a context
	 * a bundle already has is reused under the entry's current declarations and never rebuilt; a bundle that declares a
	 * reference and has none (its first event) makes the set load once, and the contexts missing are built from that
	 * load and kept, while a bundle that had one keeps it. Only a bundle that declares a reference keeps a context: one
	 * that declares none takes the load's context for that event and stores nothing, so when it later gains a reference
	 * it loads afresh on its first event instead of reusing a snapshot from before. A kept context's `loaded` and
	 * `localOnly` snapshot stays as old as the bundle's last `full`-tier event or first load (the language server's own
	 * rule on the `edit` tier). The `edit` tier never asks git about the local file.
	 */
	readonly prepare: (request: {
		readonly event: EngineEvent;
		/** The roots the event validates. */
		readonly roots: ReadonlyArray<string>;
		/** The folders the event resolved to a new state. */
		readonly resolved: ReadonlyMap<string, FolderState>;
		/** Every fact the set load's document reads computed is appended here. */
		readonly recomputed: Array<Recomputed>;
	}) => Effect.Effect<ReadonlyMap<string, RootPrep>>;
	/**
	 * Runs one bundle's step: the pinned one as it is, or a folder bundle's. A failure is the outcome, never the
	 * effect's: a defect or an interruption still leaves it, with the `span` open if the step had opened it.
	 */
	readonly run: (request: {
		readonly root: string;
		readonly inputs: BundleInputs;
		readonly event: EngineEvent;
		/** The reference context of a pinned bundle. */
		readonly references: ReferenceContext | undefined;
		readonly prepared: ReadonlyMap<string, RootPrep>;
		/** Every fact the step's document read computed is appended here. */
		readonly recomputed: Array<Recomputed>;
		/** Where the step opens its `Validate.run` span; the caller ends it. */
		readonly span: ValidateSpan;
	}) => Effect.Effect<StepOutcome>;
	/**
	 * What a failure of a bundle's step (or of a check it ran) comes to: a refused declared checkout is that bundle's
	 * finding, anything else fails the bundle. `prep` is the bundle's preparation, when it has one.
	 */
	readonly failed: (prep: RootPrep | undefined, failure: RevalidateError) => StepOutcome;
	/** The changes that publish an outcome: one batch, with no yield between them. */
	readonly publish: (root: string, held: BundleSources, outcome: StepOutcome) => ReadonlyArray<Change>;
	/** The changes that clear what a folder commit retired: the roots that left every set and the folders that are gone. */
	readonly clearing: (request: {
		readonly retired: ReadonlyArray<string>;
		readonly resolved: ReadonlyMap<string, FolderState>;
		readonly removed: ReadonlyArray<string>;
	}) => ReadonlyArray<Change>;
	/**
	 * Releases the sources of roots and folders the engine has let go: each root's refusal, each folder's findings. Call
	 * it after the batch that cleared them has landed. A later use of the same root or folder declares a new source.
	 */
	readonly release: (request: {
		readonly roots: ReadonlyArray<string>;
		readonly folders: ReadonlyArray<string>;
	}) => void;
	/** Drops what a step remembers of a root that has no result and no inputs any more. */
	readonly forget: (root: string) => void;
	/** Whether a step has been attempted for the root, succeeded or not, since it last had no inputs. */
	readonly attempted: (root: string) => boolean;
	/** The folder's last run in `runSet`'s shape; see `EngineShape.setRun`. */
	readonly setRun: (folder: string, entries: ReadonlyArray<BundleEntry>) => Option.Option<SetRunResult>;
}

/** The id the set step's finding that the local config file is tracked goes by in `EngineOptions.disabledChecks`. */
export const LOCAL_TRACKED = "config-local-tracked";

/** The findings of a folder that has none. */
const NO_FINDINGS: ReadonlyArray<Diagnostic> = [];

/**
 * Builds the set step over one fact graph.
 *
 * @internal
 */
export const makeSetSteps = (env: SetStepEnv): SetSteps => {
	const { facts } = env;
	const findings = new Map<string, Source<ReadonlyArray<Diagnostic>>>();
	const refusals = new Map<string, Source<Option.Option<Diagnostic>>>();
	const findingsSource = (folder: string): Source<ReadonlyArray<Diagnostic>> => {
		const held = findings.get(folder);
		if (held !== undefined) return held;
		const created = facts.source<ReadonlyArray<Diagnostic>>(`setFindings:${folder}`, NO_FINDINGS, {
			equals: identical,
		});
		findings.set(folder, created);
		return created;
	};
	const refusalSource = (root: string): Source<Option.Option<Diagnostic>> => {
		const held = refusals.get(root);
		if (held !== undefined) return held;
		const created = facts.source<Option.Option<Diagnostic>>(`refusal:${root}`, Option.none(), { equals: sameOption });
		refusals.set(root, created);
		return created;
	};

	/** Written under the step queue only, read by no query. */
	const attempts = new Set<string>();
	const lastContexts = new Map<string, ReferenceContext>();

	/** Publishes the folder's own findings: `set.issues`, and on the `full` tier unless it is disabled, the tracked-local check. */
	const publishFindings = (folder: string, bundleSet: BundleSet, event: EngineEvent) =>
		Effect.gen(function* () {
			const tracked =
				event.tier === "full" && env.options.disabledChecks?.has(LOCAL_TRACKED) !== true
					? yield* localTrackedFindings(bundleSet).pipe(Effect.provideContext(env.context))
					: [];
			facts.commit([FactGraph.set(findingsSource(folder), [...bundleSet.issues, ...tracked])]);
		});

	const rootPrep = (owner: FolderOwner, parts: Partial<Omit<RootPrep, "owner">>): RootPrep => ({
		owner,
		references: parts.references,
		failure: parts.failure,
		bundle: parts.bundle,
	});

	/**
	 * Every present bundle of the set, loaded: what a reference may land in, selected or not. A member the engine knows is
	 * read into the documents (`reads.refresh`, as its own step would) and the bundle they assemble is used; any other is read
	 * as `Bundle.load` does. A bundle that fails to load fails the whole load, as a single bundle does.
	 */
	const loadFromDocuments = (
		bundleSet: BundleSet,
		tier: EngineEvent["tier"],
		recomputed: Array<Recomputed>,
		read: Map<string, LoadedBundle>,
	): Effect.Effect<LoadedSet, BundleLoadError> =>
		Effect.gen(function* () {
			const known = env.owners();
			const loaded = new Map<string, { readonly name: string; readonly bundle: LoadedBundle }>();
			for (const entry of bundleSet.bundles) {
				if (entry.state !== "present") continue;
				const root = env.path.resolve(entry.root);
				let bundle = read.get(root);
				if (bundle === undefined) {
					bundle = known.has(root)
						? yield* env.reads.refresh({ root, tier, recomputed })
						: yield* Bundle.load({ root: entry.root }).pipe(
								Effect.provideService(FileSystem.FileSystem, env.fileSystem),
								Effect.provideContext(env.context),
							);
					if (known.has(root)) read.set(root, bundle);
				}
				loaded.set(entry.root, { name: entry.name, bundle });
			}
			const localOnly = new Set(
				bundleSet.bundles.filter((entry) => entry.declaredIn === "local").map((entry) => entry.name),
			);
			return { loaded, localOnly };
		});

	type Member = FolderOwner & { readonly root: string };

	const prepare: SetSteps["prepare"] = ({ event, roots, resolved, recomputed }) =>
		Effect.gen(function* () {
			const prepared = new Map<string, RootPrep>();
			const owners = env.owners();
			const byFolder = new Map<string, Array<Member>>();
			for (const root of roots) {
				const owner = owners.get(root);
				if (owner === undefined) continue;
				const members = byFolder.get(owner.folder) ?? [];
				byFolder.set(owner.folder, members);
				// A pinned bundle owns its inputs and its step: it makes its folder's set step run, and nothing more.
				if (!env.isPinned(root)) members.push({ ...owner, root });
			}
			for (const [folder, state] of resolved) {
				if (state._tag === "Resolved" && !byFolder.has(folder)) byFolder.set(folder, []);
			}
			for (const [folder, members] of byFolder) {
				const state = env.stateOf(folder);
				if (Option.isNone(state) || state.value._tag !== "Resolved") continue;
				const bundleSet = state.value.set;
				yield* publishFindings(folder, bundleSet, event);
				// A context a bundle already has is reused on the edit tier under the entry's current declarations, never rebuilt
				// there. A bundle to validate that declares a reference needs a load when it is on the `full` tier, or on the
				// `edit` tier with no last context (its first event): then the set is loaded once through the overlay, as
				// `runSet` does, and the contexts that are missing are built from that one load and kept for later events.
				const needsLoad = (member: Member) =>
					member.entry.references.size > 0 && (event.tier === "full" || !lastContexts.has(member.root));
				const reused = (member: Member) => {
					const last = lastContexts.get(member.root);
					return last === undefined
						? undefined
						: { ...last, references: member.entry.references, declaredIn: member.entry.declaredIn };
				};
				const withoutLoad = (member: Member) => {
					if (event.tier === "full") lastContexts.delete(member.root);
					prepared.set(member.root, rootPrep(member, { references: reused(member) }));
				};
				if (!members.some(needsLoad)) {
					for (const member of members) withoutLoad(member);
					continue;
				}
				// A bundle that fails to load fails the whole load, as `runSet` does: on the `full` tier each bundle to validate
				// fails with it; on the `edit` tier only the bundles that needed the load do, and one that has a context (or
				// declares nothing) goes on as it would without a load.
				const read = new Map<string, LoadedBundle>();
				const loaded = yield* Effect.result(loadFromDocuments(bundleSet, event.tier, recomputed, read));
				for (const member of members) {
					if (Result.isFailure(loaded)) {
						if (event.tier === "full" || needsLoad(member)) {
							prepared.set(member.root, rootPrep(member, { failure: loaded.failure }));
						} else {
							withoutLoad(member);
						}
						continue;
					}
					// Every bundle to validate that needs a context takes it from this one load. "No last context"
					// is per root: on the `edit` tier a member that has one KEEPS it and only the members without one take the
					// fresh one, so an edit-tier event never changes what a bundle with a context sees of the other bundles.
					// Mixing the two in one event cannot make a wrong finding: a context is read by its own bundle's step only
					// (it holds that bundle's declarations and a snapshot of the set), so one member's context never feeds
					// another's finding, and a kept one is exactly as stale as it was before this event.
					const kept = event.tier === "edit" ? reused(member) : undefined;
					if (kept !== undefined) {
						prepared.set(member.root, rootPrep(member, { references: kept, bundle: read.get(member.root) }));
						continue;
					}
					const context = referenceContextFor(member.entry, loaded.success);
					// Only a bundle that declares a reference keeps one: a bundle that declares none would reuse, once it gains a
					// reference, a snapshot from before; with none kept it loads fresh on its first event that needs one.
					if (member.entry.references.size > 0) lastContexts.set(member.root, context);
					prepared.set(member.root, rootPrep(member, { references: context, bundle: read.get(member.root) }));
				}
			}
			return prepared;
		});

	const failed: SetSteps["failed"] = (prep, failure) => {
		// A checkout whose own git config names a refused key is that bundle's finding, never its failure: the other
		// bundles still report. A refusal in the consumer's own repository fails the bundle.
		if (
			prep !== undefined &&
			failure instanceof RepositoryConfigRefusedError &&
			Option.isSome(prep.owner.entry.checkout)
		) {
			return {
				_tag: "Refused",
				finding: refusedCheckoutFinding({ bundle: prep.owner.entry.name, refused: failure }),
				error: failure,
			} as const;
		}
		return { _tag: "Failed", error: failure } as const;
	};

	const run: SetSteps["run"] = ({ root, inputs, event, references, prepared, recomputed, span }) =>
		Effect.gen(function* () {
			attempts.add(root);
			// A pinned root is never prepared (see `prepare`): it runs on the pin's own references.
			const prep = prepared.get(root);
			if (prep?.failure !== undefined) return { _tag: "Failed", error: prep.failure } as const;
			// The context the step resolves references against is a source: the `references` check reads it, and it moves only
			// when the context resolves differently (a keystroke's rebuilt context is the same value).
			const context = prep === undefined ? references : prep.references;
			// A bundle that declares no reference has none to resolve: its context is none, whatever the set holds, so another
			// bundle's edit (a new `loaded` value) does not move what the `references` check reads.
			const declared = context !== undefined && context.references.size > 0 ? context : undefined;
			recomputed.push(...facts.commit([FactGraph.set(env.references.get(root), declared)]).recomputed);
			const step = yield* Effect.result(
				bundleStep({
					inputs,
					now: event.now,
					tier: event.tier,
					// A bundle the set load read in this event is the one its documents hold: it is validated, not read again.
					readBundle:
						prep?.bundle === undefined
							? env.reads.refresh({ root, tier: event.tier, recomputed })
							: Effect.succeed(prep.bundle),
					target: event.target,
					span,
					facts,
					report: env.report,
					recomputed,
				}).pipe(Effect.provideService(FileSystem.FileSystem, env.fileSystem), Effect.provideContext(env.context)),
			);
			if (Result.isSuccess(step)) return { _tag: "Stepped", step: step.success } as const;
			return failed(prep, step.failure);
		});

	const publish: SetSteps["publish"] = (root, held, outcome) => {
		switch (outcome._tag) {
			case "Stepped": {
				const refusal = refusals.get(root);
				return [
					FactGraph.set(held.result, Option.some(outcome.step)),
					...(refusal === undefined ? [] : [FactGraph.set(refusal, Option.none<Diagnostic>())]),
				];
			}
			case "Refused":
				return [
					FactGraph.set(held.result, Option.none()),
					FactGraph.set(refusalSource(root), Option.some(outcome.finding)),
				];
			case "Failed":
				return [];
		}
	};

	const clearing: SetSteps["clearing"] = ({ retired, resolved, removed }) => {
		const changes: Array<Change> = [];
		for (const root of retired) {
			const refusal = refusals.get(root);
			if (refusal !== undefined) changes.push(FactGraph.set(refusal, Option.none<Diagnostic>()));
		}
		for (const folder of removed) {
			const held = findings.get(folder);
			if (held !== undefined) changes.push(FactGraph.set(held, NO_FINDINGS));
		}
		for (const [folder, state] of resolved) {
			const held = findings.get(folder);
			if (state._tag === "Failed" && held !== undefined) changes.push(FactGraph.set(held, NO_FINDINGS));
		}
		return changes;
	};

	/** One entry as `runSet` reports it, from what the last steps published. */
	const bundleRun = (entry: BundleEntry): BundleRun => {
		if (entry.state !== "present") return { entry, result: Option.none() };
		const root = env.path.resolve(entry.root);
		const refusal = refusals.has(root) ? facts.current(refusalSource(root)) : Option.none<Diagnostic>();
		if (Option.isSome(refusal)) {
			return { entry: { ...entry, issues: [...entry.issues, refusal.value] }, result: Option.none() };
		}
		const step = env.resultOf(root);
		if (Option.isNone(step)) return { entry, result: Option.none() };
		const { run: ran } = step.value;
		return {
			entry,
			result: Option.some({ ...ran, report: { ...ran.report, lint: [...ran.report.lint, ...entry.issues] } }),
		};
	};

	return {
		prepare,
		run,
		failed,
		publish,
		clearing,
		release: ({ roots, folders }) => {
			for (const root of roots) {
				const held = refusals.get(root);
				if (held === undefined) continue;
				refusals.delete(root);
				facts.removeSource(held);
			}
			for (const folder of folders) {
				const held = findings.get(folder);
				if (held === undefined) continue;
				findings.delete(folder);
				facts.removeSource(held);
			}
		},
		forget: (root) => {
			attempts.delete(root);
			lastContexts.delete(root);
		},
		attempted: (root) => attempts.has(root),
		setRun: (folder, entries) => {
			const key = env.path.resolve(folder);
			const state = env.stateOf(key);
			if (Option.isNone(state) || state.value._tag !== "Resolved") return Option.none();
			const held = findings.get(key);
			return Option.some({
				projectRoot: state.value.set.projectRoot,
				runs: entries.map(bundleRun),
				issues: held === undefined ? NO_FINDINGS : facts.current(held),
			});
		},
	};
};
