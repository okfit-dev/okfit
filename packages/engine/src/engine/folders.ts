import type { Change, Source } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import type { Access, ResolvedSeverity } from "@okfit/core";
import { OkfitConfig } from "@okfit/core";
import type { Context, Path } from "effect";
import { Effect, Equal, FileSystem, Option, PlatformError } from "effect";
import { stricterOf } from "../checks/severity.js";
import type { BundleView } from "../config/deciding.js";
import { decidingView } from "../config/deciding.js";
import type { ProjectConfigFile } from "../config/resolve.js";
import type { BundleEntry } from "../config/set.js";
import type { ModuleSourceNote } from "../plugins/moduleFile.js";
import type { RenderedDiagnostic } from "../render/sort.js";
import type { BoundedReads } from "./boundedReads.js";
import type { StepResult } from "./bundleStep.js";
import type { ConfigAction, ConfigDelta, Rejection, SourceState } from "./configFiles.js";
import { makeConfigFiles } from "./configFiles.js";
import type { BundleSources, EngineFolderServices } from "./Engine.js";
import type {
	BundleInputs,
	EngineBundle,
	EngineChange,
	FailureSite,
	FolderInput,
	FolderState,
	GivenFolder,
	HeldFolder,
} from "./events.js";
import { rejectionDiagnostics } from "./render.js";
import type { FolderRecord, SettledFolder } from "./resolveFolder.js";
import { pathsOf, resolveFolder } from "./resolveFolder.js";
import { sameOption } from "./same.js";

/**
 * What the folders component takes from the engine that holds it.
 *
 * @internal
 */
export interface FoldersEnv {
	readonly facts: FactGraph;
	/** The real filesystem, never the overlay: what a resolution reads. */
	readonly fs: FileSystem.FileSystem;
	/** The services a folder's config is found with; `None` for an engine that takes only given folders. */
	readonly discovery: Option.Option<Context.Context<EngineFolderServices>>;
	readonly path: Path.Path;
	readonly migrationTarget: string | undefined;
	/** What every read of a resolution is waited for through. */
	readonly reads: BoundedReads;
	/** The two sources a bundle root owns, created on first use. */
	readonly sourcesOf: (root: string) => BundleSources;
	readonly resultOf: (root: string) => Option.Option<StepResult>;
}

/**
 * The folders an event resolved and the changes it makes to what is on record; plain data, applied in one turn. A
 * plan holds no effect, so one that is dropped (an interrupted event) leaves the component as it was.
 *
 * @internal
 */
export interface FolderPlan {
	readonly added: ReadonlyMap<string, FolderInput>;
	readonly removed: ReadonlyArray<string>;
	readonly results: ReadonlyMap<string, SettledFolder>;
	readonly actions: ReadonlyArray<ConfigAction>;
	/** The folders whose files could not be read in time ({@link EngineOutcome.stalled}). */
	readonly stalled: ReadonlyArray<string>;
	/** Those of `stalled` whose read ran over during the event ({@link EngineOutcome.overran}). */
	readonly overran: ReadonlyArray<string>;
}

/** The plan of an event that holds no folder or config change. @internal */
export const NO_PLAN: FolderPlan = {
	added: new Map(),
	removed: [],
	results: new Map(),
	actions: [],
	stalled: [],
	overran: [],
};

/**
 * What applying a plan leaves for the event: the batch of changes, the roots whose facts must be forgotten, and what
 * the event did.
 *
 * @internal
 */
export interface FolderCommit {
	readonly changes: ReadonlyArray<Change>;
	/** Roots whose result this commit clears: their derived facts are dropped once the batch has landed. */
	readonly retired: ReadonlyArray<string>;
	/** Roots this commit gave inputs with an empty project root ({@link BundleInputs.projectRoot}). */
	readonly withoutProject: ReadonlyArray<string>;
	readonly folders: ReadonlyMap<string, HeldFolder>;
	readonly delta: ConfigDelta;
	/**
	 * Releases the sources of the folders this event removed and of the config files that left the record (the
	 * rejection's diagnostics go with theirs); call it after the batch has landed. A file the event read and pruned in
	 * the same event never had sources of its own, and a file on record at the end of the event keeps its.
	 */
	readonly afterCommit: () => void;
}

/**
 * The folder component of an engine: which project folders are known, what each resolves to from last good config
 * values, and the bundle roots they reach.
 *
 * @remarks
 * Two phases. `resolve` reads the disk (never the overlay, and git through the set resolver) and holds no lock but the
 * step queue's, and answers a plain {@link FolderPlan}. It decodes config files and records none of them: every
 * accept, reject, removal and `decoded` it came to is an action in the plan, applied by `commit`, so a resolution that
 * is interrupted leaves the record, and the lists of the next event, as they were. A resolution that fails with a read
 * error still returns the rejections of the consumer's own files (project and local) it had already judged, and
 * the plan applies them, but drops every bundle file it staged and lists none of its decodes. A config file that has
 * vanished (a `ConfigChanged` that finds the file gone, any `ConfigRemoved`) is a `remove` action like the rest: until
 * `commit` applies it the resolution only reads the record as if the file were not on it, so an interrupted resolution
 * leaves the file on record and the folder as it was. `commit` is synchronous and runs in the event's apply turn: it
 * applies the plan's config actions, drains the config files once, answers the changes of the event's one batch, and
 * takes the snapshot of the record that `configStates` serves, so every query answers from one committed moment. The
 * folders' own maps and the config record are written in `commit` alone.
 *
 * The folders of one event each stage the config files against the record as it stood before the event, and the plan
 * holds all their actions, so `commit` judges the plan as a whole (`ConfigFilesShape.applyAll`): a text one folder's set
 * takes and another folder's set cannot use is rejected, against the value that was on record before the event (never the
 * one the first folder would have left), and a text rejected by several folders is rejected once, with the first
 * folder's message. The folder that took the text keeps the set it made; its next resolution judges the file again.
 *
 * The rule a resolution applies to the files it reads (see `resolveFolder`): a file is accepted only if the set it
 * makes can exist. When it cannot, the consumer's own files whose text is new are rejected, the retry runs from last good
 * values, and a bundle file (a checkout's root config, a bundle's own) whose text was new is rejected only if the retry
 * reads it; one the retry does not reach is dropped and leaves no record. A bundle file rejected for the set is judged
 * again by the next resolution that reaches it. Accepted costs: when an own file and a checkout file are both new and
 * only one is at fault, both are rejected and the folder runs on the last good values of both until the set can exist; and
 * when a new own text hides a checkout in the first attempt while that checkout's new file is at fault in the retry, the
 * folder is `Failed` where a third attempt could have kept the last good set.
 *
 * The text and message of any rejection may quote another repository's config: a bundle file's own text, or the message of a
 * set that cannot exist, which names directories and bundles from mounted checkouts whatever the role of the file it
 * is recorded against. They are held unsanitised, and a front end sanitises every one where it places it (so does the
 * message of a `Failed` folder).
 *
 * @internal
 */
export interface FoldersShape {
	readonly resolve: (changes: ReadonlyArray<EngineChange>) => Effect.Effect<FolderPlan>;
	readonly commit: (plan: FolderPlan) => FolderCommit;
	readonly folder: (key: string) => Option.Option<HeldFolder>;
	/** Every root a folder reaches, in the order first reached. */
	readonly reached: () => ReadonlyArray<EngineBundle>;
	/**
	 * The folder and entry each folder bundle's inputs are built from, by root: the one that decides (`decidingView`) of the
	 * folders that hold it `present`. A root that no folder holds present is absent.
	 */
	readonly owners: () => ReadonlyMap<string, FolderOwner>;
	/** Every config file on record as the last commit left it. */
	readonly configStates: () => ReadonlyArray<SourceState>;
	/**
	 * What the rejection of a config file reads as: its one diagnostic while a last good value is in force, or, for the
	 * consumer's own file with none, while every folder that holds it is `Resolved` (a folder that failed on the file says so
	 * itself, from its failed state, and a bundle file with none makes its entry `invalid`, which the set reports), none
	 * otherwise. A mounted bundle's is at the most severe `bundle-config-invalid` the folders that hold the file configure,
	 * and absent when that is `"off"`. Quotes the file's own content, so a mounted bundle's is untrusted text.
	 */
	readonly rejectionDiagnostics: (file: string) => ReadonlyArray<RenderedDiagnostic>;
}

/**
 * Where a folder bundle's inputs come from.
 *
 * @internal
 */
export interface FolderOwner {
	readonly folder: string;
	readonly entry: BundleEntry;
	/** What the folder was given with, when the caller resolved it. */
	readonly given: GivenFolder | undefined;
}

/**
 * Whether a change belongs to the folders component.
 *
 * @internal
 */
export const isFolderChange = (change: EngineChange): boolean =>
	change._tag === "FolderAdded" ||
	change._tag === "FolderRemoved" ||
	change._tag === "ConfigChanged" ||
	change._tag === "ConfigRemoved";

/**
 * Whether two sites are the same: the same phase, the same path and project config (or both without one) and the
 * same range (or both without one). A TOML syntax error's message ends `<Code> at <line>:<column>`, so a moved error
 * usually differs there already; the range is compared as well because it holds the offset and length, which a line
 * and column do not.
 */
const sameSite = (a: FailureSite, b: FailureSite): boolean => {
	if (a.phase !== b.phase || Option.getOrUndefined(a.path) !== Option.getOrUndefined(b.path)) return false;
	if (Option.getOrUndefined(a.projectConfig) !== Option.getOrUndefined(b.projectConfig)) return false;
	const { range: left } = a;
	const { range: right } = b;
	if (Option.isNone(left) || Option.isNone(right)) return Option.isNone(left) && Option.isNone(right);
	return left.value.offset === right.value.offset && left.value.length === right.value.length;
};

/**
 * Whether two states are the same failure: both `Failed`, with the same kind of error, the same message (which names
 * the path of a config file) and the same site. A folder that fails the same way again keeps its state object, so it is
 * not a change.
 */
const sameFailure = (a: HeldFolder, b: HeldFolder): boolean =>
	a._tag === "Failed" &&
	b._tag === "Failed" &&
	a.error._tag === b.error._tag &&
	a.error.message === b.error.message &&
	sameSite(a.site, b.site);

/**
 * Whether a folder that was resolved again came to what it already was: the same failure, or the very set it was given
 * before. Either keeps its state object, so it is not a change.
 */
const sameFolder = (a: HeldFolder, b: HeldFolder): boolean =>
	a._tag === "Given" ? b._tag === "Given" && a.set === b.set : sameFailure(a, b);

/** Whether the folder's config was resolved here, and not given. */
export const isFolderState = (held: HeldFolder): held is FolderState => held._tag !== "Given";

/** What {@link FoldersEnv.reads} knows the look at one config file by. */
const fileRead = (file: string): string => `file:${file}`;

/** What {@link FoldersEnv.reads} knows the resolution of one folder by. */
const folderRead = (key: string): string => `folder:${key}`;

/**
 * What a folder with no state yet comes to when its files cannot be read in time: a failure like any other read error,
 * about no file, since which read did not answer is not known.
 */
const unreadInTime = (folder: string): SettledFolder => ({
	state: {
		_tag: "Failed",
		error: PlatformError.systemError({
			_tag: "TimedOut",
			module: "FileSystem",
			method: "read",
			pathOrDescriptor: folder,
			description: "the folder's config could not be read in time",
		}),
		site: { phase: "project-config", path: Option.none(), projectConfig: Option.none(), range: Option.none() },
	},
	record: { project: Option.none(), local: Option.none(), reads: new Set(), modules: [] },
	lastProject: Option.none(),
});

/** What a folder given with its set comes to: that set, read from no file, so no config change concerns it. */
const settledGiven = ({ set }: GivenFolder): SettledFolder => ({
	state: { _tag: "Given", set },
	record: { project: Option.none(), local: Option.none(), reads: new Set(), modules: [] },
	lastProject: Option.none(),
});

// -- the component -----------------------------------------------------------------------------------------------------

/** One bundle root as the folders reach it. */
interface Reach {
	readonly root: string;
	readonly folders: Array<string>;
	/** The entry of {@link Reach.present}, else the first any folder holds for the root. */
	entry: BundleEntry;
	/** What a folder bundle's inputs are built from: the `present` entry that decides, and the folder it belongs to. */
	present: Option.Option<FolderOwner>;
	access: Access;
}

/** A rejection as it is served, with the severity a mounted bundle's is shown at (`"error"` for any other file). */
interface ServedRejection {
	readonly rejection: Rejection;
	readonly severity: ResolvedSeverity;
}

const sameServed = Option.makeEquivalence<ServedRejection>(
	(a, b) => a.rejection === b.rejection && a.severity === b.severity,
);

/** What a folder sees of a root it holds `present`. */
interface PresentView extends FolderOwner, BundleView {}

/**
 * Builds the folders component of an engine. Every mutable value here is written only in `commit`, which runs in the
 * event's apply turn, under the step queue; `resolve` reads them under the step queue alone and writes nothing,
 * the config record behind `configFiles` included: `commit` applies the plan's actions and publishes the record.
 *
 * @internal
 */
export const makeFolders = (env: FoldersEnv): FoldersShape => {
	const { facts, path } = env;
	const configFiles = makeConfigFiles();

	/** The folders by key, in the order they were added. */
	const inputs = new Map<string, FolderInput>();
	const states = new Map<string, HeldFolder>();
	const records = new Map<string, FolderRecord>();
	const lastProjects = new Map<string, ProjectConfigFile>();
	/** The roots whose inputs the folders set. */
	const owned = new Set<string>();
	/** The config record as the last commit left it: what `configStates` answers, whatever a resolution has read since. */
	let committedStates: ReadonlyArray<SourceState> = [];
	/**
	 * The revision of each module the folders hold: the digest it was last accepted at and how many accepted changes
	 * that is. One entry per module in use, dropped when no folder reads it, so edits never grow it.
	 */
	const moduleRevisions = new Map<string, { readonly digest: string; readonly revision: number }>();

	const folderSources = new Map<string, Source<Option.Option<HeldFolder>>>();
	const configSources = new Map<string, Source<Option.Option<OkfitConfig>>>();
	const rejectionSources = new Map<string, Source<Option.Option<ServedRejection>>>();
	const sourceIn = <A>(
		held: Map<string, Source<Option.Option<A>>>,
		name: string,
		key: string,
		equals: (previous: Option.Option<A>, next: Option.Option<A>) => boolean = sameOption,
	) => {
		const found = held.get(key);
		if (found !== undefined) return found;
		const created = facts.source<Option.Option<A>>(name, Option.none(), { equals });
		held.set(key, created);
		return created;
	};
	/** Drops the source held under `key`, if any: the graph releases it, and the next use of the key declares a new one. */
	const release = <A>(held: Map<string, Source<Option.Option<A>>>, key: string): void => {
		const found = held.get(key);
		if (found === undefined) return;
		held.delete(key);
		facts.removeSource(found as Source<unknown>);
	};
	const folderSource = (key: string) => sourceIn(folderSources, `folder:${key}`, key);
	const configSource = (file: string) => sourceIn(configSources, `config:${file}`, file);
	const rejectionSource = (file: string) => sourceIn(rejectionSources, `rejection:${file}`, file, sameServed);

	const diagnostics = facts.family<ReadonlyArray<RenderedDiagnostic>>("rejectionDiagnostics", (key) => {
		const source = rejectionSources.get(key);
		if (source === undefined) throw new Error(`no rejection source for "${key}"`);
		return (read) => {
			const served = read(source);
			return Option.isNone(served)
				? []
				: rejectionDiagnostics(Option.some(served.value.rejection), served.value.severity);
		};
	});

	/**
	 * Every root the folders reach, in the order first reached, with the folders and the narrowest access. The folders are
	 * read by their `order`, and in the order they were added where that is the same.
	 */
	const reach = (): Map<string, Reach> => {
		const reached = new Map<string, Reach>();
		const present = new Map<string, [PresentView, ...Array<PresentView>]>();
		for (const [key] of [...inputs].sort(([, a], [, b]) => (a.order ?? 0) - (b.order ?? 0))) {
			const state = states.get(key);
			if (state === undefined || state._tag === "Failed") continue;
			const own = Option.map(state.set.own, (entry) => path.resolve(entry.root));
			for (const entry of state.set.bundles) {
				const root = path.resolve(entry.root);
				const held = reached.get(root) ?? {
					root,
					folders: [],
					entry,
					present: Option.none(),
					access: entry.access,
				};
				reached.set(root, held);
				if (!held.folders.includes(key)) held.folders.push(key);
				if (entry.access === "read") held.access = "read";
				if (entry.state !== "present") continue;
				const view = { folder: key, entry, own: Option.contains(own, root), given: inputs.get(key)?.given };
				const views = present.get(root);
				if (views === undefined) present.set(root, [view]);
				else views.push(view);
			}
		}
		for (const [root, views] of present) {
			const held = reached.get(root);
			if (held === undefined) continue;
			const decides = decidingView(views);
			held.present = Option.some({ folder: decides.folder, entry: decides.entry, given: decides.given });
			held.entry = decides.entry;
		}
		return reached;
	};

	const inputsFrom = (root: string, { entry, given }: FolderOwner): BundleInputs => ({
		root,
		projectRoot: entry.projectRoot,
		config: entry.config,
		profile: entry.profile,
		composition: entry.composition,
		configPath: entry.configPath,
		// The name a given set has for the bundle is the one its run is recorded under.
		name: given === undefined || entry.name === "" ? undefined : entry.name,
		migrationTarget: env.migrationTarget,
		checkout: given?.trust === "caller" ? undefined : entry.checkout,
		unmanagedCheckout: entry.unmanagedCheckout,
		secretsPolicy: entry.secretsPolicy,
		citedScope: entry.citedScope,
		ruleModules: entry.ruleModules,
		entryIssues: entry.issues.length,
	});

	const resolve: FoldersShape["resolve"] = (changes) => {
		if (!changes.some(isFolderChange)) return Effect.succeed(NO_PLAN);
		return Effect.gen(function* () {
			const { fs } = env;
			const reads = yield* env.reads.begin;
			const working = new Map(inputs);
			const added = new Map<string, FolderInput>();
			const removed = new Set<string>();
			const targets = new Set<string>();
			const configEvents: Array<{ readonly path: string; readonly gone: boolean }> = [];
			for (const change of changes) {
				switch (change._tag) {
					case "FolderAdded": {
						const key = path.resolve(change.folder.folder);
						const folder = { ...change.folder, folder: key };
						working.set(key, folder);
						added.set(key, folder);
						removed.delete(key);
						targets.add(key);
						break;
					}
					case "FolderRemoved": {
						const key = path.resolve(change.folder);
						working.delete(key);
						added.delete(key);
						targets.delete(key);
						if (inputs.has(key)) removed.add(key);
						break;
					}
					case "ConfigChanged":
						configEvents.push({ path: path.resolve(change.path), gone: false });
						break;
					case "ConfigRemoved":
						configEvents.push({ path: path.resolve(change.path), gone: true });
						break;
					default:
						break;
				}
			}

			/** Whether a read that `key` waits for, its own or one of a file it holds, ran over and is still under way. */
			const isLate = (key: string): boolean => {
				const record = records.get(key);
				return (
					env.reads.isLate(folderRead(key)) ||
					(record !== undefined && [...pathsOf(record)].some((file) => env.reads.isLate(fileRead(file))))
				);
			};
			const lateBefore = new Set([...working.keys()].filter(isLate));

			// Which folders a config event resolves. A path no folder has on record may be a file that now outranks one: every
			// folder resolves again, through discovery. A project or local file is the consumer's own, so its text is read to
			// see whether it moved; a mounted bundle's file is never read here, only by the set resolver once it has placed it.
			//
			// A file the disk says is gone leaves the record in the apply turn, as an action of the plan; until then the
			// resolution reads the record without it, so what it decides is what the record will say.
			const actions: Array<ConfigAction> = [];
			const vanished = new Set<string>();
			const view = configFiles.without(vanished);
			const forget = (file: string) => {
				if (vanished.has(file)) return;
				vanished.add(file);
				actions.push({ _tag: "remove", path: file });
			};
			const settledPaths = new Map<string, "same" | "moved" | "stalled">();
			const worth = (file: string): Effect.Effect<"same" | "moved" | "stalled"> => {
				const known = settledPaths.get(file);
				if (known !== undefined) return Effect.succeed(known);
				const onRecord = view.states().some((state) => state.path === file);
				// It answers what it found and forgets nothing itself: one that ran over may end after this event.
				const look = Effect.gen(function* () {
					if (onRecord && !(yield* view.differs(file))) return "same" as const;
					return (yield* fs.exists(file)) ? ("moved" as const) : ("gone" as const);
					// A file that cannot be read is a file to resolve again: the resolution says why.
				}).pipe(
					Effect.catch(() => Effect.succeed("moved" as const)),
					Effect.provideService(FileSystem.FileSystem, fs),
				);
				// The looks get half of the limit, so one that stalls leaves the folders it does not concern time to be read. A
				// file there was no time or room to look at is resolved again, as one that moved is.
				return Effect.map(reads.run(fileRead(file), look, 0.5), (found) => {
					const seen = Option.getOrElse(found, () => (env.reads.isLate(fileRead(file)) ? "stalled" : "moved"));
					if (seen === "gone") forget(file);
					const answer = seen === "gone" ? "moved" : seen;
					settledPaths.set(file, answer);
					return answer;
				});
			};
			/** The folders that hold a file which could not be read in time: resolving one would wait for the same read. */
			const stalled = new Set<string>();
			for (const event of configEvents) {
				if (event.gone) forget(event.path);
				const holders: Array<{ readonly key: string; readonly own: boolean }> = [];
				for (const key of working.keys()) {
					const record = records.get(key);
					if (record === undefined || !pathsOf(record).has(event.path)) continue;
					const own =
						Option.exists(record.project, (file) => file === event.path) ||
						Option.exists(record.local, (file) => file === event.path);
					holders.push({ key, own });
				}
				if (holders.length === 0) {
					for (const key of working.keys()) targets.add(key);
					continue;
				}
				for (const { key, own } of holders) {
					const found = event.gone || !own ? "moved" : yield* worth(event.path);
					if (found === "moved") targets.add(key);
					else if (found === "stalled") stalled.add(key);
				}
			}

			const asked = [...working].filter(([key]) => targets.has(key) && !stalled.has(key));
			// Read a few at once, and taken in the folders' own order once all are over: which was read first decides nothing.
			const answers = new Map<string, Effect.Success<ReturnType<typeof resolveFolder>>>();
			yield* reads.each(asked, ([key, folder]) =>
				Effect.gen(function* () {
					if (folder.given !== undefined) return;
					if (Option.isNone(env.discovery)) {
						return yield* Effect.die(new Error("a folder with no given set needs an engine built by makeEngine"));
					}
					const record = records.get(key);
					if (record !== undefined && [...pathsOf(record)].some((file) => env.reads.isLate(fileRead(file)))) return;
					// Folders of one project share its file: when it does not answer, one read of it stands for them all.
					const project = Option.getOrUndefined(record?.project ?? Option.none());
					if (
						project !== undefined &&
						!(yield* reads.answers(fileRead(project), Effect.exit(fs.readFileString(project))))
					)
						return;
					const answer = yield* reads.run(
						folderRead(key),
						resolveFolder(view, folder, {
							state: Option.filter(Option.fromNullishOr(states.get(key)), isFolderState),
							lastProject: Option.fromNullishOr(lastProjects.get(key)),
						}).pipe(Effect.provideContext(env.discovery.value)),
					);
					if (Option.isSome(answer)) answers.set(key, answer.value);
				}),
			);
			const results = new Map<string, SettledFolder>();
			for (const [key, folder] of asked) {
				if (folder.given !== undefined) {
					results.set(key, settledGiven(folder.given));
					continue;
				}
				const answer = answers.get(key);
				if (answer === undefined) {
					stalled.add(key);
					if (!states.has(key)) results.set(key, unreadInTime(key));
					continue;
				}
				actions.push(...answer.actions);
				if (Option.isSome(answer.settled)) results.set(key, answer.settled.value);
			}

			// A file no folder holds any more leaves the record: one a folder stopped reading, and one only a failed attempt, or
			// a resolution that left its folder as it was, read.
			const left = new Map(records);
			for (const key of removed) left.delete(key);
			for (const [key, settled] of results) left.set(key, settled.record);
			const inUse = new Set([...left.values()].flatMap((record) => [...pathsOf(record)]));
			for (const { path: file } of view.states()) if (!inUse.has(file)) actions.push({ _tag: "remove", path: file });

			return {
				added,
				removed: [...removed],
				results,
				actions,
				stalled: [...stalled],
				overran: [...stalled].filter((key) => !lateBefore.has(key) && isLate(key)),
			} satisfies FolderPlan;
		});
	};

	/**
	 * The rejection a file's rejection source holds. A file with a last good value serves its rejection: the value in force
	 * is not the text the user wrote. A consumer's own file (the project file or its local override) with none has no
	 * value in force, and its rejection is served only where no folder says so itself: when every folder that holds the
	 * file is `Resolved`, since a `Failed` folder publishes its own error at the file and a second diagnostic would double
	 * it. A bundle file with none makes its entry `invalid`, which the set reports, so it serves nothing. A file no folder
	 * holds serves nothing.
	 */
	const rejectionServed = (file: string): Option.Option<ServedRejection> =>
		Option.map(rejectionInForce(file), (rejection) => ({
			rejection,
			severity: rejection.role === "bundle" ? bundleSeverity(file) : "error",
		}));

	/**
	 * The severity of `bundle-config-invalid` for a mounted bundle's file: the most severe that the folders holding it
	 * configure, so what one project asked to see another does not hide. The default when no such folder is `Resolved`.
	 */
	const bundleSeverity = (file: string): ResolvedSeverity => {
		const levels = [...records].flatMap(([key, record]) => {
			const state = states.get(key);
			return state?._tag === "Resolved" && pathsOf(record).has(file)
				? [OkfitConfig.severityFor(state.set.config, "bundle-config-invalid")]
				: [];
		});
		return levels.length === 0
			? OkfitConfig.severityFor(OkfitConfig.DEFAULTS, "bundle-config-invalid")
			: levels.reduce(stricterOf);
	};

	const rejectionInForce = (file: string): Option.Option<Rejection> => {
		const rejection = configFiles.rejection(file);
		if (Option.isSome(configFiles.lastGood(file)) || Option.isNone(rejection)) return rejection;
		if (rejection.value.role === "bundle") return Option.none();
		let held = false;
		for (const [key, record] of records) {
			if (!pathsOf(record).has(file)) continue;
			if (states.get(key)?._tag !== "Resolved") return Option.none();
			held = true;
		}
		return held ? rejection : Option.none();
	};

	/**
	 * The modules the folders hold, as config sources: each at the revision of the text accepted last. A text that is refused
	 * leaves the revision where it was and shows as the module's rejection (one cleaned line; the text is not kept). Called in
	 * the apply turn, after the records are written.
	 */
	const moduleStates = (): ReadonlyArray<SourceState> => {
		const notes = new Map<string, ModuleSourceNote>();
		for (const record of records.values()) {
			for (const note of record.modules) if (!notes.has(note.module)) notes.set(note.module, note);
		}
		for (const module of [...moduleRevisions.keys()]) if (!notes.has(module)) moduleRevisions.delete(module);
		// The other places a plugin that is not there may come to: watched as the first is, and with nothing to say.
		const awaited = new Map(
			[...notes.values()].flatMap(({ elsewhere = [], digest }) =>
				elsewhere.flatMap((file) => (notes.has(file) ? [] : [[file, digest] as const])),
			),
		);
		const states = [...notes].map(([module, { refusal, digest, role }]): SourceState => {
			const held = moduleRevisions.get(module);
			if (refusal === undefined && held?.digest !== digest) {
				moduleRevisions.set(module, { digest, revision: (held?.revision ?? 0) + 1 });
			} else if (held === undefined) {
				moduleRevisions.set(module, { digest: "", revision: 0 });
			}
			return {
				kind: "config",
				path: module,
				revision: moduleRevisions.get(module)?.revision ?? 0,
				rejection:
					refusal === undefined
						? Option.none()
						: Option.some({ path: module, role, text: "", message: refusal, location: Option.none() }),
				digest,
			};
		});
		return [
			...states,
			...[...awaited].map(
				([path, digest]): SourceState => ({ kind: "config", path, revision: 0, rejection: Option.none(), digest }),
			),
		];
	};

	const commit: FoldersShape["commit"] = (plan) => {
		const changes: Array<Change> = [];
		const resolvedNow = new Map<string, HeldFolder>();

		configFiles.applyAll(plan.actions);
		const drained = configFiles.drain();
		// What the event reports is its net effect on the record: a file read in the event and pruned in it (an attempt's
		// read that no folder holds) was never there as far as the event's reader can tell.
		const live = new Set(configFiles.states().map((state) => state.path));
		const before = new Set(committedStates.map((state) => state.path));
		const delta: ConfigDelta = {
			accepted: drained.accepted.filter((file) => live.has(file)),
			rejected: drained.rejected.filter((file) => live.has(file)),
			decoded: drained.decoded,
			removed: drained.removed.filter((file) => before.has(file)),
		};

		for (const key of plan.removed) {
			inputs.delete(key);
			states.delete(key);
			records.delete(key);
			lastProjects.delete(key);
		}
		for (const [key, folder] of plan.added) inputs.set(key, folder);
		for (const [key, settled] of plan.results) {
			if (!inputs.has(key)) continue;
			records.set(key, settled.record);
			if (Option.isSome(settled.lastProject)) lastProjects.set(key, settled.lastProject.value);
			else lastProjects.delete(key);
			// A resolution that came to the state already in force keeps its object and publishes nothing.
			const prior = states.get(key);
			if (prior === settled.state || (prior !== undefined && sameFolder(prior, settled.state))) continue;
			states.set(key, settled.state);
			resolvedNow.set(key, settled.state);
			changes.push(FactGraph.set(folderSource(key), Option.some(settled.state)));
		}

		// Every file the event touched that is on record now is read back as it is, so the graph holds what the record
		// holds. One that is not on record any more holds nothing: its sources are released once the batch has landed.
		const touched = [...new Set([...drained.accepted, ...drained.rejected, ...drained.removed])];
		const leaving: Array<string> = [];
		for (const file of touched) {
			if (!live.has(file)) {
				leaving.push(file);
				continue;
			}
			changes.push(
				FactGraph.set(configSource(file), configFiles.lastGood(file)),
				FactGraph.set(rejectionSource(file), rejectionServed(file)),
			);
		}
		// A file the event did not touch can change what it shows too: a folder that holds it became `Failed` or resolved,
		// configures another severity, or went, and `rejectionServed` reads those states.
		const read = new Set(touched);
		for (const file of live) {
			if (read.has(file)) continue;
			const source = rejectionSource(file);
			const next = rejectionServed(file);
			if (!sameServed(facts.current(source), next)) changes.push(FactGraph.set(source, next));
		}

		// The roots: a root a folder reaches takes the inputs of its entry, and a root no folder reaches any more loses its
		// inputs and its result (`retired`: the engine releases their sources once the batch has landed).
		const reached = reach();
		const retired: Array<string> = [];
		const withoutProject: Array<string> = [];
		for (const [root, held] of reached) {
			if (Option.isNone(held.present)) continue;
			const sources = env.sourcesOf(root);
			const next = inputsFrom(root, held.present.value);
			if (next.projectRoot === "") withoutProject.push(root);
			const current = facts.current(sources.inputs);
			owned.add(root);
			if (Option.isSome(current) && Equal.equals(current.value, next)) continue;
			changes.push(FactGraph.set(sources.inputs, Option.some(next)));
		}
		for (const root of [...owned]) {
			const held = reached.get(root);
			if (held !== undefined && Option.isSome(held.present)) continue;
			owned.delete(root);
			const sources = env.sourcesOf(root);
			changes.push(FactGraph.set(sources.inputs, Option.none()), FactGraph.set(sources.result, Option.none()));
			retired.push(root);
		}

		// What every query answers from until the next commit: the config record as it stands now, then the modules the
		// folders loaded.
		committedStates = [...configFiles.states(), ...moduleStates()];

		return {
			changes,
			retired,
			withoutProject,
			folders: resolvedNow,
			delta,
			afterCommit: () => {
				// The graph keeps no source of a folder that is gone or of a file that left the record. The rejection's
				// diagnostics member reads that source alone, so it goes with it.
				for (const key of plan.removed) release(folderSources, key);
				for (const file of leaving) {
					release(configSources, file);
					release(rejectionSources, file);
				}
			},
		};
	};

	return {
		resolve,
		commit,
		folder: (key) => Option.fromNullishOr(states.get(path.resolve(key))),
		reached: () =>
			[...reach().values()].map((held) => ({
				root: held.root,
				folders: held.folders,
				access: held.access,
				entry: held.entry,
				loaded: Option.isSome(env.resultOf(held.root)),
			})),
		owners: () => {
			const owners = new Map<string, FolderOwner>();
			for (const [root, held] of reach()) {
				if (Option.isSome(held.present)) owners.set(root, held.present.value);
			}
			return owners;
		},
		configStates: () => committedStates,
		rejectionDiagnostics: (file) => (rejectionSources.has(file) ? facts.getOrThrow(diagnostics.get(file)) : []),
	};
};
