import { Schema } from "effect";
import type { UnsafeTextProblem } from "./unsafeText.js";
import { shown } from "./unsafeText.js";

/**
 * Checks that keep a hidden character out of a name or a key in the config (a control, bidi, zero-width or other
 * invisible character), at the position it is spelt in. The offender is shown, never echoed: it is the one thing in
 * the problem that is hostile.
 */

/** The rule one position is held to: `unsafePathProblem` for an identifier a file spells out, `unsafeTextProblem` for a name. */
export type NameRule = (value: string) => UnsafeTextProblem | undefined;

/** The problem for `name`, worded for `what` (`"tag name"`). */
export const hiddenText = (what: string, name: string): string =>
	`the ${what} ${shown(name)} may not hold a control, bidi, zero-width or other invisible character`;

/** The filter issue for `name` at `path`. */
export const hiddenIssue = (path: Array<string>, what: string, name: string): Schema.FilterIssue => ({
	path,
	issue: hiddenText(what, name),
});

/** A check over an array of names: each one passes `rule`. */
export const namesAreVisible = (what: string, rule: NameRule) =>
	Schema.makeFilter((names: ReadonlyArray<string>) =>
		names.flatMap((name): Array<Schema.FilterIssue> => (rule(name) === undefined ? [] : [hiddenIssue([], what, name)])),
	);

/** A check over a record: each key passes `rule`. */
export const keysAreVisible = (what: string, rule: NameRule) =>
	Schema.makeFilter((record: object) =>
		Object.keys(record).flatMap(
			(key): Array<Schema.FilterIssue> => (rule(key) === undefined ? [] : [hiddenIssue([], what, key)]),
		),
	);

/** A check over one string that is a name. */
export const nameIsVisible = (what: string, rule: NameRule) =>
	Schema.makeFilter((name: string) => (rule(name) === undefined ? true : hiddenText(what, name)));
