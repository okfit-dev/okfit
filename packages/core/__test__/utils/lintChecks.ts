import { MarkdownOutline } from "@effected/markdown";
import type { DateTime } from "effect";
import { Effect, Option } from "effect";
import type { LoadedBundle, ParsedFile } from "../../src/Bundle.js";
import type { AnyCheck } from "../../src/Check.js";
import { CoreChecks } from "../../src/CoreChecks.js";
import { Derive } from "../../src/Derive.js";
import type { LintCode } from "../../src/Diagnostic.js";
import { Diagnostic } from "../../src/Diagnostic.js";
import type { FactKey } from "../../src/Facts.js";
import { Facts } from "../../src/Facts.js";
import { unknownFamilyKeys } from "../../src/FamilyConfig.js";
import { Graph } from "../../src/Graph.js";
import { OkfitConfig } from "../../src/OkfitConfig.js";
import { OkfVersion } from "../../src/OkfVersion.js";
import { Prose } from "../../src/Prose.js";
import { Scaffold } from "../../src/Scaffold.js";
import { Shape } from "../../src/Shape.js";
import type { ValidationReport } from "../../src/Validate.js";
import { Validate, loadTimeLint } from "../../src/Validate.js";

/**
 * Core's lint checks in the order the lint rules ran (`LINT_CODE_ORDER`): what a report of core's own lints holds, once
 * the load-time findings that lead it are taken out.
 */
export const CORE_LINT_CHECKS: ReadonlyArray<AnyCheck> = [
	CoreChecks.configUnknownKey,
	CoreChecks.configOkfVersionStale,
	CoreChecks.overrideUnmatched,
	CoreChecks.scaffoldInvalid,
	CoreChecks.unknownType,
	CoreChecks.requiredKeyMissing,
	CoreChecks.fieldValueUnknown,
	CoreChecks.requireVerifiedUnmet,
	CoreChecks.verifiedBeforeChange,
	CoreChecks.statusMissing,
	CoreChecks.nonConceptUnlisted,
	CoreChecks.generatedMissing,
	CoreChecks.computationMissing,
	CoreChecks.generatedAtFuture,
	CoreChecks.actorPrefixUnknown,
	CoreChecks.actorEmailConfig,
	CoreChecks.actorEmailDocument,
	CoreChecks.verifiedActorUnknown,
	CoreChecks.footnoteSourceUnknown,
	CoreChecks.footnoteUndefined,
	CoreChecks.brokenLinks,
	CoreChecks.supersededByOrphan,
	CoreChecks.supersededByUnresolved,
	CoreChecks.missingIndex,
	CoreChecks.pathHiddenCharacter,
	CoreChecks.stale,
	CoreChecks.shape,
	CoreChecks.shapeWords,
	CoreChecks.styleAvoid,
	CoreChecks.styleSentenceLength,
	CoreChecks.styleParagraphLength,
	CoreChecks.hardWrappedParagraph,
	CoreChecks.citedConceptMissing,
	CoreChecks.suppressions,
];

/** What a run of core's lints is given besides the bundle and the config. */
export interface LintOptions {
	/** The clock; without one, the checks that read it are not run. */
	readonly now?: DateTime.Utc | undefined;
	/** The config file's path, named in messages about it. */
	readonly configPath?: string | undefined;
}

/** The documents of a bundle as the engine's parse facts hold them: a concept as loaded, any other file with its own load findings. */
const documentsOf = (bundle: LoadedBundle): ReadonlyArray<ParsedFile> => {
	const concepts = new Map([...bundle.concepts.values()].map((concept) => [concept.path, concept] as const));
	return bundle.files
		.filter((file) => file.endsWith(".md"))
		.map((file) => {
			const diagnostics = bundle.diagnostics.filter((entry) => entry.file === file);
			const concept = concepts.get(file);
			return concept === undefined ? { file, diagnostics } : { file, diagnostics, concept };
		});
};

/**
 * Core's lints over a loaded bundle (the checks are synchronous), as the engine's checks give them: the load-time findings first, then each check of
 * core in `LINT_CODE_ORDER` over every document (or once, for a bundle-scope check), each finding at the severity the config
 * gives its code and an `off` one dropped. The tests of the lint rules ask it what `Validate.lint` once answered.
 */
export const lintOf = (
	bundle: LoadedBundle,
	config: OkfitConfig,
	options: LintOptions = {},
): ReadonlyArray<Diagnostic> =>
	Effect.runSync(
		Effect.gen(function* () {
			const severity = (code: LintCode) => OkfitConfig.severityFor(config, code);
			const out: Array<Diagnostic> = [...loadTimeLint(bundle, severity)];
			const targets = Graph.linkTargets(bundle);
			const documents = documentsOf(bundle);
			const factOf = (key: FactKey<unknown>, document: ParsedFile | undefined): unknown => {
				if (key === Facts.Document) return document;
				if (key === Facts.LinkTargets) return targets;
				if (key === Facts.SupersededByTarget) {
					return document?.concept === undefined ? undefined : Graph.supersededBy(document.concept, () => targets);
				}
				if (key === Facts.Now) return options.now;
				if (key === Facts.TypeRules) return { types: config.types, concepts: config.concepts };
				if (key === Facts.Actors) return config.actors;
				if (key === Facts.NonConcepts) return config.bundle?.non_concepts;
				if (key === Facts.DeclaredVersion) return OkfVersion.declared(bundle);
				if (key === Facts.ConfigFile) {
					return {
						extensionKeys: Object.keys(config.extensions),
						unknownPaths: Object.keys(config.unknownPaths ?? {}).sort(),
						okfVersion: config.okf_version,
						path: options.configPath,
					};
				}
				if (key === Facts.UnknownLintKeys) return unknownFamilyKeys(config);
				if (key === Facts.OverrideSelectors) {
					const entries = Object.entries(config.overrides ?? {})
						.sort(([a], [b]) => (a < b ? -1 : 1))
						.map(([id, { files, kinds }]) => ({
							id,
							...(files === undefined ? {} : { files }),
							...(kinds === undefined ? {} : { kinds }),
						}));
					return { prefix: "", entries };
				}
				if (key === Facts.Layout) return Derive.layout(bundle);
				if (key === Facts.Scaffolds) {
					return Object.fromEntries(Object.keys(config.types ?? {}).map((name) => [name, Scaffold.of(name, config)]));
				}
				if (key === Facts.Outline)
					return document?.concept === undefined ? undefined : MarkdownOutline.of(document.concept.document);
				// The check of a style runs in the engine, whose composition has the plugins it comes from.
				if (key === Facts.Style) return undefined;
				if (key === Facts.Prose)
					return document?.concept === undefined ? undefined : Prose.of(document.concept.document);
				if (key === Facts.Suppressions) return [];
				if (key === Facts.Shapes) {
					return new Map(
						Object.entries(config.types ?? {}).flatMap(([type, declaration]) => {
							const resolved = Shape.resolve(type, declaration.shape);
							return Option.isSome(resolved) ? [[type, resolved.value] as const] : [];
						}),
					);
				}
				throw new Error(`no value for ${key.name}`);
			};
			for (const check of CORE_LINT_CHECKS) {
				const codes = check.codes as ReadonlyArray<LintCode>;
				if (codes.every((code) => severity(code) === "off")) continue;
				// A check that reads the clock has nothing to say without one.
				if (Object.values(check.reads).includes(Facts.Now) && options.now === undefined) continue;
				for (const document of check.scope === "document" ? documents : [undefined]) {
					const values: Record<string, unknown> = {};
					for (const [name, key] of Object.entries(check.reads)) values[name] = factOf(key, document);
					const found = yield* check.run({
						root: bundle.root,
						file: document?.file,
						values,
						now: options.now,
					} as never) as Effect.Effect<ReadonlyArray<Diagnostic>>;
					for (const entry of found) {
						const resolved = severity(entry.code as LintCode);
						if (resolved === "off") continue;
						out.push(resolved === entry.severity ? entry : Diagnostic.make({ ...entry, severity: resolved }));
					}
				}
			}
			return out;
		}),
	);

/** Both tiers over a loaded bundle: what `Validate.all` once answered. */
export const reportOf = (bundle: LoadedBundle, config: OkfitConfig, options: LintOptions = {}): ValidationReport => ({
	conformance: Validate.conformance(bundle),
	lint: lintOf(bundle, config, options),
});
