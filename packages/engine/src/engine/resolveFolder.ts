import type { ConfigReadError } from "@effected/config-file";
import { AtomicFile } from "@effected/files";
import type { OkfitConfig } from "@okfit/core";
import { DiagnosticRange } from "@okfit/core";
import type { PlatformError } from "effect";
import { Effect, Equal, FileSystem, Option, Path, Result } from "effect";
import { provideConfig } from "../config/layer.js";
import { localConfigPath } from "../config/local.js";
import type { LocalConfigFile, ProjectConfigFile } from "../config/resolve.js";
import {
	projectFilePathOf,
	readLocalConfigFile,
	readProjectConfigFile,
	readWithheldLocalFile,
	resolveProjectConfigFrom,
} from "../config/resolve.js";
import type { ConfigRead, ConfigReader } from "../config/set.js";
import { BundleSetConfigError, resolveBundleSetWith } from "../config/set.js";
import type { ConfigPathNotFoundError } from "../errors.js";
import { ConfigMalformedError } from "../errors.js";
import type { ProfileSourceNote } from "../profiles/external.js";
import { unsettledOf } from "../settle/unsettled.js";
import type { ConfigAction, ConfigReads, Fate, Staged } from "./configFiles.js";
import { decodeWhileSettled, locationOf, stagedActions } from "./configFiles.js";
import type { EngineFolderServices } from "./Engine.js";
import type { FailurePhase, FailureSite, FolderError, FolderInput, FolderState, HeldFolder } from "./events.js";
import { namedPath } from "./failureSite.js";

/**
 * The files one folder's resolution read: the config files it answers for.
 *
 * @internal
 */
export interface FolderRecord {
	/** The project file in force, and the local override beside it: the consumer's own files. */
	readonly project: Option.Option<string>;
	readonly local: Option.Option<string>;
	/** The files of the set (checkout roots, bundles' own) that the set resolver read, after it placed them. */
	readonly reads: ReadonlySet<string>;
	/**
	 * What the resolution read of each external profile it loaded: the manifest and module real paths (config sources of role
	 * `profile`), their revision, and why the current text is not in force when it is not. A change to one of these files
	 * resolves the folders that hold it again, through the same gate as the first load.
	 */
	readonly profiles: ReadonlyArray<ProfileSourceNote>;
}

/**
 * Every file a record names: the project file, the local override and the bundle files read.
 *
 * @internal
 */
export const pathsOf = (record: FolderRecord): ReadonlySet<string> =>
	new Set([
		...Option.toArray(record.project),
		...Option.toArray(record.local),
		...record.reads,
		...record.profiles.flatMap((note) => [note.manifest, ...(note.module === undefined ? [] : [note.module])]),
	]);

/**
 * What resolving one folder came to: the state, the record behind it, and the project file it was resolved from.
 *
 * @internal
 */
export interface SettledFolder {
	readonly state: HeldFolder;
	readonly record: FolderRecord;
	readonly lastProject: Option.Option<ProjectConfigFile>;
}

// -- one folder's resolution ------------------------------------------------------------------------------------------

type DiscoveryError = ConfigReadError | ConfigPathNotFoundError | ConfigMalformedError | PlatformError.PlatformError;
type Discovery = Result.Result<Option.Option<ProjectConfigFile>, DiscoveryError>;

type Decoded =
	{ readonly ok: true; readonly value: OkfitConfig } | { readonly ok: false; readonly error: ConfigMalformedError };

/** What one of the consumer's own config files (the project file, its local override) said about itself. */
interface Verdict {
	readonly role: "project" | "local";
	readonly path: string;
	readonly decoded: Decoded;
	/**
	 * The text this read can be recorded under: `Some` for a read of text that is new, or that has a rejection on record;
	 * `None` when the text is already on record, or the file moved while it was read (so nothing from the read is
	 * recorded).
	 */
	readonly text: Option.Option<string>;
	/** Decodes, and is accepted only if the set it makes can exist. */
	readonly tentative: boolean;
}

interface ProjectVerdict extends Verdict {
	readonly file: Option.Option<ProjectConfigFile>;
}

/** What discovery answered for one file. */
interface ProjectAnswer {
	readonly decoded: Decoded;
	readonly file: Option.Option<ProjectConfigFile>;
}

/** What one attempt at a set made: the resolved config, the set, and the bundle files its resolution read. */
interface Made {
	readonly resolved: Extract<FolderState, { readonly _tag: "Resolved" }>["resolved"];
	readonly set: Extract<FolderState, { readonly _tag: "Resolved" }>["set"];
	readonly reads: ReadonlySet<string>;
	readonly profiles: ReadonlyArray<ProfileSourceNote>;
}

const NO_READS: ReadonlySet<string> = new Set();
const NOT_REJECTED: ReadonlyMap<string, BundleSetConfigError> = new Map();

/**
 * What a folder was resolved to before: its state and the project file that state was resolved from.
 *
 * @internal
 */
export interface Prior {
	readonly state: Option.Option<FolderState>;
	readonly lastProject: Option.Option<ProjectConfigFile>;
}

/**
 * Runs `decode` between two reads of `file`: the text it decoded, when both reads agree, and `None` when the file
 * moved (or went) meanwhile, so a decode of one text is never recorded under another.
 */
const settled = <A, R>(file: string, decode: Effect.Effect<A, never, R>) =>
	Effect.gen(function* () {
		const before = yield* AtomicFile.readFileStringOption(file);
		if (Option.isNone(before)) return { answer: yield* decode, text: Option.none<string>() };
		return yield* decodeWhileSettled(file, before.value, decode);
	});

const bad = (error: ConfigMalformedError): Decoded => ({ ok: false, error });

/**
 * Resolves one folder from the last good values of its config files. Every failure that is not a rejection is the
 * effect's failure; a rejection is an action on the record, and the folder falls back to last good values.
 *
 * Nothing is recorded here. The project and local files and each bundle file the set resolver reads are staged, and the
 * answer is a set of {@link ConfigAction}s for the event's apply turn, once the outcome is known:
 * - The set the files make exists: every file whose text is new is accepted (a text that failed to decode is rejected
 *   for itself, and the last good value stays).
 * - The set cannot exist (`BundleSetConfigError`): the consumer's own files whose text is new are rejected, and the
 *   retry runs from last good values. A bundle file whose text was new in the first attempt answers the retry with its last
 *   good value (with none, as the failed read, so the set sees that bundle or checkout as `invalid`, as a decode
 *   rejection does), and is rejected only if the retry reads it; one the retry does not reach is dropped and leaves no
 *   record. A bundle file rejected for the set is marked so the next resolution that reaches it judges its text again.
 * - The retry fails again: the folder is `Failed`, and the bundle files first read in the retry are neither recorded nor
 *   rejected. (A known limit: a third attempt that rejected them could have kept the last good set.)
 * - A folder with no resolved state (none yet, or `Failed`) has nothing to fall back to: when either own file (the
 *   project file or its local override) is rejected with no last good value, the folder fails with that file's own
 *   error, a `ConfigMalformedError` for a text that does not decode and the set's `BundleSetConfigError` for a text that
 *   makes a set that cannot exist, with no retry without the file. A resolved folder keeps its set: the file is
 *   rejected, and a local file that never had a good value counts as absent.
 *
 * A read that fails with anything else (a `PlatformError`) drops every staged bundle file.
 *
 * A `Failed` state says where its error points (`site`): the phase that was under way, the path the error names and, for a
 * TOML syntax error, the range of the parser's own position over the text this resolution read.
 * Resolutions only read the record (`ConfigReads`); a file the event found gone is hidden from it by the caller.
 *
 * @internal
 */
export const resolveFolder = (
	configFiles: ConfigReads,
	input: FolderInput,
	prior: Prior,
): Effect.Effect<
	{ readonly settled: Option.Option<SettledFolder>; readonly actions: ReadonlyArray<ConfigAction> },
	never,
	EngineFolderServices
> =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const resolveInput = input.resolve;
		const absolute = (file: string) => path.resolve(resolveInput.cwd, file);
		const actions: Array<ConfigAction> = [];
		const discover = readProjectConfigFile(resolveInput).pipe(
			provideConfig({
				explicitConfigPath: resolveInput.explicitConfigPath,
				discoveryCwd: input.discoveryCwd,
				...(resolveInput.systemConfigDir === undefined ? {} : { systemConfigDir: resolveInput.systemConfigDir }),
			}),
		);

		/** Whether the text of `file` is new or has a rejection on record; `text` is what a record of it would use. */
		const examine = <A>(file: string, first: Option.Option<A>, run: Effect.Effect<A, never, EngineFolderServices>) =>
			Effect.gen(function* () {
				const rejection = configFiles.rejection(file);
				if (!(yield* configFiles.differs(file))) {
					return {
						answer: Option.isSome(first) ? first.value : yield* run,
						text: Option.map(rejection, (r) => r.text),
					};
				}
				return yield* settled(file, run);
			});

		/** The step under way: what a failure raised now is a failure of. */
		let phase: FailurePhase = "project-config";
		/**
		 * Where a failure raised now points: the phase under way and the path the error names. A `BundleSetConfigError` (the
		 * set the config describes cannot exist) names none, so it points at the project file the folder found, if any.
		 */
		const siteOf = (error: FolderError): FailureSite => {
			const projectConfig = Option.fromNullishOr(projectVerdict?.path);
			const named =
				error._tag === "BundleSetConfigError"
					? projectConfig
					: Option.map(Option.fromNullishOr(namedPath(error)), absolute);
			return { phase, path: named, projectConfig, range: rangeOf(error) };
		};
		/**
		 * The parser's own position in the text this resolution read of a malformed file (the text of the rejection it just
		 * judged, else the one on record). No text, or a failure with no position (a schema failure, any other error), leaves
		 * the range out: none is invented.
		 */
		const rangeOf = (error: FolderError): FailureSite["range"] => {
			if (error._tag !== "ConfigMalformedError") return Option.none();
			const file = absolute(error.path);
			const judged = actions.findLast((action) => action._tag === "reject" && action.path === file);
			const text =
				judged?._tag === "reject" ? Option.some(judged.text) : Option.map(configFiles.rejection(file), (r) => r.text);
			return Option.flatMap(locationOf(error.cause), ({ offset, length }) =>
				Option.map(text, (read) => DiagnosticRange.fromOffset(read, offset, length)),
			);
		};

		const rejectIfBad = (verdict: Verdict) => {
			if (!verdict.decoded.ok && Option.isSome(verdict.text)) {
				const { error } = verdict.decoded;
				actions.push({
					_tag: "reject",
					role: verdict.role,
					path: verdict.path,
					text: verdict.text.value,
					message: error.message,
					cause: error.cause,
				});
			}
		};

		/** Whether the folder has a set in force from before: only then are the last good values a fallback. */
		const resolvedBefore = Option.isSome(prior.state) && prior.state.value._tag === "Resolved";
		let projectVerdict: ProjectVerdict | undefined;
		let localVerdict: Verdict | undefined;
		/** The error of a local file that does not decode itself (not one the merged decode blames on the project file). */
		let localFailure: ConfigMalformedError | undefined;
		/** The record of the files read now: the bundle files are those of the one attempt whose set is in force, if any. */
		const recordNow = (
			reads: ReadonlySet<string> = NO_READS,
			profiles: ReadonlyArray<ProfileSourceNote> = [],
		): FolderRecord => ({
			project: Option.fromNullishOr(projectVerdict?.path),
			local: Option.fromNullishOr(localVerdict?.path),
			reads,
			profiles,
		});

		/**
		 * The bundle files this resolution has staged. Each is read once, so every attempt sees one read of it, and nothing
		 * is recorded until the outcome is known: an interrupted or failed resolution drops the lot.
		 */
		const staged = new Map<string, Staged>();
		const stageBundleFile = (file: string): Effect.Effect<Staged, PlatformError.PlatformError, FileSystem.FileSystem> =>
			Effect.gen(function* () {
				const known = staged.get(file);
				if (known !== undefined) return known;
				const found = yield* configFiles.stage("bundle", file);
				staged.set(file, found);
				return found;
			});
		/**
		 * What the record is told of the staged bundle files once the resolution is settled. `stands` is the files the set
		 * in force read (`undefined`: no set is in force, nothing is recorded but that they were decoded and that a file that
		 * is not there is gone); `rejectedForSet` the ones the retry reached that were rejected for the set that cannot
		 * exist.
		 */
		const bundleActions = (
			stands: ReadonlySet<string> | undefined,
			rejectedForSet: ReadonlyMap<string, BundleSetConfigError>,
		): ReadonlyArray<ConfigAction> =>
			[...staged].flatMap(([file, found]) => {
				const error = rejectedForSet.get(file);
				const fate: Fate =
					stands === undefined || !stands.has(file)
						? { _tag: "Dropped" }
						: error === undefined
							? { _tag: "Stands" }
							: { _tag: "RejectedForSet", message: error.message, cause: error };
				return stagedActions(file, found, fate);
			});

		const body = Effect.gen(function* () {
			// 1. The project file.
			const probe: Discovery = yield* Effect.result(discover);
			const malformed =
				Result.isFailure(probe) && probe.failure instanceof ConfigMalformedError ? probe.failure : undefined;
			if (Result.isFailure(probe) && malformed === undefined) return yield* Effect.fail(probe.failure);
			/** What discovery answered for the file at `at`; `None` when it answered for another file, or for none. */
			const projectAnswer = (found: Discovery, at: string): Option.Option<ProjectAnswer> => {
				if (Result.isSuccess(found)) {
					const file = found.success;
					return Option.isSome(file) && absolute(file.value.path) === at
						? Option.some({ decoded: { ok: true, value: file.value.value }, file })
						: Option.none();
				}
				const { failure } = found;
				return failure instanceof ConfigMalformedError && absolute(failure.path) === at
					? Option.some({ decoded: bad(failure), file: Option.none() })
					: Option.none();
			};
			const projectAt: Option.Option<string> =
				malformed !== undefined
					? Option.some(absolute(malformed.path))
					: Result.isSuccess(probe)
						? Option.map(probe.success, (file) => absolute(file.path))
						: Option.none();
			if (Option.isSome(projectAt)) {
				const at = projectAt.value;
				const first = projectAnswer(probe, at);
				const examined = yield* examine(at, Option.some<Discovery>(probe), Effect.result(discover));
				// A decode that found another file, or none, under a changed file is a file that moved: the first read stands.
				const second = projectAnswer(examined.answer, at);
				const mine = Option.isSome(second) ? second : first;
				const text = Option.isSome(second) ? examined.text : Option.none<string>();
				if (Option.isSome(mine)) {
					projectVerdict = {
						role: "project",
						path: at,
						decoded: mine.value.decoded,
						text,
						tentative: mine.value.decoded.ok && Option.isSome(text),
						file: mine.value.file,
					};
					rejectIfBad(projectVerdict);
				}
			}

			/**
			 * What is in force for a file: its decode when that is good and either not yet judged or the only value there is,
			 * else the last good value. `demoted`: the set the decode makes cannot exist, so the decode does not count.
			 */
			const inForce = (verdict: Verdict, demoted: boolean): Option.Option<OkfitConfig> => {
				const good = configFiles.lastGood(verdict.path);
				const { decoded } = verdict;
				return decoded.ok && !demoted && (verdict.tentative || Option.isNone(good)) ? Option.some(decoded.value) : good;
			};
			const fallbackProject = (): Option.Option<ProjectConfigFile> =>
				Option.map(prior.lastProject, (last) => ({
					...last,
					value: Option.getOrElse(configFiles.lastGood(absolute(last.path)), () => last.value),
				}));
			const projectFile = (demoted: boolean): Option.Option<ProjectConfigFile> => {
				const verdict = projectVerdict;
				if (verdict === undefined) return Option.none();
				const value = inForce(verdict, demoted);
				return verdict.decoded.ok && Option.isSome(verdict.file) && Option.isSome(value)
					? Option.some({ ...verdict.file.value, value: value.value })
					: fallbackProject();
			};
			// `--no-local` reads the overlay for what it withholds alone (`readWithheldLocalFile`), outside the verdicts: it is no
			// source of this folder and nothing watches it.
			let withheldLocal: Option.Option<LocalConfigFile> = Option.none();
			const localFile = (demoted: boolean): Option.Option<LocalConfigFile> => {
				if (resolveInput.noLocal === true) return withheldLocal;
				const verdict = localVerdict;
				return verdict === undefined
					? Option.none()
					: Option.map(inForce(verdict, demoted), (value) => ({ path: verdict.path, value }));
			};

			// Without a last good project file there is nothing to fall back to: the folder fails with today's error.
			const projectFailure = (): Option.Option<ConfigMalformedError> => {
				const decoded = projectVerdict?.decoded;
				return decoded !== undefined && !decoded.ok && Option.isNone(projectFile(false))
					? Option.some(decoded.error)
					: Option.none();
			};

			// 2. The local override beside the project file in force.
			const projectPath = projectFilePathOf(resolveInput, projectFile(false), path);
			// With no project file in force there is no local step: a project file that failed is still the project's failure.
			if (projectPath !== undefined) phase = "local-config";
			if (projectPath !== undefined && resolveInput.noLocal === true) {
				withheldLocal = yield* readWithheldLocalFile(projectPath);
			} else if (projectPath !== undefined) {
				const at = localConfigPath(projectPath);
				if (yield* fs.exists(at)) {
					const examined = yield* examine(at, Option.none(), Effect.result(readLocalConfigFile(projectPath)));
					const { answer } = examined;
					if (Result.isSuccess(answer)) {
						if (Option.isSome(answer.success)) {
							localVerdict = {
								role: "local",
								path: at,
								decoded: { ok: true, value: answer.success.value.value },
								text: examined.text,
								tentative: Option.isSome(examined.text),
							};
						}
					} else if (answer.failure instanceof ConfigMalformedError) {
						const { failure } = answer;
						// `readLocalConfigFile` is given the absolute `projectPath` and reads the absolute `at`, so its errors name
						// absolute paths; both sides are resolved the way the project file's are anyway, so a spelling never decides.
						const blamed = absolute(failure.path);
						if (blamed === at) {
							localVerdict = {
								role: "local",
								path: at,
								decoded: bad(failure),
								text: examined.text,
								tentative: false,
							};
							localFailure = failure;
							rejectIfBad(localVerdict);
						} else if (blamed === projectPath) {
							// The merged decode blames the project file. A project file already rejected keeps its rejection; a
							// project file that decoded alone is rejected for what the merge says. The local file is not
							// rejected: its last good value stays.
							localVerdict = { role: "local", path: at, decoded: bad(failure), text: Option.none(), tentative: false };
							if (projectVerdict?.decoded.ok === true) {
								const text = Option.isSome(projectVerdict.text)
									? projectVerdict.text
									: yield* AtomicFile.readFileStringOption(projectVerdict.path);
								projectVerdict = { ...projectVerdict, decoded: bad(failure), text, tentative: false };
								rejectIfBad(projectVerdict);
							}
						} else {
							return yield* Effect.fail(failure);
						}
					} else {
						return yield* Effect.fail(answer.failure);
					}
				}
			}
			const verdicts = [projectVerdict, localVerdict].filter((verdict): verdict is Verdict => verdict !== undefined);
			/**
			 * A resolution that comes to what is already in force keeps the state object it had, so nothing downstream sees
			 * a change; the record and the project file are still the ones this resolution read.
			 */
			const resolved = (made: Made, project: Option.Option<ProjectConfigFile>): SettledFolder => {
				const held = Option.filter(prior.state, (state) => state._tag === "Resolved");
				const same =
					Option.isSome(held) &&
					held.value._tag === "Resolved" &&
					Equal.equals(held.value.resolved, made.resolved) &&
					Equal.equals(held.value.set, made.set);
				return {
					state:
						same && Option.isSome(held) ? held.value : { _tag: "Resolved", resolved: made.resolved, set: made.set },
					record: recordNow(made.reads, made.profiles),
					lastProject: project,
				};
			};
			const failed = (error: FolderError): SettledFolder => ({
				state: { _tag: "Failed", error, site: siteOf(error) },
				record: recordNow(),
				lastProject: prior.lastProject,
			});
			// A folder that fails has no set in force: the bundle files staged so far are only listed as decoded.
			const failedUnrecorded = (error: FolderError): SettledFolder => {
				actions.push(...bundleActions(undefined, NOT_REJECTED));
				return failed(error);
			};

			/**
			 * One attempt at the set. `reads` collects the bundle files it read, the failed attempt's included.
			 * `rejectedForSet` are files the first attempt found new and the set could not take: the retry reads them by
			 * their last good value, or, with none, as the failed read.
			 */
			const attempt = (
				project: Option.Option<ProjectConfigFile>,
				local: Option.Option<LocalConfigFile>,
				reads: Set<string>,
				rejectedForSet: ReadonlyMap<string, BundleSetConfigError>,
			) =>
				Effect.gen(function* () {
					const reader: ConfigReader = (file) =>
						Effect.gen(function* () {
							reads.add(file);
							const found = yield* stageBundleFile(file);
							const error = rejectedForSet.get(file);
							if (found._tag !== "Judged" || error === undefined) return found.answer;
							const good = configFiles.lastGood(file);
							return Option.isSome(good)
								? ({ ok: true, config: good.value } satisfies ConfigRead)
								: ({ ok: false, message: error.message, cause: error } satisfies ConfigRead);
						});
					const config = yield* resolveProjectConfigFrom(resolveInput, project, local);
					const described = yield* resolveBundleSetWith(config, reader);
					const set = { ...described, unsettled: yield* unsettledOf(described) };
					// One note per manifest, whichever bundles name it; the project's own profile first, its rule modules last.
					const noted = new Map<string, ProfileSourceNote>();
					const rules = (set.ruleModules ?? []).flatMap(({ source }) => (source === undefined ? [] : [source]));
					for (const note of [
						...config.profileSources,
						...set.bundles.flatMap((entry) => entry.profileSources),
						...rules,
					]) {
						if (!noted.has(note.manifest)) noted.set(note.manifest, note);
					}
					return { resolved: config, set, reads, profiles: [...noted.values()] } satisfies Made;
				});

			// The same for a local override that does not decode, in a folder that has no set to fall back to.
			const localMissing = (): Option.Option<ConfigMalformedError> =>
				!resolvedBefore &&
				localFailure !== undefined &&
				localVerdict !== undefined &&
				Option.isNone(configFiles.lastGood(localVerdict.path))
					? Option.some(localFailure)
					: Option.none();

			const missing = Option.orElse(projectFailure(), localMissing);
			if (Option.isSome(missing)) return failed(missing.value);

			// 3. The set the files in force describe.
			phase = "bundle-set";
			const project = projectFile(false);
			const firstReads = new Set<string>();
			const first = yield* Effect.result(attempt(project, localFile(false), firstReads, NOT_REJECTED));
			if (Result.isSuccess(first)) {
				for (const verdict of verdicts) {
					if (verdict.decoded.ok && verdict.tentative && Option.isSome(verdict.text)) {
						actions.push({
							_tag: "accept",
							role: verdict.role,
							path: verdict.path,
							text: verdict.text.value,
							value: verdict.decoded.value,
						});
					}
				}
				actions.push(...bundleActions(first.success.reads, NOT_REJECTED));
				return resolved(first.success, project);
			}
			if (!(first.failure instanceof BundleSetConfigError)) return yield* Effect.fail(first.failure);

			// 4. A set that cannot exist: the consumer's own files whose text is new are rejected whole, and so is each
			// bundle file whose new text the retry still reads; the last good values stand.
			const error = first.failure;
			const changedFiles = verdicts.filter((verdict) => verdict.tentative && Option.isSome(verdict.text));
			const candidates = new Map<string, BundleSetConfigError>();
			for (const file of firstReads) {
				const found = staged.get(file);
				if (found?._tag === "Judged" && found.decode.ok) candidates.set(file, error);
			}
			if (changedFiles.length === 0 && candidates.size === 0) return failedUnrecorded(error);
			for (const verdict of changedFiles) {
				if (Option.isSome(verdict.text)) {
					actions.push({
						_tag: "reject",
						role: verdict.role,
						path: verdict.path,
						text: verdict.text.value,
						message: error.message,
						cause: error,
					});
				}
			}
			const demotedProject = changedFiles.some((verdict) => verdict.role === "project");
			const fallback = projectFile(demotedProject);
			if (demotedProject && Option.isNone(fallback)) return failedUnrecorded(error);
			// A local override with no last good value, in a folder with no set in force, has nothing to retry without.
			if (
				!resolvedBefore &&
				changedFiles.some((verdict) => verdict.role === "local" && Option.isNone(configFiles.lastGood(verdict.path)))
			) {
				return failedUnrecorded(error);
			}
			const secondReads = new Set<string>();
			const second = yield* Effect.result(
				attempt(fallback, localFile(changedFiles.some((verdict) => verdict.role === "local")), secondReads, candidates),
			);
			if (Result.isSuccess(second)) {
				// A file the retry does not reach belongs to no set in force: it is dropped, and leaves no record.
				const reached = new Map([...candidates].filter(([file]) => secondReads.has(file)));
				actions.push(...bundleActions(second.success.reads, reached));
				return resolved(second.success, fallback);
			}
			if (second.failure instanceof BundleSetConfigError) return failedUnrecorded(second.failure);
			return yield* Effect.fail(second.failure);
		});

		const done = yield* Effect.result(body);
		if (Result.isSuccess(done)) return { settled: Option.some(done.success), actions };
		// 5. Not a rejection: a folder that was resolved stays as it was, one that was not fails with the error.
		return {
			settled: resolvedBefore
				? Option.none()
				: Option.some<SettledFolder>({
						state: { _tag: "Failed", error: done.failure, site: siteOf(done.failure) },
						record: recordNow(),
						lastProject: prior.lastProject,
					}),
			actions,
		};
	});
