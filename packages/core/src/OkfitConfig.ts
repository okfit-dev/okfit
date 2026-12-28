import type { ConfigReadError } from "@effected/config-file";
import { ConfigFile, ConfigMerge } from "@effected/config-file";
import { TomlCodec } from "@effected/config-file/toml";
import { GitRef } from "@effected/git";
import { GlobPattern } from "@effected/glob";
import { HostedSchema } from "@effected/schemastore";
import type { FileSystem } from "effect";
import {
	Duration,
	Effect,
	Option,
	Result,
	Schema,
	SchemaAST,
	SchemaGetter,
	SchemaIssue,
	SchemaTransformation,
} from "effect";
import { Actor, ActorPattern } from "./Actor.js";
import type { MarkdownCode } from "./CoreCode.js";
import { coreNamespaceOf } from "./CoreCode.js";
import type { LintCode } from "./Diagnostic.js";
import { isLintCode } from "./Diagnostic.js";
import type { FileSelector, FileSubject, ResolvedSeverity, ScopedSeverity } from "./FileScope.js";
import { FileKind, severityAt } from "./FileScope.js";
import { INTEGRITY_KEY } from "./Integrity.js";
import { controlCharacterProblem } from "./internal/controlCharacter.js";
import { hiddenIssue, hiddenText, keysAreVisible, nameIsVisible, namesAreVisible } from "./internal/hiddenNames.js";
import { PLACEHOLDER_NAME_PATTERN, placeholdersIn } from "./internal/placeholders.js";
import { SCAFFOLD_RESERVED_KEYS } from "./internal/scaffoldKeys.js";
import { withMergedShapes } from "./internal/shapeMerge.js";
import { isLintStray, unknownPathsOf } from "./internal/unknownPaths.js";
import type { UnsafeTextProblem } from "./internal/unsafeText.js";
import { unsafeBodyProblem, unsafePathProblem, unsafeTextProblem } from "./internal/unsafeText.js";
import {
	LintConfig,
	LintLevel,
	LintNamespaceTable,
	LintTable,
	isTable,
	lintKeyFor,
	lintLevelIn,
	lintNamespaceTable,
} from "./LintTable.js";
import type { MarkdownSettings, ScopedMarkdownSettings } from "./MarkdownSettings.js";
import { PluginTables } from "./PluginTable.js";
import type { ProfileCode } from "./ProfileCode.js";
import { LOCAL_NAME_PATTERN } from "./ProfileCode.js";
import { Reference } from "./Reference.js";
import { RepoIdentity } from "./RepoIdentity.js";
import { ShapeDeclaration } from "./Shape.js";
import { StyleSelection, StyleTables } from "./Style.js";

// `LintLevel`, `LintTable` and the rest of the `[lint]` schemas live in ./LintTable.js; they stay reachable from this module.
export { LintConfig, LintLevel, LintNamespaceTable, LintTable };

const SHORT_DURATION_RE = /^(\d+)(h|d|w)$/;
const LONG_DURATION_RE = /^\d+(?:\.\d+)?\s+(?:nanos?|micros?|millis?|seconds?|minutes?|hours?|days?|weeks?)$/;
// The union of the two regexes above, as a single check on the encoded
// string (I4): unlike a raw `pattern` annotation key, `Schema.isPattern`'s
// check is what `Schema.toJsonSchemaDocument` actually lowers into the
// document's `pattern` keyword (the same mechanism `Actor.ts` uses), so an
// editor rejects a value (e.g. "soon") that okfit itself would otherwise
// fail the whole config load on. The `u` flag is load-bearing: `isPattern`
// exports a `pattern` only for a Unicode-mode RegExp (EF/Schema.ts isPattern).
const STALE_AFTER_PATTERN_RE =
	/^(?:\d+[hdw]|\d+(?:\.\d+)?\s+(?:nanos?|micros?|millis?|seconds?|minutes?|hours?|days?|weeks?))$/u;
const HOUR_MILLIS = 3_600_000;
const DAY_MILLIS = 86_400_000;
const WEEK_MILLIS = 604_800_000;

const parseStaleAfter = (input: string): Option.Option<Duration.Duration> => {
	const short = SHORT_DURATION_RE.exec(input);
	if (short !== null) {
		const amount = Number(short[1]);
		switch (short[2]) {
			case "h":
				return Option.some(Duration.hours(amount));
			case "d":
				return Option.some(Duration.days(amount));
			default:
				return Option.some(Duration.weeks(amount));
		}
	}
	if (LONG_DURATION_RE.test(input)) {
		return Duration.fromInput(input as Duration.Input);
	}
	return Option.none();
};

const formatStaleAfter = (duration: Duration.Duration): string => {
	const millis = Duration.toMillis(duration);
	if (Number.isInteger(millis) && millis >= 0) {
		if (millis !== 0 && millis % WEEK_MILLIS === 0) return `${millis / WEEK_MILLIS}w`;
		if (millis % DAY_MILLIS === 0) return `${millis / DAY_MILLIS}d`;
		if (millis % HOUR_MILLIS === 0) return `${millis / HOUR_MILLIS}h`;
	}
	return `${millis} millis`;
};

/**
 * `lifecycle.default_stale_after` codec: `^(\d+)(h|d|w)$` or Effect's
 * `"<n> <unit>"` form decodes to a `Duration` (D-30). Encoding emits the
 * shortest exact `w`/`d`/`h` spelling, otherwise `"<n> millis"`.
 *
 * @remarks
 * `@effected/toml` has no duration syntax and `Schema.DurationFromString`
 * rejects `"90d"`, so this is core's own codec (effected-yaml-toml-config-file-app.md §2).
 *
 * @public
 */
export const StaleAfterDuration: Schema.Codec<Duration.Duration, string> = Schema.annotateEncoded<
	Schema.Codec<Duration.Duration, string>
>({
	title: "Stale-after duration",
	description:
		'How long a concept may go unedited before lint `stale` fires. Accepts "<n>h", "<n>d", "<n>w", or Effect\'s "<n> <unit>" long form.',
	default: "90d",
	examples: ["90d", "2w", "12h"],
})(
	Schema.String.pipe(
		Schema.check(
			Schema.isPattern(STALE_AFTER_PATTERN_RE, {
				message: 'expected "<n>h", "<n>d", "<n>w" or "<n> <unit>"',
			}),
		),
		Schema.decodeTo(Schema.Duration, {
			decode: SchemaGetter.transformEffect<Duration.Duration, string>((input, options) =>
				Option.match(parseStaleAfter(input), {
					onNone: () =>
						Effect.fail(
							new SchemaIssue.InvalidValue(
								{ message: `expected "<n>h", "<n>d", "<n>w" or "<n> <unit>", got ${JSON.stringify(input)}` },
								input,
								options,
							),
						),
					onSome: Effect.succeed,
				}),
			),
			encode: SchemaGetter.transform(formatStaleAfter),
		}),
	),
);

/**
 * A `types.<Name>.fields.<key>` declaration (spec 4.2): a description plus
 * either an enum of values with descriptions or `kind = "path"`.
 * @public
 */
export const FieldDeclaration = Schema.Struct({
	description: Schema.String.annotate({ description: "What this extension field means." }),
	values: Schema.optionalKey(
		Schema.Record(Schema.String, Schema.String)
			// An allowed value is not refused for a hidden character, as a type name is not (#581): front ends clean the names they show.
			.annotate({
				description: "The allowed values, each with a one-sentence description.",
			}),
	),
	kind: Schema.optionalKey(
		Schema.Literal("path").annotate({
			description: '"path": the value is a concept id or file path, not one of an enumerated set.',
			examples: ["path"],
		}),
	),
	list: Schema.optionalKey(
		Schema.Boolean.annotate({
			description:
				"The value is a list or a structure (entries, a mapping), not a string. A scaffold's derived option set leaves such a field, when the type requires it, for the author to write by hand. Absent: false.",
			default: false,
		}),
	),
}).annotate({
	title: "Extension field",
	description: "One `[types.<Name>.fields.<key>]` declaration.",
});

/**
 * One option a scaffold takes: what `okfit new --set <name>=<value>` may set. The value is a string; `values`
 * restricts it to an enum, `kind = "path"` marks it a concept id or file path.
 * @public
 */
export const ScaffoldOption = Schema.Struct({
	description: Schema.String.annotate({ description: "What this option sets." }),
	required: Schema.optionalKey(
		Schema.Boolean.annotate({
			description: "Whether rendering fails when the option is absent. Absent: false.",
			default: false,
		}),
	),
	values: Schema.optionalKey(
		Schema.Record(Schema.String, Schema.String).annotate({
			description: "The allowed values, each with a one-sentence description.",
		}),
	),
	kind: Schema.optionalKey(
		Schema.Literal("path").annotate({
			description: '"path": the value is a concept id or file path, not one of an enumerated set.',
			examples: ["path"],
		}),
	),
}).annotate({
	title: "Scaffold option",
	description: "One `[types.<Name>.scaffold.options.<name>]` declaration.",
});

/**
 * A literal frontmatter value a scaffold writes. A string, or a string inside a list, may hold `{option}`
 * placeholders.
 * @public
 */
export const ScaffoldFrontmatterValue = Schema.Union([
	Schema.String,
	Schema.Finite,
	Schema.Boolean,
	Schema.Array(Schema.String),
]);

/**
 * The type of a {@link (ScaffoldFrontmatterValue:variable)}.
 * @public
 */
export type ScaffoldFrontmatterValue = typeof ScaffoldFrontmatterValue.Type;

/**
 * A `types.<Name>.scaffold` declaration: how a new concept of the type is made. Every piece is optional and a piece
 * left out takes the type's derived one (options for `title`, `description` and the required keys; frontmatter `type`
 * and `status = "draft"`; body `# {title}`; file `{slug}.md`). `{option}` in a string stands for the option's value,
 * `{slug}` for the slug of the `title` option, and `{{` for a literal `{`. `generated.by` and `generated.at` are never
 * written from options.
 * @public
 */
export const ScaffoldDeclaration = Schema.Struct({
	options: Schema.optionalKey(
		Schema.Record(Schema.String, ScaffoldOption)
			.check(Schema.isPropertyNames(Schema.String.check(Schema.isPattern(PLACEHOLDER_NAME_PATTERN))))
			.annotate({
				description:
					"The options the scaffold takes, keyed by name: a letter or underscore, then letters, digits, underscores or hyphens. `slug` is reserved.",
			}),
	),
	frontmatter: Schema.optionalKey(
		Schema.Record(Schema.String, ScaffoldFrontmatterValue).annotate({
			description: `The frontmatter the scaffold writes after \`type\`, in order: literal values, with \`{option}\` in a string standing for an option's value. A key whose whole value is an option left unset is omitted. \`type\` and \`generated\` are written by okfit, and \`verified\` and \`${INTEGRITY_KEY}\` only by a human and \`okfit sync\`: none may be set here.`,
		}),
	),
	body: Schema.optionalKey(
		Schema.String.annotate({
			description:
				'The body template. `{option}` stands for an option\'s value and `{slug}` for the slug of `title`. `{{` is a literal `{` and a `}` is always literal text with no escape of its own, so `{{title}` is the text `{title}` and `{{title}}` is `{title}}`. A `{` that opens no placeholder (`{ "a": 1 }`) is literal too. It may not hold a bidi, invisible or control character other than a tab and a line break.',
			examples: ["# {title}\n\n## Ingredients\n"],
		}),
	),
	file: Schema.optionalKey(
		Schema.String.annotate({
			description:
				"The new concept's path relative to the bundle root, with `{option}` and `{slug}` placeholders; it must end in `.md`. `{{` is a literal `{` and a `}` is always literal text, so `{{title}}` is `{title}}`. No segment may be empty, start with a dot (a hidden name such as `.git`), end in a space or a dot, hold `:` or a backslash, or be a Windows device name (`con`, `prn`, `aux`, `nul`, `com1` to `com9`, `lpt1` to `lpt9`, with or without an extension), and the file may not be `index.md` or `log.md` in any letter case.",
			examples: ["recipes/{slug}.md"],
		}),
	),
})
	.annotate({
		title: "Concept scaffold",
		description: "One `[types.<Name>.scaffold]` declaration: how a new concept of this type is made.",
	})
	.check(
		Schema.makeFilter((declaration) => {
			const problems: Array<Schema.FilterIssue> = [];
			for (const key of SCAFFOLD_RESERVED_KEYS) {
				if (Object.hasOwn(declaration.frontmatter ?? {}, key)) {
					problems.push({
						path: ["frontmatter", key],
						issue: `"${key}" is written by okfit or by a human (never by a scaffold) and may not be set in a scaffold's frontmatter`,
					});
				}
			}
			if (Object.hasOwn(declaration.options ?? {}, "slug")) {
				problems.push({ path: ["options", "slug"], issue: '"slug" is reserved for the slug of the title option' });
			}
			if (declaration.options !== undefined) {
				const used = placeholdersIn(declaration);
				for (const name of used) {
					if (name !== "slug" && !Object.hasOwn(declaration.options, name)) {
						problems.push({
							path: ["options"],
							issue: `a template uses {${name}}, which the scaffold declares no option for`,
						});
					}
				}
				if (used.includes("slug") && !Object.hasOwn(declaration.options, "title")) {
					problems.push({ path: ["options"], issue: "a template uses {slug}, which needs a `title` option" });
				}
			}
			// A frontmatter key is an identifier the file spells out, so the strict path rule holds it (a joiner too). It is
			// shown, never echoed, in the problem: the key is the one thing that is hostile.
			for (const key of Object.keys(declaration.frontmatter ?? {})) {
				if (unsafePathProblem(key) !== undefined) {
					problems.push(hiddenIssue(["frontmatter"], "frontmatter key", key));
				}
			}
			// What a template writes is what a reader sees: no bidi, invisible or control character in a literal either.
			const literals: Array<{
				path: Array<string>;
				text: string | undefined;
				check: (text: string) => UnsafeTextProblem | undefined;
			}> = [
				{ path: ["file"], text: declaration.file, check: unsafePathProblem },
				{ path: ["body"], text: declaration.body, check: unsafeBodyProblem },
			];
			for (const [key, value] of Object.entries(declaration.frontmatter ?? {})) {
				if (typeof value === "string")
					literals.push({ path: ["frontmatter", key], text: value, check: unsafeTextProblem });
				else if (Array.isArray(value)) {
					for (const [index, item] of value.entries()) {
						literals.push({ path: ["frontmatter", key, String(index)], text: item, check: unsafeTextProblem });
					}
				}
			}
			for (const { path, text, check } of literals) {
				if (text === undefined) continue;
				const problem = check(text);
				if (problem !== undefined) {
					problems.push({
						path,
						issue:
							problem === "control-character"
								? "a template may not hold a control character"
								: "a template may not hold a bidi, zero-width or other invisible character",
					});
				}
			}
			return problems;
		}),
	);

/**
 * The type of a {@link (ScaffoldDeclaration:variable)}.
 * @public
 */
export type ScaffoldDeclaration = typeof ScaffoldDeclaration.Type;

/**
 * A `types.<Name>` declaration (spec 4.2).
 * @public
 */
export const TypeDeclaration = Schema.Struct({
	description: Schema.optionalKey(
		Schema.String.annotate({ description: "One-sentence summary of what this type represents." }),
	),
	guidance: Schema.optionalKey(
		Schema.String.annotate({
			description: "Longer guidance shown to an authoring agent or human writing a concept of this type.",
		}),
	),
	required: Schema.optionalKey(
		Schema.Array(Schema.String).annotate({
			description: "Frontmatter keys a concept of this type must carry, beyond `concepts.required`.",
		}),
	),
	require_verified: Schema.optionalKey(
		Schema.Boolean.annotate({
			description:
				"Whether a concept of this type must carry a `verified` entry to satisfy lint `require-verified-unmet`; a concept with status draft is exempt.",
			default: false,
		}),
	),
	fields: Schema.optionalKey(
		Schema.Record(Schema.String, FieldDeclaration)
			// A field key is left alone for the same reason.
			.annotate({
				description: "Extension fields this type's frontmatter may declare.",
			}),
	),
	scaffold: Schema.optionalKey(ScaffoldDeclaration),
	shape: Schema.optionalKey(ShapeDeclaration),
})
	.annotate({
		title: "Concept type",
		description: "One `[types.<Name>]` declaration.",
	})
	.check(
		Schema.makeFilter((declaration) =>
			// A required key is spelt out as a frontmatter key by a scaffold, so it is held to the same strict rule.
			(declaration.required ?? []).flatMap(
				(key): Array<Schema.FilterIssue> =>
					unsafePathProblem(key) === undefined ? [] : [hiddenIssue(["required"], "required key", key)],
			),
		),
	);

/**
 * A `tags.<name>` declaration (spec 4.2).
 * @public
 */
export const TagDeclaration = Schema.Struct({
	description: Schema.optionalKey(
		Schema.String.annotate({ description: "One-sentence summary of what applying this tag means." }),
	),
}).annotate({ title: "Tag", description: "One `[tags.<name>]` declaration." });

/**
 * Scan a glob once, left to right, for a `[` or `{` that never closes; the
 * result is the rejection message tail naming the opener, or `undefined` when
 * none is left open. A backslash escapes the next character; a class closes at
 * the first `]` after at least one member, where a leading `!` or `^` is not a
 * member (so `[]a]` and `[!]a]` are classes but `[]` and `[!]` are not) and a
 * POSIX `[:name:]` inside it is one unit; a `{` inside a class is literal;
 * braces are counted by depth. A stray `]` or `}` is literal text.
 */
const unclosedGlobMessage = (glob: string): string | undefined => {
	let depth = 0; // open `{` groups outside any class
	let classStart = -1; // index of the open `[`, or -1 when not inside a class
	let firstMember = -1; // index of the class's first member: a `]` before it is a member, not the close
	for (let i = 0; i < glob.length; i++) {
		const ch = glob[i];
		if (ch === "\\") {
			i++;
		} else if (classStart >= 0) {
			if (ch === "[" && glob[i + 1] === ":") {
				// `[:name:]` is one unit: skip past its closing `:]` when it is well formed.
				let j = i + 2;
				while (j < glob.length && /[a-z]/.test(glob[j] ?? "")) j++;
				if (j > i + 2 && glob[j] === ":" && glob[j + 1] === "]") i = j + 1;
			} else if (ch === "]" && i > firstMember) {
				classStart = -1;
			}
		} else if (ch === "[") {
			classStart = i;
			firstMember = glob[i + 1] === "!" || glob[i + 1] === "^" ? i + 2 : i + 1;
		} else if (ch === "{") {
			depth++;
		} else if (ch === "}" && depth > 0) {
			depth--;
		}
	}
	if (classStart >= 0) {
		return `"[" opens a character class that never closes; to match a literal bracket write '\\[' in single quotes or "\\\\[" in double quotes`;
	}
	return depth > 0
		? `"{" opens a brace group that never closes; to match a literal brace write '\\{' in single quotes or "\\\\{" in double quotes`
		: undefined;
};

/** Why `glob` is no glob okfit can match with, or `undefined`. */
const globProblem = (glob: string): string | undefined => {
	const unclosed = unclosedGlobMessage(glob);
	if (unclosed !== undefined) return `Expected a valid glob pattern, got ${JSON.stringify(glob)}: ${unclosed}`;
	return Result.isSuccess(GlobPattern.compileResult(glob))
		? undefined
		: `Expected a valid glob pattern, got ${JSON.stringify(glob)}`;
};

/**
 * Why `entry` cannot stand in an override's `files`, or `undefined`: a hidden character (shown, and then not judged
 * further, so no other message echoes it), else that it holds no glob, else what is wrong with the glob after a leading `!`.
 */
const fileGlobProblem = (entry: string): string | undefined => {
	if (unsafePathProblem(entry) !== undefined) return hiddenText("glob", entry);
	if (entry === "") return 'Expected a glob, got "": an empty entry matches no file, so leave it out';
	if (entry === "!")
		return 'Expected a glob after "!", got nothing: write the files to leave out, as in "!okf/keep.md"';
	return globProblem(entry.startsWith("!") ? entry.slice(1) : entry);
};

// Annotations go on the bare string BEFORE the checks: a check built with `makeFilter` has no JSON Schema
// form, and a string whose last check is one drops its own annotations when lowered.
const nameSchema = (annotations: {
	readonly title: string;
	readonly description: string;
	readonly examples: ReadonlyArray<string>;
}) =>
	Schema.String.annotate(annotations)
		.check(Schema.isPattern(Reference.NAME_PATTERN))
		.check(
			Schema.makeFilter(
				(value: string) =>
					Reference.isValidName(value) ||
					`Expected a name that is not a reserved URL scheme, got ${JSON.stringify(value)}`,
			),
		);

const NAME_DESCRIPTION =
	"a lower-case letter, then lower-case letters, digits or hyphens, two to 32 characters in all. A URL scheme such as http, https, git or file is reserved.";

// A bundle, checkout or reference name, as a key (`isPropertyNames`) or an array member.
const ReferenceName = nameSchema({
	title: "Name",
	description: `A bundle, checkout or reference name: ${NAME_DESCRIPTION}`,
	examples: ["company", "kit"],
});

/** The id of an override or the name of a markdown rule, as a key (`isPropertyNames`). */
const localName = (title: string, description: string, example: string) =>
	Schema.String.annotate({
		title,
		description: `${description}: a lower-case letter, then lower-case letters, digits or hyphens, up to 64 characters in all.`,
		examples: [example],
	}).check(Schema.isPattern(LOCAL_NAME_PATTERN));

// `[markdown]`, at the root and in an override. No rule exists yet to judge a rule's settings, so they are an open record.
const MARKDOWN_TABLE_FIELDS = {
	rules: Schema.optionalKey(
		Schema.Record(
			Schema.String,
			Schema.Record(Schema.String, Schema.Unknown)
				.annotate({
					title: "Rule settings",
					description: "One rule's settings. They are kept as written: okfit does not check them yet.",
				})
				.check(keysAreVisible("rule setting", unsafePathProblem)),
		)
			.check(Schema.isPropertyNames(localName("Rule name", "A markdown rule's name", "line-length")))
			.annotate({
				title: "Markdown rule settings",
				description:
					"One table per rule, keyed by the rule's name as its code spells it: [markdown.rules.line-length]. Whether a rule reports, and how, is set in [lint.markdown].",
			}),
	),
};

/**
 * `[markdown]` in an override and in a profile: the rules' settings alone.
 *
 * @internal
 */
export const MarkdownTable = Schema.Struct(MARKDOWN_TABLE_FIELDS).annotate({
	title: "Markdown rules",
	description: "How the markdown rules judge a file. Their severities are in [lint.markdown].",
});

/** Whether a file `glob` matches could be outside the directory it is relative to. A class (`[.]`) matches only names a listing holds. */
const canEscape = (glob: string): boolean => {
	const plain = glob.replaceAll("\\", "");
	return /^[{(]?(?:\/|[A-Za-z]:)/.test(plain) || /(?:^|[/{(,|])\.\.(?:$|[/}),|])/.test(plain);
};

/** Why `entry` cannot stand in `[markdown] files`, or `undefined`. */
const repositoryGlobProblem = (entry: string): string | undefined =>
	fileGlobProblem(entry) ??
	(canEscape(entry.startsWith("!") ? entry.slice(1) : entry)
		? `Expected a glob inside the project root, got ${JSON.stringify(entry)}: write it relative to the project root, with no ".." segment`
		: undefined);

/** Why `entry` cannot stand in `[markdown] exclude`, or `undefined`. */
const excludeGlobProblem = (entry: string): string | undefined =>
	entry.startsWith("!")
		? `Expected a glob of files to leave out, got ${JSON.stringify(entry)}: an entry of \`exclude\` has no leading "!"`
		: repositoryGlobProblem(entry);

/** A list of file globs that leaves out what its `!` entries match, so one entry at least must be no exclusion. */
const fileGlobs = (
	problem: (entry: string) => string | undefined,
	annotations: {
		readonly title: string;
		readonly description: string;
		readonly examples: ReadonlyArray<ReadonlyArray<string>>;
	},
) =>
	Schema.Array(Schema.String.check(Schema.makeFilter((entry: string) => problem(entry) ?? true)))
		.annotate(annotations)
		.check(Schema.isMinLength(1, { message: "`files` must hold at least one glob; leave the key out instead" }))
		.check(
			Schema.makeFilter(
				(files: ReadonlyArray<string>) =>
					files.length === 0 ||
					files.some((entry) => !entry.startsWith("!")) ||
					'`files` must hold at least one glob that does not start with "!": a "!" entry only leaves files out',
			),
		);

/** `[markdown.custom_rules]`: the project's own rules, a project's to supply for the same reason as `files`. */
const CustomRulesTable = Schema.Record(
	Schema.String,
	Schema.Struct({
		module: Schema.String.annotate({
			title: "Rule module",
			description:
				"The ES module (.js, .mjs, .ts or .mts) that exports the rules: a path relative to the project root, which must resolve, through any link, inside the project. Each export that is a `LintRule` of @effected/markdown-lint, or an array of them, is a rule.",
			examples: ["lint/changeset-rules.mjs"],
		}).check(nameIsVisible("rule module", unsafePathProblem)),
		files: fileGlobs(repositoryGlobProblem, {
			title: "Files of the rules",
			description:
				"Globs of the Markdown files these rules judge, relative to the project root, among those okfit lints: the files of the project's own bundle and the ones `[markdown] files` selects. An entry that starts with `!` leaves files out, whatever its place in the list.",
			examples: [[".changeset/*.md"]],
		}),
	}).annotate({ title: "Custom rule module", description: "One module of the project's own markdown rules." }),
)
	.check(Schema.isPropertyNames(localName("Rule module id", "The id of a rule module", "changesets")))
	.annotate({
		title: "The project's own markdown rules",
		description:
			"Modules of markdown rules the project supplies, one table each: [markdown.custom_rules.changesets]. A rule reports as `markdown/<name>` and is off until [lint.markdown] sets its level; it may not take a built-in rule's name. A module is code: it is imported only when `[profiles] allow_code = true` is set and the user has granted the repository with `okfit trust` (or `OKFIT_TRUSTED_ROOTS` in CI), and one in a declared checkout only when that checkout is `trusted` too. Only the project's own config sets it: the key is ignored in the config of a mounted bundle.",
	});

// `[markdown]` at the root, which also says which files outside every bundle the rules judge: a project's to say, so
// neither an override nor a profile has these keys.
const ProjectMarkdownTable = Schema.Struct({
	...MARKDOWN_TABLE_FIELDS,
	files: Schema.optionalKey(
		fileGlobs(repositoryGlobProblem, {
			title: "Repository files",
			description:
				"Globs of the Markdown files outside every bundle that the markdown rules and `hard_wrapped_paragraph` judge too, relative to the project root. Absent: none, and only the files of a bundle are linted. Of the files git lists (those it ignores are left out; in a project with no git repository, every file), a file in a bundle or in a declared checkout is never one of these. An entry that starts with `!` leaves files out, whatever its place in the list. No glob may leave the project root. A wildcard never matches a segment that starts with a dot. Only the project's own config sets it: the key is ignored in the config of a mounted bundle.",
			examples: [["**/*.md"], ["README.md", "docs/**/*.md"]],
		}),
	),
	exclude: Schema.optionalKey(
		Schema.Array(Schema.String.check(Schema.makeFilter((entry: string) => excludeGlobProblem(entry) ?? true))).annotate(
			{
				title: "Excluded repository files",
				description:
					"Globs of the files that `files` selects and those checks leave alone, relative to the project root. It does nothing without `files`, and never leaves out a file of a bundle.",
				examples: [["**/CHANGELOG.md"]],
			},
		),
	),
	custom_rules: Schema.optionalKey(CustomRulesTable),
}).annotate({
	title: "Markdown rules",
	description:
		"How the markdown rules judge a file, which files outside every bundle they judge, and the project's own rules. Their severities are in [lint.markdown].",
});

const OverrideTable = Schema.Struct({
	files: Schema.optionalKey(
		fileGlobs(fileGlobProblem, {
			title: "Files",
			description:
				"Globs of the files this override applies to, relative to the project root of the config that holds it. An entry that starts with `!` leaves files out, whatever its place in the list. At least one entry must not start with `!`. A path has no leading `./` and no trailing `/`: `okf/generated/**` selects what a directory holds. A wildcard never matches a segment that starts with a dot, so `**` selects nothing in a bundle at `.okf`: name the segment, as in `.okf/**`.",
			examples: [["okf/generated/**", "!okf/generated/keep.md"]],
		}),
	),
	kinds: Schema.optionalKey(
		Schema.Array(FileKind)
			.annotate({
				title: "File kinds",
				description: "The kinds of file this override applies to. When `files` is set too, a file must match both.",
				examples: [["index", "log"]],
			})
			.check(Schema.isMinLength(1, { message: "`kinds` must hold at least one kind; leave the key out instead" })),
	),
	lint: Schema.optionalKey(LintConfig),
	markdown: Schema.optionalKey(MarkdownTable),
}).annotate({
	title: "Override",
	description:
		"One `[overrides.<id>]` table: the files it applies to (`files`, `kinds` or both; with neither it applies to none) and what it sets for them.",
});

/**
 * What an agent may do with a bundle or checkout.
 *
 * @public
 */
export const Access = Schema.Literals(["read", "read-write"]).annotate({
	title: "Access",
	description:
		'"read" lets an agent read the bundle; "read-write" also lets it write. A checkout may narrow what the repository allows, never widen it.',
	examples: ["read", "read-write"],
});

/**
 * The type of `Access`.
 * @public
 */
export type Access = typeof Access.Type;

const repoField = (title: string, description: string) =>
	Schema.String.annotate({
		title,
		description,
		examples: ["savvy-web/okf-sandbox", "https://github.com/savvy-web/company.git"],
	}).check(
		Schema.makeFilter(
			(value: string) =>
				Option.isSome(RepoIdentity.normalize(value)) ||
				`Expected a repository as "owner/name" (GitHub), "host/owner/name", or an https, ssh or scp URL (an owner containing a dot needs its host, as in gitlab.com/my.group/proj), got ${JSON.stringify(value)}`,
		),
	);

/** The `private` key of a `[bundles.<name>]` or a `[checkouts.<name>]`: one meaning, worded for each table by `subject`. */
const privateField = (title: string, subject: string) =>
	Schema.Boolean.annotate({
		title,
		description: `${subject} It says that a public file must not name the concepts here: \`private-concept-named\` reports a CLAUDE.md, AGENTS.md or README.md that does, and \`okfit context\` tells an agent before it writes. Only this config file, the project's own, can set it; a \`true\` anywhere in it or in its local overlay wins, so nothing can withdraw it. okfit never looks the visibility up online.`,
		examples: [true],
	});

/** A string check refusing control characters, for a path key. */
const noControlCharacters = Schema.makeFilter((value: string) => {
	const problem = controlCharacterProblem(value);
	return problem === undefined
		? true
		: `Expected a path with no control characters, but ${JSON.stringify(value)} ${problem}`;
});

/** Why `value` cannot be where git fetches a checkout from, or `undefined`: everything else git accepts is allowed. */
const fetchUrlProblem = (value: string): string | undefined => {
	if (value.trim() === "") return "is empty";
	if (value.startsWith("-")) return 'starts with "-", which git would read as an option';
	if (/^(ext|fd)::/i.test(value.trim())) return "uses a transport that runs a command (ext:: or fd::)";
	return undefined;
};

/** Why `value` is not a directory inside a repository, or `undefined` when it is one. */
const repositoryPathProblem = (value: string): string | undefined => {
	if (value.trim() === "") return "is empty";
	const control = controlCharacterProblem(value);
	if (control !== undefined) return control;
	if (value.includes("\\")) return "contains a backslash";
	if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return "is absolute";
	if (value.split("/").some((segment) => segment === ".." || segment === ".")) return 'has a "." or ".." segment';
	return undefined;
};

type LintTableKey = keyof typeof LintTable.fields;

/**
 * The `OkfitConfig` struct schema. Exported only so the `OkfitConfigFields`
 * type below is reachable from the rollup; the barrel never re-exports this
 * value, so it stays out of the named public surface.
 * @public
 */
export const okfitConfigFields = Schema.Struct({
	okf_version: Schema.optionalKey(
		Schema.String.annotate({
			title: "OKF spec version",
			description:
				"The okf_version okfit writes into a bundle-root index.md that declares none (okfit init, okfit sync). The bundle's own declaration decides how it is read. When the root index.md declares a different version, the lint config-okf-version-stale reports this value as stale.",
			examples: ["0.3"],
		}),
	),
	repo: Schema.optionalKey(
		repoField(
			"This repository",
			'The consumer\'s own repository as "owner/name" (GitHub) or a git URL. Falls back to the origin remote of the project root. Lets a reference to this repository resolve to the project root.',
		),
	),
	bundle: Schema.optionalKey(
		Schema.Struct({
			name: Schema.optionalKey(
				nameSchema({
					title: "Bundle name",
					description: `The bundle's name, defaulting to the base name of the bundle directory: ${NAME_DESCRIPTION}`,
					examples: ["patterns"],
				}),
			),
			path: Schema.optionalKey(
				Schema.String.annotate({
					title: "Bundle directory",
					description: "The OKF bundle's root directory, relative to the project root.",
					default: "okf",
					examples: ["okf"],
				}).check(noControlCharacters),
			),
			access: Schema.optionalKey(
				Schema.Literal("read").annotate({
					title: "Access ceiling",
					description:
						"\"read\", the only value, makes this bundle read-only wherever another project mounts it, whatever that project's own `access` says. Absent means no ceiling. It is read from the okfit.toml at the bundle's root, and it does not stop the project whose own bundle this is from writing to it.",
					examples: ["read"],
				}),
			),
			profile: Schema.optionalKey(
				Schema.Union([
					Schema.String.annotate({
						title: "Profile name",
						description:
							'The named profile merged under `DEFAULTS < profile < file`, or "none" to disable profile merging.',
						examples: ["software-project", "none"],
					}).check(nameIsVisible("profile name", unsafePathProblem)),
					Schema.Struct({
						path: Schema.optionalKey(
							Schema.String.annotate({
								title: "Profile path",
								description:
									"A directory holding okfit-profile.toml, or a file with exactly that name, relative to the project root. It must resolve, through any link, inside the project.",
								examples: ["profiles/recipes"],
							}).check(nameIsVisible("profile path", unsafePathProblem)),
						),
						package: Schema.optionalKey(
							Schema.String.annotate({
								title: "Profile package",
								description:
									"An npm package among the project's own dependencies whose package.json names the manifest in `okfit.profile`.",
								examples: ["@acme/okfit-profile"],
							}).check(nameIsVisible("profile package", unsafePathProblem)),
						),
					}).annotate({
						title: "Profile from a path or a package",
						description:
							"A profile that is not built in: set exactly one of `path` and `package`. Only a project's config (its file, its local overlay or --config) can name one. Its code module can run only when `[profiles] allow_code = true` is set in the project's config: for the project's own bundle and for a bundle inside the project's repository that no declared checkout holds; for a bundle in a declared checkout it can run only when that checkout is also `trusted`. Setting those keys does not run it by itself: the user must also grant the repository with `okfit trust` (or `OKFIT_TRUSTED_ROOTS` in CI).  Profile code is fully trusted code: it can hang okfit (the 5 second limit covers only the import promise, not a synchronous loop, a timer or an open handle) and it runs with your permissions.",
					}),
				]).annotate({
					title: "Profile",
					description:
						'The profile merged under `DEFAULTS < profile < file`: a built-in profile\'s name, "none" to disable profile merging, or a table naming a `path` or a `package`.',
					default: "software-project",
				}),
			),
			style: Schema.optionalKey(StyleSelection),
			non_concepts: Schema.optionalKey(
				Schema.Array(Schema.String.check(Schema.makeFilter((value: string) => globProblem(value) ?? true))).annotate({
					title: "Non-concept Markdown",
					description:
						"Globs, relative to the bundle root, of .md files that may have no frontmatter or no type (OKF 0.3 §3.2 lets a bundle hold README.md, AGENTS.md, CONTRIBUTING.md and SKILL.md). A `[` or `{` that never closes is rejected; to match the character itself write '\\[' in single quotes or \"\\\\[\" in double quotes. When set, any other typeless .md is the lint non-concept-unlisted, and the okfit plugin's hook stops an agent writing one. Absent: no restriction.",
					examples: [["**/README.md", "**/AGENTS.md"]],
				}),
			),
		}).annotate({
			title: "Bundle location and profile",
			description: "Where the OKF bundle lives and which profile merges under it.",
		}),
	),
	concepts: Schema.optionalKey(
		Schema.Struct({
			required: Schema.optionalKey(
				Schema.Array(Schema.String)
					.annotate({
						title: "Required frontmatter keys",
						description: "Frontmatter keys every concept must carry, beyond the spec's required set.",
						default: [],
					})
					.check(namesAreVisible("required key", unsafePathProblem)),
			),
			tags: Schema.optionalKey(
				Schema.Struct({
					required: Schema.optionalKey(
						Schema.Array(Schema.String)
							.annotate({
								title: "Required tags",
								description: "Tags every concept must carry.",
								default: [],
							})
							.check(namesAreVisible("required tag", unsafeTextProblem)),
					),
				}),
			),
		}).annotate({
			title: "Concept-level requirements",
			description: "Requirements every concept in the bundle must satisfy, beyond the spec's own.",
		}),
	),
	lifecycle: Schema.optionalKey(
		Schema.Struct({ default_stale_after: Schema.optionalKey(StaleAfterDuration) }).annotate({
			title: "Concept lifecycle",
			description: "Staleness policy for the bundle.",
		}),
	),
	actors: Schema.optionalKey(
		Schema.Struct({
			agent: Schema.optionalKey(
				Actor.annotate({
					title: "Agent actor",
					description: "The actor id an agent writes as `generated.by`.",
				}),
			),
			humans: Schema.optionalKey(
				Schema.Array(ActorPattern).annotate({
					title: "Human actors",
					description:
						'The humans allowed to verify concepts in this bundle: "human:<id>" ids or id globs ("human:spencer*"). Empty or absent lets any resolved identity verify; non-empty makes it an allow-list for okfit verify and the trust signal. Never an email address.',
					default: [],
					examples: [["human:spencer" as ActorPattern], ["human:spencer", "human:team-*"] as Array<ActorPattern>],
				}),
			),
		}).annotate({
			title: "Actor identities",
			description: "Who authors and verifies concepts in this bundle.",
		}),
	),
	lint: Schema.optionalKey(LintConfig),
	markdown: Schema.optionalKey(ProjectMarkdownTable),
	overrides: Schema.optionalKey(
		Schema.Record(Schema.String, OverrideTable)
			.check(Schema.isPropertyNames(localName("Override id", "An override's id", "generated")))
			.annotate({
				title: "Overrides",
				description:
					"Severities and rule settings for some of the files, keyed by an id of your choice. An override beats the base tables for the files it selects; when several select a file they apply in the order of their ids, and the last one that sets a code wins. An override's `[lint.markdown] default` sets every code of the family that the same override does not name, even one that an earlier override or the base table names. Tables with the same id in several config layers merge.",
			}),
	),
	styles: Schema.optionalKey(StyleTables),
	types: Schema.optionalKey(
		Schema.Record(Schema.String, TypeDeclaration)
			// A type name is not refused for a hidden character: #581 declares one on purpose, and every front end cleans a name it shows.
			.annotate({
				title: "Concept type declarations",
				description: "One entry per concept type, keyed by type name.",
			}),
	),
	tags: Schema.optionalKey(
		Schema.Record(Schema.String, TagDeclaration)
			// A tag name is left alone for the same reason as a type name.
			.annotate({
				title: "Tag declarations",
				description: "One entry per tag, keyed by tag name.",
			}),
	),
	bundle_set: Schema.optionalKey(
		Schema.Struct({
			discover: Schema.Array(Schema.String).annotate({
				title: "Discovery globs",
				description:
					"Globs, relative to the project root (the directory of this config file, or for a config at .config/okfit.toml the directory that holds .config, not .config itself), that name the okfit.toml of each bundle the repository holds.",
				examples: [["*/okfit.toml"]],
			}),
		}).annotate({
			title: "Bundle set",
			description: "How a knowledge repository finds the bundles it holds.",
		}),
	),
	bundles: Schema.optionalKey(
		Schema.Record(
			Schema.String,
			Schema.Struct({
				path: Schema.String.annotate({
					title: "Bundle path",
					description: "The bundle's root directory, relative to this config file's directory.",
					examples: ["../shared/okf"],
				}).check(noControlCharacters),
				access: Schema.optionalKey(Access),
				private: Schema.optionalKey(
					privateField(
						"Private bundle",
						"Whether this bundle is private while the project that mounts it is not. Absent means false.",
					),
				),
			}).annotate({ title: "Bundle", description: "A bundle declared directly, with no checkout." }),
		)
			.check(Schema.isPropertyNames(ReferenceName))
			.annotate({
				title: "Bundles",
				description: "Bundles declared directly, keyed by bundle name. Each carries its own okfit.toml.",
			}),
	),
	checkouts: Schema.optionalKey(
		Schema.Record(
			Schema.String,
			Schema.Struct({
				repo: repoField("Checkout repository", "The repository this checkout holds."),
				path: Schema.String.annotate({
					title: "Checkout path",
					description: "Where the checkout sits, relative to this config file's directory.",
					examples: [".repos/company"],
				}).check(noControlCharacters),
				kind: Schema.optionalKey(
					Schema.Literals(["submodule", "clone", "path"]).annotate({
						title: "Checkout kind",
						description: "How the checkout is present: a git submodule, a separate clone, or a plain path.",
						examples: ["submodule"],
					}),
				),
				branch: Schema.optionalKey(
					Schema.String.annotate({
						title: "Checkout branch",
						description:
							'The remote branch a managed checkout follows. Absent: the remote\'s default branch. A git branch name, as `git check-ref-format --branch` accepts it: no ASCII space or control characters, no "..", no leading "-", none of ~ ^ : ? * [ \\, no leading or trailing "/", no trailing "." or ".lock", no "@{"; "HEAD" is refused.',
						examples: ["main", "release/1.x"],
					}).check(GitRef.branchNameCheck),
				),
				url: Schema.optionalKey(
					Schema.String.annotate({
						title: "Checkout URL",
						description:
							"Where to fetch the repository from, when that is not the https URL derived from `repo`: an ssh or scp address, a mirror, GitHub Enterprise, a local path or a file:// URL. `repo` stays the identity references resolve against. May not be empty, hold a control character, start with `-` or use the ext:: or fd:: transports. Not allowed on a submodule from the local config file.",
						examples: ["git@github.com:owner/name.git"],
					})
						.check(noControlCharacters)
						.check(
							Schema.makeFilter((value: string) => {
								const problem = fetchUrlProblem(value);
								return problem === undefined ? true : `Expected a fetch URL, but ${JSON.stringify(value)} ${problem}`;
							}),
						),
				),
				bundles: Schema.optionalKey(
					Schema.Array(ReferenceName).annotate({
						title: "Selected bundles",
						description:
							"Which of the repository's bundles to take. Absent: every bundle its root config discovers, and the bundle a code repository's own config names.",
						examples: [["patterns", "kit"]],
					}),
				),
				access: Schema.optionalKey(Access),
				trusted: Schema.optionalKey(
					Schema.Boolean.annotate({
						title: "Trusted checkout",
						description:
							"Whether okfit may run the code of a profile that a bundle in this checkout names. Absent means false: the profile's manifest still loads, its code module is never imported, and its checks are listed as `checkout-untrusted`. Setting it to true lets that code run on this machine with your permissions once the user has also granted the repository with `okfit trust` (or `OKFIT_TRUSTED_ROOTS` in CI); the key alone runs nothing. It never covers the checkout's git configuration, which stays in untrusted mode. Only this config file (the project's config, or its local overlay while git does not track it) can grant it; a bundle's own config cannot.",
						examples: [true],
					}),
				),
				private: Schema.optionalKey(
					privateField(
						"Private checkout",
						"Whether this repository is private while the project that mounts it is not: every bundle in it is then private. Absent means false.",
					),
				),
				purpose: Schema.optionalKey(
					Schema.String.annotate({
						title: "Purpose",
						description: "What this checkout is for, told to an agent at session start.",
					}),
				),
				layout: Schema.optionalKey(
					Schema.String.annotate({
						title: "Layout",
						description: "How the checkout is organised, told to an agent at session start.",
					}),
				),
				start_here: Schema.optionalKey(
					Schema.String.annotate({
						title: "Start here",
						description: "The first path an agent should read in this checkout.",
					}),
				),
			}).annotate({ title: "Checkout", description: "A repository checkout that is present here." }),
		)
			.check(Schema.isPropertyNames(ReferenceName))
			.annotate({
				title: "Checkouts",
				description: "Repository checkouts present here, keyed by name. A checkout states where a repository is.",
			}),
	),
	references: Schema.optionalKey(
		Schema.Record(
			Schema.String,
			Schema.Struct({
				repo: repoField("Reference repository", "The repository the name stands for."),
				path: Schema.optionalKey(
					Schema.String.annotate({
						title: "Reference path",
						description:
							'A relative directory inside that repository the name is rooted at: no leading "/", drive letter, backslash, "." or ".." segment.',
						examples: ["kit"],
					}).check(
						Schema.makeFilter((value: string) => {
							const problem = repositoryPathProblem(value);
							return problem === undefined
								? true
								: `Expected a relative directory inside the repository, but ${JSON.stringify(value)} ${problem}`;
						}),
					),
				),
			}).annotate({ title: "Reference", description: "What a name: prefix means in this bundle." }),
		)
			.check(Schema.isPropertyNames(ReferenceName))
			.annotate({
				title: "Named references",
				description: "Names a link or resource may use as name:path, keyed by name.",
			}),
	),
	contribute: Schema.optionalKey(
		Schema.Struct({
			flow: Schema.optionalKey(
				Schema.Literals(["pull-request", "push"]).annotate({
					title: "Contribution flow",
					description: "How a change reaches this repository.",
					examples: ["pull-request"],
				}),
			),
			branch: Schema.optionalKey(
				Schema.String.annotate({
					title: "Branch pattern",
					description: "The branch a change is made on; {topic} stands for the change's topic.",
					examples: ["okf/{topic}"],
				}),
			),
			merge: Schema.optionalKey(
				Schema.Literals(["auto-squash", "squash", "none"]).annotate({
					title: "Merge policy",
					description: "How an accepted change is merged.",
					examples: ["auto-squash"],
				}),
			),
			signed: Schema.optionalKey(
				Schema.Boolean.annotate({
					title: "Signed commits",
					description: "Whether commits must be signed.",
				}),
			),
			needs_approval: Schema.optionalKey(
				Schema.Array(Schema.String).annotate({
					title: "Approval globs",
					description: "Globs of paths whose change needs human approval.",
					examples: [[".github/**", "**/okfit.toml"]],
				}),
			),
		}).annotate({
			title: "Contribution policy",
			description: "How to contribute to this knowledge repository.",
		}),
	),
	submit: Schema.optionalKey(
		Schema.Struct({
			sign: Schema.optionalKey(
				Schema.Boolean.annotate({
					title: "Sign commits",
					description: "Sign submitted commits even when the knowledge repository does not require it.",
				}),
			),
		}).annotate({
			title: "Submit",
			description: "How okfit bundles submit behaves for this project.",
		}),
	),
	settle: Schema.optionalKey(
		Schema.Struct({
			sign_in_background: Schema.optionalKey(
				Schema.Boolean.annotate({
					title: "Sign in the background",
					description:
						"Let a background monitor make signed commits for okfit bundles settle. Absent means true; false makes the monitor leave work that needs a signature for the foreground.",
				}),
			),
		}).annotate({
			title: "Settle",
			description: "How okfit bundles settle behaves for this project.",
		}),
	),
	profiles: Schema.optionalKey(
		Schema.Struct({
			allow_code: Schema.optionalKey(
				Schema.Boolean.annotate({
					title: "Allow profile code",
					description:
						"Whether okfit may import and run the code module of a profile named by [bundle.profile] path or package. Absent means false: the code of such a profile is not imported, its manifest still loads, each declared check is listed as `profile-code-disallowed` and a `profile-code-skipped` finding says how to turn it on. Set true in the project's config (okfit.toml, or okfit.local.toml while git does not track it) to run the code of the project's own profile and of one a bundle in this repository names (outside a declared checkout); it then runs on this machine with your permissions whenever okfit validates the project, but only once the user has also granted the repository with `okfit trust` (or `OKFIT_TRUSTED_ROOTS` in CI): the key alone runs nothing, and until then a `profile-code-skipped` finding names the command to run. False wins: it counts if the project's config, its local overlay (okfit.local.toml) or a user-level or system config sets it, so a tracked true never undoes an untracked false and a user-level false holds profile code on this machine. Only false has effect from a user-level or system config: a true there grants nothing (config-misplaced-key), and a bundle's own config cannot set the key at all (config-misplaced-key). Profiles that ship with okfit and a profile with no code module are unaffected. The 5 second limit on an import covers only its promise: a module that blocks the thread or keeps the event loop alive (a timer, an open handle) can hang okfit when code is allowed.",
					examples: [true],
				}),
			),
		}).annotate({
			title: "Profiles",
			description:
				"How okfit treats the code of profiles that are not built in. The project's config and its local overlay can switch it on or off; a user-level or system config can only switch it off.",
		}),
	),
	plugins: Schema.optionalKey(PluginTables),
	load_plugins: Schema.optionalKey(
		Schema.Boolean.annotate({
			title: "Load plugins",
			description:
				"Whether okfit loads the plugins `[plugins]` declares. Absent means true. false in any config, a user-level one included, keeps every plugin that is not built in off; true never undoes a false.",
			examples: [false],
		}),
	),
	extensions: Schema.Record(Schema.String, Schema.Unknown),
	// Wire bookkeeping, not a key a human writes: set by a decode (`unknownPathsOf` over the raw document) when a known table
	// held a key okfit ignored, stripped by the encode, and absent from the published document (`okfitConfigDocumentFields`
	// lists its fields by name). A record keyed by dotted path, so the merge unions the layers; a rebuild of a config that
	// does not carry the field loses it.
	unknownPaths: Schema.optionalKey(
		Schema.Record(Schema.String, Schema.Literal(true)).annotate({
			description:
				"Wire bookkeeping, set by a decode and never written back: the dotted paths of keys under a known table that okfit ignored (`lint.brokn_links`), each mapped to true. The `config-unknown-key` check reports each.",
		}),
	),
});

/**
 * The version of the config JSON Schema {@link okfitConfigDocumentFields}
 * describes, `major.minor` only (no patch segment). Core owns this number
 * because it owns the shape: an additive optional key is a minor bump, a
 * removed or retyped key is a major bump. {@link okfitConfigSchemaHost}
 * derives its published `versions` from this constant rather than
 * restating it, so the two can never disagree; `pnpm schema:check`'s DRIFT
 * check refuses a published document that no longer matches this struct
 * (okfit #137).
 *
 * @public
 */
export const CONFIG_SCHEMA_VERSION = "1.0" as const;

/**
 * Where the published `config` JSON Schema document lives and which
 * version is current — the one identity `lib/configs/schemastore.config.ts`
 * and `@okfit/engine`'s `init` (the `#:schema` directive, via
 * {@link SCHEMA_DIRECTIVE}) both derive from, so the URL a fresh config
 * points at and the one the generated document declares can never disagree
 * (C-18). `versions` derives from {@link CONFIG_SCHEMA_VERSION} (okfit
 * #137) rather than restating the number, so this host and the CLI's
 * `--version` `config-schema` segment can never drift apart. Core owns
 * this identity because it owns the shape and the version; engine's `init`
 * only consumes it (C-22).
 *
 * @public
 */
export const okfitConfigSchemaHost = HostedSchema.github({
	repo: "spencerbeggs/okfit",
	path: "schemas",
	name: "config",
	versions: [CONFIG_SCHEMA_VERSION],
	appendVersion: false,
});

/**
 * C-22's directive `okfit init` writes ahead of a fresh config file, plus
 * the blank line Tombi requires.
 *
 * @public
 */
export const SCHEMA_DIRECTIVE = `#:schema ${okfitConfigSchemaHost.$id}\n\n`;

/**
 * The schema the published JSON Schema document is generated from (C-15):
 * `okfitConfigFields` minus `extensions` (wire bookkeeping no human writes),
 * with an open rest so unknown top-level keys are permitted at the root while
 * every declared table stays closed (C-16, D-31).
 *
 * @public
 */
export const okfitConfigDocumentFields = Schema.StructWithRest(
	Schema.Struct({
		okf_version: okfitConfigFields.fields.okf_version,
		repo: okfitConfigFields.fields.repo,
		bundle: okfitConfigFields.fields.bundle,
		bundle_set: okfitConfigFields.fields.bundle_set,
		bundles: okfitConfigFields.fields.bundles,
		checkouts: okfitConfigFields.fields.checkouts,
		references: okfitConfigFields.fields.references,
		contribute: okfitConfigFields.fields.contribute,
		submit: okfitConfigFields.fields.submit,
		settle: okfitConfigFields.fields.settle,
		profiles: okfitConfigFields.fields.profiles,
		plugins: okfitConfigFields.fields.plugins,
		load_plugins: okfitConfigFields.fields.load_plugins,
		concepts: okfitConfigFields.fields.concepts,
		lifecycle: okfitConfigFields.fields.lifecycle,
		actors: okfitConfigFields.fields.actors,
		lint: okfitConfigFields.fields.lint,
		markdown: okfitConfigFields.fields.markdown,
		overrides: okfitConfigFields.fields.overrides,
		styles: okfitConfigFields.fields.styles,
		types: okfitConfigFields.fields.types,
		tags: okfitConfigFields.fields.tags,
	}),
	[Schema.Record(Schema.String, Schema.Unknown)],
).annotate({
	title: "okfit config",
	description:
		"okfit's TOML config file (OKF spec 4.2). Unrecognized top-level keys are preserved verbatim and produce a config-unknown-key warning, never a validation error.\nhttps://github.com/spencerbeggs/okfit#configuration",
	"x-tombi-toml-version": "v1.1.0",
});

/**
 * The decoded config: spec 4.2's shape as a plain object (D-28). Every key is
 * optional except `extensions`, which holds unknown top-level keys verbatim (D-31). `unknownPaths`, set by a decode and
 * only when it dropped something, is a record keyed by the dotted path of each key under a known table that okfit
 * ignored (`lint.brokn_links`). It is read evidence, not content: the encode never writes it, a config built any other way
 * does not have it, and the merge unions the records of its layers.
 * @public
 */
export type OkfitConfig = typeof okfitConfigFields.Type;

/**
 * A knowledge repository's `[contribute]` table: how a change reaches it.
 * @public
 */
export type ContributeConfig = NonNullable<OkfitConfig["contribute"]>;

/**
 * The field shape behind `OkfitConfig`, exported type-only so the barrel can
 * re-export the name without adding a runtime value to the public surface.
 * @public
 */
export type OkfitConfigFields = typeof okfitConfigFields.fields;

type OkfitConfigEncoded = (typeof okfitConfigFields)["Encoded"];
interface RawTable {
	readonly [key: string]: unknown;
}

const RawTable = Schema.Record(Schema.String, Schema.Unknown);
// The two fields the wire fills in itself: a key of that name in a file is an ordinary unknown key.
const WIRE_FIELDS: ReadonlySet<string> = new Set(["extensions", "unknownPaths"]);
const KNOWN_KEYS = new Set(Object.keys(okfitConfigFields.fields).filter((key) => !WIRE_FIELDS.has(key)));

// `[lint]` once ignored a key it did not know. It now keeps a table (`[lint.<namespace>]`), so a value that is no table
// and no core key is dropped here, as it always was, rather than failing the load or surviving into the config. The
// dropped keys are named by `unknownPathsOf`, so `config-unknown-key` can report them.
const withoutLintStrays = (lint: unknown): unknown => {
	if (!isTable(lint)) return lint;
	const kept: Record<string, unknown> = Object.create(null);
	for (const [key, value] of Object.entries(lint as RawTable)) {
		if (!isLintStray(key, value)) kept[key] = value;
	}
	return kept;
};

/** {@link withoutLintStrays} over the `lint` of each `[overrides.<id>]`, which holds the same table. */
const withoutOverrideStrays = (overrides: unknown): unknown => {
	if (!isTable(overrides)) return overrides;
	const kept: Record<string, unknown> = Object.create(null);
	for (const [id, override] of Object.entries(overrides as RawTable)) {
		kept[id] =
			isTable(override) && Object.hasOwn(override, "lint")
				? { ...(override as RawTable), lint: withoutLintStrays((override as RawTable).lint) }
				: override;
	}
	return kept;
};

// Record<string, unknown> <-> struct, partitioning unknown top-level keys into
// `extensions` (package-json internal/wire.ts precedent; contract deviation 4).
const OkfitConfigWire = RawTable.pipe(
	Schema.decodeTo(
		okfitConfigFields,
		SchemaTransformation.transform({
			decode: (raw: RawTable): OkfitConfigEncoded => {
				const known: Record<string, unknown> = {};
				// Null prototype: `extensions["__proto__"] = v` on a plain object would
				// reassign the prototype instead of storing the key.
				const extensions: Record<string, unknown> = Object.create(null);
				for (const [key, value] of Object.entries(raw)) {
					if (key === "lint") known[key] = withoutLintStrays(value);
					else if (key === "overrides") known[key] = withoutOverrideStrays(value);
					else if (KNOWN_KEYS.has(key)) known[key] = value;
					else extensions[key] = value;
				}
				const unknownPaths = unknownPathsOf(raw);
				return {
					...known,
					extensions,
					...(Object.keys(unknownPaths).length === 0 ? {} : { unknownPaths }),
				} as unknown as OkfitConfigEncoded;
			},
			encode: (encoded: OkfitConfigEncoded): RawTable => {
				// `unknownPaths` is read evidence, not content: it is never written back.
				const { extensions, unknownPaths: _readEvidence, ...known } = encoded;
				// Typed fields win a collision: `extensions` can never shadow a known key.
				return { ...extensions, ...known };
			},
		}),
	),
) as unknown as Schema.Codec<OkfitConfig, Record<string, unknown>>;

/**
 * `merged` with each plugin's declaration taken whole from the later layer that has one. Merged key by key, a `path` in the
 * local file would join the `package` of the project's file, and a declaration has one of the two.
 */
const withWholePlugins = (base: OkfitConfig, override: OkfitConfig, merged: OkfitConfig): OkfitConfig =>
	base.plugins === undefined || override.plugins === undefined
		? merged
		: { ...merged, plugins: { ...base.plugins, ...override.plugins } };

// `ConfigMerge.deep`: plain objects merge key-wise (null-prototype or not), arrays and everything
// else are atomic, an own key on `override` wins even as `undefined`. It keeps own `__proto__`, `constructor` and
// `prototype` keys as own data properties, so an unknown top-level table so named still reaches `extensions`.
// A type's `shape` is merged by `withMergedShapes`: `false` then a table starts from nothing under any grouping of layers.
// A plugin's declaration is merged whole, by `withWholePlugins`.
const merge = (base: OkfitConfig, override: OkfitConfig): OkfitConfig =>
	withWholePlugins(
		base,
		override,
		withMergedShapes(
			base,
			override,
			ConfigMerge.deep(base as Record<string, unknown>, override as Record<string, unknown>) as unknown as OkfitConfig,
		),
	);

const LINT_KEY: Record<LintCode, LintTableKey> = {
	"broken-links": "broken_links",
	"missing-index": "missing_index",
	"unknown-type": "unknown_type",
	"required-key-missing": "required_key_missing",
	"field-value-unknown": "field_value_unknown",
	"require-verified-unmet": "require_verified_unmet",
	"verified-before-change": "verified_before_change",
	"family-invalid": "family_invalid",
	"computation-runtime-missing": "computation_runtime_missing",
	"footnote-source-unknown": "footnote_source_unknown",
	"footnote-undefined": "footnote_undefined",
	"log-frontmatter": "log_frontmatter",
	"actor-prefix-unknown": "actor_prefix_unknown",
	"actor-email": "actor_email",
	"verified-actor-unknown": "verified_actor_unknown",
	"legacy-timestamp": "legacy_timestamp",
	"config-unknown-key": "config_unknown_key",
	"config-okf-version-stale": "config_okf_version_stale",
	"scaffold-invalid": "scaffold_invalid",
	stale: "stale",
	"walk-unreadable": "walk_unreadable",
	"read-changed": "read_changed",
	"generated-at-drift": "generated_at_drift",
	"verified-drift": "verified_drift",
	"status-missing": "status_missing",
	"source-resource-missing": "source_resource_missing",
	"resource-ignored": "resource_ignored",
	"resource-changed": "resource_changed",
	"resource-untracked": "resource_untracked",
	"resource-outside-project": "resource_outside_project",
	"superseded-by-orphan": "superseded_by_orphan",
	"superseded-by-unresolved": "superseded_by_unresolved",
	"generated-missing": "generated_missing",
	"computation-missing": "computation_missing",
	"generated-at-future": "generated_at_future",
	"surface-unmatched": "surface_unmatched",
	"index-metadata-invalid": "index_metadata_invalid",
	"entry-ignored": "entry_ignored",
	"value-malformed": "value_malformed",
	"value-unknown": "value_unknown",
	"frontmatter-missing": "frontmatter_missing",
	"type-missing": "type_missing",
	"symlink-escape": "symlink_escape",
	"non-concept-unlisted": "non_concept_unlisted",
	"reference-not-mounted": "reference_not_mounted",
	"reference-missing": "reference_missing",
	"reference-undeclared": "reference_undeclared",
	"reference-local-only": "reference_local_only",
	"config-misplaced-key": "config_misplaced_key",
	"config-local-tracked": "config_local_tracked",
	"private-concept-named": "private_concept_named",
	"checkout-unsettled": "checkout_unsettled",
	"bundle-config-invalid": "bundle_config_invalid",
	"profile-unloadable": "profile_unloadable",
	"profile-contract-unsupported": "profile_contract_unsupported",
	"profile-code-skipped": "profile_code_skipped",
	"plugin-unloadable": "plugin_unloadable",
	"plugin-contract-unsupported": "plugin_contract_unsupported",
	"plugin-not-loaded": "plugin_not_loaded",
	"plugin-definition-clash": "plugin_definition_clash",
	"shape-section-missing": "shape_section_missing",
	"shape-section-order": "shape_section_order",
	"shape-section-content": "shape_section_content",
	"shape-section-unexpected": "shape_section_unexpected",
	"shape-section-duplicate": "shape_section_duplicate",
	"shape-lead-missing": "shape_lead_missing",
	"shape-section-words": "shape_section_words",
	"style-avoid": "style_avoid",
	"style-sentence-length": "style_sentence_length",
	"hard-wrapped-paragraph": "hard_wrapped_paragraph",
	"cited-concept-missing": "cited_concept_missing",
	"override-unmatched": "override_unmatched",
	"path-hidden-character": "path_hidden_character",
	"suppression-unused": "suppression_unused",
	"suppression-invalid": "suppression_invalid",
	"secret-detected": "secret_detected",
	"markdown-rules-unloadable": "markdown_rules_unloadable",
	"markdown-rules-skipped": "markdown_rules_skipped",
};

// D-34 defaults, keyed by the [lint] table spelling.
const DEFAULT_LINT: Required<typeof LintTable.Type> = {
	broken_links: "warn",
	missing_index: "warn",
	unknown_type: "error",
	required_key_missing: "error",
	field_value_unknown: "error",
	require_verified_unmet: "error",
	verified_before_change: "warn",
	family_invalid: "error",
	computation_runtime_missing: "error",
	footnote_source_unknown: "warn",
	footnote_undefined: "warn",
	log_frontmatter: "warn",
	actor_prefix_unknown: "info",
	actor_email: "warn",
	verified_actor_unknown: "warn",
	legacy_timestamp: "info",
	config_unknown_key: "warn",
	config_okf_version_stale: "warn",
	scaffold_invalid: "warn",
	stale: "info",
	walk_unreadable: "warn",
	read_changed: "warn",
	generated_at_drift: "warn",
	verified_drift: "warn",
	status_missing: "off",
	source_resource_missing: "warn",
	resource_changed: "info",
	resource_ignored: "error",
	resource_untracked: "warn",
	resource_outside_project: "info",
	superseded_by_orphan: "warn",
	superseded_by_unresolved: "warn",
	generated_missing: "warn",
	computation_missing: "warn",
	generated_at_future: "warn",
	surface_unmatched: "warn",
	index_metadata_invalid: "warn",
	entry_ignored: "warn",
	value_malformed: "warn",
	value_unknown: "warn",
	frontmatter_missing: "warn",
	type_missing: "warn",
	symlink_escape: "warn",
	non_concept_unlisted: "warn",
	reference_not_mounted: "info",
	reference_missing: "warn",
	reference_undeclared: "warn",
	reference_local_only: "info",
	config_misplaced_key: "warn",
	config_local_tracked: "warn",
	private_concept_named: "warn",
	checkout_unsettled: "warn",
	bundle_config_invalid: "error",
	profile_unloadable: "error",
	profile_contract_unsupported: "error",
	profile_code_skipped: "info",
	plugin_unloadable: "error",
	plugin_contract_unsupported: "error",
	plugin_not_loaded: "info",
	plugin_definition_clash: "warn",
	shape_section_missing: "warn",
	shape_section_order: "info",
	shape_section_content: "warn",
	shape_section_unexpected: "info",
	shape_section_duplicate: "warn",
	shape_lead_missing: "warn",
	shape_section_words: "warn",
	style_avoid: "off",
	style_sentence_length: "off",
	hard_wrapped_paragraph: "off",
	cited_concept_missing: "off",
	override_unmatched: "warn",
	path_hidden_character: "warn",
	suppression_unused: "warn",
	suppression_invalid: "warn",
	secret_detected: "error",
	markdown_rules_unloadable: "error",
	markdown_rules_skipped: "info",
};

const toSeverity = (level: LintLevel): ResolvedSeverity => (level === "warn" ? "warning" : level);

/**
 * The defaults a profile's manifest declares for its codes: its `[codes]` table, keyed by the code's local name (the
 * part after the namespace).
 *
 * @public
 */
export type ProfileCodeDefaults = Readonly<Record<string, { readonly default: LintLevel }>>;

type ConfigurableCode = LintCode | MarkdownCode | ProfileCode;

/**
 * What one `[lint]`-shaped table (the config's own, or an override's) sets for a code: a core code's key; else the key of
 * the code in its namespace's sub-table; else, for a family core owns, that sub-table's `default`. In a profile's
 * sub-table `default` sets nothing. A code with no `/` that is no core code has no key.
 */
const levelSetIn = (lint: LintConfig | undefined, code: ConfigurableCode): LintLevel | undefined => {
	if (isLintCode(code)) return lint?.[LINT_KEY[code]];
	const slash = code.indexOf("/");
	if (slash === -1) return undefined;
	const table = lintNamespaceTable(lint, code.slice(0, slash));
	return (
		lintLevelIn(table, lintKeyFor(code.slice(slash + 1))) ??
		(coreNamespaceOf(code) === undefined ? undefined : lintLevelIn(table, "default"))
	);
};

/** The codes of the families core owns that report where no table sets them: okfit's own rules. The rest are `off`. */
const FAMILY_DEFAULTS: ReadonlyMap<string, LintLevel> = new Map([["markdown/no-invisible-characters", "warn"]]);

/** The level of a code no table sets. A code that belongs to nobody (the types forbid it) fails closed, as an error. */
const defaultLevelOf = (code: ConfigurableCode, declared: ProfileCodeDefaults | undefined): LintLevel => {
	if (isLintCode(code)) return DEFAULT_LINT[LINT_KEY[code]];
	if (coreNamespaceOf(code) !== undefined) return FAMILY_DEFAULTS.get(code) ?? "off";
	const slash = code.indexOf("/");
	if (slash === -1 || declared === undefined) return "error";
	const local = code.slice(slash + 1);
	return (Object.hasOwn(declared, local) ? declared[local]?.default : undefined) ?? "error";
};

/**
 * What each override that can apply to a file sets, by `read`: its selector with that, in the order they apply. One that
 * sets nothing by `read` is left out.
 */
const overridesSetting = <A extends object>(
	config: OkfitConfig,
	read: (override: NonNullable<OkfitConfig["overrides"]>[string]) => A | undefined,
): ReadonlyArray<FileSelector & A> => {
	const tables = config.overrides ?? {};
	// The default sort is by code unit: the order the overrides apply in, whatever the locale or the order in the file.
	return Object.keys(tables)
		.sort()
		.flatMap((id) => {
			const override = tables[id] ?? {};
			const { files, kinds } = override;
			// With neither it applies to no file, so no file has what it sets.
			if (files === undefined && kinds === undefined) return [];
			const set = read(override);
			if (set === undefined) return [];
			return [{ ...(files === undefined ? {} : { files }), ...(kinds === undefined ? {} : { kinds }), ...set }];
		});
};

const scopedSeverityFor = (
	config: OkfitConfig,
	code: ConfigurableCode,
	declared?: ProfileCodeDefaults,
): ScopedSeverity => {
	// With no declared type every type would be unknown, so no override turns the code on either.
	if (code === "unknown-type" && Object.keys(config.types ?? {}).length === 0)
		return { severity: "off", overrides: [] };
	const overrides = overridesSetting(config, ({ lint }) => {
		const level = levelSetIn(lint, code);
		return level === undefined ? undefined : { severity: toSeverity(level) };
	});
	return { severity: toSeverity(levelSetIn(config.lint, code) ?? defaultLevelOf(code, declared)), overrides };
};

const severityFor = (
	config: OkfitConfig,
	code: ConfigurableCode,
	declared?: ProfileCodeDefaults,
	at?: FileSubject,
): ResolvedSeverity => severityAt(scopedSeverityFor(config, code, declared), at);

/** One `[markdown]` table's settings by rule, a rule with none left out. */
const markdownRulesOf = (markdown: OkfitConfig["markdown"]): MarkdownSettings =>
	new Map(Object.entries(markdown?.rules ?? {}).filter(([, settings]) => Object.keys(settings).length > 0));

const scopedMarkdownSettings = (config: OkfitConfig): ScopedMarkdownSettings => ({
	rules: markdownRulesOf(config.markdown),
	overrides: overridesSetting(config, ({ markdown }) => {
		const rules = markdownRulesOf(markdown);
		return rules.size === 0 ? undefined : { rules };
	}),
});

const lintCodeInfo = (code: LintCode): { readonly default: LintLevel; readonly description: string } => {
	const key = LINT_KEY[code];
	return {
		default: DEFAULT_LINT[key],
		description: SchemaAST.resolveDescription(LintTable.fields[key].ast) ?? "",
	};
};

/** Recursively freezes plain objects and arrays in place; leaves other values (class instances) untouched. */
const deepFreeze = <A>(value: A): A => {
	if (Array.isArray(value)) {
		for (const item of value) deepFreeze(item);
		return Object.freeze(value);
	}
	if (value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
		for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
		return Object.freeze(value);
	}
	return value;
};

const DEFAULTS: OkfitConfig = deepFreeze({
	bundle: { path: "okf", profile: "software-project" },
	concepts: { required: [], tags: { required: [] } },
	lifecycle: { default_stale_after: Duration.days(90) },
	actors: { humans: [] },
	lint: { ...DEFAULT_LINT },
	types: {},
	tags: {},
	extensions: {},
});

// One-shot read for tooling with a path in hand (D-29). ConfigFile.read needs
// FileSystem only (ConfigFile.ts:653-656); the wire codec already preserves
// unknown keys (contract deviation 4). errors: "all" reports every bad key (#501). The span records no path:
// a span attribute is a count or an id, never a location on the user's disk.
const read = (path: string): Effect.Effect<OkfitConfig, ConfigReadError, FileSystem.FileSystem> =>
	ConfigFile.read(path, { schema: OkfitConfigWire, codec: TomlCodec, parseOptions: { errors: "all" } }).pipe(
		Effect.withSpan("OkfitConfig.read"),
	);

/**
 * The okfit config codec and its statics (spec 4.2, D-28 to D-31).
 *
 * @remarks
 * Decodes a parsed TOML table to a plain `OkfitConfig`, keeping unknown
 * top-level keys in `extensions`; encoding flattens them back so the on-disk
 * shape never carries a literal `extensions` key. `merge` is pure: plain
 * objects deep-merge, arrays and scalars in `override` replace wholesale. The
 * intended order is `DEFAULTS < profile < file`, applied by the caller (the
 * CLI resolves the profile; core cannot import `@okfit/profiles`).
 *
 * @public
 */
export const OkfitConfig: Schema.Codec<OkfitConfig, Record<string, unknown>> & {
	readonly fields: OkfitConfigFields;
	readonly DEFAULTS: OkfitConfig;
	readonly merge: (base: OkfitConfig, override: OkfitConfig) => OkfitConfig;
	/**
	 * What a code resolves to: a base severity, and each `[overrides.<id>]` whose `lint` sets the code, in id order (by
	 * code unit); one with neither `files` nor `kinds` applies to no file and is left out. In one table a core code reads
	 * its key, a `<namespace>/<name>` code its key in `[lint.<namespace>]`, and a code of a family core owns
	 * (`markdown/<alias>`) then reads that table's `default`. A base that sets nothing is the core code's default, `"off"`
	 * for such a family (`"warn"` for its `markdown/no-invisible-characters`), and `declared[<name>].default`, else error, for a profile's code: `declared` is the profile
	 * manifest's `[codes]`. `unknown-type` is off everywhere while no type is declared.
	 */
	readonly scopedSeverityFor: (
		config: OkfitConfig,
		code: LintCode | MarkdownCode | ProfileCode,
		declared?: ProfileCodeDefaults,
	) => ScopedSeverity;
	/**
	 * The severity a code reports at in the file `at`, or `"off"`: `scopedSeverityFor` read there. With no file, the base
	 * severity.
	 */
	readonly severityFor: (
		config: OkfitConfig,
		code: LintCode | MarkdownCode | ProfileCode,
		declared?: ProfileCodeDefaults,
		at?: FileSubject,
	) => ResolvedSeverity;
	/**
	 * The settings of the markdown rules: each `[markdown.rules.<rule>]`, and each `[overrides.<id>]` whose
	 * `markdown.rules` sets some, in id order as `scopedSeverityFor` has them. `markdownSettingsAt` reads them at a file.
	 */
	readonly scopedMarkdownSettings: (config: OkfitConfig) => ScopedMarkdownSettings;
	/**
	 * What the `[lint]` table says of a core code: the level it reports at when the config sets none (`unknown-type`, which is
	 * off while no type is declared, reports it as `error` here) and the words that say what a finding with it means.
	 */
	readonly lintCodeInfo: (code: LintCode) => { readonly default: LintLevel; readonly description: string };
	readonly read: (path: string) => Effect.Effect<OkfitConfig, ConfigReadError, FileSystem.FileSystem>;
} = Object.assign(OkfitConfigWire, {
	fields: okfitConfigFields.fields,
	DEFAULTS,
	merge,
	scopedSeverityFor,
	severityFor,
	scopedMarkdownSettings,
	lintCodeInfo,
	read,
});

/**
 * The only service in core: the config-file service tag for okfit's TOML
 * config (D-7). Core exports the tag so `@okfit/cli` and `@okfit/mcp` share
 * one identity; the layer (`ConfigFile.layer` with the spec 4.1 resolvers and
 * XDG fallback) is built by the CLI, never here (D-29).
 *
 * @remarks
 * Shape is `ConfigFileShape<OkfitConfig>`: `load`, `loadFrom`, `discover`,
 * `loadOrDefault`, `validate`, `write(value, path)` (used by `okfit init`), `save`, `update`.
 *
 * @public
 */
export class OkfitConfigFile extends ConfigFile.Service<OkfitConfigFile, OkfitConfig>()(
	"@okfit/core/OkfitConfigFile",
) {}
