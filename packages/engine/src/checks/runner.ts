import type { Change, Fact, Source, SourceFamily } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import { Git } from "@effected/git";
import { UntrustedText } from "@effected/kit";
import { MarkdownEdit } from "@effected/markdown";
import type {
	AnyCheck,
	CheckReads,
	DiskFactsShape,
	FactKey,
	MemoizedInput,
	OpaqueInput,
	OutsideState,
	RefreshPolicy,
	ResolvedSeverity,
	Suppression,
	SuppressionRules,
} from "@okfit/core";
import {
	CoreChecks,
	Diagnostic,
	DiagnosticFix,
	DiagnosticRange,
	DiskFacts,
	Facts,
	GitFacts,
	LintCode,
	MarkdownFixes,
	Plugin,
	SecretFacts,
	Suppressions,
} from "@okfit/core";
import { Cause, Context, DateTime, Duration, Effect, FileSystem, Option, Path } from "effect";
import { Digest } from "effect/crypto";
import { checkFailureMessage } from "../checkFailure.js";
import type { ReferenceRoot } from "../config/set.js";
import { classifyLink } from "../confinement.js";
import type { Documents } from "../engine/documents.js";
import type { EngineServices } from "../engine/Engine.js";
import type { BundleInputs } from "../engine/events.js";
import { identical } from "../engine/same.js";
import { fileOfKey, memberKey, rootOfKey } from "../facts/keys.js";
import { schemaIssueText, scrubText, scrubbedFailureText } from "../failureText.js";
import { NOTHING_COMPOSED, compositionOf, declaredCodesFor, isIncomplete, qualifiedCodes } from "../plugins/compose.js";
import { textOf as textOfThrown, withoutPaths } from "../plugins/moduleFile.js";
import { refusedPromise } from "../plugins/refusedPromise.js";
import { missesRules, ruleChecksOf, rulesInForce, sameRules } from "../plugins/ruleModule.js";
import { RepositoryConfigRefusedError } from "../provenance/RepositoryGit.js";
import { plainLine } from "../render/plainLine.js";
import type { Secrets, SecretsStatus } from "../secrets/scanner.js";
import type { RevalidateTier } from "../session/tier.js";
import { insidePrefix } from "../targets/inside.js";
import type { ReferenceContext } from "../validate/references.js";
import { makeConfigFacts } from "./configFacts.js";
import { EngineFacts, citedNamesOf, sameCitedReferences, sameReferenceContext } from "./engineFacts.js";
import { makeFileFacts, readsKinds, severityAtFile } from "./fileFacts.js";
import type { GitUsage, Outside } from "./outside.js";
import { isWithoutGit, makeOutside } from "./outside.js";
import { makeReferencedConcepts } from "./referencedConcepts.js";
import { rankOf, withoutDisabled } from "./registry.js";
import type { CodeScope } from "./severity.js";
import {
	configuredScope,
	findingSeverity,
	isConfigurableCode,
	mountedSecretScope,
	offEverywhere,
	scopesOf,
} from "./severity.js";

/**
 * One run the engine owes: a check for a scope key. `file` is the bundle-relative path of the document of a
 * document-scope check and `undefined` for any other scope. `refresh` is true when a refresh request or the check's
 * refresh policy asked for it (not when its reads moved or it had no result), and `reason` is the text of that request
 * or of the policy's answer, stored with the result the run makes.
 *
 * @internal
 */
export interface DueRun {
	readonly check: AnyCheck;
	readonly root: string;
	readonly file: string | undefined;
	readonly refresh: boolean;
	readonly reason: string | undefined;
	/**
	 * What the check's refresh policy threw, when it did: the run goes on and its result carries a diagnostic naming it.
	 */
	readonly failure: string | undefined;
}

/**
 * What the runner needs: the graph, the documents whose facts a check reads, the checks, the services a check's `run`
 * is served from (the overlay file system among them), and where a bundle's inputs live (the severity facts read them).
 *
 * @internal
 */
export interface RunnerEnv {
	readonly facts: FactGraph;
	readonly documents: Documents;
	readonly checks: ReadonlyArray<AnyCheck>;
	readonly context: Context.Context<EngineServices>;
	/** The file system without the open buffers, which a cited file's digest is taken from. Absent, the one in `context`. */
	readonly saved?: FileSystem.FileSystem | undefined;
	readonly inputsOf: (root: string) => Source<Option.Option<BundleInputs>>;
	/** The ids of the checks a front end switched off: a profile's check among them is not run either. */
	readonly disabledChecks?: ReadonlySet<string> | undefined;
	/** The secret scanners; a check that requires `secrets` fails without them, so it never reads as having found nothing. */
	readonly secrets?: Secrets | undefined;
}

/**
 * The runner: which checks owe a run after a commit, the runs, and the diagnostics they stored.
 *
 * @internal
 */
export interface Runner {
	/** What the runner has examined so far; see {@link RunnerStats}. */
	readonly stats: () => RunnerStats;
	/**
	 * The engine's clock, the source `Facts.Now` reads. The engine sets it in an event's commit: on every `full` event,
	 * and on the first event that validates something, whatever its tier. A memoized check that reads `Facts.Now` is owed
	 * a run when it moves and by no other event, so a keystroke leaves a result made at the last `full` event's clock.
	 */
	readonly clock: Source<DateTime.Utc>;
	/**
	 * The disk's revision, the source `DiskFacts` answers are kept under. The engine moves it on every `full` event; a
	 * check that declares `requires: ["disk"]` reruns when it moves.
	 */
	readonly diskRevision: Source<number>;
	/** The disk answers of the checks, for a query that reads what a check does. */
	readonly disk: () => DiskFactsShape;
	/**
	 * What each bundle's named references resolve against, the source `EngineFacts.References` reads: one member per
	 * root, `undefined` until the set step commits a context for it. The set step writes it, under the queue, on every
	 * event that runs it; two contexts that resolve alike are the same value (`sameReferenceContext`).
	 */
	readonly references: SourceFamily<ReferenceContext | undefined>;
	/**
	 * Starts a `full` event for a root as far as the outside state goes: the git revision is read afresh the next time
	 * anything asks for it. It is read here, spawning git, only when a stored result of a check that requires `git` made
	 * an answer of git (it is owed again if the revision moved); a bundle no such result concerns spawns no git, and
	 * cannot be refused. Does nothing on an `edit` event, whatever came before: a check that requires git is not owed
	 * there, so a keystroke (or `--skip-provenance`) never spawns git, even first. A trust refusal of the repository's
	 * config fails the call. `refresh` is a refresh request: every answer kept for the root, and every disk answer, is
	 * forgotten, so the checks that read them (which {@link Runner.due} owes again for the same request) ask afresh.
	 *
	 * On either tier it also makes the secret scanners the root needs and works out `Facts.ReferencedConcepts` from the
	 * bundle just read and the context the set step committed ({@link Runner.references}), and answers the changes that say
	 * so, for the engine to commit before it asks {@link Runner.due}.
	 */
	readonly refreshServices: (
		root: string,
		tier: RevalidateTier,
		refresh?: boolean,
	) => Effect.Effect<ReadonlyArray<Change>, RepositoryConfigRefusedError>;
	/**
	 * The runs owed for a root: every implemented check with a code that is not `off` in every file, for each scope key
	 * (each document of `files` that holds a parse, for a document-scope check; the root, for a bundle-scope one), whose
	 * stored revisions moved, or that has no result: the facts it reads, the revision of each outside state it requires,
	 * and for a document-scope check the levels of its codes at its document and at each other file its findings name,
	 * for a bundle-scope one the severity of each code, and which files are concepts when an override of one selects by
	 * kind. An opaque check, and a memoized one that requires `git`, is not owed on the `edit` tier, where it keeps its last result. On a `full`
	 * event it is owed when `event.refresh` asks for it, when its reads moved or it has no result, and then by its refresh
	 * policy: `maxAge` is owed once the result is that old, a `check` policy when it answers refresh (it is asked on every
	 * `full` event, with the facts it reads and the result's age at `event.now`), and a check with no policy on every
	 * `full` event. A result made after `event.now` (the clock moved back) has no age: it is owed whatever the policy says,
	 * and a `check` policy is not asked.
	 */
	readonly due: (
		root: string,
		tier: RevalidateTier,
		files: ReadonlyArray<string>,
		event: { readonly now: DateTime.Utc; readonly refresh: boolean },
	) => ReadonlyArray<DueRun>;
	/**
	 * Runs each of `runs` and answers the changes that store their results, in order: the diagnostics re-severitied by
	 * code and file (an `off` one dropped), the revisions the run read, and `now`. A document run at whose file every code
	 * is `off` stores an empty result without running the check. A run that fails, or that gives a diagnostic of
	 * a code the check did not declare (which is dropped), stores one diagnostic naming the check, under the first of its
	 * codes that is not `off` and at that code's severity; the cause of a failure is logged and ends the `Check.run`
	 * span, as a failure or a defect. The other runs go on. A run that is refused for the git config of the repository it
	 * reads (`RepositoryConfigRefusedError`) is no diagnostic: it is a trust refusal, and fails the whole call as it
	 * failed the step before checks existed. The changes are not committed here. `under` is the trust of the repository
	 * the bundle sits in (`repositoryTrustFor`): each check runs inside it, and inside the engine's captured services, so
	 * a trust the engine captured when it was built never overrides the bundle's own.
	 */
	readonly run: (
		runs: ReadonlyArray<DueRun>,
		now: DateTime.Utc,
		under?: UnderTrust,
	) => Effect.Effect<ReadonlyArray<Change>, RepositoryConfigRefusedError>;
	/**
	 * Tells the runner the changes `run` answered for `runs` are committed: a pair whose stored result is current then
	 * stops being in question, so an `edit` event need not ask about it again. It is the caller's to call, in the same
	 * synchronous block as the commit: a run whose changes are never committed (an interrupted caller) leaves its pair
	 * owed, because the result it made is lost.
	 */
	readonly settle: (runs: ReadonlyArray<DueRun>) => void;
	/**
	 * Every result stored for the root, as diagnostics in {@link PRODUCER_ORDER} by code (and, for the trailing checks,
	 * by check) and then by scope key. On the `edit` tier the kept result of an opaque check, or of one that requires
	 * `git`, withholds the diagnostics of any file whose parse moved since the result was made: they were read from the
	 * text of an earlier keystroke, and their ranges no longer hold. They come back with the next `full` run of the
	 * check.
	 */
	readonly diagnosticsOf: (root: string, tier: RevalidateTier) => ReadonlyArray<Diagnostic>;
	/**
	 * The diagnostics of one file that carry a fix, as they would be if the file held `text`: each edit is an offset into
	 * it. The checks an `edit` event runs over a document run over `text` and store nothing; what another check stored
	 * counts only while `text` is the text it was made from. A suppressed diagnostic and one that is `off` are left out, and
	 * a check that fails gives none. Empty for a file the last read of the bundle did not find, and for a link.
	 */
	readonly fixesIn: (root: string, file: string, text: string) => Effect.Effect<ReadonlyArray<Diagnostic>>;
	/**
	 * Drops the stored results of the root that no run could replace: a document that is not in `files` or holds no
	 * parse, and a check whose codes are all `off` in every file.
	 */
	readonly prune: (root: string, files: ReadonlyArray<string>) => void;
	/** Drops everything stored or derived for the root. */
	readonly release: (root: string) => void;
	/** Whether a root is checked for secrets, as of its last refresh; `undefined` when the check does not run for it. */
	readonly secretsStatus: (root: string) => SecretsStatus | undefined;
	/**
	 * When each check last ran for the root: the newest of its stored results (any scope key), by check id, with the
	 * reason its run was owed for beyond its reads moving. A check that has no stored result is absent.
	 */
	readonly lastRuns: (
		root: string,
	) => ReadonlyMap<string, { readonly ranAt: DateTime.Utc; readonly reason: string | undefined }>;
}

/**
 * What a runner has looked at, for tests that pin the cost of an event: the stored results it examined (to decide whether a
 * run is owed, to assemble diagnostics, to drop one), counted and never timed.
 *
 * @internal
 */
export interface RunnerStats {
	readonly examined: number;
	/**
	 * The entries held in each of the runner's tables keyed by a node's id: what a move of a node puts in question. A
	 * table that grows with the documents that came and went is a leak, so a test pins that it returns to its size.
	 */
	readonly held: {
		readonly readers: number;
		readonly parseWatch: number;
		readonly severityWatch: number;
		readonly resultWatch: number;
		/** The severity facts the runner holds, one per (root, configurable code) of the registries it has run. */
		readonly severities: number;
		/** The facts made for one file (its levels under a check's codes, its markdown settings) that a result was made from. */
		readonly fileFacts: number;
	};
}

/** Runs an effect under the git trust of one bundle's repository: `repositoryTrustFor`'s answer. */
type UnderTrust = <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

/**
 * What one run leaves: the diagnostics it gave, the revisions of everything it read, when it ran and why it was owed.
 */
interface StoredResult {
	/**
	 * Document results only: the other files the run's findings are about (`""` for none), a finding that was `off` there
	 * included. The levels at each of them are in `revisions`, since they decided what was reported.
	 */
	readonly elsewhere: ReadonlyArray<string>;
	/**
	 * The check object that made the result. A plugin that was loaded again brings new check objects under the same ids,
	 * and code that changed is not the code whose answer was kept, whatever its reads did.
	 */
	readonly check: AnyCheck;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
	readonly revisions: ReadonlyMap<string, number>;
	readonly ranAt: DateTime.Utc;
	/** The git revision the run's first answer of git was made at; `undefined` when it asked git nothing. */
	readonly gitRevision: string | undefined;
	/** The reason of the refresh request or the policy's answer that owed the run; no report shows it yet. */
	readonly reason: string | undefined;
	/**
	 * Whether the run's refresh policy threw: the result then carries a diagnostic naming it, and the next full event
	 * reruns.
	 */
	readonly policyFailed: boolean;
	/**
	 * Whether the run itself failed (a typed failure or a defect): the result then carries one diagnostic naming the
	 * check, and the next `full` event runs it again, so a failure that was transient (an `index.lock`, a timeout) does
	 * not outlive it.
	 */
	readonly failed: boolean;
	/**
	 * Opaque results only: the revision of each file's parse, for each file a diagnostic names, when the check ran. A
	 * file whose parse has moved since is one the check's diagnostics may no longer be right about.
	 */
	readonly fileRevisions: ReadonlyMap<string, number>;
}

/** Whether a run is owed for a reason beyond its reads, and the reason's text. */
interface Verdict {
	readonly refresh: boolean;
	readonly reason: string | undefined;
	readonly failure?: string;
}

const OWED: Verdict = { refresh: false, reason: undefined };

/** How many runs go at once. Memoized checks are cheap and synchronous in practice; an opaque one waits on I/O. */
const CONCURRENCY = 16;

/** The clock before the engine commits one: an event commits it before any check runs, so no run reads this. */
const EPOCH = DateTime.makeUnsafe(0);

const resultKey = (id: string, root: string, file: string | undefined): string => `${id}\0${root}\0${file ?? ""}`;

const partsOfKey = (key: string): { readonly id: string; readonly root: string; readonly file: string } => {
	const [id = "", root = "", file = ""] = key.split("\0");
	return { id, root, file };
};

const severityKey = memberKey;

const sameRevisions = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean => {
	if (a.size !== b.size) return false;
	for (const [name, revision] of a) if (b.get(name) !== revision) return false;
	return true;
};

/** What `describeThrown` says of a value that has no text form (`Object.create(null)`, a throwing `toString`). */
const NO_TEXT = "a value with no text form";

/**
 * What a throw or a typed failure of a check says, as one line of text, scrubbed. The bundle's root is `<bundle>`: a
 * failed fact names its family member, and a member's key holds the root. Total: a check may fail with anything.
 */
const describeThrown = (found: unknown, root: string): string => {
	const paths = [[root, "<bundle>"]] as const;
	try {
		return found instanceof Error
			? `${scrubbedFailureText(found, paths)}${scrubText(schemaIssueText(found), { paths })}`
			: scrubText(String(found), { paths });
	} catch {
		return NO_TEXT;
	}
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** Whether `value` is a diagnostic range as the report reads it. */
const isRange = (value: unknown): value is DiagnosticRange =>
	isRecord(value) && ["offset", "length", "line", "character"].every((key) => Number.isFinite(value[key]));

/** What a run gave, judged: the diagnostics, or why it is no list of them. */
type Given = { readonly diagnostics: ReadonlyArray<Diagnostic> } | { readonly problem: string };

/**
 * What a check's run succeeded with, judged as data before anything reads it: a check is code the runner does not control.
 * With `copy` each diagnostic is read once, into an object of the runner's own, so a getter or a Proxy among them is read
 * here and never again. Total: reading may run the check's own code, and one that throws is a problem too.
 */
const judgeResult = (value: unknown, copy: boolean): Given => {
	try {
		if (!Array.isArray(value)) {
			refusedPromise(value);
			return { problem: "it gave a result that is not a list of diagnostics" };
		}
		const entries: ReadonlyArray<unknown> = copy ? value.map(copyOf) : value;
		return entries.every(isDiagnosticLike)
			? { diagnostics: entries }
			: { problem: "it gave a diagnostic that is malformed" };
	} catch (thrown) {
		return { problem: `reading what it gave threw: ${textOfThrown(thrown)}` };
	}
};

/** The fields of a diagnostic that a report has, read once, its fix by {@link fixOf}; what is no object stays as it is. */
const copyOf = (entry: unknown): unknown => {
	if (refusedPromise(entry) || !isRecord(entry)) return undefined;
	const { file, code, severity, message, range } = entry;
	const fix = fixOf(entry);
	return {
		file,
		code,
		severity,
		message,
		...(range === undefined ? {} : { range: rangeOf(range) }),
		...(fix === undefined ? {} : { fix }),
	};
};

const rangeOf = (range: unknown): unknown => {
	if (!isRecord(range)) return range;
	const { offset, length, line, character } = range;
	const copy = { offset, length, line, character };
	return isRange(copy) ? DiagnosticRange.make(copy) : copy;
};

const isDiagnosticLike = (entry: unknown): entry is Diagnostic =>
	isRecord(entry) &&
	typeof entry.code === "string" &&
	typeof entry.file === "string" &&
	typeof entry.message === "string" &&
	(entry.severity === "error" || entry.severity === "warning" || entry.severity === "info") &&
	(entry.range === undefined || isRange(entry.range));

/**
 * The fix of a diagnostic a check gave, or `undefined` when it has none or the value is no fix: it is read as data, as the
 * rest of a result is. Reading it may run the check's own code (a getter, a proxy), so one that throws is no fix either.
 */
const fixOf = (entry: Readonly<Record<string, unknown>>): DiagnosticFix | undefined => {
	try {
		const given: unknown = entry.fix;
		if (!isRecord(given)) return undefined;
		const { title, edits, safe, group } = given;
		if (typeof title !== "string" || typeof safe !== "boolean" || !Array.isArray(edits)) return undefined;
		return DiagnosticFix.make({
			title,
			// A value of the wrong type makes `make` throw.
			edits: Array.from(edits, ({ offset, length, content }) => MarkdownEdit.make({ offset, length, content })),
			safe,
			...(typeof group === "string" ? { group } : {}),
		});
	} catch {
		return undefined;
	}
};

/**
 * The refusal of the repository's git config a cause carries, if it does: a trust refusal, never a finding about a
 * check.
 */
const refusalOf = (cause: Cause.Cause<unknown>): RepositoryConfigRefusedError | undefined => {
	const found = Cause.findErrorOption(cause);
	return Option.isSome(found) && found.value instanceof RepositoryConfigRefusedError ? found.value : undefined;
};

/**
 * Builds the runner over one fact graph. A check's `reads` keys resolve by identity to the documents' facts
 * (`Facts.Document` to the document's parse, `Facts.Outline` and `Facts.OutlineShape` to its heading outline and that
 * outline's shape, `Facts.Prose` to its prose, `Facts.Markdown` to the text and parse of any Markdown file, concept or not,
 * `Facts.MarkdownSettings` to the settings of the markdown rules at the document, `Facts.LinkTargets` to
 * the bundle's link targets, `Facts.Bundle` to the assembled bundle, `Facts.Layout`, `Facts.DeclaredVersion` and
 * `Facts.Walk` to its projections,
 * `EngineFacts.ProjectRoot` to the bundle's inputs and `EngineFacts.References` to the set step's context, `Facts.ReferencedConcepts` to what those resolve to), to the
 * config projections over the bundle's inputs (`TypeRules`, `Shapes`, `Tags`, `Scaffolds`, `Actors`,
 * `ConfigFile`, `UnknownLintKeys`, `OverrideSelectors`, `NonConcepts`, `EngineFacts.DeclaredReferences`) and to the
 * engine's clock (`Facts.Now`); a key it cannot resolve, a set-scope check that is implemented, or two checks with one id
 * is a defect here, not a check that silently never runs.
 *
 * @internal
 */
export const makeRunner = (env: RunnerEnv): Runner => {
	const { facts, documents } = env;

	const clock = facts.source<DateTime.Utc>("now", EPOCH);
	const diskRevision = facts.source<number>("diskRevision", 0);
	/**
	 * What a bundle-relative path of the root's takes in front to be relative to its project root: `""` when the two are
	 * one, or apart.
	 */
	const prefixOf = (projectRoot: string, root: string): string => insideOf(projectRoot, root) ?? "";
	/** The same, but `undefined` for a root that is not inside the project. */
	const insideOf = (projectRoot: string, root: string): string | undefined =>
		projectRoot === "" ? undefined : insidePrefix(Context.get(env.context, Path.Path), projectRoot, root);
	const configFacts = makeConfigFacts(facts, env.inputsOf, prefixOf);
	const references = facts.sourceFamily<ReferenceContext | undefined>("references", () => undefined, {
		equals: sameReferenceContext,
	});

	// What one document's cited references resolve against, one member per root and set of cited names: it reads the root's
	// context and keeps only the roots of those names, so a change to any other reference leaves it, and every check that
	// read it, where it was. Its members read nothing but the context, so releasing the root's context releases them.
	// A member lives until the root is released, one per distinct set of well-shaped names (declared or not) a document of
	// the root has cited. That grows only when a `full` event sees text that cites a new set, which is a handful in practice:
	// `untracked` never runs on an edit event and the language server switches it off, so keystrokes add none.
	const cited = facts.family<ReadonlyMap<string, ReferenceRoot>>(
		"citedReferences",
		(key) => {
			const split = key.indexOf("\0");
			const context = references.get(key.slice(0, split));
			const names = key.slice(split + 1) === "" ? [] : key.slice(split + 1).split(",");
			return (read) => {
				const held = read(context)?.references;
				const roots = new Map<string, ReferenceRoot>();
				for (const name of names) {
					const found = held?.get(name);
					if (found !== undefined) roots.set(name, found);
				}
				return roots;
			};
		},
		{ equals: sameCitedReferences },
	);

	const resolvers = new Map<
		FactKey<unknown>,
		(root: string, file: string | undefined) => Fact<unknown> | Source<unknown>
	>([
		[
			Facts.Document,
			(root, file) => {
				if (file === undefined) throw new Error("Facts.Document is read for a document-scope run");
				return documents.parsed(root, file);
			},
		],
		[
			Facts.Outline,
			(root, file) => {
				if (file === undefined) throw new Error("Facts.Outline is read for a document-scope run");
				return documents.outline(root, file);
			},
		],
		[
			Facts.OutlineShape,
			(root, file) => {
				if (file === undefined) throw new Error("Facts.OutlineShape is read for a document-scope run");
				return documents.outlineShape(root, file);
			},
		],
		[
			Facts.Prose,
			(root, file) => {
				if (file === undefined) throw new Error("Facts.Prose is read for a document-scope run");
				return documents.prose(root, file);
			},
		],
		[
			Facts.Markdown,
			(root, file) => {
				if (file === undefined) throw new Error("Facts.Markdown is read for a document-scope run");
				return documents.markdown(root, file);
			},
		],
		[
			Facts.Suppressions,
			(root, file) => {
				if (file === undefined) throw new Error("Facts.Suppressions is read for a document-scope run");
				return documents.suppressions(root, file);
			},
		],
		[
			Facts.MarkdownSettings,
			(root, file) => {
				if (file === undefined) throw new Error("Facts.MarkdownSettings is read for a document-scope run");
				return fileFacts.markdownSettings(root, file);
			},
		],
		[Facts.LinkTargets, (root) => documents.linkTargets(root)],
		[
			Facts.SupersededByTarget,
			(root, file) => {
				if (file === undefined) throw new Error("Facts.SupersededByTarget is read for a document-scope run");
				return documents.supersededBy(root, file);
			},
		],
		[Facts.Bundle, (root) => documents.bundle(root)],
		[Facts.Now, () => clock],
		[Facts.TypeRules, (root) => configFacts.typeRules(root)],
		[Facts.Shapes, (root) => configFacts.shapes(root)],
		[Facts.Style, (root) => configFacts.style(root)],
		[Facts.Tags, (root) => configFacts.tags(root)],
		[Facts.Scaffolds, (root) => configFacts.scaffolds(root)],
		[Facts.Actors, (root) => configFacts.actors(root)],
		[Facts.ConfigFile, (root) => configFacts.configFile(root)],
		[Facts.UnknownLintKeys, (root) => configFacts.unknownLintKeys(root)],
		[Facts.OverrideSelectors, (root) => configFacts.overrideSelectors(root)],
		[Facts.NonConcepts, (root) => configFacts.nonConcepts(root)],
		[Facts.Layout, (root) => documents.layout(root)],
		[Facts.DeclaredVersion, (root) => documents.declaredVersion(root)],
		[Facts.Walk, (root) => documents.walkFindings(root)],
		[EngineFacts.ProjectRoot, (root) => configFacts.projectRoot(root)],
		[EngineFacts.CitedScope, (root) => configFacts.citedScope(root)],
		[EngineFacts.References, (root) => references.get(root)],
		[Facts.ReferencedConcepts, (root) => referencedConcepts.source(root)],
		[EngineFacts.DeclaredReferences, (root) => configFacts.declaredReferences(root)],
		[
			EngineFacts.FileText,
			(root, file) => {
				if (file === undefined) throw new Error("EngineFacts.FileText is read for a document-scope run");
				return documents.text(root, file);
			},
		],
		[
			EngineFacts.CitedReferences,
			(root, file) => {
				if (file === undefined) throw new Error("EngineFacts.CitedReferences is read for a document-scope run");
				return cited.get(`${root}\0${citedNamesOf(valueIn(documents.parsed(root, file))?.concept).join(",")}`);
			},
		],
	]);

	/**
	 * Refuses a registry the runner cannot run: two checks under one id, a set-scope check that is implemented, or a read
	 * (a check's own or its refresh policy's) the engine cannot supply.
	 */
	const validateRegistry = (checks: ReadonlyArray<AnyCheck>): void => {
		const ids = new Set<string>();
		for (const check of checks) {
			if (ids.has(check.id)) throw new Error(`Two checks are registered under the id "${check.id}"`);
			ids.add(check.id);
			if (check.status !== "implemented") continue;
			if (check.scope === "set")
				throw new Error(`Check "${check.id}" has scope "set", which the engine does not run yet`);
			for (const [name, key] of Object.entries(check.reads)) {
				if (!resolvers.has(key))
					throw new Error(`Check "${check.id}" reads "${name}" (${key.name}), which the engine cannot supply`);
			}
			for (const [name, key] of Object.entries(
				check.refresh !== undefined && "reads" in check.refresh ? check.refresh.reads : {},
			)) {
				if (!resolvers.has(key))
					throw new Error(
						`Check "${check.id}" reads "${name}" (${key.name}) in its refresh policy, which the engine cannot supply`,
					);
				if (key.scope === "document" && check.scope !== "document")
					throw new Error(
						`Check "${check.id}" has scope "${check.scope}" and cannot read "${name}" (${key.name}), a document-scope fact, in its refresh policy`,
					);
			}
		}
	};
	validateRegistry(env.checks);

	/** The checks a root runs: the built-in ones and its profile's and plugins', and of those the implemented ones. */
	interface RootChecks {
		readonly all: ReadonlyArray<AnyCheck>;
		readonly active: ReadonlyArray<AnyCheck>;
		/** The place of each check id in `all`: the last tie-break of the diagnostics of one code and one scope key. */
		readonly order: ReadonlyMap<string, number>;
	}
	const rootChecks = (all: ReadonlyArray<AnyCheck>): RootChecks => ({
		all,
		active: all.filter((check) => check.status === "implemented"),
		order: new Map(all.map((check, at) => [check.id, at] as const)),
	});
	const builtin = rootChecks(env.checks);
	/** The checks the engine ships: any other check a root runs is its profile's or a plugin's. */
	const builtinChecks: ReadonlySet<AnyCheck> = new Set(env.checks);
	/** One registry per list of checks a profile and plugins add (a profile's own list is a constant), validated when it is first seen. */
	const registries = new WeakMap<ReadonlyArray<AnyCheck>, RootChecks>();
	/** The registry of each root whose project has markdown rules of its own, for the modules and the profile it was made from. */
	const withRules = new Map<
		string,
		{
			readonly own: ReadonlyArray<AnyCheck>;
			readonly modules: BundleInputs["ruleModules"];
			readonly prefix: string;
			readonly made: RootChecks;
		}
	>();
	const sameItems = (a: ReadonlyArray<AnyCheck>, b: ReadonlyArray<AnyCheck>): boolean =>
		a.length === b.length && a.every((check, at) => check === b[at]);
	const checksOf = (root: string): RootChecks => {
		const inputs = facts.current(env.inputsOf(root));
		const own = Option.isSome(inputs) ? compositionOf(inputs.value).checks : [];
		if (Option.isSome(inputs) && rulesInForce(inputs.value.ruleModules).length > 0) {
			const { projectRoot, ruleModules: modules } = inputs.value;
			const prefix = prefixOf(projectRoot, root);
			const held = withRules.get(root);
			// A check is what a stored result is kept under, so one whose rules are the same stays the same.
			if (held !== undefined && sameItems(held.own, own) && held.prefix === prefix && sameRules(held.modules, modules))
				return held.made;
			const all = [
				...env.checks,
				...withoutDisabled([...own, ...ruleChecksOf(modules, projectRoot, prefix)], env.disabledChecks),
			];
			validateRegistry(all);
			const made = rootChecks(all);
			withRules.set(root, { own, modules, prefix, made });
			return made;
		}
		withRules.delete(root);
		if (own.length === 0) return builtin;
		const held = registries.get(own);
		if (held !== undefined) return held;
		const ownActive = withoutDisabled(own, env.disabledChecks);
		const all = [...env.checks, ...ownActive];
		// An id both lists hold, or a read the engine cannot supply, is a defect of the profile that lists the check.
		validateRegistry(all);
		const made = rootChecks(all);
		registries.set(own, made);
		return made;
	};
	const activeFor = (root: string): ReadonlyArray<AnyCheck> => checksOf(root).active;

	/**
	 * The outside-state services, built on first use: they need the engine's own `Git`, file system and `Path`, which a
	 * runner over a registry that requires no outside state is never asked for.
	 */
	let outsideHeld: Outside | undefined;
	const outside = (): Outside => {
		outsideHeld ??= makeOutside({
			facts,
			git: Context.get(env.context, Git),
			fileSystem: Context.get(env.context, FileSystem.FileSystem),
			saved: env.saved,
			digest: Context.get(env.context, Digest.Digest),
			path: Context.get(env.context, Path.Path),
			diskRevision,
		});
		return outsideHeld;
	};
	const referencedConcepts = makeReferencedConcepts({
		facts,
		documents,
		inputsOf: env.inputsOf,
		references,
		context: env.context,
		disk: () => outside().disk,
	});
	const requiresOf = (check: AnyCheck, state: OutsideState): boolean => check.requires?.includes(state) === true;
	/**
	 * Whether a check reads the outside state (git, disk): what a refresh request asks afresh besides an opaque check.
	 */
	const askedOutside = (check: AnyCheck): boolean =>
		requiresOf(check, "git") || requiresOf(check, "disk") || requiresOf(check, "secrets");
	/** A check that does not run on the `edit` tier: it keeps its last result through a keystroke. */
	const keptOnEdit = (check: AnyCheck): boolean =>
		check.kind === "opaque" || requiresOf(check, "git") || check.onEdit === "skip";

	const results = facts.sourceFamily<StoredResult | undefined>("result", () => undefined, { equals: identical });
	const severities = facts.family<CodeScope>("severity", (key) => {
		const root = rootOfKey(key);
		const code = fileOfKey(key);
		const inputs = env.inputsOf(root);
		// A code is validated where the family is read: only a configurable code has a severity (`severity.ts`). A plugin code's
		// value is its own `[lint.<namespace>]` key, so a namespace's edit moves only its codes' facts, and the checks that
		// read those. A plugin code with no setting reads the default its plugin declares, else it is an `error`.
		// The value is what every file's severity is read from, equal when it is rebuilt from the same tables. `Path` is asked
		// for only when an override gives a path something to match.
		return (read) =>
			Option.match(read(inputs), {
				onNone: (): CodeScope => ({ severity: "off", overrides: [], prefix: "" }),
				onSome: (held): CodeScope => {
					const { config, projectRoot, secretsPolicy } = held;
					const { severity, overrides } = configuredScope(
						config,
						code,
						declaredCodesFor(compositionOf(held), code),
					) ?? { severity: "error", overrides: [] };
					const own = { severity, overrides, prefix: overrides.length === 0 ? "" : prefixOf(projectRoot, root) };
					return code !== "secret-detected" || secretsPolicy === undefined
						? own
						: mountedSecretScope(secretsPolicy, insideOf(secretsPolicy.projectRoot, root), own);
				},
			});
	});

	const valueIn = <A>(node: Fact<A> | Source<A>): A =>
		node.kind === "source" ? facts.current(node) : facts.getOrThrow(node);

	const configurableCodesOf = (check: AnyCheck): ReadonlyArray<string> => check.codes.filter(isConfigurableCode);

	const scopeOf = (root: string, code: string): CodeScope | undefined =>
		isConfigurableCode(code) ? valueIn(severities.get(severityKey(root, code))) : undefined;

	const fileFacts = makeFileFacts(facts, {
		scopeOf: (root, code) => severities.get(severityKey(root, code)),
		markdownScope: configFacts.markdownScope,
		conceptPaths: documents.conceptPaths,
	});

	/**
	 * The severity of a code in one bundle-relative file, or its base one with no file (`undefined`, or the `""` of a
	 * finding about none); `undefined` for a code with no lint entry. Which files are concepts is read only for an override
	 * with `kinds`.
	 */
	const severityIn = (root: string, code: string, file: string | undefined): ResolvedSeverity | undefined => {
		const scoped = scopeOf(root, code);
		return scoped === undefined
			? undefined
			: severityAtFile(valueIn, scoped, () => documents.conceptPaths(root), file ?? "");
	};

	const offInEveryFile = (root: string, code: string): boolean => {
		const scoped = scopeOf(root, code);
		return scoped !== undefined && offEverywhere(scoped);
	};

	/**
	 * A check is off for a root when every code it may emit is `off` in every file; a code with no lint entry is never off.
	 */
	const disabled = (root: string, check: AnyCheck): boolean => check.codes.every((code) => offInEveryFile(root, code));

	/** Whether a severity of the check's depends on which files are concepts: an override of one of its codes has `kinds`. */
	const readsConceptPaths = (root: string, check: AnyCheck): boolean =>
		check.codes.some((code) => {
			const scoped = scopeOf(root, code);
			return scoped !== undefined && scopesOf(scoped).some(({ overrides }) => readsKinds(overrides));
		});

	/** The fact (or source, for the clock) a key reads for one scope key (every key was checked to resolve when the runner was built). */
	const factOf = (key: FactKey<unknown>, root: string, file: string | undefined): Fact<unknown> | Source<unknown> =>
		(resolvers.get(key) as (root: string, file: string | undefined) => Fact<unknown> | Source<unknown>)(root, file);

	/** The values of `reads` for one scope key. */
	const valuesOf = (reads: Readonly<Record<string, FactKey<unknown>>>, root: string, file: string | undefined) => {
		const values: Record<string, unknown> = {};
		for (const [name, key] of Object.entries(reads)) values[name] = valueIn(factOf(key, root, file));
		return values;
	};

	/**
	 * The nodes that decide the severities of what a check gives for one scope key, each under a name. A document run's are
	 * one fact for its document, and one for each file of `elsewhere`, so an edit of `[lint]` or `[overrides]` that leaves
	 * the levels there alone does not move them. A bundle run may name any file, so it has each code's whole scope, and
	 * which files are concepts when an override of one selects by kind.
	 */
	const levelNodesOf = (
		check: AnyCheck,
		root: string,
		file: string | undefined,
		elsewhere: ReadonlyArray<string>,
	): ReadonlyArray<readonly [name: string, node: Fact<unknown>]> => {
		const codes = configurableCodesOf(check);
		if (codes.length === 0) return [];
		if (file !== undefined)
			return [file, ...elsewhere].map((at) => [`levels:${at}`, fileFacts.levels(root, codes, at)] as const);
		const scopes = codes.map((code) => [`severity:${code}`, severities.get(severityKey(root, code))] as const);
		return readsConceptPaths(root, check) ? [...scopes, ["conceptPaths", documents.conceptPaths(root)]] : scopes;
	};

	/**
	 * The nodes a result for one scope key is made from, each under a name: the facts the check reads, what decides its
	 * severities ({@link levelNodesOf}) and the outside state it requires. The one list of them: a pair is listed under
	 * these nodes, so a move of any puts it in question, and a result is compared by their revisions.
	 */
	const nodesOf = (
		check: AnyCheck,
		root: string,
		file: string | undefined,
		elsewhere: ReadonlyArray<string>,
	): ReadonlyArray<readonly [name: string, node: Fact<unknown> | Source<unknown>]> => [
		...Object.entries(check.reads).map(([name, key]) => [`read:${name}`, factOf(key, root, file)] as const),
		...levelNodesOf(check, root, file, elsewhere),
		// The disk the check declared: the answers it read are as old as this revision. Git's revision is the run's to
		// note, since a run that asks git nothing depends on none.
		...(requiresOf(check, "disk") ? [["service:disk", diskRevision] as const] : []),
		// The scanners the root is scanned by: a config that changes the rules owes every document a run.
		...(env.secrets !== undefined && requiresOf(check, "secrets")
			? [["service:secrets", env.secrets.revision(root)] as const]
			: []),
	];

	/** The revision of each node. Each fact is computed first, so its revision is that of the value it holds now. */
	const revisionsIn = (
		nodes: ReadonlyArray<readonly [name: string, node: Fact<unknown> | Source<unknown>]>,
	): Map<string, number> =>
		new Map(
			nodes.map(([name, node]) => {
				valueIn(node);
				return [name, facts.revision(node)] as const;
			}),
		);

	/** The revisions a result for one scope key is made from, and what it is compared with. */
	const revisionsOf = (
		check: AnyCheck,
		root: string,
		file: string | undefined,
		elsewhere: ReadonlyArray<string>,
	): Map<string, number> => revisionsIn(nodesOf(check, root, file, elsewhere));

	/** The values a check reads and the revisions its result is made from, before it has named any other file. */
	const inputsOfRun = (check: AnyCheck, root: string, file: string | undefined) => {
		const values = valuesOf(check.reads, root, file);
		return { values, revisions: revisionsOf(check, root, file, []) };
	};

	/** What a policy's answer says: a bare boolean has no reason. Throws for one that is no answer, as the policy itself may. */
	const verdictOf = (answer: unknown): Verdict | undefined => {
		if (typeof answer === "boolean") return answer ? { refresh: true, reason: undefined } : undefined;
		if (refusedPromise(answer)) throw new Error("it answered a promise, not whether to refresh");
		const { _tag, reason }: { readonly _tag?: unknown; readonly reason?: unknown } = isRecord(answer) ? answer : {};
		if (_tag === "Reuse") return undefined;
		if (_tag === "Refresh") return { refresh: true, reason: typeof reason === "string" ? reason : undefined };
		throw new Error("it answered neither a boolean nor what Check.refresh or Check.reuse gives");
	};

	/**
	 * {@link describeThrown} for a check: one that is not built in is third-party code, so its text loses every absolute path,
	 * as the reason a plugin did not load does.
	 */
	const describeFailed = (check: AnyCheck, found: unknown, root: string): string => {
		const text = describeThrown(found, root);
		if (builtinChecks.has(check)) return text;
		const projectRoot = Option.match(facts.current(env.inputsOf(root)), {
			onNone: () => root,
			onSome: (inputs) => inputs.projectRoot,
		});
		return withoutPaths({ projectRoot, confineRoot: projectRoot }, [], text);
	};

	/**
	 * Asks a refresh policy whether the stored result needs to run again: `undefined` to keep it. A result made after
	 * `now` has no age and is owed. A policy that throws is not trusted to have kept it: the check runs again, with the
	 * failure as the reason and as a diagnostic of the new result.
	 */
	const ask = (
		check: AnyCheck,
		policy: RefreshPolicy,
		root: string,
		file: string | undefined,
		stored: StoredResult,
		now: DateTime.Utc,
	): Verdict | undefined => {
		if (DateTime.isLessThan(now, stored.ranAt)) return { refresh: true, reason: "the clock is behind the last run" };
		const age = DateTime.distance(stored.ranAt, now);
		if ("maxAge" in policy) {
			return Duration.isGreaterThanOrEqualTo(age, policy.maxAge)
				? { refresh: true, reason: "maxAge elapsed" }
				: undefined;
		}
		try {
			return verdictOf(
				policy.check({
					age,
					now,
					values: valuesOf(policy.reads, root, file) as Parameters<typeof policy.check>[0]["values"],
				}),
			);
		} catch (cause) {
			const failure = describeFailed(check, cause, root);
			return { refresh: true, reason: `refresh policy failed: ${failure}`, failure };
		}
	};

	/**
	 * One check for one scope key of a root: the unit `due` decides on. A pair is owed a run when it has no result or the
	 * revisions its result was made from no longer hold.
	 */
	interface Pair {
		readonly table: RootTable;
		readonly check: AnyCheck;
		/** The place of the check among the root's implemented checks: the first key of a due list. */
		readonly at: number;
		readonly file: string | undefined;
		/** The key of its result in the `result` family. */
		readonly key: string;
		/** The `elsewhere` of the result it is listed for. */
		elsewhere: ReadonlyArray<string>;
		/** The ids of the nodes its result is made from, as they stand in `readers`. */
		ids: ReadonlyArray<string>;
	}

	/** A diagnostic with what the order of a report needs. */
	interface Placed {
		readonly diagnostic: Diagnostic;
		readonly file: string;
		readonly check: number;
		readonly rank: number;
	}

	/** One of a stored result's diagnostics. */
	interface Entry extends Placed {
		readonly stored: StoredResult;
	}

	/**
	 * What the runner holds for one root besides the results themselves: the pairs it owes runs for, which of them an event
	 * may owe a run for, the results it stored, and the report assembled from them.
	 */
	interface RootTable {
		readonly root: string;
		/** The registry the pairs were made for, and the files they were made over; `undefined` until a call syncs them. */
		checks: RootChecks | undefined;
		files: ReadonlyArray<string> | undefined;
		/** The files that hold a parse: the scope keys of a document-scope check. */
		scoped: ReadonlySet<string>;
		/** The place of each file in `files`: the second key of a due list. */
		places: ReadonlyMap<string, number>;
		/** The pair of every check that is not off, for every scope key, by result key. */
		pairs: Map<string, Pair>;
		/**
		 * The pairs of the checks an `edit` event runs whose result may not be current: new, or one of the nodes it is made
		 * from moved since it was last found current. A pair that is not here has a result that is current, so an `edit`
		 * event asks about these and no others.
		 */
		dirty: Set<Pair>;
		/** `pairs` in the order of a due list, made when a `full` event asks. */
		ordered: ReadonlyArray<Pair> | undefined;
		/** Files whose parse moved since the pairs were last synced, and whether a severity did. */
		parsesMoved: Set<string>;
		severityMoved: boolean;
		/** The ids this table put in `parseWatch` and `severityWatch`. */
		watched: ReadonlyArray<string>;
		/** The ids pairs were taken off since the last sweep: a fact for one file among them that has no reader left goes. */
		loose: Set<string>;
		/** The results this runner made for the root, by key: the root's members of the `result` family. */
		stored: Map<string, Source<StoredResult | undefined>>;
		/** The report: each stored result's entries, all of them in report order, and the diagnostics of that. */
		report: {
			checks: RootChecks | undefined;
			changed: Set<string>;
			byResult: Map<string, ReadonlyArray<Entry>>;
			sorted: ReadonlyArray<Entry> | undefined;
			output: ReadonlyArray<Diagnostic> | undefined;
		};
	}

	const tables = new Map<string, RootTable>();
	const tableOf = (root: string): RootTable => {
		const held = tables.get(root);
		if (held !== undefined) return held;
		const made: RootTable = {
			root,
			checks: undefined,
			files: undefined,
			scoped: new Set(),
			places: new Map(),
			pairs: new Map(),
			dirty: new Set(),
			ordered: undefined,
			parsesMoved: new Set(),
			severityMoved: false,
			watched: [],
			loose: new Set(),
			stored: new Map(),
			report: { checks: undefined, changed: new Set(), byResult: new Map(), sorted: undefined, output: undefined },
		};
		tables.set(root, made);
		return made;
	};

	/**
	 * What a move of a node puts in question, by the node's id. The graph's watch tells the runner what moved; these say
	 * what that means: the pairs made from it, the file a parse is of, the table a severity belongs to, the result stored.
	 */
	const readers = new Map<string, Set<Pair>>();
	const parseWatch = new Map<string, { readonly table: RootTable; readonly file: string }>();
	const severityWatch = new Map<string, RootTable>();
	const resultWatch = new Map<string, { readonly table: RootTable; readonly key: string }>();
	const watch = facts.watch();
	let examined = 0;

	/** Takes what moved in the graph since the last call and puts it where it matters. */
	const route = (): void => {
		for (const id of watch.take()) {
			const made = readers.get(id);
			if (made !== undefined) {
				for (const pair of made) if (!keptOnEdit(pair.check)) pair.table.dirty.add(pair);
			}
			const parse = parseWatch.get(id);
			if (parse !== undefined) parse.table.parsesMoved.add(parse.file);
			const severity = severityWatch.get(id);
			if (severity !== undefined) severity.severityMoved = true;
			const result = resultWatch.get(id);
			if (result !== undefined) result.table.report.changed.add(result.key);
		}
	};

	/** The ids of the nodes a result for the pair is made from. */
	const idsOf = ({ check, table: { root }, file, elsewhere }: Pair): ReadonlyArray<string> => {
		const ids = nodesOf(check, root, file, elsewhere).map(([, node]) => FactGraph.nodeId(node));
		// What a document cites is a member of a family named by the parse, so a new parse may name another node.
		if (file !== undefined && readsCited(check)) ids.push(FactGraph.nodeId(documents.parsed(root, file)));
		return ids;
	};
	const readsCited = (check: AnyCheck): boolean => Object.values(check.reads).includes(EngineFacts.CitedReferences);

	const enlist = (pair: Pair, ids: ReadonlyArray<string>): void => {
		pair.ids = ids;
		for (const id of ids) {
			const held = readers.get(id);
			if (held === undefined) readers.set(id, new Set([pair]));
			else held.add(pair);
		}
	};
	const delist = (pair: Pair): void => {
		for (const id of pair.ids) {
			const held = readers.get(id);
			held?.delete(pair);
			if (held?.size === 0) {
				readers.delete(id);
				pair.table.loose.add(id);
			}
		}
		pair.ids = [];
	};
	/** Lists the pair under the nodes its result is made from now; whether they are other nodes than it was listed under. */
	const relist = (pair: Pair): boolean => {
		const ids = idsOf(pair);
		if (ids.length === pair.ids.length && ids.every((id, at) => id === pair.ids[at])) return false;
		delist(pair);
		enlist(pair, ids);
		return true;
	};
	/**
	 * Drops the root's facts for one file that no pair is made from. Only one made since the last sweep, or that a pair was
	 * taken off, can be such. It comes where every pair is listed under what its stored result was made from: at the end of
	 * `due` and of `settle`, never between a run and the commit of its result.
	 */
	const sweep = (table: RootTable): void => {
		fileFacts.sweep(table.root, (id) => readers.has(id), table.loose);
		table.loose.clear();
	};

	/** Drops one stored result: the member leaves the family and the report loses its entries. */
	const dropResult = (table: RootTable, key: string): void => {
		const source = table.stored.get(key);
		if (source === undefined) return;
		examined++;
		resultWatch.delete(FactGraph.nodeId(source));
		table.stored.delete(key);
		table.report.changed.add(key);
		results.remove(key);
	};

	const sameFiles = (a: ReadonlyArray<string> | undefined, b: ReadonlyArray<string>): boolean =>
		a !== undefined && a.length === b.length && a.every((file, at) => file === b[at]);

	/**
	 * Makes the table's pairs what the registry, the files and the severities say: one for each check that is not off and
	 * each scope key. A pair that stays keeps its place in `dirty`, unless a severity that moved makes its result from other
	 * nodes (an override with `kinds` came or went), which puts it in question; a new one is in it, and a pair that goes
	 * takes its result with it, which is what pruning is.
	 */
	const reconcile = (table: RootTable, rc: RootChecks, files: ReadonlyArray<string>): void => {
		const { root } = table;
		const kept = table.checks === rc ? table.pairs : new Map<string, Pair>();
		if (kept !== table.pairs) {
			for (const pair of table.pairs.values()) delist(pair);
			table.dirty.clear();
		}
		for (const id of table.watched) {
			parseWatch.delete(id);
			severityWatch.delete(id);
		}
		const watched: Array<string> = [];
		const scoped = new Set<string>();
		for (const file of files) {
			if (!file.endsWith(".md")) continue;
			const parse = documents.parsed(root, file);
			if (valueIn(parse) !== undefined) scoped.add(file);
			const id = FactGraph.nodeId(parse);
			parseWatch.set(id, { table, file });
			watched.push(id);
		}
		const wanted = new Map<string, Pair>();
		rc.active.forEach((check, at) => {
			for (const code of configurableCodesOf(check)) {
				const id = FactGraph.nodeId(severities.get(severityKey(root, code)));
				severityWatch.set(id, table);
				watched.push(id);
			}
			if (disabled(root, check)) return;
			for (const file of check.scope === "document" ? scoped : [undefined]) {
				const key = resultKey(check.id, root, file);
				let pair = kept.get(key);
				if (pair === undefined) {
					// A registry that changed makes every pair again, over results that may still hold.
					const elsewhere = Option.getOrUndefined(results.current(key))?.elsewhere ?? [];
					pair = { table, check, at, file, key, elsewhere, ids: [] };
					enlist(pair, idsOf(pair));
					if (!keptOnEdit(check)) table.dirty.add(pair);
				} else if (relist(pair) && !keptOnEdit(check)) table.dirty.add(pair);
				wanted.set(key, pair);
			}
		});
		for (const [key, pair] of table.pairs) {
			if (wanted.get(key) === pair) continue;
			delist(pair);
			table.dirty.delete(pair);
		}
		for (const key of [...table.stored.keys()]) if (!wanted.has(key)) dropResult(table, key);
		// A registry that goes takes with it the severity facts of the codes only it held: nothing reads them any more.
		if (table.checks !== undefined && table.checks !== rc) {
			const kept = new Set(rc.all.flatMap(configurableCodesOf));
			for (const check of table.checks.all)
				for (const code of configurableCodesOf(check)) if (!kept.has(code)) severities.remove(severityKey(root, code));
		}
		table.checks = rc;
		table.files = files;
		table.scoped = scoped;
		table.places = new Map(files.map((file, at) => [file, at] as const));
		table.pairs = wanted;
		table.ordered = undefined;
		table.watched = watched;
	};

	/**
	 * Brings the root's pairs up to date with what moved: the registry, the files, the severity of a code, or whether a file
	 * still holds a parse. Anything else leaves the pairs as they are, so an event that moves none of those costs what moved.
	 */
	const sync = (root: string, files: ReadonlyArray<string>): RootTable => {
		const table = tableOf(root);
		route();
		const rc = checksOf(root);
		let changed =
			table.checks !== rc || (table.files !== files && !sameFiles(table.files, files)) || table.severityMoved;
		if (!changed) {
			for (const file of table.parsesMoved) {
				if ((valueIn(documents.parsed(root, file)) !== undefined) !== table.scoped.has(file)) changed = true;
			}
		}
		table.parsesMoved.clear();
		table.severityMoved = false;
		if (changed) reconcile(table, rc, files);
		else table.files = files;
		return table;
	};

	const byDue = (table: RootTable) => (a: Pair, b: Pair) =>
		a.at - b.at ||
		(a.file === undefined || b.file === undefined
			? 0
			: (table.places.get(a.file) ?? 0) - (table.places.get(b.file) ?? 0));

	/**
	 * Makes a pair's ids what its stored result was made from, for what can name another node without one of them moving:
	 * the references the document cites, and the other files the result's findings are about.
	 */
	const retarget = (pair: Pair, stored: StoredResult | undefined): void => {
		if (pair.file === undefined) return;
		const elsewhere = stored?.elsewhere ?? [];
		if (!readsCited(pair.check) && elsewhere.length === 0 && pair.elsewhere.length === 0) return;
		pair.elsewhere = elsewhere;
		relist(pair);
	};

	/** Whether a run is owed for one scope key, and for what beyond its reads moving, or `undefined` to keep the result. */
	const verdict = (
		pair: Pair,
		event: { readonly now: DateTime.Utc; readonly refresh: boolean; readonly full: boolean },
	): Verdict | undefined => {
		const { check, file } = pair;
		const root = pair.table.root;
		// A refresh request asks what a check cannot see again: an opaque check, and a memoized one that reads the outside state.
		if (event.refresh && (check.kind === "opaque" || askedOutside(check)))
			return { refresh: true, reason: "refresh requested" };
		// Asking whether a result exists must not make one: a member is created only where a run records its result.
		const stored = Option.getOrUndefined(results.current(pair.key));
		examined++;
		retarget(pair, stored);
		if (
			stored === undefined ||
			stored.check !== check ||
			!sameRevisions(stored.revisions, revisionsOf(check, root, file, stored.elsewhere))
		)
			return OWED;
		// What the run asked of git was made at a revision: it is owed again when the repository's has moved (or was not read).
		if (stored.gitRevision !== undefined && stored.gitRevision !== outsideHeld?.peek(root)) return OWED;
		// A failed run is not one worth keeping past the event that made it: the next `full` event asks again, a keystroke
		// does not.
		if (stored.failed && event.full) return OWED;
		if (check.kind === "memoized") return undefined;
		// An opaque check with no policy runs on every `full` event.
		const answer = check.refresh === undefined ? OWED : ask(check, check.refresh, root, file, stored, event.now);
		// A result that carries a policy failure is not one worth keeping, whatever the policy answers now.
		return answer === undefined && stored.policyFailed ? OWED : answer;
	};

	const due: Runner["due"] = (root, tier, files, request) => {
		// A refresh request is for a `full` event: an `edit` event asks the outside state of no check, and runs no opaque
		// one.
		const event = { ...request, refresh: request.refresh && tier === "full", full: tier === "full" };
		const table = sync(root, files);
		const owed: Array<DueRun> = [];
		// An `edit` event asks only about the pairs whose result may not be current; a `full` event asks about every pair.
		if (tier === "full") table.ordered ??= [...table.pairs.values()].toSorted(byDue(table));
		const asked = tier === "edit" ? [...table.dirty].toSorted(byDue(table)) : (table.ordered ?? []);
		for (const pair of asked) {
			const found = verdict(pair, event);
			if (found === undefined) table.dirty.delete(pair);
			else owed.push({ check: pair.check, root, file: pair.file, failure: undefined, ...found });
		}
		sweep(table);
		return owed;
	};

	/**
	 * The diagnostics a run gave, each at the severity its code has in the file it names, an `off` one dropped. A finding of
	 * a writing style may keep its rule's own ({@link findingSeverity}): its check reads the style, so it runs again when
	 * that moves.
	 */
	const atConfiguredSeverity = (root: string, given: ReadonlyArray<Diagnostic>): ReadonlyArray<Diagnostic> =>
		given.flatMap((entry) => {
			const configured = severityIn(root, entry.code, entry.file);
			if (configured === undefined) return [entry];
			const resolved = findingSeverity(entry.code, entry.severity, configured, () => valueIn(configFacts.style(root)));
			if (resolved === "off") return [];
			return [resolved === entry.severity ? entry : Diagnostic.make({ ...entry, severity: resolved })];
		});

	/**
	 * The text of a finding of `check` as a report carries it. A check that is not built in is a plugin's, third-party
	 * code: what it says (a message it returned, the text of its failure) is one plain line, so no front end meets an
	 * escape sequence, a bidi control or a line break of a plugin's, whichever bundle the check ran over. It is cleaned
	 * and never cut: the messages of okfit's own plugin end in their remediation, and a bound belongs to the front end that
	 * prints the line. A built-in check's text stays as it was written: one that quotes a document cleans what it quotes.
	 */
	const plain = (check: AnyCheck, text: string): string => (builtinChecks.has(check) ? text : plainLine(text));

	/** The text of one Markdown file as the graph holds it; `undefined` for any other file, and one whose read was refused. */
	const textOf = (root: string, file: string): string | undefined => {
		if (!file.endsWith(".md") || documents.files(root)?.has(file) !== true) return undefined;
		const entry = facts.current(documents.text(root, file));
		return "text" in entry ? entry.text : undefined;
	};

	/**
	 * A finding of `check` as a report carries it. A plugin's check is third-party code, so its message and its fix's title
	 * are plain lines ({@link plain}), the text its fix writes keeps its lines and loses what a reader cannot see, and a fix
	 * that is malformed or does not fit the text of the file it names (`text`) is dropped and the finding kept. The markdown
	 * group is composed under the markdown rules' own policy, so no other check's fix is in it.
	 */
	const reported = (check: AnyCheck, entry: Diagnostic, text: (file: string) => string | undefined): Diagnostic => {
		if (builtinChecks.has(check)) return entry;
		const message = plain(check, entry.message);
		if (message === entry.message && !("fix" in entry)) return entry;
		const { fix, ...rest } = entry;
		const title = plain(check, fix?.title ?? "");
		const held = text(entry.file);
		if (fix === undefined || title === "" || held === undefined || !DiagnosticFix.fits(fix, held))
			return Diagnostic.make({ ...rest, message });
		return Diagnostic.make({
			...rest,
			message,
			fix: DiagnosticFix.make({
				title,
				edits: fix.edits.map((edit) => MarkdownEdit.make({ ...edit, content: UntrustedText.block(edit.content) })),
				safe: fix.safe,
				...(fix.group === undefined || fix.group === MarkdownFixes.group ? {} : { group: fix.group }),
			}),
		});
	};

	/** The findings {@link aboutCheck} made, which no comment suppresses. */
	const aboutChecks = new WeakSet<Diagnostic>();

	/**
	 * An error finding about the check itself, under the first of its codes that is not `off` in `file`, at that code's
	 * severity there (`error` for a code that has no lint entry, or when every one is `off`). A bundle check whose codes are
	 * off in `[lint]` and on only through an override is the last case: its failure is about no file, where they are off,
	 * and hiding a check that failed is worse than an error nobody set.
	 */
	const aboutCheck = (check: AnyCheck, root: string, file: string | undefined, text: string): Diagnostic => {
		// Every message about a check passes the root scrub here, whatever built it: a file a check named, a code it gave,
		// a value it failed with. A text scrubbed already reads the same.
		const message = plain(check, scrubText(text, { paths: [[root, "<bundle>"]] }));
		const code =
			check.codes.find((candidate) => severityIn(root, candidate, file) !== "off") ?? (check.codes[0] as string);
		const resolved = severityIn(root, code, file);
		const made = Diagnostic.make({
			file: file ?? "",
			code: code as Diagnostic["code"],
			severity: resolved === undefined || resolved === "off" ? "error" : resolved,
			message,
		});
		aboutChecks.add(made);
		return made;
	};

	/**
	 * What a successful run gave: the diagnostics of the codes the check declared, each at its configured severity, and
	 * one failure naming the check when it gave one of a code it did not declare, with the other files a document run's
	 * findings were about. A plugin's check that names a file that is no place in the bundle (absolute, climbing out, with a backslash or a hidden character) gives that one
	 * failure and nothing else: a front end opens the file a finding names.
	 */
	const admit = (
		check: AnyCheck,
		root: string,
		file: string | undefined,
		given: ReadonlyArray<Diagnostic>,
		text: (file: string) => string | undefined = (name) => textOf(root, name),
	): Pick<StoredResult, "diagnostics" | "elsewhere"> => {
		const outside = builtinChecks.has(check)
			? undefined
			: given.find((entry) => entry.file !== "" && Plugin.bundlePathProblem(entry.file) !== undefined);
		if (outside !== undefined) {
			const text = `check "${check.id}" gave a diagnostic for a file that is no place in the bundle: ${JSON.stringify(outside.file)}`;
			return { diagnostics: [aboutCheck(check, root, file, text)], elsewhere: [] };
		}
		const declared = new Set<string>(check.codes);
		const stray = [...new Set(given.filter((entry) => !declared.has(entry.code)).map((entry) => entry.code))];
		const own = given.filter((entry) => declared.has(entry.code));
		const kept = atConfiguredSeverity(
			root,
			own.map((entry) => reported(check, entry, text)),
		);
		const named = new Set(file === undefined ? [] : own.map((entry) => entry.file));
		named.delete(file ?? "");
		const diagnostics =
			stray.length === 0
				? kept
				: [
						...kept,
						aboutCheck(
							check,
							root,
							file,
							`check "${check.id}" gave a diagnostic with a code it did not declare: ${stray.join(", ")}`,
						),
					];
		return { diagnostics, elsewhere: [...named] };
	};

	/** The revision of a file's parse, computed first so it is the revision of the text as it is now. */
	const parseRevision = (root: string, file: string): number => {
		const parse = documents.parsed(root, file);
		valueIn(parse);
		return facts.revision(parse);
	};

	/** The revision of the parse of each file a diagnostic names, for the files the bundle holds. */
	const parsesOf = (root: string, given: ReadonlyArray<Diagnostic>): ReadonlyMap<string, number> => {
		const known = documents.files(root);
		const revisions = new Map<string, number>();
		for (const { file } of given) {
			if (revisions.has(file) || !file.endsWith(".md") || known?.has(file) !== true) continue;
			revisions.set(file, parseRevision(root, file));
		}
		return revisions;
	};

	/**
	 * What `check.run` receives. A memoized check's input has no `now` at the type level, and none at run time either:
	 * its result is reused until a fact it read moves, so a clock it took from the event would go stale. An opaque check
	 * gets the clock of the event that owes the run.
	 */
	const inputOf = (check: AnyCheck, input: MemoizedInput<CheckReads>, now: DateTime.Utc): OpaqueInput<CheckReads> =>
		check.kind === "opaque" ? { ...input, now } : (input as OpaqueInput<CheckReads>);

	/**
	 * One run of `check` as an Effect that gives judged diagnostics. `run` is the check's own code: it may throw, return
	 * something that is no Effect, or succeed with something that is no list of diagnostics. Each is the check's failure.
	 *
	 * A check's requirements are `any` in a registry; the caller provides the engine's context, which serves what one may need.
	 */
	const runOf = (
		check: AnyCheck,
		input: MemoizedInput<CheckReads>,
		now: DateTime.Utc,
	): Effect.Effect<ReadonlyArray<Diagnostic>, unknown, EngineServices> =>
		Effect.suspend((): Effect.Effect<unknown, unknown, EngineServices> => {
			const made: unknown = check.run(inputOf(check, input, now));
			if (Effect.isEffect(made)) return made as Effect.Effect<unknown, unknown, EngineServices>;
			return Effect.fail(
				refusedPromise(made) ? "its run returned a promise, not an Effect" : "its run did not return an Effect",
			);
		}).pipe(
			Effect.flatMap((value) => {
				const given = judgeResult(value, !builtinChecks.has(check));
				return "problem" in given ? Effect.fail(given.problem) : Effect.succeed(given.diagnostics);
			}),
		);

	/** The member of the `result` family for a key, made if need be, and noted as one of the root's results. */
	const track = (root: string, key: string): Source<StoredResult | undefined> => {
		const table = tableOf(root);
		const held = table.stored.get(key);
		if (held !== undefined) return held;
		const source = results.get(key);
		table.stored.set(key, source);
		resultWatch.set(FactGraph.nodeId(source), { table, key });
		return source;
	};

	/**
	 * Lists the pairs of `runs` under what their stored results were made from, and takes those whose result is current out
	 * of `dirty`: a result that holds is not in question. It reads the result as the graph holds it, so a run whose changes
	 * were never committed leaves its pair where it was.
	 */
	const settle = (runs: ReadonlyArray<DueRun>): void => {
		for (const { check, root, file } of runs) {
			const key = resultKey(check.id, root, file);
			const table = tables.get(root);
			const pair = table?.pairs.get(key);
			const stored = Option.getOrUndefined(results.current(key));
			if (table === undefined || pair === undefined || stored === undefined) continue;
			retarget(pair, stored);
			if (table.dirty.has(pair) && sameRevisions(stored.revisions, revisionsOf(check, root, file, stored.elsewhere)))
				table.dirty.delete(pair);
		}
		// After every pair is listed: a file one result no longer names may be one the next does.
		for (const root of new Set(runs.map((run) => run.root))) {
			const table = tables.get(root);
			if (table !== undefined) sweep(table);
		}
	};

	const execute = (
		owed: DueRun,
		now: DateTime.Utc,
		under: UnderTrust,
	): Effect.Effect<Change, RepositoryConfigRefusedError> =>
		Effect.gen(function* () {
			const { check, root, file, reason, failure } = owed;
			const { values, revisions } = inputsOfRun(check, root, file);
			// The codes no finding of this run may have: a document run's at its file, a bundle run's in every file.
			const off = new Set(
				check.codes.filter((code) =>
					file === undefined ? offInEveryFile(root, code) : severityIn(root, code, file) === "off",
				),
			);
			const key = resultKey(check.id, root, file);
			// Nothing to say about this file: the empty result is as good as a run's until one of the revisions moves.
			if (file !== undefined && check.codes.every((code) => off.has(code))) {
				return FactGraph.set(track(root, key), {
					check,
					elsewhere: [],
					diagnostics: [],
					revisions,
					ranAt: now,
					gitRevision: undefined,
					reason,
					policyFailed: false,
					failed: false,
					fileRevisions: new Map(),
				});
			}
			const usage: GitUsage = { revision: undefined };
			// The outside state is served per root, and only to a check that declared it; the revision of git's answers is noted
			// in `usage` and stored beside the result.
			// The bundle's trust is applied inside the captured services: provided context merges, and a trust the engine
			// captured when it was built would otherwise override the one its repository is granted.
			const served = runOf(check, { root, file, values, off }, now).pipe(under, Effect.provideContext(env.context));
			const withGit = requiresOf(check, "git")
				? Effect.provideService(served, GitFacts, outside().gitFor(root, usage))
				: served;
			const withDisk = requiresOf(check, "disk") ? Effect.provideService(withGit, DiskFacts, outside().disk) : withGit;
			const running =
				env.secrets !== undefined && requiresOf(check, "secrets")
					? Effect.provideService(withDisk, SecretFacts, env.secrets.factsFor(root))
					: withDisk;
			// The span ends with the run's own exit, so a typed failure and a defect read as such to a trace, and the cause
			// is logged: the result below keeps only a message. A trust refusal or an interruption is neither a bug in a
			// check.
			const attempt = running.pipe(
				Effect.tapCause((cause) =>
					Cause.hasInterruptsOnly(cause) || refusalOf(cause) !== undefined
						? Effect.void
						: Effect.logWarning(`check "${check.id}" failed`, cause),
				),
				// Ids and roles only: the root and the file are paths, which no span of the engine carries.
				Effect.withSpan("Check.run", {
					attributes: {
						"okfit.check.id": check.id,
						"okfit.check.scope": check.scope,
						"okfit.check.refresh": owed.refresh,
					},
				}),
			);
			const exit = yield* Effect.exit(attempt);
			let diagnostics: ReadonlyArray<Diagnostic>;
			let elsewhere: ReadonlyArray<string> = [];
			let failed = false;

			if (exit._tag === "Success") {
				({ diagnostics, elsewhere } = admit(check, root, file, exit.value));
				// Noted in the same turn as the severities were read there. The levels at the document itself were noted
				// before the run, which was told what is `off`.
				if (file !== undefined && elsewhere.length > 0)
					for (const [name, at] of revisionsIn(levelNodesOf(check, root, file, elsewhere)))
						if (!revisions.has(name)) revisions.set(name, at);
			} else if (Cause.hasInterruptsOnly(exit.cause)) {
				return yield* Effect.interrupt;
			} else {
				// A refusal of the repository's git config guards what runs there: it is never a finding about the check.
				const refusal = refusalOf(exit.cause);
				if (refusal !== undefined) return yield* Effect.fail(refusal);
				const said = describeFailed(check, Cause.squash(exit.cause), root);
				diagnostics = [aboutCheck(check, root, file, checkFailureMessage(check.id, said))];
				failed = true;
			}
			// The check ran all the same; its result says its policy could not be asked, after the run's own findings.
			if (failure !== undefined)
				diagnostics = [
					...diagnostics,
					aboutCheck(check, root, file, `check "${check.id}" refresh policy failed: ${failure}`),
				];
			return FactGraph.set(track(root, key), {
				check,
				elsewhere,
				diagnostics,
				revisions,
				ranAt: now,
				gitRevision: usage.revision,
				reason,
				policyFailed: failure !== undefined,
				failed,
				fileRevisions: keptOnEdit(check) ? parsesOf(root, diagnostics) : new Map(),
			});
		});

	/**
	 * Whether the parse of `file` moved since an opaque result was made, or the file left the bundle: what the result
	 * says about it was read from other text.
	 */
	const movedSince = (root: string, stored: StoredResult, file: string): boolean => {
		const at = stored.fileRevisions.get(file);
		if (at === undefined) return false;
		return documents.files(root)?.has(file) !== true || parseRevision(root, file) !== at;
	};

	/** Whether a check that requires git can run for the root. */
	const needsGit = (root: string): boolean =>
		activeFor(root).some((check) => requiresOf(check, "git") && !disabled(root, check));

	/** Whether a check that requires the secret scanner can run for the root: with none, no config is read and no scanner made. */
	const needsSecrets = (root: string): boolean =>
		activeFor(root).some((check) => requiresOf(check, "secrets") && !disabled(root, check));

	/** Whether a check that can run for the root reads `key`: a fact nothing reads is not worked out. */
	const readsFact = (root: string, key: FactKey<unknown>): boolean =>
		activeFor(root).some(
			(check) =>
				[check.reads, check.refresh !== undefined && "reads" in check.refresh ? check.refresh.reads : {}].some(
					(reads) => Object.values(reads).includes(key),
				) && !disabled(root, check),
		);

	/**
	 * Whether a result stored for the root holds an answer of git, so the revision it was made at is worth reading now.
	 */
	const askedGit = (root: string): boolean => {
		const checks = activeFor(root);
		for (const [key, source] of tables.get(root)?.stored ?? []) {
			const check = checks.find((candidate) => candidate.id === partsOfKey(key).id);
			if (check === undefined || !requiresOf(check, "git") || disabled(root, check)) continue;
			if (facts.current(source)?.gitRevision !== undefined) return true;
		}
		return false;
	};

	/** One result's entries of a report, none for a result that is gone, empty or of a check the root no longer runs. */
	const entriesOf = (table: RootTable, rc: RootChecks, key: string): ReadonlyArray<Entry> | undefined => {
		const source = table.stored.get(key);
		const stored = source === undefined ? undefined : facts.current(source);
		if (stored === undefined) return undefined;
		const { id, file } = partsOfKey(key);
		// A result of a check the root no longer runs (its profile changed) is not the root's to report.
		const check = rc.order.get(id);
		if (check === undefined) return undefined;
		return stored.diagnostics.map((diagnostic) => ({
			diagnostic,
			file,
			check,
			rank: rankOf(diagnostic.code, id),
			stored,
		}));
	};

	const inReportOrder = (a: Placed, b: Placed): number =>
		a.rank - b.rank || (a.file === b.file ? 0 : a.file < b.file ? -1 : 1) || a.check - b.check;

	/**
	 * The root's report: each result that changed since the last one is read again, and the rest is as it was. The order is
	 * a function of each entry's code, file and check, so what is read again lands where a full sort would put it.
	 */
	const reportOf = (root: string): RootTable["report"] => {
		route();
		const table = tableOf(root);
		const rc = checksOf(root);
		const { report } = table;
		if (report.checks !== rc) {
			report.checks = rc;
			report.byResult.clear();
			for (const key of table.stored.keys()) report.changed.add(key);
		}
		for (const key of report.changed) {
			examined++;
			const entries = entriesOf(table, rc, key);
			if (entries === undefined) report.byResult.delete(key);
			else report.byResult.set(key, entries);
		}
		if (report.changed.size > 0 || report.sorted === undefined) {
			report.changed.clear();
			report.sorted = [...report.byResult.values()].flat().toSorted(inReportOrder);
			report.output = undefined;
		}
		return report;
	};

	/**
	 * Whether no comment can be called unused for a code of `check`, whatever the file: the check does not run here
	 * (planned, switched off by the front end, or a profile's whose code did not load), has not run yet for some document,
	 * failed for one, or asked git where there is no repository or no answer.
	 */
	const isUnsettled = (table: RootTable, check: AnyCheck): boolean => {
		if (check.status !== "implemented") return true;
		for (const pair of table.pairs.values()) {
			if (pair.check !== check) continue;
			const source = table.stored.get(pair.key);
			const stored = source === undefined ? undefined : facts.current(source);
			if (stored === undefined || stored.failed || isWithoutGit(stored.gitRevision)) return true;
		}
		return false;
	};

	/**
	 * What the comments of each of the root's files are judged by. `moved` says that a finding of a code was left out of a
	 * file's report, so no comment for it is called unused.
	 */
	const suppressionRules = (
		root: string,
		moved: (file: string, code: string) => boolean,
	): ((file: string) => SuppressionRules) => {
		const table = tableOf(root);
		const rc = checksOf(root);
		const inputs = Option.getOrUndefined(facts.current(env.inputsOf(root)));
		const composition = inputs === undefined ? NOTHING_COMPOSED : compositionOf(inputs);
		const noProfile = inputs === undefined || Option.isNone(inputs.profile);
		const named = inputs?.config.bundle?.profile;
		const codes = new Set<string>([
			...LintCode.literals,
			...CoreChecks.markdown.codes,
			...rulesInForce(inputs?.ruleModules).flatMap(({ rules }) => rules.map(({ code }) => code)),
			...qualifiedCodes(composition),
		]);
		const registered = new Set(rc.all.flatMap((check) => check.codes));
		// Asked of a check at most once, and only for a code some comment names in vain: it looks at every result of the check.
		const unsettled = new Map<AnyCheck, boolean>();
		const isJudged = (check: AnyCheck): boolean => {
			const held = unsettled.get(check) ?? isUnsettled(table, check);
			unsettled.set(check, held);
			return !held;
		};
		return (file) => ({
			codes,
			isOff: (code) => severityIn(root, code, file) === "off",
			isSettled: (code) => {
				// Core's codes with no check are the config's own, which are never about a document; a profile's is a code
				// whose check did not load.
				if (Plugin.isCode(code) && !registered.has(code)) return false;
				return !moved(file, code) && rc.all.every((check) => !check.codes.includes(code) || isJudged(check));
			},
			profileMissing: (noProfile && named !== undefined && named !== "none") || isIncomplete(composition),
			rulesMissing: missesRules(inputs?.ruleModules),
		});
	};

	/**
	 * The report with the comments of its files applied: `entries` without what a comment suppresses, and what the comments
	 * themselves earn, in report order. `withheld` is what an `edit` event leaves out: it was read from other text, so its
	 * places say nothing about which comment covers it, and no comment for its code is called unused in its file. A finding
	 * about a check itself (it failed) is never suppressed.
	 */
	const applyComments = (
		root: string,
		entries: ReadonlyArray<Entry>,
		withheld: ReadonlyArray<Entry>,
		comments: ReadonlyMap<string, ReadonlyArray<Suppression>>,
	): ReadonlyArray<Diagnostic> => {
		const rc = checksOf(root);
		const judge = rc.active.find((check) => check.id === CoreChecks.suppressions.id);
		const inFile = new Map<string, Array<Diagnostic>>();
		for (const { diagnostic } of entries) {
			if (!comments.has(diagnostic.file) || aboutChecks.has(diagnostic)) continue;
			const held = inFile.get(diagnostic.file);
			if (held === undefined) inFile.set(diagnostic.file, [diagnostic]);
			else held.push(diagnostic);
		}
		const moved = new Set(withheld.map(({ diagnostic }) => memberKey(diagnostic.file, diagnostic.code)));
		const rulesAt = suppressionRules(root, (file, code) => moved.has(memberKey(file, code)));

		const gone = new Set<Diagnostic>();
		const added: Array<Placed> = [];
		for (const [file, held] of comments) {
			const { suppressed, issues } = Suppressions.apply(held, inFile.get(file) ?? [], rulesAt(file));
			for (const diagnostic of suppressed) gone.add(diagnostic);
			if (judge === undefined) continue;
			const given = issues.map((issue) => Diagnostic.make({ file, severity: "warning", ...issue }));
			for (const diagnostic of atConfiguredSeverity(root, given))
				added.push({
					diagnostic,
					file,
					check: rc.order.get(judge.id) ?? 0,
					rank: rankOf(diagnostic.code, judge.id),
				});
		}
		const left: ReadonlyArray<Placed> =
			gone.size === 0 ? entries : entries.filter(({ diagnostic }) => !gone.has(diagnostic));
		return (added.length === 0 ? left : [...left, ...added].toSorted(inReportOrder)).map(
			({ diagnostic }) => diagnostic,
		);
	};

	/** The suppression comments of each of the root's files that has any. */
	const commentsOf = (root: string): ReadonlyMap<string, ReadonlyArray<Suppression>> => {
		const comments = new Map<string, ReadonlyArray<Suppression>>();
		for (const file of tableOf(root).scoped) {
			const held = valueIn(documents.suppressions(root, file));
			if (held.length > 0) comments.set(file, held);
		}
		return comments;
	};

	/** The keys an edit gives a new value, over the document as it would be: what `resolvers` answers from the graph. */
	const valuesOver = (root: string, file: string, text: string): ReadonlyMap<FactKey<unknown>, unknown> => {
		const over = documents.over(root, file, text);
		return new Map<FactKey<unknown>, unknown>([
			[Facts.Document, over.parsed],
			[Facts.Outline, over.outline],
			[Facts.OutlineShape, over.outline?.shape],
			[Facts.Prose, over.prose],
			[Facts.Markdown, over.markdown],
			[Facts.Suppressions, over.suppressions],
			[Facts.SupersededByTarget, over.supersededBy],
			[EngineFacts.FileText, { file, text }],
		]);
	};

	const fixesIn: Runner["fixesIn"] = (root, file, text) =>
		Effect.gen(function* () {
			// A fix is for a file the bundle loads and a write would take: nothing is written through a link.
			const standing = yield* Effect.option(classifyLink(root, file)).pipe(Effect.provideContext(env.context));
			if (Option.isNone(standing) || standing.value._tag !== "Confined") return [];
			if (documents.files(root)?.has(file) !== true || Option.isNone(facts.current(env.inputsOf(root)))) return [];
			const table = tableOf(root);
			const over = valuesOver(root, file, text);
			const found: Array<Diagnostic> = [];
			for (const check of activeFor(root)) {
				if (disabled(root, check) || check.scope !== "document" || keptOnEdit(check) || askedOutside(check)) continue;
				const off = new Set(check.codes.filter((code) => severityIn(root, code, file) === "off"));
				if (off.size === check.codes.length) continue;
				const values = Object.fromEntries(
					Object.entries(check.reads).map(([name, key]) => [
						name,
						over.has(key) ? over.get(key) : valueIn(factOf(key, root, file)),
					]),
				);
				const exit = yield* Effect.exit(
					runOf(check, { root, file, values, off }, EPOCH).pipe(Effect.provideContext(env.context)),
				);
				if (exit._tag === "Failure") {
					if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.interrupt;
					continue;
				}
				found.push(...admit(check, root, file, exit.value, (name) => (name === file ? text : undefined)).diagnostics);
			}
			// The rest was stored by a run over the file as the graph holds it, so its offsets are of no other text.
			if (textOf(root, file) === text) {
				for (const [key, source] of table.stored) {
					const stored = facts.current(source);
					if (stored === undefined || (stored.check.scope === "document" && !keptOnEdit(stored.check))) continue;
					if (!stored.diagnostics.some((entry) => entry.file === file && entry.fix !== undefined)) continue;
					const at = stored.check.scope === "document" ? partsOfKey(key).file : undefined;
					const holds = keptOnEdit(stored.check)
						? !movedSince(root, stored, file)
						: sameRevisions(stored.revisions, revisionsOf(stored.check, root, at, stored.elsewhere));
					if (holds) found.push(...stored.diagnostics);
				}
			}
			const own = found.filter((diagnostic) => diagnostic.file === file && diagnostic.fix !== undefined);
			const comments = over.get(Facts.Suppressions) as ReadonlyArray<Suppression>;
			if (own.length === 0 || comments.length === 0) return own;
			const { suppressed } = Suppressions.apply(comments, own, suppressionRules(root, () => false)(file));
			return own.filter((diagnostic) => !suppressed.has(diagnostic));
		});

	return {
		stats: () => ({
			examined,
			held: {
				readers: readers.size,
				parseWatch: parseWatch.size,
				severityWatch: severityWatch.size,
				resultWatch: resultWatch.size,
				severities: severities.keys().length,
				fileFacts: fileFacts.size(),
			},
		}),
		clock,
		diskRevision,
		disk: () => outside().disk,
		references,
		refreshServices: (root, tier, refresh = false) => {
			const services = Effect.suspend(() => {
				const secrets = needsSecrets(root) ? env.secrets?.refresh(root, tier) : undefined;
				const changes = secrets ?? Effect.succeed<ReadonlyArray<Change>>([]);
				if (tier !== "full") return changes;
				// A refresh request forgets what the outside state answered, for every check of the root that asks it.
				if (refresh && activeFor(root).some((check) => askedOutside(check) && !disabled(root, check)))
					outside().drop(root);
				if (!needsGit(root)) return changes;
				const services = outside();
				services.begin(root);
				return askedGit(root) ? Effect.andThen(services.revisionNow(root), changes) : changes;
			});
			// After the services: a refresh request has then forgotten what the disk answered before it.
			return Effect.flatMap(services, (changes) =>
				Effect.map(referencedConcepts.refresh(root, readsFact(root, Facts.ReferencedConcepts)), (more) => [
					...changes,
					...more,
				]),
			);
		},
		due,
		run: (runs, now, under = (self) => self) =>
			Effect.forEach(runs, (owed) => execute(owed, now, under), { concurrency: CONCURRENCY }),
		settle,
		diagnosticsOf: (root, tier) => {
			const report = reportOf(root);
			const sorted = report.sorted ?? [];
			const comments = commentsOf(root);
			// On the `edit` tier a result kept from before a keystroke withholds what it says about a file that keystroke changed.
			if (tier === "edit") {
				const withheld = new Set(sorted.filter((entry) => movedSince(root, entry.stored, entry.diagnostic.file)));
				const shown = withheld.size === 0 ? sorted : sorted.filter((entry) => !withheld.has(entry));
				return comments.size === 0
					? shown.map((entry) => entry.diagnostic)
					: applyComments(root, shown, [...withheld], comments);
			}
			if (comments.size > 0) return applyComments(root, sorted, [], comments);
			report.output ??= sorted.map((entry) => entry.diagnostic);
			return report.output;
		},
		fixesIn,
		prune: (root, files) => {
			sync(root, files);
		},
		secretsStatus: (root) => (needsSecrets(root) ? env.secrets?.status(root) : undefined),
		lastRuns: (root) => {
			const latest = new Map<string, { readonly ranAt: DateTime.Utc; readonly reason: string | undefined }>();
			for (const [key, source] of tables.get(root)?.stored ?? []) {
				const stored = facts.current(source);
				if (stored === undefined) continue;
				const { id } = partsOfKey(key);
				const held = latest.get(id);
				if (held === undefined || DateTime.isGreaterThan(stored.ranAt, held.ranAt))
					latest.set(id, { ranAt: stored.ranAt, reason: stored.reason });
			}
			return latest;
		},
		release: (root) => {
			const table = tables.get(root);
			// The severity facts of every code the root's registry names: its profile's and the engine's own.
			const registry = table === undefined ? env.checks : [...new Set([...env.checks, ...(table.checks?.all ?? [])])];
			if (table !== undefined) {
				for (const pair of table.pairs.values()) delist(pair);
				for (const id of table.watched) {
					parseWatch.delete(id);
					severityWatch.delete(id);
				}
				for (const key of [...table.stored.keys()]) dropResult(table, key);
				tables.delete(root);
			}
			// The facts for a file read the severity facts, and the root's concepts under a `kinds` override.
			fileFacts.release(root);
			configFacts.release(root);
			outsideHeld?.release(root);
			env.secrets?.release(root);
			references.remove(root);
			referencedConcepts.release(root);
			withRules.delete(root);
			for (const check of registry)
				for (const code of configurableCodesOf(check)) severities.remove(severityKey(root, code));
		},
	};
};
