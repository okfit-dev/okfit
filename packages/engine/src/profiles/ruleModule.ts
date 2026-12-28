import type { AnyCheck, CustomMarkdownRules, OkfitConfig } from "@okfit/core";
import { CoreChecks, customMarkdownCheck, lintKeyFor, readCustomMarkdownRules } from "@okfit/core";
import type { FileSystem } from "effect";
import { Effect, Path } from "effect";
import type { Digest } from "effect/crypto";
import type { ProfileHeld } from "../grants/held.js";
import { changedHold, heldFor, scopeCodeOf, withForeignOwnerHint } from "../grants/held.js";
import { judgeCover, pinKeyOf } from "../grants/judge.js";
import type { GrantLookup } from "../grants/reference.js";
import { cleaned, digestOf, importChecked, locateModule, textOf } from "../plugins/moduleFile.js";
import { untrustedLine } from "../render/plainLine.js";
import type { ProfileSourceNote } from "./external.js";
import { foreignOwned } from "./external.js";

/**
 * One `[markdown.custom_rules.<id>]` table as the engine resolved it.
 *
 * - `state`: `loaded`, `rules` are in force; `off`, no level the config sets can switch a rule of it on, so it was not
 *   even read; `disallowed`, the project's config (or the host) switched code off; `untrusted`, the grant, the checkout,
 *   the repository or the owner does not let it run, or it changed while it was loading; `unloadable`, it did not load. A
 *   module that is `disallowed` or `untrusted` was never imported, but for one that changed while it was loading.
 * - `held`: why, for the two held states, with the remedy.
 * - `refusal`: why the current text is not in force: the reason of an `unloadable` module, and of a `loaded` one whose
 *   rules are those of the last text that did load.
 * - `source`: the file, by real path, and the digest of the text that was read; a grant pins both.
 *
 * @public
 */
export interface RuleModule {
	readonly id: string;
	/** The path the config wrote, on one plain line. */
	readonly module: string;
	readonly state: "loaded" | "off" | "disallowed" | "untrusted" | "unloadable";
	readonly rules?: CustomMarkdownRules | undefined;
	readonly held?: ProfileHeld | undefined;
	readonly refusal?: string | undefined;
	readonly source?: ProfileSourceNote | undefined;
}

/**
 * What one table asks for, and what may run it. `root` is the directory of the config that names the module, which it may
 * not leave; `gate` is the hold of every rule that is not about the file itself, asked for the module's real path.
 *
 * @internal
 */
export interface RuleModuleRequest {
	readonly id: string;
	readonly module: string;
	readonly files: ReadonlyArray<string>;
	readonly root: string;
	readonly owner: number | undefined;
	readonly grant: GrantLookup;
	readonly gate: (real: string) => Effect.Effect<ProfileHeld | undefined, never, FileSystem.FileSystem | Path.Path>;
	/** The modules read before it: no rule of this one may have a name of theirs. */
	readonly taken: ReadonlyArray<CustomMarkdownRules>;
}

/** The last rules that loaded from one module (its key is the id and the real path), and the digest they came from. */
interface LastGood {
	readonly rules: CustomMarkdownRules;
	readonly digest: string;
}

/** The most modules a resolver keeps the last good rules of. */
const LAST_GOOD_CAPACITY = 64;

/** What a rule module is called in the words of a hold. */
const subjectOf = (id: string): string => `markdown rules "${untrustedLine(id)}"`;

/** The rules `exported` holds; what reading it throws is the module's own doing, so it is a problem too. */
const readRules = (exported: object, taken: ReadonlyArray<CustomMarkdownRules>) => {
	try {
		return readCustomMarkdownRules(exported, taken);
	} catch (cause) {
		return { problem: `reading what the module exports threw: ${textOf(cause)}` };
	}
};

/**
 * Loads modules of markdown rules through the gate profile code goes through: the file is read as text, confined, bounded
 * and of an extension that is allowed, then judged by its path and the digest of that text, and only then imported, under
 * that digest and within the same import budget and time; it is read again after, and a text that changed meanwhile is given to
 * nobody. Files the module itself imports are not judged, as for a profile's.
 *
 * The rules that loaded last stay in force when a later text of the same file is refused for what it says, for as long as
 * the grant still covers the text they came from. Total: whatever the module does is an answer. A module that blocks the
 * thread cannot be stopped.
 *
 * @internal
 */
export const makeRuleModules = (): ((
	request: RuleModuleRequest,
) => Effect.Effect<RuleModule, never, FileSystem.FileSystem | Path.Path | Digest.Digest>) => {
	const lastGood = new Map<string, LastGood>();
	return (request) => {
		const { id, files, root, grant, taken } = request;
		const scope = { projectRoot: root, confineRoot: root };
		const shown = { id, module: cleaned(scope, [], request.module) };
		const refused = (problem: string) =>
			`markdown rules "${untrustedLine(id)}" (${shown.module}): ${cleaned(scope, [], problem)}`;
		return Effect.gen(function* () {
			const path = yield* Path.Path;
			const located = yield* locateModule(request.module, root, root, {
				what: "the rule module",
				relative: "the rule module must be a path relative to the project root",
			}).pipe(
				Effect.map((file) => ({ file })),
				Effect.catchTag("LoadStop", (stop) => Effect.succeed({ problem: stop.message })),
			);
			if ("problem" in located) return { ...shown, state: "unloadable", refusal: refused(located.problem) } as const;
			const { file } = located;
			const digest = yield* digestOf(file.text);
			const source = { manifest: file.real, digest, role: "markdown-rules" } as const;
			const key = pinKeyOf(grant.root, file.real, path);
			const cover = (of: string) => judgeCover(grant, key, of, subjectOf(id), "rules").held;

			const held = (hold: ProfileHeld) =>
				({
					...shown,
					state: scopeCodeOf(hold) === "disallowed" ? "disallowed" : "untrusted",
					held: hold,
					source,
				}) as const;
			const gated = yield* request.gate(file.real);
			if (gated !== undefined) return held(gated);
			const foreign = yield* foreignOwned(request.owner, [["the rule module", file.real]], grant);
			if (foreign !== undefined) {
				return held(
					heldFor("owner", withForeignOwnerHint(foreign.because, foreign.foreign), { foreignOwner: foreign.foreign }),
				);
			}
			const uncovered = cover(digest);
			if (uncovered !== undefined) return held(uncovered);

			const answer = yield* importChecked(root, file, digest);
			if ("changed" in answer) return held(changedHold(subjectOf(id), answer.changed === "all"));
			const read = "problem" in answer ? answer : readRules(answer.module, taken);
			const good = `${id}\0${file.real}`;
			if ("problem" in read) {
				const refusal = refused(read.problem);
				const last = lastGood.get(good);
				// Read again under the names taken now: the module beside it may have come to use one of its.
				const kept =
					last === undefined || cover(last.digest) !== undefined
						? undefined
						: readRules({ rules: last.rules.rules.map(({ rule }) => rule) }, taken);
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
			lastGood.set(good, { rules, digest });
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
