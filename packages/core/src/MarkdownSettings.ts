import { ConfigMerge } from "@effected/config-file";
import type { FileSelector, FileSubject } from "./FileScope.js";
import { selectsFile } from "./FileScope.js";

/**
 * The settings of each markdown rule, by the rule's name as its code spells it (`line-length`): what
 * `[markdown.rules.<rule>]` holds, as written. A rule with no setting has no entry. A map, since a rule's name comes from a
 * config file and may be `constructor`; a setting's name may be any text, so test for one with `Object.hasOwn`.
 *
 * @public
 */
export type MarkdownSettings = ReadonlyMap<string, Readonly<Record<string, unknown>>>;

/**
 * What one override sets of the markdown rules' settings, and the files it does so for.
 *
 * @public
 */
export interface MarkdownSettingsOverride extends FileSelector {
	readonly rules: MarkdownSettings;
}

/**
 * The settings of the markdown rules over a whole bundle: the base ones, and the overrides that set some, in the order
 * they apply.
 *
 * @public
 */
export interface ScopedMarkdownSettings {
	readonly rules: MarkdownSettings;
	readonly overrides: ReadonlyArray<MarkdownSettingsOverride>;
}

/**
 * The settings at one file: the base ones, then those of each override that selects the file, in order. A later table
 * merges over an earlier one key by key, as two layers of a config do: a table within a setting too, while an array is
 * replaced whole. With no file, the base ones.
 *
 * @public
 */
export const markdownSettingsAt = (scoped: ScopedMarkdownSettings, at?: FileSubject): MarkdownSettings => {
	const selected = at === undefined ? [] : scoped.overrides.filter((override) => selectsFile(override, at));
	if (selected.length === 0) return scoped.rules;
	const merged = new Map(scoped.rules);
	for (const { rules } of selected) {
		for (const [rule, settings] of rules) {
			const under = merged.get(rule);
			// `ConfigMerge.deep` writes every key as an own data property, so one named `__proto__` stays data.
			merged.set(rule, under === undefined ? settings : ConfigMerge.deep(under, settings));
		}
	}
	return merged;
};
