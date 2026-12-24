import type { ConfigReadError } from "@effected/config-file";
import type { Recomputed } from "@effected/facts";
import type { Access, Diagnostic, DiagnosticRange, LoadedBundle, OkfitConfig } from "@okfit/core";
import type { DateTime, Option, PlatformError } from "effect";
import type { ResolveProjectConfigInput, ResolvedProjectConfig } from "../config/resolve.js";
import type { BundleEntry, BundleSet, BundleSetConfigError } from "../config/set.js";
import type { ConfigMalformedError, ConfigPathNotFoundError } from "../errors.js";
import type { LoadedProfile } from "../profiles/load.js";
import type { RuleModule } from "../profiles/ruleModule.js";
import type { RenderedDiagnostic } from "../render/sort.js";
import type { SecretsPolicy } from "../secrets/policy.js";
import type { DiagnosticsByFile } from "../session/diff.js";
import type { RevalidateError, RevalidateTier } from "../session/tier.js";
import type { ReferenceContext } from "../validate/references.js";

/**
 * One bundle's fixed inputs: what a pin (`BundlePinned`) holds.
 *
 * @public
 */
export interface BundleInputs {
	readonly root: string;
	/**
	 * Absolute project root: the only place a repository `resource` is ever checked. An empty string says there is none:
	 * the engine's lints that judge a file against the project it sits in (`resources`, `surfaces`, `untracked`) report
	 * nothing for such a bundle, and the engine logs a warning once per root that is pinned so. Every front end passes an
	 * absolute root; an empty one is a programming error, not a mode.
	 */
	readonly projectRoot: string;
	readonly config: OkfitConfig;
	readonly profile: Option.Option<LoadedProfile>;
	/** The config file the project resolved, named in messages about it; omit when none was found. */
	readonly configPath?: string | undefined;
	/**
	 * The name the bundle goes by, recorded on its validation span (`okfit.bundle.name`); omit for the config's own
	 * `[bundle].name`, or none when it declares none.
	 */
	readonly name?: string | undefined;
	/** The OKF version whose migration report the bundle adds, only while it reads as older; omit for none. */
	readonly migrationTarget?: string | undefined;
	/**
	 * The declared checkout the bundle sits in; `None` reads its repository as the consumer's own. Omit for strict
	 * reads.
	 */
	readonly checkout?: Option.Option<string> | undefined;
	/**
	 * What the project that mounts the bundle says of the secrets in it (`BundleEntry.secretsPolicy`). Omit for a project's
	 * own bundle: its own config is then the only one.
	 */
	readonly secretsPolicy?: SecretsPolicy | undefined;
	/** The modules of the project's own markdown rules that judge the bundle (`BundleEntry.ruleModules`). Omit for none. */
	readonly ruleModules?: ReadonlyArray<RuleModule> | undefined;
	/**
	 * How many findings of the bundle's own entry (`config-misplaced-key`) the caller adds to `report.lint` once the run
	 * is over. The run does not hold them, so the bundle's `Validate.run` span counts them here, and its
	 * `okfit.diagnostics.count` is what the caller reports: a caller that appends entry findings to its report must set
	 * this to how many, or the span reports fewer than the report holds. A value that is not a non-negative integer
	 * counts as none. Omit for none.
	 */
	readonly entryIssues?: number | undefined;
}

/**
 * One project folder to resolve: what `resolveProjectConfig` and `provideConfig` take today.
 *
 * @public
 */
export interface FolderInput {
	/** The engine's key for the folder: an absolute path. */
	readonly folder: string;
	readonly resolve: ResolveProjectConfigInput;
	/** `provideConfig`'s `discoveryCwd`. */
	readonly discoveryCwd: string;
	/**
	 * Where the folder stands among the folders, lowest first: which of several that hold one root its inputs come from.
	 * Folders with the same order, or none (0), stand in the order they were first added.
	 */
	readonly order?: number | undefined;
}

/**
 * Why a folder cannot be resolved: the typed error today's resolution raises, unchanged.
 *
 * @public
 */
export type FolderError =
	ConfigPathNotFoundError | ConfigMalformedError | ConfigReadError | BundleSetConfigError | PlatformError.PlatformError;

/**
 * The step of a folder's resolution that failed.
 *
 * - `project-config`: finding and reading the project's config file (`--config`'s, the discovered one, or the user-level or
 *   system file that stands in for it).
 * - `local-config`: reading the local override beside it, and decoding the two merged.
 * - `bundle-set`: building the set the config describes: placing its checkouts and bundles and reading their files. The
 *   error may be about, and quote, a file of a mounted checkout, so its text is not the project's own.
 *
 * @public
 */
export type FailurePhase = "project-config" | "local-config" | "bundle-set";

/**
 * Where a failed folder's error points: the phase that failed, the path the error is about when there is one, and the range
 * in that file when the parser gives one.
 *
 * @public
 */
export interface FailureSite {
	readonly phase: FailurePhase;
	/**
	 * The absolute path the error names; for a `BundleSetConfigError`, which names none, the project config file the folder
	 * found. `None` when the error is about no path. In the `bundle-set` phase a platform error can name a directory, or a
	 * path inside a mounted checkout. In the `local-config` phase it is the project's file when the merged decode blames it.
	 */
	readonly path: Option.Option<string>;
	/**
	 * The config file discovery had answered with when the folder failed: absolute, and `None` when there is none or the
	 * failure is that it could not be read. It is where a front end that shows a failure on a file puts a `bundle-set` one,
	 * whose `path` can be a directory or a file of a bundle outside the folder.
	 */
	readonly projectConfig: Option.Option<string>;
	/**
	 * The parser's own position in a file that does not parse: `DiagnosticRange.fromOffset` over the text the resolution
	 * read, so a failure that moves inside the same file is another site. `None` for every other failure.
	 */
	readonly range: Option.Option<DiagnosticRange>;
}

/**
 * What a folder resolves to now: its resolved config and bundle set, or the error that kept it from resolving and where
 * it points. Every failure has a site, so a front end never looks inside the error for a path.
 *
 * @public
 */
export type FolderState =
	| { readonly _tag: "Resolved"; readonly resolved: ResolvedProjectConfig; readonly set: BundleSet }
	| { readonly _tag: "Failed"; readonly error: FolderError; readonly site: FailureSite };

/**
 * One bundle root the engine knows: the folders that reach it, the narrowest of their access, the entry of the first
 * folder that reaches it (`None` for a root only a pin names), and whether it has a result.
 *
 * @public
 */
export interface EngineBundle {
	readonly root: string;
	readonly folders: ReadonlyArray<string>;
	readonly access: Access;
	readonly entry: Option.Option<BundleEntry>;
	readonly loaded: boolean;
}

/**
 * One thing that changed. The config and folder changes need an engine that resolves folders, as `makeEngine` builds:
 * any other engine treats one as a defect.
 *
 * @public
 */
export type EngineChange =
	| { readonly _tag: "DocumentOpened"; readonly path: string; readonly text: string; readonly version?: number }
	| { readonly _tag: "DocumentChanged"; readonly path: string; readonly text: string; readonly version?: number }
	| { readonly _tag: "DocumentClosed"; readonly path: string }
	| { readonly _tag: "BundlePinned"; readonly inputs: BundleInputs }
	| { readonly _tag: "BundleUnpinned"; readonly root: string }
	| { readonly _tag: "ConfigChanged"; readonly path: string }
	| { readonly _tag: "ConfigRemoved"; readonly path: string }
	| { readonly _tag: "FolderAdded"; readonly folder: FolderInput }
	| { readonly _tag: "FolderRemoved"; readonly folder: string };

/**
 * What a caller hands the engine: the changes to commit, then which bundles to validate.
 *
 * @public
 */
export interface EngineEvent {
	readonly changes: ReadonlyArray<EngineChange>;
	/** Read once by the caller; the engine never reads a clock. */
	readonly now: DateTime.Utc;
	readonly tier: RevalidateTier;
	/**
	 * Which bundles to validate after the commit. `"touched"` (the default): the bundle that owns each changed
	 * document and, when the event resolved a folder to a new state, every bundle that has run or failed before (a bundle
	 * whose first step failed has no result but runs again). `"none"`: commit only. Roots: exactly those that have
	 * inputs; a bundle no step has run for is loaded by being named here.
	 */
	readonly validate?: "touched" | "none" | ReadonlyArray<string>;
	/**
	 * Reference contexts for pinned bundles, keyed by root; keys are resolved, and when two resolve to one root the last
	 * wins. A folder bundle's context is the engine's own: built from its folder's set on the `full` tier, reused on the
	 * `edit` tier, and built on the `edit` tier too for a bundle that declares a reference and has no context yet.
	 */
	readonly references?: ReadonlyMap<string, ReferenceContext>;
	/**
	 * The bundle set the pinned bundles of `validate` belong to. The engine then reads what they need of it into its
	 * documents, once each, and builds their reference contexts from that; `references` is not read. A folder bundle's
	 * context is still its folder's.
	 *
	 * @internal
	 */
	readonly pinnedSet?: BundleSet;
	/** `validate --target`: adds `RunResult.migration`, for pinned and folder bundles alike. */
	readonly target?: string;
	/**
	 * A refresh request: on the `full` tier every opaque check runs again, whatever its refresh policy and stored result
	 * say, for this event only, and so does every memoized check that requires `git` or `disk`, with the answers `GitFacts`
	 * and `DiskFacts` kept dropped, so each asks git and the disk afresh. Any other memoized check is not affected, and an
	 * `edit`-tier event runs no opaque check and takes no refresh.
	 *
	 * @internal
	 */
	readonly refresh?: boolean;
}

/**
 * What validating one bundle came to.
 *
 * @public
 */
export type BundleOutcome =
	| {
			readonly _tag: "Validated";
			/** Only the files whose diagnostics differ from the last validation, keyed by bundle-relative posix path. */
			readonly changed: ReadonlyMap<string, ReadonlyArray<RenderedDiagnostic>>;
			/** Every file's current diagnostics. */
			readonly current: DiagnosticsByFile;
			readonly bundle: LoadedBundle;
	  }
	| { readonly _tag: "Failed"; readonly error: RevalidateError }
	| { readonly _tag: "Refused"; readonly finding: Diagnostic };

/**
 * What one event came to.
 *
 * @public
 */
export interface EngineOutcome {
	/** 1 for the first event whose changes the engine applied, then 2, 3, ... in the order applied. */
	readonly sequence: number;
	/** One entry per bundle validated in this event, keyed by root. */
	readonly bundles: ReadonlyMap<string, BundleOutcome>;
	/**
	 * Config paths this event accepted, rejected, and decoded. `accepted` and `rejected` are net of the record: a file
	 * the event read and that no folder holds after it is not listed. `decoded` is gross: every file the event decoded,
	 * including one it did not record (a file that moved while it was decoded, a file the retry did not reach, a
	 * resolution that failed with a set error) and one a later resolution judges again. A resolution that fails with a
	 * read error lists none of its decodes.
	 */
	readonly accepted: ReadonlyArray<string>;
	readonly rejected: ReadonlyArray<string>;
	readonly decoded: ReadonlyArray<string>;
	/** The folders this event resolved to a new state, by folder key. A folder that kept its state is absent. */
	readonly folders: ReadonlyMap<string, FolderState>;
	/**
	 * The folders, by key, whose files this event could not read within `EngineOptions.configReadLimit`. Such a folder
	 * keeps the state it had, and one that had none is `Failed`. Nothing of that read is recorded, however late it ends;
	 * the next event that resolves the folder reads it again. Always empty without a limit.
	 */
	readonly stalled: ReadonlyArray<string>;
	/**
	 * Those of `stalled` whose read ran over during this event. The event waited for none of the others: a read of theirs
	 * was still under way when it began, or it had no room or no time left to start one.
	 */
	readonly overran: ReadonlyArray<string>;
}

/**
 * What one event came to, with the facts it recomputed: {@link EngineOutcome} for the engine's own tests, which read the
 * fact graph. The public engine answers `EngineOutcome`.
 *
 * @internal
 */
export interface EventOutcome extends EngineOutcome {
	/**
	 * Every fact the event's commits recomputed, and the ones its own steps computed when they were read, in order. The
	 * facts a query computed between events are not the event's.
	 */
	readonly recomputed: ReadonlyArray<Recomputed>;
	/** The check runs this event made, in order: the check, the bundle root and, for a document-scope check, the file. */
	readonly checkRuns: ReadonlyArray<CheckRun>;
}

/**
 * One run of a check: its id, the bundle root and the bundle-relative file of a document-scope run (`undefined` for any
 * other scope), and why it was owed beyond its reads moving or having no result: `refresh` is true when a refresh request
 * or the check's refresh policy asked for it, and `reason` is the text the request or the policy's answer gave
 * (`undefined` for a policy answering a bare `true`, and for a run owed for another cause). The run stores `reason` with
 * its result.
 *
 * @internal
 */
export interface CheckRun {
	readonly id: string;
	readonly root: string;
	readonly file: string | undefined;
	readonly refresh: boolean;
	readonly reason: string | undefined;
}
