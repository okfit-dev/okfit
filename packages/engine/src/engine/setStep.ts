import type { Change, Recomputed, Source, SourceFamily } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import type { Git } from "@effected/git";
import type { BundleLoadError, Diagnostic, LoadedBundle } from "@okfit/core";
import { Bundle } from "@okfit/core";
import { RepositoryConfigRefusedError } from "@okfit/profiles";
import type { Context } from "effect";
import { Effect, FileSystem, Option, Path, Result } from "effect";
import { localTrackedFindings } from "../config/localTracked.js";
import type { BundleEntry, BundleSet } from "../config/set.js";
import type { SecretsStatus } from "../secrets/scanner.js";
import type { RevalidateError } from "../session/tier.js";
import { narrowedTo, neededBundles } from "../validate/neededBundles.js";
import { PRIVATE_NAMED, privateNameFindings } from "../validate/privateNames.js";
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
	 * Why a bundle the event needs could not be loaded: on the `full` tier it fails every bundle that was to be validated;
	 * on the `edit` tier only the bundles that needed the load (the others go on with the context they have).
	 */
	readonly failure: BundleLoadError | undefined;
	/**
	 * The bundle the set load already read for this root in this event, from the documents: the step validates it instead
	 * of reading the root again.
	 */
	readonly bundle: LoadedBundle | undefined;
}

/**
 * What {@link SetSteps.loadPinned} read for the pinned bundles of one event. Keys are resolved roots.
 *
 * @internal
 */
export interface PinnedLoad {
	readonly references: ReadonlyMap<string, ReferenceContext>;
	readonly bundles: ReadonlyMap<string, LoadedBundle>;
	/** Why a needed bundle could not be read: every pinned bundle of the event fails with it. */
	readonly failure: BundleLoadError | undefined;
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
	/** Whether a root was checked for secrets; `undefined` when the check is off for it. */
	readonly secretsOf: (root: string) => SecretsStatus | undefined;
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
	 * folder's own findings and, when a bundle to validate declares a reference and needs a context, loads once the
	 * bundles to validate and those the references of the ones that need a context point into (`neededBundles`), and builds
	 * the contexts. Another bundle of the set is not read, so it matters to no run that does not name it. The load reads
	 * each member the engine knows into the documents and takes the bundle they assemble, so a bundle is read once per event
	 * whether or not it is validated: a step validates the bundle its documents already hold. A context holds the bundles its
	 * own bundle needs, whatever else the event validates.
	 *
	 * The `full` tier builds a context for every bundle to validate. On the `edit` tier a context a bundle already has is
	 * reused under the entry's current declarations while it covers them. One whose bundle came to need a bundle it was
	 * built without is rebuilt from a load, as is the context of a bundle that declares a reference and has none (its first
	 * event); the other bundles keep theirs. Only a bundle that declares a reference is given a context to keep: one that
	 * declares none takes the load's context for that event and stores nothing, so when it later gains a reference it loads
	 * afresh on its first event instead of reusing a snapshot from before. A kept context's `loaded` and `localOnly`
	 * snapshot stays as old as the load it was built from (the language server's own rule on the `edit` tier). The `edit`
	 * tier never asks git about the local file.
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
	 * Reads what the pinned bundles of an event that names their set (`EngineEvent.pinnedSet`) need of it, by the rule
	 * `prepare` uses (`neededBundles`), each bundle once: a pinned one into the documents its step validates, any other
	 * as `Bundle.load` does. Each pinned bundle's context holds the bundles its own references point into. A context is
	 * built for its event and never kept, on either tier, and a failure to load is part of the answer.
	 */
	readonly loadPinned: (request: {
		readonly set: BundleSet;
		/** The resolved roots the event validates. */
		readonly roots: ReadonlyArray<string>;
		readonly tier: EngineEvent["tier"];
		/** Every fact the document reads computed is appended here. */
		readonly recomputed: Array<Recomputed>;
	}) => Effect.Effect<PinnedLoad>;
	/**
	 * Runs one bundle's step: the pinned one as it is, or a folder bundle's. A failure is the outcome, never the
	 * effect's: a defect or an interruption still leaves it, with the `span` open if the step had opened it.
	 */
	readonly run: (request: {
		readonly root: string;
		readonly inputs: BundleInputs;
		readonly event: EngineEvent;
		/** The reference context of a pinned bundle, when the event names no set for it (`pinned`). */
		readonly references: ReferenceContext | undefined;
		/** What `loadPinned` read, when the event names the set of its pinned bundles. */
		readonly pinned: PinnedLoad | undefined;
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

/**
 * The set's own findings that ask git, for the `full` tier alone: `config-local-tracked` and `private-concept-named`,
 * less those `disabled` names. The one list the set step and `runSet` share.
 *
 * @internal
 */
export const gitFindingsOf = (
	set: BundleSet,
	disabled: ReadonlySet<string> | undefined,
): Effect.Effect<ReadonlyArray<Diagnostic>, never, Git | FileSystem.FileSystem | Path.Path> =>
	Effect.gen(function* () {
		const tracked = disabled?.has(LOCAL_TRACKED) === true ? [] : yield* localTrackedFindings(set);
		const named = disabled?.has(PRIVATE_NAMED) === true ? [] : yield* privateNameFindings(set);
		return [...tracked, ...named];
	});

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

	/** Publishes the folder's own findings: `set.issues`, and on the `full` tier those that ask git ({@link gitFindingsOf}). */
	const publishFindings = (folder: string, bundleSet: BundleSet, event: EngineEvent) =>
		Effect.gen(function* () {
			const found =
				event.tier === "full"
					? yield* gitFindingsOf(bundleSet, env.options.disabledChecks).pipe(
							Effect.provideService(FileSystem.FileSystem, env.fileSystem),
							Effect.provideContext(env.context),
						)
					: [];
			facts.commit([FactGraph.set(findingsSource(folder), [...bundleSet.issues, ...found])]);
		});

	const rootPrep = (owner: FolderOwner, parts: Partial<Omit<RootPrep, "owner">>): RootPrep => ({
		owner,
		references: parts.references,
		failure: parts.failure,
		bundle: parts.bundle,
	});

	/**
	 * The `needed` present bundles of the set, loaded: what the references of the bundles to validate may land in. A bundle
	 * the engine knows is read into the documents (`reads.refresh`, as its own step would) and the bundle they assemble is
	 * used; any other is read as `Bundle.load` does. A bundle that fails to load fails the whole load, as a single bundle
	 * does.
	 */
	const loadFromDocuments = (request: {
		readonly set: BundleSet;
		/** The `entry.root`s to load; anything else in the set is left alone. */
		readonly needed: ReadonlySet<string>;
		/** Whether the engine keeps the documents of this resolved root: it is then read into them, once. */
		readonly known: (root: string) => boolean;
		readonly tier: EngineEvent["tier"];
		readonly recomputed: Array<Recomputed>;
		readonly read: Map<string, LoadedBundle>;
	}): Effect.Effect<LoadedSet, BundleLoadError> =>
		Effect.gen(function* () {
			const { set, needed, known, tier, recomputed, read } = request;
			const loaded = new Map<string, { readonly name: string; readonly bundle: LoadedBundle }>();
			for (const entry of set.bundles) {
				if (entry.state !== "present" || !needed.has(entry.root)) continue;
				const root = env.path.resolve(entry.root);
				let bundle = read.get(root);
				if (bundle === undefined) {
					bundle = known(root)
						? yield* env.reads.refresh({ root, tier, recomputed })
						: yield* Bundle.load({ root: entry.root }).pipe(
								Effect.provideService(FileSystem.FileSystem, env.fileSystem),
								Effect.provideContext(env.context),
							);
					if (known(root)) read.set(root, bundle);
				}
				loaded.set(entry.root, { name: entry.name, bundle });
			}
			const localOnly = new Set(set.bundles.filter((entry) => entry.declaredIn === "local").map((entry) => entry.name));
			return { loaded, localOnly };
		});

	/** {@link neededBundles} over the overlay file system. */
	const needsOf = (set: BundleSet, selected: ReadonlyArray<BundleEntry>) =>
		neededBundles(set, selected).pipe(
			Effect.provideService(FileSystem.FileSystem, env.fileSystem),
			Effect.provideService(Path.Path, env.path),
		);

	const loadPinned: SetSteps["loadPinned"] = ({ set, roots, tier, recomputed }) =>
		Effect.gen(function* () {
			const entries = set.bundles.flatMap((entry) => {
				const root = env.path.resolve(entry.root);
				return entry.state === "present" && env.isPinned(root) && roots.includes(root) ? [{ root, entry }] : [];
			});
			const needed = yield* needsOf(
				set,
				entries.map(({ entry }) => entry),
			);
			const read = new Map<string, LoadedBundle>();
			const loaded = yield* Effect.result(
				loadFromDocuments({
					set,
					needed: new Set([...needed.values()].flatMap((own) => [...own])),
					known: env.isPinned,
					tier,
					recomputed,
					read,
				}),
			);
			if (Result.isFailure(loaded)) return { references: new Map(), bundles: new Map(), failure: loaded.failure };
			const references = new Map(
				entries.map(({ root, entry }) => {
					const own = needed.get(entry.root) ?? new Set([entry.root]);
					return [root, referenceContextFor(entry, narrowedTo(loaded.success, own))] as const;
				}),
			);
			return { references, bundles: read, failure: undefined };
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
				// Which bundles each member needs is asked only when an answer can matter: a member that declares a reference is on
				// the `full` tier, has no last context, or has other declarations than its context was built or kept under. A
				// keystroke therefore resolves no path here.
				const asks = (member: Member) =>
					member.entry.references.size > 0 &&
					(event.tier === "full" || lastContexts.get(member.root)?.references !== member.entry.references);
				const needed = members.some(asks)
					? yield* needsOf(
							bundleSet,
							members.map((member) => member.entry),
						)
					: new Map<string, ReadonlySet<string>>();
				const neededBy = (member: Member): ReadonlySet<string> =>
					needed.get(member.entry.root) ?? new Set([member.entry.root]);
				// A member needs a load when it asks and has no last context that holds every bundle it needs. A context that
				// still holds them is reused on the `edit` tier under the entry's current declarations, never rebuilt there.
				const loading = members.filter((member) => {
					if (!asks(member)) return false;
					const last = lastContexts.get(member.root);
					return (
						event.tier === "full" || last === undefined || [...neededBy(member)].some((root) => !last.loaded.has(root))
					);
				});
				/** The member's last context under its current declarations, stored under them so the next event compares equal. */
				const reused = (member: Member) => {
					const last = lastContexts.get(member.root);
					if (last === undefined) return undefined;
					const context = { ...last, references: member.entry.references, declaredIn: member.entry.declaredIn };
					lastContexts.set(member.root, context);
					return context;
				};
				const withoutLoad = (member: Member) => {
					if (event.tier === "full") lastContexts.delete(member.root);
					prepared.set(member.root, rootPrep(member, { references: reused(member) }));
				};
				if (loading.length === 0) {
					for (const member of members) withoutLoad(member);
					continue;
				}
				// One load, through the overlay, of every member and of what the members that need the load need. A bundle that
				// fails to load fails the whole load, as `runSet` does: on the `full` tier each bundle to validate fails with it;
				// on the `edit` tier only the bundles that needed the load do, and one whose context still serves (or that
				// declares nothing) goes on as it would without a load.
				const read = new Map<string, LoadedBundle>();
				const loaded = yield* Effect.result(
					loadFromDocuments({
						set: bundleSet,
						needed: new Set([
							...members.map((member) => member.entry.root),
							...loading.flatMap((member) => [...neededBy(member)]),
						]),
						known: (root) => owners.has(root),
						tier: event.tier,
						recomputed,
						read,
					}),
				);
				for (const member of members) {
					const needsLoad = loading.includes(member);
					if (Result.isFailure(loaded)) {
						if (event.tier === "full" || needsLoad) {
							prepared.set(member.root, rootPrep(member, { failure: loaded.failure }));
						} else {
							withoutLoad(member);
						}
						continue;
					}
					// On the `edit` tier a member that did not need the load KEEPS the context it has, so the event never changes
					// what that bundle sees of the others. Mixing the two in one event cannot make a wrong finding: a context is
					// read by its own bundle's step only (it holds that bundle's declarations and a snapshot of what it needs), so
					// one member's context never feeds another's finding, and a kept one is exactly as stale as it was before this
					// event.
					const kept = event.tier === "edit" && !needsLoad ? reused(member) : undefined;
					if (kept !== undefined) {
						prepared.set(member.root, rootPrep(member, { references: kept, bundle: read.get(member.root) }));
						continue;
					}
					// Narrowed to what this member needs, so its context does not depend on what else the event validated.
					const context = referenceContextFor(member.entry, narrowedTo(loaded.success, neededBy(member)));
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

	const run: SetSteps["run"] = ({ root, inputs, event, references, pinned, prepared, recomputed, span }) =>
		Effect.gen(function* () {
			attempts.add(root);
			// A pinned root is never prepared (see `prepare`): it runs on what `loadPinned` read, or on the event's own
			// references when the event names no set.
			const prep = prepared.get(root);
			const load = env.isPinned(root) ? pinned : undefined;
			const failure = prep?.failure ?? load?.failure;
			if (failure !== undefined) return { _tag: "Failed", error: failure } as const;
			// The context the step resolves references against is a source: the `references` check reads it, and it moves only
			// when the context resolves differently (a keystroke's rebuilt context is the same value).
			const context =
				prep !== undefined ? prep.references : load !== undefined ? load.references.get(root) : references;
			const bundle = prep?.bundle ?? load?.bundles.get(root);
			// A bundle that declares no reference has none to resolve: its context is none, whatever the set holds, so another
			// bundle's edit (a new `loaded` value) does not move what the `references` check reads.
			const declared = context !== undefined && context.references.size > 0 ? context : undefined;
			recomputed.push(...facts.commit([FactGraph.set(env.references.get(root), declared)]).recomputed);
			const step = yield* Effect.result(
				bundleStep({
					inputs,
					now: event.now,
					tier: event.tier,
					// A bundle a load read in this event is the one its documents hold: it is validated, not read again.
					readBundle:
						bundle === undefined ? env.reads.refresh({ root, tier: event.tier, recomputed }) : Effect.succeed(bundle),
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
			secrets: Option.fromUndefinedOr(env.secretsOf(root)),
		};
	};

	return {
		prepare,
		loadPinned,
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
