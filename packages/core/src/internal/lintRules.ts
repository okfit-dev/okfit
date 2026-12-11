import type { DateTime } from "effect";
import { Option } from "effect";
import type { LoadedBundle, LoadedConcept } from "../Bundle.js";
import { Derive } from "../Derive.js";
import type { DiagnosticSeverity, LintCode } from "../Diagnostic.js";
import { Diagnostic } from "../Diagnostic.js";
import type { LinkGraph } from "../Graph.js";
import { Graph } from "../Graph.js";
import type { OkfitConfig } from "../OkfitConfig.js";
import { OkfVersion } from "../OkfVersion.js";
import {
	EMAIL_HINT,
	actorEmailFindings,
	actorPrefixUnknownFindings,
	generatedMissingFindings,
	verifiedActorUnknownFindings,
} from "./checks/actors.js";
import {
	anchorLabel,
	anchorMessage,
	danglingMessage,
	isAnchorChecked,
	selfAnchorFindings,
} from "./checks/brokenLinks.js";
import { computationMissingFindings } from "./checks/computation.js";
import { footnoteSourceUnknownFindings, footnoteUndefinedFindings } from "./checks/footnotes.js";
import type { Located } from "./checks/located.js";
import { nonConceptUnlistedFindings } from "./checks/nonConcept.js";
import { supersededByOrphanFindings, supersededByUnresolvedFindings } from "./checks/supersession.js";
import {
	fieldValueUnknownFindings,
	requireVerifiedUnmetFindings,
	requiredKeyMissingFindings,
	unknownTypeFindings,
} from "./checks/typeRules.js";
import {
	generatedAtFutureFindings,
	staleFindings,
	statusMissingFindings,
	verifiedBeforeChangeFindings,
} from "./checks/verification.js";

/**
 * The lint rules, over a whole bundle. A rule that judges one document at a time calls the same `*Findings` function
 * as its check in `CoreChecks`, so the two cannot drift; `LINT_RULES` goes when every check has replaced its rule.
 */

/** Everything one lint rule may read; built once per `Validate.lint` call. */
export interface LintContext {
	readonly bundle: LoadedBundle;
	readonly config: OkfitConfig;
	readonly graph: LinkGraph;
	readonly now: DateTime.Utc | undefined;
	/** A label for messages that name the config file; `undefined` when no file is known. */
	readonly configPath: string | undefined;
	readonly severity: (code: LintCode) => DiagnosticSeverity | "off";
}

/** One function per lint code (D-34); `code` is the one it reports, so a caller can leave it out. */
export interface LintRule {
	(context: LintContext): ReadonlyArray<Diagnostic>;
	readonly code: LintCode;
}
const diagnostic = (
	file: string,
	code: LintCode,
	severity: DiagnosticSeverity,
	message: string,
	range: Located["range"],
): Diagnostic => Diagnostic.make({ file, code, severity, message, ...(range === undefined ? {} : { range }) });

/** Resolves the rule's severity once; `[]` when the code is off. */
const rule = (
	code: LintCode,
	body: (context: LintContext, severity: DiagnosticSeverity) => ReadonlyArray<Diagnostic>,
): LintRule =>
	Object.assign(
		(context: LintContext) => {
			const severity = context.severity(code);
			return severity === "off" ? [] : body(context, severity);
		},
		{ code },
	);

/** A rule that yields findings per concept, in the bundle's concept order, each at the range its body gave. */
const perConcept = (
	code: LintCode,
	body: (concept: LoadedConcept, context: LintContext) => ReadonlyArray<Located>,
): LintRule =>
	rule(code, (context, severity) =>
		[...context.bundle.concepts.values()].flatMap((concept) =>
			body(concept, context).map((found) => diagnostic(concept.path, code, severity, found.message, found.range)),
		),
	);

export const configUnknownKey: LintRule = rule("config-unknown-key", (context, severity) =>
	Object.keys(context.config.extensions).map((key) =>
		diagnostic("", "config-unknown-key", severity, `Unknown config key "${key}"`, undefined),
	),
);

/**
 * The config's `okf_version` only fills a root index that declares none; once the index declares a different
 * version the config value is stale. Both sides compare through `OkfVersion` when they parse, as raw strings otherwise.
 */
export const configOkfVersionStale: LintRule = rule("config-okf-version-stale", (context, severity) => {
	const configured = context.config.okf_version;
	const declared = OkfVersion.declared(context.bundle);
	if (configured === undefined || Option.isNone(declared)) return [];
	const same = Option.match(Option.all([OkfVersion.parse(configured), OkfVersion.parse(declared.value)]), {
		onNone: () => configured === declared.value,
		onSome: ([a, b]) => OkfVersion.compare(a, b) === 0,
	});
	if (same) return [];
	const where = context.configPath === undefined ? "in the config" : `in ${context.configPath}`;
	const head = `okf_version ${where} is "${configured}", but the bundle-root index.md declares "${declared.value}"`;
	const message = Option.isSome(OkfVersion.parse(declared.value))
		? `${head}; okfit reads the bundle as "${declared.value}" and uses the config value only for a root index that declares none. Set okf_version = "${declared.value}" ${where}, or remove it`
		: `${head}, which is not a <major>.<minor> version; correct the declaration in index.md, then set okf_version ${where} to the same value, or remove it`;
	return [diagnostic("", "config-okf-version-stale", severity, message, undefined)];
});
export const generatedAtFuture: LintRule = perConcept("generated-at-future", (concept, context) =>
	generatedAtFutureFindings(concept, context.now),
);

const typeRulesOf = (context: LintContext) => ({ types: context.config.types, concepts: context.config.concepts });

export const unknownType: LintRule = perConcept("unknown-type", (concept, context) =>
	unknownTypeFindings(concept, typeRulesOf(context)),
);

export const requiredKeyMissing: LintRule = perConcept("required-key-missing", (concept, context) =>
	requiredKeyMissingFindings(concept, typeRulesOf(context)),
);

export const fieldValueUnknown: LintRule = perConcept("field-value-unknown", (concept, context) =>
	fieldValueUnknownFindings(concept, typeRulesOf(context)),
);

export const requireVerifiedUnmet: LintRule = perConcept("require-verified-unmet", (concept, context) =>
	requireVerifiedUnmetFindings(concept, typeRulesOf(context)),
);

export const verifiedBeforeChange: LintRule = perConcept("verified-before-change", (concept) =>
	verifiedBeforeChangeFindings(concept),
);

export const statusMissing: LintRule = perConcept("status-missing", (concept) => statusMissingFindings(concept));

export const nonConceptUnlisted: LintRule = rule("non-concept-unlisted", (context, severity) =>
	nonConceptUnlistedFindings(context.bundle.diagnostics, context.config.bundle?.non_concepts).map((found) =>
		diagnostic(found.file, "non-concept-unlisted", severity, found.message, found.range),
	),
);

export const generatedMissing: LintRule = perConcept("generated-missing", (concept, context) =>
	generatedMissingFindings(concept, context.config.actors),
);

export const computationMissing: LintRule = perConcept("computation-missing", (concept, context) =>
	computationMissingFindings(concept, OkfVersion.legacyFallbacks(context.bundle)),
);

export const actorPrefixUnknown: LintRule = perConcept("actor-prefix-unknown", (concept) =>
	actorPrefixUnknownFindings(concept),
);

export const actorEmail: LintRule = rule("actor-email", (context, severity) => [
	...(context.config.actors?.humans ?? [])
		.filter((entry) => entry.includes("@"))
		.map((entry) =>
			diagnostic("", "actor-email", severity, `actors.humans entry "${entry}" contains "@"; ${EMAIL_HINT}`, undefined),
		),
	...[...context.bundle.concepts.values()].flatMap((concept) =>
		actorEmailFindings(concept).map((found) =>
			diagnostic(concept.path, "actor-email", severity, found.message, found.range),
		),
	),
]);

export const verifiedActorUnknown: LintRule = perConcept("verified-actor-unknown", (concept, context) =>
	verifiedActorUnknownFindings(concept, context.config.actors),
);

export const stale: LintRule = perConcept("stale", (concept, context) => staleFindings(concept, context.now));

export const footnoteSourceUnknown: LintRule = perConcept("footnote-source-unknown", (concept) =>
	footnoteSourceUnknownFindings(concept),
);

export const footnoteUndefined: LintRule = perConcept("footnote-undefined", (concept) =>
	footnoteUndefinedFindings(concept),
);

export const brokenLinks: LintRule = rule("broken-links", (context, severity) => {
	const byId = new Map([...context.bundle.concepts.values()].map((concept) => [concept.id as string, concept]));
	const fileOf = (from: string): string => byId.get(from)?.path ?? from;
	const dangling = context.graph
		.dangling()
		.map((link) =>
			diagnostic(fileOf(link.from), "broken-links", severity, danglingMessage(link.data.raw), link.data.position),
		);
	// Issue #69: a target file that exists but no longer carries the linked heading. `headingSlugs` is computed on
	// each read, so each target's is read once.
	const slugCache = new Map<string, ReadonlyArray<string>>();
	const slugsOf = (id: string, target: LoadedConcept): ReadonlyArray<string> => {
		const cached = slugCache.get(id);
		if (cached !== undefined) return cached;
		const slugs = target.document.headingSlugs;
		slugCache.set(id, slugs);
		return slugs;
	};
	const anchors: Array<Diagnostic> = [];
	for (const link of context.graph.edges) {
		const target = byId.get(link.to);
		if (!isAnchorChecked(link) || target === undefined) continue;
		const message = anchorMessage(link.data.raw, slugsOf(link.to, target), anchorLabel(link.data.field));
		if (message !== undefined) {
			anchors.push(diagnostic(fileOf(link.from), "broken-links", severity, message, link.data.position));
		}
	}
	for (const concept of context.bundle.concepts.values()) {
		for (const { message, position } of selfAnchorFindings(concept)) {
			anchors.push(diagnostic(concept.path, "broken-links", severity, message, position));
		}
	}
	return [...dangling, ...anchors];
});
export const supersededByOrphan: LintRule = perConcept("superseded-by-orphan", (concept) =>
	supersededByOrphanFindings(concept),
);

export const supersededByUnresolved: LintRule = perConcept("superseded-by-unresolved", (concept, context) =>
	supersededByUnresolvedFindings(concept, (from, raw, field) => Graph.resolve(context.bundle, from, raw, field)),
);

export const missingIndex: LintRule = rule("missing-index", (context, severity) =>
	Derive.indexDirectories(context.bundle)
		.filter((dir) => !context.bundle.indexes.has(dir))
		// An index.md that is in the bundle but did not load (unclosed or unparseable frontmatter) is not missing:
		// its own error reports it, and a second "has no index.md" would be false (#512).
		.filter((dir) => !context.bundle.files.includes(dir === "" ? "index.md" : `${dir}/index.md`))
		// One that changed under the read was refused (`read-changed`) and left out of the load: transient, and that
		// diagnostic is the only report; "has no index.md" would be false.
		.filter(
			(dir) =>
				!context.bundle.diagnostics.some(
					(entry) => entry.code === "read-changed" && entry.file === (dir === "" ? "index.md" : `${dir}/index.md`),
				),
		)
		.map((dir) => {
			const message = `Directory "${dir === "" ? "." : dir}" has no index.md`;
			return diagnostic(dir === "" ? "index.md" : `${dir}/index.md`, "missing-index", severity, message, undefined);
		}),
);

/** Fixed rule order (task-group decision 9). */
export const LINT_RULES: ReadonlyArray<LintRule> = [
	configUnknownKey,
	configOkfVersionStale,
	unknownType,
	requiredKeyMissing,
	fieldValueUnknown,
	requireVerifiedUnmet,
	verifiedBeforeChange,
	statusMissing,
	nonConceptUnlisted,
	generatedMissing,
	computationMissing,
	generatedAtFuture,
	actorPrefixUnknown,
	actorEmail,
	verifiedActorUnknown,
	footnoteSourceUnknown,
	footnoteUndefined,
	brokenLinks,
	supersededByOrphan,
	supersededByUnresolved,
	missingIndex,
	stale,
];
