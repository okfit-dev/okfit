import type { Change, Fact, Source } from "@effected/facts";
import { FactGraph } from "@effected/facts";
import { Git } from "@effected/git";
import type {
	AnyCheck,
	CheckReads,
	FactKey,
	FileSubject,
	LoadedBundle,
	MarkdownSettings,
	MemoizedInput,
	OpaqueInput,
	OutsideState,
	RefreshAnswer,
	RefreshPolicy,
	ResolvedSeverity,
	ScopedSeverity,
} from "@okfit/core";
import {
	ConceptId,
	Diagnostic,
	DiskFacts,
	Facts,
	GitFacts,
	OkfitConfig,
	Plugin,
	SecretFacts,
	selectsFile,
} from "@okfit/core";
import { Cause, Context, DateTime, Duration, Effect, FileSystem, Option, Path, Result } from "effect";
import { Digest } from "effect/crypto";
import { checkFailureMessage } from "../../src/checkFailure.js";
import { makeConfigFacts } from "../../src/checks/configFacts.js";
import { EngineFacts, citedNamesOf, sameCitedReferences, sameReferenceContext } from "../../src/checks/engineFacts.js";
import type { GitUsage, Outside } from "../../src/checks/outside.js";
import { makeOutside } from "../../src/checks/outside.js";
import { makeReferencedConcepts } from "../../src/checks/referencedConcepts.js";
import { rankOf, withoutDisabled } from "../../src/checks/registry.js";
import type { DueRun, Runner, RunnerEnv } from "../../src/checks/runner.js";
import type { ConfigurableCode } from "../../src/checks/severity.js";
import { isConfigurableCode } from "../../src/checks/severity.js";
import type { ReferenceRoot } from "../../src/config/set.js";
import type { BundleInputs } from "../../src/engine/events.js";
import { identical } from "../../src/engine/same.js";
import { fileOfKey, memberKey, rootOfKey } from "../../src/facts/keys.js";
import { scrubbedFailureText } from "../../src/failureText.js";
import { compositionOf } from "../../src/plugins/compose.js";
import { RepositoryConfigRefusedError } from "../../src/provenance/RepositoryGit.js";
import type { ReferenceContext } from "../../src/validate/references.js";

/**
 * The runner as it was before it decided due checks from the facts that moved: every check for every document is asked on
 * every event, and every stored result is walked to assemble the diagnostics. Kept as the oracle the fuzz test in
 * `checks/runnerOracle.test.ts` compares the real runner with. It is the old source, changed only to name the types it
 * shares with the real runner, to answer the `stats` the real one added, and to resolve a severity per file. That it does
 * by its own means: it asks the config afresh at each use, and holds the severity facts only for their revisions: one per
 * code for a bundle run, and one per code and file for a document run, since what it depends on is the levels at its
 * document and at each other file its findings name. It applies no suppression comment, so the fuzz writes none.
 */
/** Runs an effect under the git trust of one bundle's repository: `repositoryTrustFor`'s answer. */
type UnderTrust = <A, E, R>(self: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

/** What one run leaves: the diagnostics it gave, the revisions of everything it read, when it ran and why it was owed. */
interface StoredResult {
	/** Document results only: the other files (`""` for none) the run gave a finding about, reported or `off`. */
	readonly elsewhere: ReadonlyArray<string>;
	readonly diagnostics: ReadonlyArray<Diagnostic>;
	readonly revisions: ReadonlyMap<string, number>;
	readonly ranAt: DateTime.Utc;
	/** The git revision the run's first answer of git was made at; `undefined` when it asked git nothing. */
	readonly gitRevision: string | undefined;
	/** The reason of the refresh request or the policy's answer that owed the run; no report shows it yet. */
	readonly reason: string | undefined;
	/** Whether the run's refresh policy threw: the result then carries a diagnostic naming it, and the next full event reruns. */
	readonly policyFailed: boolean;
	/**
	 * Whether the run itself failed (a typed failure or a defect): the result then carries one diagnostic naming the check,
	 * and the next `full` event runs it again, so a failure that was transient (an `index.lock`, a timeout) does not outlive it.
	 */
	readonly failed: boolean;
	/**
	 * Opaque results only: the revision of each file's parse, for each file a diagnostic names, when the check ran. A file
	 * whose parse has moved since is one the check's diagnostics may no longer be right about.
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

/** What a throw or a typed failure of a check says, as one line of text. */
const describeThrown = (found: unknown): string =>
	found instanceof Error ? scrubbedFailureText(found) : String(found);

const describeCause = (cause: Cause.Cause<unknown>): string => describeThrown(Cause.squash(cause));

/** The refusal of the repository's git config a cause carries, if it does: a trust refusal, never a finding about a check. */
const refusalOf = (cause: Cause.Cause<unknown>): RepositoryConfigRefusedError | undefined => {
	const found = Cause.findErrorOption(cause);
	return Option.isSome(found) && found.value instanceof RepositoryConfigRefusedError ? found.value : undefined;
};

/**
 * Builds the runner over one fact graph. A check's `reads` keys resolve by identity to the documents' facts
 * (`Facts.Document` to the document's parse, `Facts.LinkTargets` to the bundle's link targets, `Facts.Bundle` to the
 * assembled bundle, `Facts.Layout`, `Facts.DeclaredVersion` and `Facts.Walk` to its projections, `EngineFacts.ProjectRoot` to the bundle's inputs and `EngineFacts.References` to the set step's context), to the config projections over the
 * bundle's inputs (`TypeRules`, `Shapes`, `Actors`, `ConfigFile`, `UnknownLintKeys`, `OverrideSelectors`, `NonConcepts`) and to the engine's clock (`Facts.Now`); a
 * key it cannot resolve, a set-scope check that is implemented, or two checks with one id is a defect here, not a check
 * that silently never runs.
 *
 * @internal
 */
export const makeScanRunner = (env: RunnerEnv): Runner => {
	const { facts, documents } = env;

	const clock = facts.source<DateTime.Utc>("now", EPOCH);
	const diskRevision = facts.source<number>("diskRevision", 0);
	/** What a bundle-relative path takes in front to be relative to the project root, by the text of the two roots. */
	const prefixOf = (projectRoot: string, root: string): string =>
		projectRoot !== "" && root.startsWith(`${projectRoot}/`) ? `${root.slice(projectRoot.length + 1)}/` : "";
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
				return markdownSettings.get(memberKey(root, file));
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

	/** The checks a root runs: the built-in ones and its profile's, and of those the implemented ones. */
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
	/** One registry per list of profile checks (a profile's list is a constant), validated when it is first seen. */
	const registries = new WeakMap<ReadonlyArray<AnyCheck>, RootChecks>();
	/** Every check the runner has run for any root: `release` drops the severity facts of each. */
	const seen = new Set<AnyCheck>(env.checks);
	const checksOf = (root: string): RootChecks => {
		const inputs = facts.current(env.inputsOf(root));
		const own = Option.isSome(inputs) ? compositionOf(inputs.value).checks : [];
		if (own.length === 0) return builtin;
		const held = registries.get(own);
		if (held !== undefined) return held;
		const ownActive = withoutDisabled(own, env.disabledChecks);
		const all = [...env.checks, ...ownActive];
		// An id both lists hold, or a read the engine cannot supply, is a defect of the profile that lists the check.
		validateRegistry(all);
		for (const check of ownActive) seen.add(check);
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
	/** Whether a check reads the outside state (git, disk): what a refresh request asks afresh besides an opaque check. */
	const askedOutside = (check: AnyCheck): boolean =>
		requiresOf(check, "git") || requiresOf(check, "disk") || requiresOf(check, "secrets");
	/** A check that does not run on the `edit` tier: it keeps its last result through a keystroke. */
	const keptOnEdit = (check: AnyCheck): boolean =>
		check.kind === "opaque" || requiresOf(check, "git") || check.onEdit === "skip";

	const results = facts.sourceFamily<StoredResult | undefined>("result", () => undefined, { equals: identical });
	/** What the config says of a code now, with the profile's default for a profile's code only. */
	const scopedNow = (inputs: BundleInputs, code: ConfigurableCode): ScopedSeverity =>
		OkfitConfig.scopedSeverityFor(inputs.config, code, declaredFor(inputs, code));
	const declaredFor = (inputs: BundleInputs, code: ConfigurableCode) =>
		Plugin.isCode(code) ? compositionOf(inputs).codes.get(code.slice(0, code.indexOf("/"))) : undefined;

	// Read for its revision and never for its value: it moves when what the config says of the code does.
	const severities = facts.family<unknown>("severity", (key) => {
		const code = fileOfKey(key);
		const inputs = env.inputsOf(rootOfKey(key));
		return (read) =>
			Option.match(read(inputs), {
				onNone: () => undefined,
				onSome: (held) => {
					if (!isConfigurableCode(code)) return undefined;
					const scoped = scopedNow(held, code);
					return { scoped, projectRoot: scoped.overrides.length === 0 ? "" : held.projectRoot };
				},
			});
	});

	/** One code's level at one file, by {@link severityOver} over the whole bundle: read for its revision too. */
	const fileLevels = facts.family<unknown>("fileLevel", (key) => {
		const root = rootOfKey(key);
		const [file = "", code = ""] = fileOfKey(key).split("\0");
		const inputs = env.inputsOf(root);
		const bundle = documents.bundle(root);
		return (read) => severityOver(root, code, file, Option.getOrUndefined(read(inputs)), read(bundle));
	});

	/**
	 * One file's markdown settings, by its own means: every override of the config in turn, and each setting set over the
	 * last. The fuzz writes flat settings, so nothing here merges a table within one.
	 */
	const markdownSettings = facts.family<MarkdownSettings>("markdownSettings", (key) => {
		const root = rootOfKey(key);
		const inputs = env.inputsOf(root);
		const bundle = documents.bundle(root);
		return (read) => {
			const held = Option.getOrUndefined(read(inputs));
			const loaded = read(bundle);
			const settings = new Map<string, Readonly<Record<string, unknown>>>();
			if (held === undefined) return settings;
			const set = (markdown: OkfitConfig["markdown"]) => {
				for (const [rule, own] of Object.entries(markdown?.rules ?? {}))
					settings.set(rule, { ...settings.get(rule), ...own });
			};
			set(held.config.markdown);
			const at = subjectOf(root, held.projectRoot, fileOfKey(key), loaded);
			const overrides = held.config.overrides ?? {};
			for (const id of Object.keys(overrides).sort())
				if (selectsFile(overrides[id] ?? {}, at)) set(overrides[id]?.markdown);
			return settings;
		};
	});

	const valueIn = <A>(node: Fact<A> | Source<A>): A => {
		if (node.kind === "source") return facts.current(node);
		const read = facts.get(node);
		// A compute that threw is a bug in the engine, not a result.
		if (Result.isFailure(read)) throw read.failure;
		return read.success;
	};

	const configurableCodesOf = (check: AnyCheck): ReadonlyArray<string> => check.codes.filter(isConfigurableCode);

	/** The severity of a code in one file, asked of the config as it is now; its base one with no file. */
	const severityIn = (root: string, code: string, file: string | undefined): ResolvedSeverity | undefined => {
		const held = Option.getOrUndefined(facts.current(env.inputsOf(root)));
		return severityOver(root, code, file, held, valueIn(documents.bundle(root)));
	};
	const severityOver = (
		root: string,
		code: string,
		file: string | undefined,
		held: BundleInputs | undefined,
		bundle: LoadedBundle,
	): ResolvedSeverity | undefined => {
		if (!isConfigurableCode(code)) return undefined;
		if (held === undefined) return "off";
		const { config, projectRoot } = held;
		const at = file === undefined || file === "" ? undefined : subjectOf(root, projectRoot, file, bundle);
		return OkfitConfig.severityFor(config, code, declaredFor(held, code), at);
	};
	const subjectOf = (root: string, projectRoot: string, file: string, bundle: LoadedBundle): FileSubject => {
		const id = Option.getOrUndefined(ConceptId.fromPath(file));
		const isConcept = id !== undefined && bundle.concepts.has(id);
		const base = file.split("/").at(-1);
		const kind = base === "index.md" ? "index" : base === "log.md" ? "log" : isConcept ? "concept" : "bundle-file";
		return { path: `${prefixOf(projectRoot, root)}${file}`, kind };
	};

	/** Every severity a code has in some file; `undefined` for a code with no lint entry. */
	const everySeverityOf = (root: string, code: string): ReadonlyArray<ResolvedSeverity> | undefined => {
		if (!isConfigurableCode(code)) return undefined;
		const held = Option.getOrUndefined(facts.current(env.inputsOf(root)));
		if (held === undefined) return ["off"];
		const { severity, overrides } = scopedNow(held, code);
		return [severity, ...overrides.map((override) => override.severity)];
	};
	const offInEveryFile = (root: string, code: string): boolean =>
		everySeverityOf(root, code)?.every((severity) => severity === "off") === true;

	/** A check is off for a root when every code it may emit is `off` in every file; a code with no lint entry is never off. */
	const disabled = (root: string, check: AnyCheck): boolean => check.codes.every((code) => offInEveryFile(root, code));

	/** Whether an override of one of the check's codes selects by kind, so which files are concepts moves its findings. */
	const readsConceptPaths = (root: string, check: AnyCheck): boolean => {
		const held = Option.getOrUndefined(facts.current(env.inputsOf(root)));
		return (
			held !== undefined &&
			check.codes
				.filter(isConfigurableCode)
				.some((code) => scopedNow(held, code).overrides.some((override) => override.kinds !== undefined))
		);
	};

	/** The scope keys a check runs for: its documents (those that hold a parse), or the root. */
	const scopeFiles = (
		check: AnyCheck,
		root: string,
		files: ReadonlyArray<string>,
	): ReadonlyArray<string | undefined> =>
		check.scope === "document"
			? files.filter((file) => file.endsWith(".md") && valueIn(documents.parsed(root, file)) !== undefined)
			: [undefined];

	/** The fact (or source, for the clock) a key reads for one scope key (every key was checked to resolve when the runner was built). */
	const factOf = (key: FactKey<unknown>, root: string, file: string | undefined): Fact<unknown> | Source<unknown> =>
		(resolvers.get(key) as (root: string, file: string | undefined) => Fact<unknown> | Source<unknown>)(root, file);

	/** The values of `reads` for one scope key. */
	const valuesOf = (reads: Readonly<Record<string, FactKey<unknown>>>, root: string, file: string | undefined) => {
		const values: Record<string, unknown> = {};
		for (const [name, key] of Object.entries(reads)) values[name] = valueIn(factOf(key, root, file));
		return values;
	};

	/** The values a check reads and the revisions of those facts and of the severity of its codes. */
	const inputsOfRun = (
		check: AnyCheck,
		root: string,
		file: string | undefined,
		elsewhere: ReadonlyArray<string> = [],
	) => {
		const values = valuesOf(check.reads, root, file);
		const revisions = new Map<string, number>();
		for (const [name, key] of Object.entries(check.reads)) {
			revisions.set(`read:${name}`, facts.revision(factOf(key, root, file)));
		}
		if (file !== undefined) noteLevels(revisions, check, root, [file, ...elsewhere]);
		else
			for (const code of configurableCodesOf(check)) {
				const fact = severities.get(severityKey(root, code));
				valueIn(fact);
				revisions.set(`severity:${code}`, facts.revision(fact));
			}
		if (file === undefined && readsConceptPaths(root, check)) {
			const fact = documents.conceptPaths(root);
			valueIn(fact);
			revisions.set("conceptPaths", facts.revision(fact));
		}
		// The disk the check declared: the answers it read are as old as this revision. Git's revision is the run's to note,
		// since a run that asks git nothing depends on none.
		if (requiresOf(check, "disk")) revisions.set("service:disk", facts.revision(diskRevision));
		if (env.secrets !== undefined && requiresOf(check, "secrets"))
			revisions.set("service:secrets", facts.revision(env.secrets.revision(root)));
		return { values, revisions };
	};

	/** Notes the revision of the level of each code of the check at each of `files`. */
	const noteLevels = (revisions: Map<string, number>, check: AnyCheck, root: string, files: ReadonlyArray<string>) => {
		for (const file of files)
			for (const code of configurableCodesOf(check)) {
				const fact = fileLevels.get(memberKey(root, `${file}\0${code}`));
				valueIn(fact);
				revisions.set(`level:${file}:${code}`, facts.revision(fact));
			}
	};

	/** What a policy's answer says: a bare boolean has no reason. */
	const verdictOf = (answer: boolean | RefreshAnswer): Verdict | undefined => {
		if (typeof answer === "boolean") return answer ? { refresh: true, reason: undefined } : undefined;
		return answer._tag === "Refresh" ? { refresh: true, reason: answer.reason } : undefined;
	};

	/**
	 * Asks a refresh policy whether the stored result needs to run again: `undefined` to keep it. A result made after
	 * `now` has no age and is owed. A policy that throws is not trusted to have kept it: the check runs again, with the
	 * failure as the reason and as a diagnostic of the new result.
	 */
	const ask = (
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
			const failure = describeThrown(cause);
			return { refresh: true, reason: `refresh policy failed: ${failure}`, failure };
		}
	};

	/** Whether a run is owed for one scope key, and for what beyond its reads moving, or `undefined` to keep the result. */
	const verdict = (
		check: AnyCheck,
		root: string,
		file: string | undefined,
		event: { readonly now: DateTime.Utc; readonly refresh: boolean; readonly full: boolean },
	): Verdict | undefined => {
		// A refresh request asks what a check cannot see again: an opaque check, and a memoized one that reads the outside state.
		if (event.refresh && (check.kind === "opaque" || askedOutside(check)))
			return { refresh: true, reason: "refresh requested" };
		// Asking whether a result exists must not make one: a member is created only where a run records its result.
		const stored = Option.getOrUndefined(results.current(resultKey(check.id, root, file)));
		if (
			stored === undefined ||
			!sameRevisions(stored.revisions, inputsOfRun(check, root, file, stored.elsewhere).revisions)
		)
			return OWED;
		// What the run asked of git was made at a revision: it is owed again when the repository's has moved (or was not read).
		if (stored.gitRevision !== undefined && stored.gitRevision !== outsideHeld?.peek(root)) return OWED;
		// A failed run is not one worth keeping past the event that made it: the next `full` event asks again, a keystroke does not.
		if (stored.failed && event.full) return OWED;
		if (check.kind === "memoized") return undefined;
		// An opaque check with no policy runs on every `full` event.
		const answer = check.refresh === undefined ? OWED : ask(check.refresh, root, file, stored, event.now);
		// A result that carries a policy failure is not one worth keeping, whatever the policy answers now.
		return answer === undefined && stored.policyFailed ? OWED : answer;
	};

	const due: Runner["due"] = (root, tier, files, request) => {
		// A refresh request is for a `full` event: an `edit` event asks the outside state of no check, and runs no opaque one.
		const event = { ...request, refresh: request.refresh && tier === "full", full: tier === "full" };
		const owed: Array<DueRun> = [];
		for (const check of activeFor(root)) {
			if (keptOnEdit(check) && tier === "edit") continue;
			if (disabled(root, check)) continue;
			for (const file of scopeFiles(check, root, files)) {
				const found = verdict(check, root, file, event);
				if (found !== undefined) owed.push({ check, root, file, failure: undefined, ...found });
			}
		}
		return owed;
	};

	/** The diagnostics a run gave, each at the severity its code is configured to, an `off` one dropped. */
	const atConfiguredSeverity = (root: string, given: ReadonlyArray<Diagnostic>): ReadonlyArray<Diagnostic> =>
		given.flatMap((entry) => {
			const resolved = severityIn(root, entry.code, entry.file);
			if (resolved === undefined) return [entry];
			if (resolved === "off") return [];
			return [resolved === entry.severity ? entry : Diagnostic.make({ ...entry, severity: resolved })];
		});

	/**
	 * An error finding about the check itself, under the first of its codes that is not `off`, at that code's configured
	 * severity (`error` for a code that has no lint entry).
	 */
	const aboutCheck = (check: AnyCheck, root: string, file: string | undefined, message: string): Diagnostic => {
		const code =
			check.codes.find((candidate) => severityIn(root, candidate, file) !== "off") ?? (check.codes[0] as string);
		const resolved = severityIn(root, code, file);
		return Diagnostic.make({
			file: file ?? "",
			code: code as Diagnostic["code"],
			severity: resolved === undefined || resolved === "off" ? "error" : resolved,
			message,
		});
	};

	/**
	 * What a successful run gave: the diagnostics of the codes the check declared, each at its configured severity, and one
	 * failure naming the check when it gave one of a code it did not declare.
	 */
	const admit = (
		check: AnyCheck,
		root: string,
		file: string | undefined,
		given: ReadonlyArray<Diagnostic>,
	): ReadonlyArray<Diagnostic> => {
		const declared = new Set<string>(check.codes);
		const stray = [...new Set(given.filter((entry) => !declared.has(entry.code)).map((entry) => entry.code))];
		const kept = atConfiguredSeverity(
			root,
			given.filter((entry) => declared.has(entry.code)),
		);
		return stray.length === 0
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
	 * What `check.run` receives. A memoized check's input has no `now` at the type level, and none at run time either: its
	 * result is reused until a fact it read moves, so a clock it took from the event would go stale. An opaque check
	 * gets the clock of the event that owes the run.
	 */
	const inputOf = (check: AnyCheck, input: MemoizedInput<CheckReads>, now: DateTime.Utc): OpaqueInput<CheckReads> =>
		check.kind === "opaque" ? { ...input, now } : (input as OpaqueInput<CheckReads>);

	const execute = (
		owed: DueRun,
		now: DateTime.Utc,
		under: UnderTrust,
	): Effect.Effect<Change, RepositoryConfigRefusedError> =>
		Effect.gen(function* () {
			const { check, root, file, reason, failure } = owed;
			const { values, revisions } = inputsOfRun(check, root, file);
			const off = new Set(
				check.codes.filter((code) =>
					file === undefined ? offInEveryFile(root, code) : severityIn(root, code, file) === "off",
				),
			);
			// Every code is off at the document: nothing it could find would be reported, so it is not run.
			if (file !== undefined && check.codes.every((code) => off.has(code))) {
				return FactGraph.set(results.get(resultKey(check.id, root, file)), {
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
			// A check's requirements are `any` in a registry; the engine's context serves what a check may require.
			// The outside state is served per root, and only to a check that declared it; the revision of git's answers is noted
			// in `usage` and stored beside the result.
			// The bundle's trust is applied inside the captured services: provided context merges, and a trust the engine
			// captured when it was built would otherwise override the one its repository is granted.
			const served = check
				.run(inputOf(check, { root, file, values, off }, now))
				.pipe(under, Effect.provideContext(env.context)) as Effect.Effect<ReadonlyArray<Diagnostic>, unknown>;
			const withGit = requiresOf(check, "git")
				? Effect.provideService(served, GitFacts, outside().gitFor(root, usage))
				: served;
			const withDisk = requiresOf(check, "disk") ? Effect.provideService(withGit, DiskFacts, outside().disk) : withGit;
			const running =
				env.secrets !== undefined && requiresOf(check, "secrets")
					? Effect.provideService(withDisk, SecretFacts, env.secrets.factsFor(root))
					: withDisk;
			// The span ends with the run's own exit, so a typed failure and a defect read as such to a trace, and the cause is
			// logged: the result below keeps only a message. A trust refusal or an interruption is neither a bug in a check.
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
			let failed = false;
			let elsewhere: ReadonlyArray<string> = [];

			if (exit._tag === "Success") {
				if (file !== undefined) {
					const named = exit.value.filter((entry) => check.codes.includes(entry.code)).map((entry) => entry.file);
					elsewhere = [...new Set(named)].filter((other) => other !== file);
					noteLevels(revisions, check, root, elsewhere);
				}
				diagnostics = admit(check, root, file, exit.value);
			} else if (Cause.hasInterruptsOnly(exit.cause)) {
				return yield* Effect.interrupt;
			} else {
				// A refusal of the repository's git config guards what runs there: it is never a finding about the check.
				const refusal = refusalOf(exit.cause);
				if (refusal !== undefined) return yield* Effect.fail(refusal);
				diagnostics = [aboutCheck(check, root, file, checkFailureMessage(check.id, describeCause(exit.cause)))];
				failed = true;
			}
			// The check ran all the same; its result says its policy could not be asked, after the run's own findings.
			if (failure !== undefined)
				diagnostics = [
					...diagnostics,
					aboutCheck(check, root, file, `check "${check.id}" refresh policy failed: ${failure}`),
				];
			return FactGraph.set(results.get(resultKey(check.id, root, file)), {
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
	 * Whether the parse of `file` moved since an opaque result was made, or the file left the bundle: what the result says
	 * about it was read from other text.
	 */
	const movedSince = (root: string, stored: StoredResult, file: string): boolean => {
		const at = stored.fileRevisions.get(file);
		if (at === undefined) return false;
		return documents.files(root)?.has(file) !== true || parseRevision(root, file) !== at;
	};

	/** Whether a check that requires git can run for the root. */
	const needsGit = (root: string): boolean =>
		activeFor(root).some((check) => requiresOf(check, "git") && !disabled(root, check));

	/** Whether a check that can run for the root reads `key`. */
	const readsFact = (root: string, key: FactKey<unknown>): boolean =>
		activeFor(root).some((check) => Object.values(check.reads).includes(key) && !disabled(root, check));

	/** Whether a check that requires the secret scanner can run for the root: with none, no config is read and no scanner made. */
	const needsSecrets = (root: string): boolean =>
		activeFor(root).some((check) => requiresOf(check, "secrets") && !disabled(root, check));

	/** Whether a result stored for the root holds an answer of git, so the revision it was made at is worth reading now. */
	const askedGit = (root: string): boolean => {
		const checks = activeFor(root);
		for (const key of results.keys()) {
			const parts = partsOfKey(key);
			if (parts.root !== root) continue;
			const check = checks.find((candidate) => candidate.id === parts.id);
			if (check === undefined || !requiresOf(check, "git") || disabled(root, check)) continue;
			if (facts.current(results.get(key))?.gitRevision !== undefined) return true;
		}
		return false;
	};

	return {
		stats: () => ({
			examined: 0,
			held: { readers: 0, parseWatch: 0, severityWatch: 0, resultWatch: 0, severities: 0, fileFacts: 0 },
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
		// No report holds a fix, so the reports the scan is compared over never ask for one.
		fixesIn: () => Effect.succeed([]),
		// The scan keeps no record of what is in question, so there is nothing to settle.
		settle: () => undefined,
		diagnosticsOf: (root, tier) => {
			const entries: Array<{
				readonly diagnostic: Diagnostic;
				readonly file: string;
				readonly check: number;
				readonly id: string;
			}> = [];
			const { order } = checksOf(root);
			for (const key of results.keys()) {
				const parts = partsOfKey(key);
				if (parts.root !== root) continue;
				// A result of a check the root no longer runs (its profile changed) is not the root's to report.
				const place = order.get(parts.id);
				if (place === undefined) continue;
				const stored = facts.current(results.get(key));
				if (stored === undefined) continue;
				for (const diagnostic of stored.diagnostics) {
					if (tier === "edit" && movedSince(root, stored, diagnostic.file)) continue;
					entries.push({
						diagnostic,
						file: parts.file,
						check: place,
						id: parts.id,
					});
				}
			}
			return entries
				.toSorted(
					(a, b) =>
						rankOf(a.diagnostic.code, a.id) - rankOf(b.diagnostic.code, b.id) ||
						(a.file === b.file ? 0 : a.file < b.file ? -1 : 1) ||
						a.check - b.check,
				)
				.map((entry) => entry.diagnostic);
		},
		prune: (root, files) => {
			const live = new Set<string>();
			for (const check of activeFor(root)) {
				if (disabled(root, check)) continue;
				for (const file of scopeFiles(check, root, files)) live.add(resultKey(check.id, root, file));
			}
			for (const key of results.keys()) if (partsOfKey(key).root === root && !live.has(key)) results.remove(key);
		},
		secretsStatus: (root) => env.secrets?.status(root),
		lastRuns: (root) => {
			const latest = new Map<string, { readonly ranAt: DateTime.Utc; readonly reason: string | undefined }>();
			for (const key of results.keys()) {
				const parts = partsOfKey(key);
				if (parts.root !== root) continue;
				const stored = facts.current(results.get(key));
				if (stored === undefined) continue;
				const held = latest.get(parts.id);
				if (held === undefined || DateTime.isGreaterThan(stored.ranAt, held.ranAt))
					latest.set(parts.id, { ranAt: stored.ranAt, reason: stored.reason });
			}
			return latest;
		},
		release: (root) => {
			for (const key of results.keys()) if (partsOfKey(key).root === root) results.remove(key);
			for (const key of fileLevels.keys()) if (rootOfKey(key) === root) fileLevels.remove(key);
			for (const key of markdownSettings.keys()) if (rootOfKey(key) === root) markdownSettings.remove(key);
			configFacts.release(root);
			outsideHeld?.release(root);
			env.secrets?.release(root);
			references.remove(root);
			referencedConcepts.release(root);
			for (const check of seen)
				for (const code of configurableCodesOf(check)) severities.remove(severityKey(root, code));
		},
	};
};
