import type { AnyCheck, FactKey, FileSubject, MarkdownFile, MarkdownSettings, ScopedSeverity } from "@okfit/core";
import {
	Bundle,
	CoreChecks,
	Diagnostic,
	Facts,
	LintCode,
	OkfitConfig,
	Suppressions,
	markdownSettingsAt,
	severityAt,
} from "@okfit/core";
import type { Path } from "effect";
import { Cause, DateTime, Effect, Option, Result } from "effect";
import { BUILTIN_CHECKS } from "../checks/registry.js";
import { configuredScope, kindOf } from "../checks/severity.js";
import type { BundleEntry, BundleSet } from "../config/set.js";
import type { Composition } from "../plugins/compose.js";
import { NOTHING_COMPOSED, compositionOf, declaredCodesFor, isIncomplete, qualifiedCodes } from "../plugins/compose.js";
import { missesRules, ruleChecksOf } from "../profiles/ruleModule.js";
import { insidePrefix } from "../targets/inside.js";

/** The checks that also judge a document of no bundle. */
const CHECKS: ReadonlyArray<AnyCheck> = BUILTIN_CHECKS.filter(
	(check) => check.documents === "all" && check.status === "implemented",
);

/** What a check of {@link CHECKS} may read: a file of no bundle has nothing else. */
const factsOf = (markdown: MarkdownFile, settings: MarkdownSettings): ReadonlyMap<FactKey<unknown>, unknown> =>
	new Map<FactKey<unknown>, unknown>([
		[Facts.Markdown, markdown],
		[Facts.MarkdownSettings, settings],
	]);

/** What the time is to a check that must not read it. */
const EPOCH = DateTime.makeUnsafe(0);

/** What of a set judges a text of no bundle. */
type LinterSet = Pick<BundleSet, "config" | "own" | "ruleModules" | "projectRoot">;

/**
 * Why a text could not be judged: it does not parse as Markdown, or a check failed on it. A report says so, since no
 * finding would read as a clean file.
 *
 * @public
 */
export interface UnjudgedText {
	readonly reason: string;
}

/**
 * The findings of one Markdown text of no bundle, or why there are none to give.
 *
 * @public
 */
export type RepositoryLinter = (
	file: string,
	text: string,
) => Effect.Effect<Result.Result<ReadonlyArray<Diagnostic>, UnjudgedText>>;

/**
 * Judges Markdown texts that lie in no bundle by the project's config: each check that is for any document (the
 * `markdown/*` rules and `hard-wrapped-paragraph`) at the levels, settings and overrides the config gives the path as a file of kind `file`, less what
 * the text's own `okfit-disable` comments suppress, with the findings about those comments.
 *
 * @remarks
 * Pure over the text: neither git nor the disk is asked, so it serves an open buffer on a keystroke and a text that is no
 * file. `file` is relative to the project root and names the finding; each `Diagnostic.fix` holds offsets into the text as
 * given, less a byte order mark. No check of a concept, a link or a secret runs. Findings are in the order of their place.
 *
 * @public
 */
export const repositoryLinter = (
	set: Pick<BundleSet, "config" | "own" | "ruleModules" | "projectRoot">,
): RepositoryLinter => makeTextLinter(repositoryRules(set)).lint;

const repositoryRules = ({ config, own, ruleModules, projectRoot }: LinterSet): TextRules => ({
	config,
	ruleModules,
	projectRoot,
	prefix: "",
	profileMissing: Option.isNone(Option.flatMap(own, ({ profile }) => profile)),
	composition: Option.match(own, { onNone: () => NOTHING_COMPOSED, onSome: compositionOf }),
	at: (file) => ({ path: file, kind: "file" }),
});

/** Which config judges a text, and what file of it the text is. */
interface TextRules {
	readonly config: OkfitConfig;
	readonly profileMissing: boolean;
	readonly composition: Composition;
	readonly at: (file: string, text: string) => FileSubject;
	readonly ruleModules: BundleSet["ruleModules"];
	readonly projectRoot: string;
	/** What the path of a text takes in front to be relative to `projectRoot`. */
	readonly prefix: string;
}

/** Judges a Markdown text that need be no file: what {@link textLinter} answers. @public */
export interface TextLinter {
	readonly lint: RepositoryLinter;
	/** How many rules are on for the text: with none, no finding says nothing about it. */
	readonly rulesOn: (file: string, text: string) => number;
}

/**
 * {@link repositoryLinter} for a text in hand that is no open file: as a file outside the bundles, `file` relative to the
 * project root, or with `entry` as a file of that bundle, `file` relative to the bundle's root, by the bundle's own config
 * and with the kind a file of that name and front matter has. Only those same checks judge it either way.
 *
 * @public
 */
export const textLinter = (
	set: Pick<BundleSet, "config" | "own" | "ruleModules" | "projectRoot">,
	path: Path.Path,
	entry?: Pick<BundleEntry, "config" | "profile" | "composition" | "projectRoot" | "root" | "ruleModules">,
): TextLinter => {
	if (entry === undefined) return makeTextLinter(repositoryRules(set));
	const prefix = insidePrefix(path, entry.projectRoot, entry.root) ?? "";
	return makeTextLinter({
		config: entry.config,
		profileMissing: Option.isNone(entry.profile),
		composition: compositionOf(entry),
		ruleModules: entry.ruleModules,
		projectRoot: entry.projectRoot,
		prefix,
		at: (file, text) => ({
			path: `${prefix}${file}`,
			kind: kindOf(file, Bundle.parseFile(file, text).concept !== undefined),
		}),
	});
};

const makeTextLinter = (rules: TextRules): TextLinter => {
	const { config } = rules;
	const checks = [...CHECKS, ...ruleChecksOf(rules.ruleModules, rules.projectRoot, rules.prefix)];
	const codes = new Set(checks.flatMap((check) => check.codes));
	const scopes = new Map<string, ScopedSeverity | undefined>();
	const levelAt = (code: string, at: FileSubject) => {
		if (!scopes.has(code)) scopes.set(code, configuredScope(config, code, declaredCodesFor(rules.composition, code)));
		const scoped = scopes.get(code);
		return scoped === undefined ? undefined : severityAt(scoped, at);
	};
	const settings = OkfitConfig.scopedMarkdownSettings(config);
	const known = new Set<string>([
		...LintCode.literals,
		...CoreChecks.markdown.codes,
		...codes,
		...qualifiedCodes(rules.composition),
	]);
	const leveled = (found: ReadonlyArray<Diagnostic>, at: FileSubject): ReadonlyArray<Diagnostic> =>
		found.flatMap((entry) => {
			const severity = levelAt(entry.code, at) ?? entry.severity;
			return severity === "off" ? [] : [Diagnostic.make({ ...entry, severity })];
		});

	const judge = (file: string, text: string) =>
		Effect.gen(function* () {
			const parsed = Bundle.parseDocument(text);
			if (Result.isFailure(parsed))
				return Result.fail({ reason: `it cannot be parsed (${parsed.failure.diagnostic.message})` });
			const document = parsed.success;
			const at = rules.at(file, text);
			const facts = factsOf({ text, document }, markdownSettingsAt(settings, at));
			const found: Array<Diagnostic> = [];
			for (const check of checks) {
				const off = new Set(check.codes.filter((code) => levelAt(code, at) === "off"));
				if (off.size === check.codes.length) continue;
				const values = Object.fromEntries(Object.entries(check.reads).map(([name, key]) => [name, facts.get(key)]));
				// A document check of core's own asks for no service, and the runner gives a memoized one no clock either.
				const run = check.run({ root: "", file, values, off, now: EPOCH }) as Effect.Effect<
					ReadonlyArray<Diagnostic>,
					unknown
				>;
				// One by one: a text can have more findings than one call takes arguments.
				for (const one of yield* run) found.push(one);
			}
			const own = leveled(found, at);
			const placed = (list: ReadonlyArray<Diagnostic>) =>
				Result.succeed(list.toSorted((a, b) => (a.range?.offset ?? 0) - (b.range?.offset ?? 0)));
			if (!Suppressions.mayHold(text)) return placed(own);
			const { suppressed, issues } = Suppressions.apply(Suppressions.of(document), own, {
				codes: known,
				isOff: (code) => levelAt(code, at) === "off",
				// A code of a check that never runs here is not one a comment was written for in vain.
				isSettled: (code) => codes.has(code),
				profileMissing: (rules.profileMissing && config.bundle?.profile !== "none") || isIncomplete(rules.composition),
				rulesMissing: missesRules(rules.ruleModules),
			});
			return placed([
				...own.filter((entry) => !suppressed.has(entry)),
				...leveled(
					issues.map((issue) => Diagnostic.make({ file, severity: "warning", ...issue })),
					at,
				),
			]);
		});

	return {
		lint: (file, text) =>
			judge(file, text).pipe(
				Effect.catchCause((cause) =>
					Cause.hasInterruptsOnly(cause)
						? Effect.interrupt
						: Effect.as(
								Effect.logWarning("a check failed on a Markdown text", cause),
								Result.fail({ reason: "a check failed on it" }),
							),
				),
			),
		rulesOn: (file, text) => {
			const at = rules.at(file, text);
			return [...codes].filter((code) => levelAt(code, at) !== "off").length;
		},
	};
};
