import type { ModuleImportBudgetError, ModuleImportError } from "@effected/commands";
import { ModuleImport } from "@effected/commands";
import { confineReal } from "@effected/walker";
import { readConfinedPrefix } from "@okfit/core";
import type { FileSystem } from "effect";
import { Duration, Effect, Path, Redacted, Schedule, Schema } from "effect";
import { Digest } from "effect/crypto";
import { schemaIssueText, scrubText } from "../failureText.js";
import { errorLine } from "../render/plainLine.js";
import { refusedPromise } from "./refusedPromise.js";

/**
 * The most bytes of a module okfit imports (and of a package's `package.json`) that are read.
 *
 * @public
 */
export const MAX_MODULE_BYTES = 1024 * 1024;

/**
 * How long a module may take to finish importing before it is refused. One that never resolves (a top-level `await` on
 * something that never settles) is abandoned at this bound; one that blocks the thread with a synchronous loop cannot be
 * interrupted by any timer and is not covered.
 *
 * @public
 */
export const MODULE_IMPORT_TIMEOUT = Duration.seconds(5);

/**
 * How many distinct versions of one module (by its real path and the digest of its text) a process imports. Node
 * never frees a module it has imported, so a process that imports every edit grows without bound; past this number the
 * module is not imported again (an earlier version still loads: it is already imported), what it last gave stays in force
 * when there is something, and it is refused with a reason that asks for a restart when there is not.
 *
 * @remarks
 * The count is of imports attempted, not of imports that worked: a version whose module throws when it loads is imported
 * all the same (Node keeps what it started), so a failed import counts against the bound and a module that is edited into
 * and out of a broken state uses it up as one that works does. The first version is the first import, so the refusal comes
 * with the 65th distinct version, the 64th edit.
 *
 * @public
 */
export const MODULE_IMPORT_LIMIT = 64;

/**
 * How many distinct modules (by real path) a process counts imports for. The count behind {@link MODULE_IMPORT_LIMIT}
 * is kept per module for the life of the process, so the number of modules it holds is bounded too: a module never
 * imported before is refused past this number, as the version bound refuses, and one already counted still loads.
 *
 * @internal
 */
export const IMPORTED_MODULE_LIMIT = 256;

/**
 * An early exit with the line to report; every branch of a loader ends in one of these or in what it loads.
 *
 * `soft` marks a failure in what the files say (a file that is too large or is no ES module), as against one in where they are (a path that leaves the repository, a package that is not installed, a file
 * that cannot be resolved). Only a soft one may leave what loaded last in force.
 *
 * `missing` is the real path of the file whose coming would repair it, for a front end to watch, and `elsewhere` are the
 * other files that would do as well. Only a path shown to stay inside what it may not leave is ever given.
 *
 * @internal
 */
export class LoadStop extends Schema.TaggedError<LoadStop>()("LoadStop", {
	message: Schema.String,
	soft: Schema.optionalKey(Schema.Boolean),
	missing: Schema.optionalKey(Schema.String),
	elsewhere: Schema.optionalKey(Schema.Array(Schema.String)),
}) {}

const ENTRY_EXTENSIONS: ReadonlyArray<string> = [".js", ".mjs", ".ts", ".mts"];

/**
 * What a thrown or returned value says: total, because a module's code may throw anything. What prints it must clean it.
 *
 * @internal
 */
export const textOf = (found: unknown): string => {
	try {
		return found instanceof Error ? `${found.message}${schemaIssueText(found)}` : String(found);
	} catch {
		return "a value with no text form";
	}
};

/**
 * A path, a message or a thrown value from a module's own code, as one cleaned line with no absolute path in it, without its
 * middle when it is long. `known` are the real paths of what is loaded.
 *
 * @internal
 */
export const cleaned = (scope: CleaningScope, known: ReadonlyArray<string>, text: string): string =>
	errorLine(withoutPaths(scope, known, text));

/** The directories {@link cleaned} knows by name. */
interface CleaningScope {
	readonly projectRoot: string;
	readonly confineRoot: string;
}

/**
 * What {@link cleaned} does about paths, and nothing else: the text keeps its lines and its length. A path under a label
 * (`<project>/a/b.js`) says nothing of the machine and stays.
 *
 * @internal
 */
export const withoutPaths = (scope: CleaningScope, known: ReadonlyArray<string>, text: string): string => {
	const labelled = scrubText(text, {
		paths: [
			...[...known].sort((a, b) => b.length - a.length).map((path) => [path, "<plugin>"] as const),
			[scope.projectRoot, "<project>"],
			[scope.confineRoot, "<repository>"],
		],
	});
	return labelled
		.replace(/file:\/\/\S*/gu, "<path>")
		.replace(/(?<![\p{L}\p{N}_.@~-])(?:[A-Za-z]:\\|\\\\)[^\s'"`)]*/gu, "<path>")
		.replace(
			/(?<![\p{L}\p{N}_.@~-]|<(?:bundle|plugin|project|repository)>)\/(?:[\p{L}\p{N}_.@~+ -]+\/)+[\p{L}\p{N}_.@~+-]*/gu,
			"<path>",
		);
};

/**
 * What a plugin's code threw or rejected with, where no config is at hand to clean it for: one cleaned line with no absolute
 * path in it. Total, whatever was thrown.
 *
 * @public
 */
export const pluginErrorText = (thrown: unknown): string =>
	cleaned({ projectRoot: "", confineRoot: "" }, [], textOf(thrown));

/** The refusal of a path that leaves `place`. */
export const outsideWords = (what: string, place = "the repository"): string => `${what} resolves outside ${place}`;

/** The real path of `candidate` when it stays inside `base`'s real path, else the reason it is refused, worded for a person. */
export const confined = (base: string, candidate: string, what: string, place = "the repository") =>
	confineReal(base, candidate, { allowBase: true }).pipe(
		Effect.mapError(
			(error) =>
				new LoadStop({
					message:
						error.reason === "outside"
							? outsideWords(what, place)
							: error.reason === "empty" || error.reason === "absolute" || error.reason === "nulByte"
								? `${what} is not a usable relative path`
								: `${what} could not be resolved, so it cannot be shown to stay inside ${place}`,
				}),
		),
	);

/** `real`'s bytes as text, at most `max` of them, through the confined read; a file larger than `max` is refused whole. */
export const readText = (base: string, real: string, max: number, what: string) =>
	readConfinedPrefix(base, real, max).pipe(
		Effect.flatMap((read) =>
			read.size > max
				? Effect.fail(new LoadStop({ message: `${what} is larger than ${max} bytes`, soft: true }))
				: Effect.succeed(new TextDecoder("utf-8").decode(read.bytes)),
		),
		Effect.mapError((error) =>
			error instanceof LoadStop
				? error
				: error._tag === "PlatformError" && error.reason._tag === "NotFound"
					? // The read is confined to `base`, and answers this only for a path that stays inside it.
						new LoadStop({ message: `${what} does not exist`, missing: real })
					: new LoadStop({ message: `${what} could not be read (${errorReason(error)})` }),
		),
	);

/** The refusal's own reason word (`unresolvable`, `outside`, ...), or its tag, never its text (which may name a path). */
const errorReason = (error: unknown): string => {
	if (typeof error !== "object" || error === null) return "unreadable";
	if ("reason" in error && typeof error.reason === "string") return error.reason;
	return "_tag" in error ? String(error._tag) : "unreadable";
};

/** That a file with this extension is an ES module by its name. @internal */
export const moduleName = (extension: string, what: string) =>
	ENTRY_EXTENSIONS.includes(extension)
		? Effect.void
		: Effect.fail(new LoadStop({ message: `${what} must be an ES module: .js, .mjs, .ts or .mts`, soft: true }));

/**
 * The real path of the module `named` relative to `from`: inside `base` through any link, and an ES module by its name.
 * `words.what` names it in a refusal, `words.relative` is the refusal of a path that is not relative, and `words.place` is
 * what `base` is called, the repository when it is absent. Nothing is read.
 *
 * @internal
 */
export const resolveModule = (
	named: string,
	from: string,
	base: string,
	words: { readonly what: string; readonly relative: string; readonly place?: string },
) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		if (named === "" || path.isAbsolute(named)) return yield* new LoadStop({ message: words.relative, soft: true });
		const real = yield* confined(base, path.resolve(from, named), words.what, words.place);
		yield* moduleName(path.extname(real), words.what);
		if (path.extname(real).endsWith("ts") && real.split(path.sep).includes("node_modules")) {
			return yield* new LoadStop({
				message: `a TypeScript ${words.what.replace(/^the /u, "")} cannot be loaded from node_modules; ship JavaScript`,
				soft: true,
			});
		}
		return real;
	});

/**
 * {@link resolveModule}, and the module's text, bounded. Nothing is imported.
 *
 * @internal
 */
export const locateModule = (...[named, from, base, words]: Parameters<typeof resolveModule>) =>
	Effect.gen(function* () {
		const real = yield* resolveModule(named, from, base, words);
		return { real, text: yield* readText(base, real, MAX_MODULE_BYTES, words.what) };
	});

/**
 * A module a resolution read, as the engine records it for a front end to watch: a plugin's, or one of the project's own
 * markdown rules.
 *
 * @public
 */
export interface ModuleSourceNote {
	/** The module's real path: inside the repository that holds the config naming it, or a downloaded plugin's in okfit's own cache. */
	readonly module: string;
	/** The sha256 of the text that was read. */
	readonly digest: string;
	/** Other files whose coming would repair a plugin that did not load, none of which is of use now. */
	readonly elsewhere?: ReadonlyArray<string> | undefined;
	readonly role: "markdown-rules" | "plugin";
	/** Why the current text is not in force, as one cleaned line with no absolute path; absent when it is. */
	readonly refusal?: string | undefined;
}

/** What a module is called in the words of a failed import: itself, and many of its kind. */
interface ModuleWords {
	readonly what: string;
	readonly many: string;
}

/** What a refusal says when the process holds as many imported modules as it may ({@link ModuleImport.versioned}'s budget). */
const importBudgetText = (limit: ModuleImportBudgetError["limit"], { what, many }: ModuleWords): string =>
	limit === "versions"
		? `this process has imported ${MODULE_IMPORT_LIMIT} versions of ${what} already, so this one is not imported: restart the process to load further edits`
		: `this process has imported the code of ${IMPORTED_MODULE_LIMIT} ${many} already, so this one is not imported: restart the process to load it`;

/** Why an import did not answer, in words; what the module threw is the author's own text, which the caller cleans. */
const importFailureText = (error: ModuleImportError, { what }: ModuleWords): string => {
	if (error.reason === "timedOut") {
		return `${what} did not finish importing within ${Duration.toSeconds(MODULE_IMPORT_TIMEOUT)} seconds`;
	}
	return error.underlying === undefined
		? `${what} could not be imported`
		: `importing ${what} threw: ${textOf(Redacted.value(error.underlying))}`;
};

/**
 * Handles the rejection of each promise among the exports of a module, as soon as it is imported: what loads it reads the
 * file again first, and by then the process has ended over a rejection that nobody handled.
 */
const handleRejected = (module: object): void => {
	try {
		Object.values(module).forEach(refusedPromise);
	} catch {
		// A binding that throws when it is read is for what loads the module to say.
	}
};

/** The versions that ran out of {@link MODULE_IMPORT_TIMEOUT}, by real path and digest. The import budget bounds it. */
const unfinished = new Set<string>();

/** How long a version that ran out of time once is waited for again: long enough for one that has finished since to answer. */
const LATE_ANSWER = Duration.millis(100);

/**
 * What a module exports. The version is the digest of the module's own text, so an edited module is a new import;
 * the kit counts the versions, and one past the budget is not imported.
 *
 * A failed import may be asked for again: the kit then imports the same version, which takes no more of the budget. One that
 * missed a file or a package loads once that is there. One whose code threw fails as before, as Node remembers it, and runs
 * nothing twice. One that ran out of time is still the same import, so it is not waited for in full again.
 */
const importModule = (
	real: string,
	moduleDigest: string,
	words: ModuleWords,
): Effect.Effect<
	| { readonly module: object }
	/** `ran` says how much of the module may have run: all of it, some of it, or none because no import was started. */
	| { readonly problem: string; readonly ran: "all" | "some" | "none" },
	never,
	FileSystem.FileSystem | Path.Path
> => {
	const version = versionOf(real, moduleDigest);
	return ModuleImport.versioned(real, {
		digest: moduleDigest,
		maxVersions: MODULE_IMPORT_LIMIT,
		maxModules: IMPORTED_MODULE_LIMIT,
		timeout: unfinished.has(version) ? LATE_ANSWER : MODULE_IMPORT_TIMEOUT,
	}).pipe(
		Effect.map((module) => {
			handleRejected(module as object);
			return { module: module as object };
		}),
		Effect.tapError((error) =>
			Effect.sync(() => {
				if (error._tag === "ModuleImportError" && error.reason === "timedOut") unfinished.add(version);
			}),
		),
		Effect.catch((error) =>
			Effect.succeed(
				error._tag === "ModuleImportBudgetError"
					? { problem: importBudgetText(error.limit, words), ran: "none" as const }
					: {
							problem: importFailureText(error, words),
							ran: error.reason === "loadFailed" || error.reason === "timedOut" ? ("some" as const) : ("none" as const),
						},
			),
		),
	);
};

/** One version of a module, as the tables of this process know it. */
const versionOf = (real: string, digest: string): string => `${real}\0${digest}`;

/**
 * What this process knows of each version of a module it imported, by real path and digest: `same` when the file still
 * held the text that was read once the import finished, `changed` when it did not. Kept for the life of the process, as the
 * imports themselves are (Node answers a version it imported before from memory, whatever the file says now), so putting the
 * read text back does not make the module that was imported under its digest usable. The import budget bounds it.
 */
const imported = new Map<string, "same" | "changed">();

/**
 * How a read is made again of a copy in okfit's cache that another okfit may be replacing, which leaves none there for a moment.
 *
 * @internal
 */
export const SWAP = { times: 2, pause: Duration.millis(50) };

/**
 * Whether the module still holds the text that was read. A file that cannot be read again, by the same confined read, does
 * not; one of a copy that may be `replaced` is asked for again first, for the answer is kept.
 */
const stillHolds = (dir: string, entry: { readonly real: string; readonly text: string }, replaced: boolean) =>
	readText(dir, entry.real, MAX_MODULE_BYTES, "the module").pipe(
		Effect.retry({ times: replaced ? SWAP.times : 0, schedule: Schedule.spaced(SWAP.pause) }),
		Effect.map((text) => text === entry.text),
		Effect.orElseSucceed(() => false),
	);

/**
 * What is said of a module that changed while it was imported, so that what ran is no text anybody read.
 *
 * @internal
 */
export const CHANGED_WHILE_LOADING =
	"the module changed while it was loading, so this version of it is not used until okfit starts again";

/**
 * Imports the module and then reads the file again: the import reads it by itself, so a file that was swapped after the
 * read that was judged runs text nobody judged. That cannot be undone, only told, and nothing more of the module is used. What
 * the file held in between is not known: a swap that is taken back before the second read is not seen. `replaced` says that
 * the module is of a copy in the cache, which an install may replace.
 *
 * @internal
 */
export const importChecked = (
	dir: string,
	entry: { readonly real: string; readonly text: string },
	moduleDigest: string,
	words: ModuleWords,
	replaced = false,
) =>
	Effect.gen(function* () {
		const version = versionOf(entry.real, moduleDigest);
		if (imported.get(version) === "changed") return { changed: "all" } as const;
		const answer = yield* importModule(entry.real, moduleDigest, words);
		// No import was started, or this version was imported before and is answered from memory.
		if (("ran" in answer && answer.ran === "none") || imported.get(version) === "same") return answer;
		if (!(yield* stillHolds(dir, entry, replaced))) {
			imported.set(version, "changed");
			return { changed: "ran" in answer ? answer.ran : "all" } as const;
		}
		// Another caller of the same import may have seen the change. A failed import can be started again, so it is not settled.
		if (imported.get(version) === "changed") return { changed: "all" } as const;
		if (!("ran" in answer && answer.ran === "some")) imported.set(version, "same");
		return answer;
	});

/** The sha256 of `text`, in hex. */
export const digestOf = (text: string) =>
	Digest.Digest.use((digest) => digest.digestHex(Digest.sha256, new TextEncoder().encode(text)));
