import { GlobSet } from "@effected/glob";
import { Result, Schema } from "effect";
import type { DiagnosticSeverity } from "./Diagnostic.js";

/**
 * What a file is, as an override's `kinds` names it: a concept, an `index.md`, a `log.md`, (`bundle-file`) a file of the
 * bundle that is none of the three, or (`file`) a file of the repository that is in no bundle, whatever its name.
 *
 * @public
 */
export const FileKind = Schema.Literals(["concept", "index", "log", "bundle-file", "file"]).annotate({
	title: "File kind",
	description:
		"concept — a file that loads as a concept; index — an index.md; log — a log.md; bundle-file — a file of the bundle that is none of the others; file — a file outside every bundle that [markdown] files selects.",
});

/**
 * The type of {@link (FileKind:variable)}.
 *
 * @public
 */
export type FileKind = typeof FileKind.Type;

/**
 * A file a finding is about: its path relative to the project root of the config that judges it, and its kind.
 *
 * @public
 */
export interface FileSubject {
	readonly path: string;
	readonly kind: FileKind;
}

/**
 * Which files an override applies to: `files` are globs relative to the project root of the config that holds them (a
 * `!` entry leaves files out, whatever its place), `kinds` are kinds of file. With both, a file must match both; with
 * neither, no file does.
 *
 * @public
 */
export interface FileSelector {
	readonly files?: ReadonlyArray<string>;
	readonly kinds?: ReadonlyArray<FileKind>;
}

/**
 * The severity a code reports at, or `"off"`: never reported.
 *
 * @public
 */
export type ResolvedSeverity = DiagnosticSeverity | "off";

/**
 * What one override sets a code to, and the files it does so for.
 *
 * @public
 */
export interface SeverityOverride extends FileSelector {
	readonly severity: ResolvedSeverity;
}

/**
 * What a code resolves to: its base severity, and the overrides that set it, in the order they apply.
 *
 * @public
 */
export interface ScopedSeverity {
	readonly severity: ResolvedSeverity;
	readonly overrides: ReadonlyArray<SeverityOverride>;
}

// Keyed by the array itself: a config is resolved once and then asked about every file of the bundle.
const compiled = new WeakMap<ReadonlyArray<string>, GlobSet | undefined>();

/**
 * The set `files` compiles to, or `undefined` for one that does not compile. Decode refuses an entry that does not compile
 * alone, but the entries share one expansion budget here, so a very long list may still fail; so may a config built by
 * hand.
 */
const globSetOf = (files: ReadonlyArray<string>): GlobSet | undefined => {
	if (compiled.has(files)) return compiled.get(files);
	const set = Result.getOrUndefined(GlobSet.compileResult(files));
	compiled.set(files, set);
	return set;
};

/**
 * Whether `selector` applies to the file. A selector with neither `files` nor `kinds`, or whose globs do not compile,
 * applies to none.
 *
 * @public
 */
export const selectsFile = (selector: FileSelector, at: FileSubject): boolean => {
	const { files, kinds } = selector;
	if (files === undefined && kinds === undefined) return false;
	if (kinds !== undefined && !kinds.includes(at.kind)) return false;
	return files === undefined || globSetOf(files)?.matches(at.path) === true;
};

/**
 * The severity at one file: the last override that selects the file wins; with no file, the base severity.
 *
 * @public
 */
export const severityAt = (scoped: ScopedSeverity, at?: FileSubject): ResolvedSeverity =>
	(at === undefined ? undefined : scoped.overrides.findLast((override) => selectsFile(override, at))?.severity) ??
	scoped.severity;

/**
 * Every severity the code can resolve to: the base first, then each override's, each once.
 *
 * @public
 */
export const severitiesOf = (scoped: ScopedSeverity): ReadonlyArray<ResolvedSeverity> => [
	...new Set([scoped.severity, ...scoped.overrides.map((override) => override.severity)]),
];
