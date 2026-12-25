import { LintRule } from "@effected/markdown-lint";
import { Effect } from "effect";
import type { AnyCheck } from "./Check.js";
import { Check } from "./Check.js";
import { MarkdownCode, coreNamespaceOf } from "./CoreCode.js";
import { Diagnostic } from "./Diagnostic.js";
import { Facts } from "./Facts.js";
import { selectsFile } from "./FileScope.js";
import { BUILTIN_RULE_NAMES, customFindings } from "./internal/checks/markdown.js";
import { shown } from "./internal/unsafeText.js";

/**
 * One rule of a project's own rule module under the code okfit reports it with, `markdown/<alias>`: the alias is the
 * rule's first name a code can spell.
 *
 * @public
 */
export interface CustomMarkdownRule {
	readonly rule: LintRule;
	readonly code: MarkdownCode;
	readonly alias: string;
}

/**
 * The rules of one `[markdown.custom_rules.<id>]` table, and the files they judge: globs relative to the project root.
 *
 * @public
 */
export interface CustomMarkdownRules {
	readonly id: string;
	readonly files: ReadonlyArray<string>;
	readonly rules: ReadonlyArray<CustomMarkdownRule>;
}

/** The most rules one module may export. */
const MAX_RULES = 256;

/** Whether `value` is meant as a rule: an object with a `names` and a `check`, whichever copy of the kit made it. */
const isRuleLike = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && "names" in value && "check" in value;

/** What the exports of a module hold that is a rule, or a list of them, each once, in the order of the exports. */
const candidatesOf = (exported: object): ReadonlyArray<unknown> => {
	const found = new Set<unknown>();
	for (const value of Object.values(exported)) {
		if (isRuleLike(value)) found.add(value);
		// A list with a rule in it is a list of rules, so what else it holds is refused and not passed over.
		else if (Array.isArray(value) && value.some(isRuleLike)) for (const one of value) found.add(one);
	}
	return [...found];
};

/** The names of `rules` in upper case, as the kit compares them. */
const namesOf = (rules: ReadonlyArray<CustomMarkdownRule>): ReadonlyArray<string> =>
	rules.flatMap(({ rule }) => rule.names.map((name) => name.toUpperCase()));

/**
 * Reads the rules a module exports: every export that is a rule of `@effected/markdown-lint` (`LintRule`) and every one
 * that is an array of them; any other export is ignored. A rule is judged by its shape, since it may come from another
 * copy of the kit, and it is made again from the fields of one, so nothing else it carries is used.
 *
 * `problem` says why the module is refused, all of it: it exports no rule, a rule is not usable, or a name of one is a
 * built-in rule's, another rule's of the module, or one of `taken` (the modules read before it), whatever its case.
 * Reading an export runs the module's own getters, so this can throw: the caller handles that as it does the import.
 *
 * @public
 */
export const readCustomMarkdownRules = (
	exported: object,
	taken: ReadonlyArray<CustomMarkdownRules> = [],
): { readonly rules: ReadonlyArray<CustomMarkdownRule> } | { readonly problem: string } => {
	const candidates = candidatesOf(exported);
	if (candidates.length === 0) return { problem: "it exports no markdown rule (a `LintRule`, or an array of them)" };
	if (candidates.length > MAX_RULES) return { problem: `it exports more than ${MAX_RULES} rules` };
	const owners = new Map<string, string>(BUILTIN_RULE_NAMES.map((name) => [name.toUpperCase(), "a built-in rule"]));
	for (const { id, rules } of taken) for (const name of namesOf(rules)) owners.set(name, `a rule of "${id}"`);
	const rules: Array<CustomMarkdownRule> = [];
	for (const [at, candidate] of candidates.entries()) {
		if (!isRuleLike(candidate)) return { problem: `entry ${at + 1} of its rules is not a rule` };
		const { names, description, tags, information, check } = candidate;
		let rule: LintRule;
		try {
			rule = LintRule.make({
				names: names as LintRule["names"],
				description: description as string,
				tags: tags as LintRule["tags"],
				...(information === undefined ? {} : { information: information as string }),
				check: check as LintRule["check"],
			});
		} catch {
			return {
				problem: `rule ${at + 1} is not a usable \`LintRule\`: it needs names (each once), a description, tags that are no names, and a check function`,
			};
		}
		for (const name of rule.names) {
			const owner = owners.get(name.toUpperCase());
			if (owner !== undefined) return { problem: `its rule name ${shown(name)} is already the name of ${owner}` };
		}
		for (const name of rule.names) owners.set(name.toUpperCase(), "another rule of the module");
		const alias = rule.names.find((name) => coreNamespaceOf(`markdown/${name}`) !== undefined);
		if (alias === undefined) {
			return {
				problem: `its rule ${shown(rule.name)} has no name a code can spell: lower-case letters, digits and hyphens, such as "changeset-heading"`,
			};
		}
		rules.push({ rule, code: MarkdownCode.make(`markdown/${alias}`), alias });
	}
	return { rules };
};

const NONE_OFF: ReadonlySet<string> = new Set();

/**
 * The check that runs one module's rules over a Markdown document, in a bundle or not, as `CoreChecks.markdown` runs the
 * built-in ones: each at its own level and under its own settings, `off` ones not run at all. It says nothing of a file
 * `custom.files` does not select; `prefix` is what a path relative to the bundle's root takes in front to be relative to
 * the project root.
 *
 * Each rule runs apart from the others. One that throws gives, for that file, one finding under its own code that says so in
 * the words of `describe`, and the rest go on. A rule is synchronous code: one that does not return cannot be stopped. A
 * fix a rule offers is never `safe`: okfit cannot know that it leaves what the document says as it is.
 *
 * @public
 */
export const customMarkdownCheck = (
	custom: CustomMarkdownRules,
	options: { readonly prefix?: string; readonly describe: (error: unknown) => string },
): AnyCheck =>
	Check.make({
		id: `markdown/${custom.id}`,
		codes: custom.rules.map(({ code }) => code),
		source: "markdown",
		scope: "document",
		documents: "all",
		status: "implemented",
		kind: "memoized",
		reads: { markdown: Facts.Markdown, settings: Facts.MarkdownSettings },
		run: ({ file = "", values: { markdown, settings }, off }) =>
			Effect.sync(() =>
				selectsFile({ files: custom.files }, { path: `${options.prefix ?? ""}${file}`, kind: "file" })
					? customFindings(file, markdown, settings, off ?? NONE_OFF, custom.rules, options.describe).map((entry) =>
							Diagnostic.make({ file, severity: "error", ...entry }),
						)
					: [],
			),
	});
