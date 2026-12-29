import type { AnyCheck, CustomMarkdownRules, OkfitConfig } from "@okfit/core";
import { CoreChecks, customMarkdownCheck, lintKeyFor, readCustomMarkdownRules } from "@okfit/core";
import type { FileSystem, Path } from "effect";
import { Effect } from "effect";
import type { Digest } from "effect/crypto";
import { untrustedLine } from "../render/plainLine.js";
import type { ModuleSourceNote } from "./moduleFile.js";
import { CHANGED_WHILE_LOADING, cleaned, digestOf, importChecked, locateModule, textOf } from "./moduleFile.js";

/**
 * One `[markdown.custom_rules.<id>]` table as the engine resolved it.
 *
 * - `state`: `loaded`, `rules` are in force; `off`, no level the config sets can switch a rule of it on, so it was not
 *   even read; `disallowed`, plugins are off for the project, so it was not read either; `unloadable`, it did not load.
 * - `refusal`: why the current text is not in force: the reason of an `unloadable` module, and of a `loaded` one whose
 *   rules are those of the last text that did load.
 * - `source`: the file, by real path, and the digest of the text that was read, or of no text for a file that is not there.
 *
 * @public
 */
export interface RuleModule {
	readonly id: string;
	/** The path the config wrote, on one plain line. */
	readonly module: string;
	readonly state: "loaded" | "off" | "disallowed" | "unloadable";
	readonly rules?: CustomMarkdownRules | undefined;
	readonly refusal?: string | undefined;
	readonly source?: ModuleSourceNote | undefined;
}

/**
 * What one table asks for. `root` is the directory of the config that names the module, which it may not leave.
 *
 * @internal
 */
export interface RuleModuleRequest {
	readonly id: string;
	readonly module: string;
	readonly files: ReadonlyArray<string>;
	readonly root: string;
	/** The modules read before it: no rule of this one may have a name of theirs. */
	readonly taken: ReadonlyArray<CustomMarkdownRules>;
}

/** The most modules a resolver keeps the last good rules of. */
const LAST_GOOD_CAPACITY = 64;

const WORDS = { what: "the rule module", many: "plugins" };

/** The rules `exported` holds; what reading it throws is the module's own doing, so it is a problem too. */
const readRules = (exported: object, taken: ReadonlyArray<CustomMarkdownRules>) => {
	try {
		return readCustomMarkdownRules(exported, taken);
	} catch (cause) {
		return { problem: `reading what the module exports threw: ${textOf(cause)}` };
	}
};

/**
 * Loads modules of markdown rules as a plugin's is loaded: the file is read as text, confined, bounded and of an extension
 * that is allowed, then imported under the digest of that text, within the same import budget and time; it is read again
 * after, and a text that changed meanwhile is given to nobody. Whether it may run is the caller's to have asked.
 *
 * The rules that loaded last stay in force when a later text of the same file is refused for what it says. Total: whatever
 * the module does is an answer. A module that blocks the thread cannot be stopped.
 *
 * @internal
 */
export const makeRuleModules = (
	/** As `PluginResolver.layer` takes it. */
	onPluginCode?: (() => void) | undefined,
): ((
	request: RuleModuleRequest,
) => Effect.Effect<RuleModule, never, FileSystem.FileSystem | Path.Path | Digest.Digest>) => {
	const lastGood = new Map<string, CustomMarkdownRules>();
	return (request) => {
		const { id, files, root, taken } = request;
		const scope = { projectRoot: root, confineRoot: root };
		const shown = { id, module: cleaned(scope, [], request.module) };
		const refused = (problem: string) =>
			`markdown rules "${untrustedLine(id)}" (${shown.module}): ${cleaned(scope, [], problem)}`;
		return Effect.gen(function* () {
			const located = yield* locateModule(request.module, root, root, {
				what: WORDS.what,
				relative: "the rule module must be a path relative to the project root",
			}).pipe(
				Effect.map((file) => ({ file })),
				Effect.catchTag("LoadStop", (stop) => Effect.succeed({ stop })),
			);
			if ("stop" in located) {
				const { message, missing } = located.stop;
				const refusal = refused(message);
				const unloadable = { ...shown, state: "unloadable", refusal } as const;
				if (missing === undefined) return unloadable;
				const digest = yield* digestOf("");
				return { ...unloadable, source: { module: missing, digest, role: "markdown-rules", refusal } } as const;
			}
			const { file } = located;
			const digest = yield* digestOf(file.text);
			const source = { module: file.real, digest, role: "markdown-rules" } as const;
			onPluginCode?.();
			const answer = yield* importChecked(root, file, digest, WORDS);
			const read =
				"module" in answer
					? readRules(answer.module, taken)
					: { problem: "problem" in answer ? answer.problem : CHANGED_WHILE_LOADING };
			const good = `${id}\0${file.real}`;
			if ("problem" in read) {
				const refusal = refused(read.problem);
				const last = lastGood.get(good);
				// Read again under the names taken now: the module beside it may have come to use one of its.
				const kept = last === undefined ? undefined : readRules({ rules: last.rules.map(({ rule }) => rule) }, taken);
				if (kept === undefined || "problem" in kept) {
					return { ...shown, state: "unloadable", refusal, source: { ...source, refusal } } as const;
				}
				return {
					...shown,
					state: "loaded",
					rules: { id, files, rules: kept.rules },
					refusal,
					source: { ...source, refusal },
				} as const;
			}
			const rules: CustomMarkdownRules = { id, files, rules: read.rules };
			lastGood.delete(good);
			lastGood.set(good, rules);
			for (const old of lastGood.keys()) {
				if (lastGood.size <= LAST_GOOD_CAPACITY) break;
				lastGood.delete(old);
			}
			return { ...shown, state: "loaded", rules, source } as const;
		}).pipe(
			Effect.catchDefect((defect) =>
				Effect.succeed({
					...shown,
					state: "unloadable",
					refusal: refused(`the module could not be loaded: ${textOf(defect)}`),
				} as const),
			),
		);
	};
};

/** The `[lint.markdown]` keys of the built-in rules. */
const BUILTIN_KEYS: ReadonlySet<string> = new Set(
	CoreChecks.markdown.codes.map((code) => lintKeyFor(code.slice("markdown/".length))),
);

/**
 * Whether a level the config sets, at its base or in an override, can switch on a rule that is not built in: the family's
 * `default`, or a key no built-in rule has. With none, no rule of a module can report, so no module is read.
 *
 * @internal
 */
export const mayRunCustomRules = ({ lint, overrides }: Pick<OkfitConfig, "lint" | "overrides">): boolean =>
	[lint, ...Object.values(overrides ?? {}).map((override) => override.lint)].some((table) =>
		Object.entries(table?.markdown ?? {}).some(([key, level]) => level !== "off" && !BUILTIN_KEYS.has(key)),
	);

/** The rules in force of `modules`. */
export const rulesInForce = (modules: ReadonlyArray<RuleModule> | undefined): ReadonlyArray<CustomMarkdownRules> =>
	(modules ?? []).flatMap(({ rules }) => (rules === undefined ? [] : [rules]));

/** Whether a module's codes are not known: it is configured and has no rules in force. */
export const missesRules = (modules: ReadonlyArray<RuleModule> | undefined): boolean =>
	(modules ?? []).some(({ rules }) => rules === undefined);

/**
 * The checks of the modules' rules, one per module, for documents whose path takes `prefix` in front to be relative to
 * `projectRoot`.
 *
 * @internal
 */
export const ruleChecksOf = (
	modules: ReadonlyArray<RuleModule> | undefined,
	projectRoot: string,
	prefix = "",
): ReadonlyArray<AnyCheck> =>
	rulesInForce(modules).map((rules) =>
		customMarkdownCheck(rules, {
			prefix,
			describe: (error) => cleaned({ projectRoot, confineRoot: projectRoot }, [], textOf(error)),
		}),
	);

/**
 * Whether two resolutions gave the same rules for the same files: a rule is made again at every resolution, over the same
 * `check` for as long as its module is the one that was imported.
 *
 * @internal
 */
export const sameRules = (
	before: ReadonlyArray<RuleModule> | undefined,
	next: ReadonlyArray<RuleModule> | undefined,
): boolean => {
	const [a, b] = [rulesInForce(before), rulesInForce(next)];
	return (
		missesRules(before) === missesRules(next) &&
		a.length === b.length &&
		a.every((one, at) => {
			const other = b[at];
			return (
				other !== undefined &&
				one.id === other.id &&
				one.files.join("\0") === other.files.join("\0") &&
				one.rules.length === other.rules.length &&
				one.rules.every(({ rule, code }, i) => {
					const same = other.rules[i];
					return (
						same !== undefined &&
						code === same.code &&
						rule.check === same.rule.check &&
						rule.description === same.rule.description &&
						rule.names.join("\0") === same.rule.names.join("\0")
					);
				})
			);
		})
	);
};
