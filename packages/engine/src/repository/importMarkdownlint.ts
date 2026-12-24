import { Jsonc } from "@effected/jsonc";
import { UntrustedText } from "@effected/kit";
import type { LintRule } from "@effected/markdown-lint";
import { LintConfig } from "@effected/markdown-lint";
import { rules } from "@effected/markdown-lint/rules/all";
import { Toml } from "@effected/toml";
import { Yaml } from "@effected/yaml";
import { OkfitConfig, coreNamespaceOf, lintKeyFor } from "@okfit/core";
import { Effect, FileSystem, Result, Runtime, Schema, Stream } from "effect";

/** The most an options file may hold. */
const MAX_BYTES = 1024 * 1024;

const REASONS = {
	program:
		"it is a program, and okfit does not run a markdownlint config; write what it exports as JSON or YAML and import that",
	unreadable: "it cannot be read",
	"too-large": "it is larger than 1 MiB",
	malformed: "it does not hold a table of markdownlint options in JSON, JSONC or YAML",
} as const;

/**
 * A markdownlint options file `okfit markdown import` prints nothing for. The message repeats none of the file's text.
 *
 * @public
 */
export class MarkdownImportError extends Schema.TaggedError<MarkdownImportError>()("MarkdownImportError", {
	path: Schema.String,
	reason: Schema.Literals(["program", "unreadable", "too-large", "malformed"]),
}) {
	override get [Runtime.errorExitCode](): number {
		return this.reason === "program" ? 64 : 3;
	}
	override get message(): string {
		return `Cannot import ${UntrustedText.line(this.path, { limit: Number.POSITIVE_INFINITY })}: ${REASONS[this.reason]}`;
	}
}

type Table = Readonly<Record<string, unknown>>;

const isTable = (value: unknown): value is Table =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isProgram = (path: string): boolean => /\.[cm]?[jt]sx?$/i.test(path);

const parse = (path: string, text: string): Table | undefined => {
	const jsonc = () => Result.getOrUndefined(Jsonc.parseResult(text));
	const yaml = () => Result.getOrUndefined(Yaml.parseResult(text));
	const value = /\.ya?ml$/i.test(path) ? yaml() : /\.jsonc?$/i.test(path) ? jsonc() : (jsonc() ?? yaml());
	return isTable(value) ? value : undefined;
};

/** The keys that make a file an options file of markdownlint-cli2, whatever it is called. */
const CLI2_KEYS = ["config", "customRules", "globs", "ignores", "markdownItPlugins", "overrides"];

/** Why a key of the options file has no line in the config, by key. */
const CLI2_NOTES: Readonly<Record<string, string>> = {
	customRules:
		"a rule written for markdownlint does not run in okfit; [markdown.custom_rules.<id>] names a module of okfit's own kind",
	extends: "okfit reads no other options file; import that file too, and join the tables",
	fix: "okfit fixes only when it is asked to, with okfit lint --fix",
	gitignore: "okfit always leaves out the files git ignores",
	overrides:
		"write an [overrides.<id>] table for each, with `files` in place of `filter`; in okfit the last one that matches wins, not the first",
};

const NO_EQUIVALENT = "okfit has no such setting";

/** A rule's name as okfit spells it: the first that a code can hold. */
const aliasOf = (rule: LintRule): string =>
	rule.names.find((name) => coreNamespaceOf(`markdown/${name}`) !== undefined) ?? rule.name;

const NAMES: ReadonlySet<string> = new Set(rules.flatMap(({ names }) => names.map((name) => name.toUpperCase())));

const rulesTagged = (tag: string): ReadonlyArray<LintRule> =>
	rules.filter(({ tags }) => tags.some((one) => one.toUpperCase() === tag.toUpperCase()));

/** The text of the file as it may stand in a comment: one line, with nothing in it that is not seen. */
const shown = (text: string): string => UntrustedText.line(text);

/** `table` as TOML in which every character that is not seen, or that breaks a line, is an escape. */
const printed = (table: Table): string | undefined => {
	const result = Toml.stringifyResult(table);
	if (Result.isFailure(result)) return undefined;
	let text = "";
	let from = 0;
	for (const { offset, length, codePoint } of UntrustedText.hazards(result.success)) {
		if (codePoint === 0x0a) continue;
		text += `${result.success.slice(from, offset)}\\U${codePoint.toString(16).toUpperCase().padStart(8, "0")}`;
		from = offset + length;
	}
	return text + result.success.slice(from);
};

const decodes = Schema.decodeUnknownResult(OkfitConfig);

/** Whether okfit reads `table`, once printed, as a config. */
const isConfig = (table: Table): boolean => {
	const text = printed(table);
	if (text === undefined) return false;
	const parsed = Toml.parseResult(text);
	return Result.isSuccess(parsed) && Result.isSuccess(decodes(parsed.success));
};

/** One pattern of `globs` as an entry of `files`; a path said to be literal has none. */
const fileGlob = (glob: string): string | undefined => {
	if (glob.startsWith(":")) return undefined;
	const isLeftOut = /^[!#]/.test(glob);
	return `${isLeftOut ? "!" : ""}${(isLeftOut ? glob.slice(1) : glob).replace(/^\.\//, "")}`;
};

/** One pattern of `ignores` as entries of `exclude`: markdownlint-cli2 enters no directory a pattern names. */
const excludeGlobs = (glob: string): ReadonlyArray<string> => {
	const plain = glob.replace(/^\.\//, "").replace(/\/$/, "");
	const last = plain.slice(plain.lastIndexOf("/") + 1);
	if (last === "**" || /\.(?:md|mdx|markdown)$|\.[{(]/i.test(last)) return [plain];
	return /^[\w-]+$/.test(last) ? [`${plain}/**`] : [plain, `${plain}/**`];
};

/**
 * The text of a markdownlint or markdownlint-cli2 options file at `path` as the tables of an `okfit.toml` that judge
 * Markdown the same way, with a comment for each key that has no equivalent. It is a pure reading: nothing the file names
 * is read, and a config that is a program is refused.
 *
 * @public
 */
export const markdownlintToToml = (path: string, text: string): Result.Result<string, MarkdownImportError> => {
	if (isProgram(path)) return Result.fail(new MarkdownImportError({ path, reason: "program" }));
	const options = parse(path, text);
	if (options === undefined) return Result.fail(new MarkdownImportError({ path, reason: "malformed" }));

	const notes: Array<string> = [];
	const note = (name: string, why: string) => notes.push(`# not imported: ${shown(name)}: ${why}`);

	const isCli2 = /markdownlint-cli2/i.test(path) || CLI2_KEYS.some((key) => Object.hasOwn(options, key));
	let config: Table = options;
	const files: Array<string> = [];
	const exclude: Array<string> = [];
	if (isCli2) {
		config = {};
		const globsOf = (
			key: string,
			value: unknown,
			into: Array<string>,
			toGlobs: (glob: string) => ReadonlyArray<string>,
		) => {
			if (!Array.isArray(value)) return note(key, "it is not a list of globs");
			for (const entry of value) {
				const globs = typeof entry === "string" ? toGlobs(entry) : [];
				const refused = globs.length === 0 || !globs.every((glob) => isConfig(tables([glob], key)));
				if (refused) note(`${key} ${JSON.stringify(entry)}`, "okfit takes no such glob");
				else into.push(...globs.filter((glob) => !into.includes(glob)));
			}
		};
		for (const [key, value] of Object.entries(options)) {
			if (key === "$schema") continue;
			if (key === "config" && isTable(value)) config = value;
			else if (key === "globs") {
				globsOf(key, value, files, (glob) => {
					const one = fileGlob(glob);
					return one === undefined ? [] : [one];
				});
			} else if (key === "ignores") globsOf(key, value, exclude, excludeGlobs);
			else note(key, Object.hasOwn(CLI2_NOTES, key) ? (CLI2_NOTES[key] ?? NO_EQUIVALENT) : NO_EQUIVALENT);
		}
	}

	const known: Array<readonly [string, unknown]> = [];
	const unknown: Array<string> = [];
	for (const [key, value] of Object.entries(config)) {
		if (key.toUpperCase() === "DEFAULT" || NAMES.has(key.toUpperCase())) known.push([key, value]);
		else if (key === "extends") note(key, CLI2_NOTES.extends ?? NO_EQUIVALENT);
		else if (key !== "$schema") {
			const tagged = rulesTagged(key);
			if (tagged.length === 0) unknown.push(shown(key));
			else {
				note(
					key,
					`a tag stands for several rules, and okfit sets each in [lint.markdown]: ${tagged.map((rule) => lintKeyFor(aliasOf(rule))).join(", ")}`,
				);
			}
		}
	}
	if (unknown.length > 0) notes.push(`# not imported, since no rule of okfit has the name: ${unknown.join(", ")}`);

	// A null rule is off to markdownlint, as `false` is.
	const effective = LintConfig.effective(Object.fromEntries(known.map(([key, value]) => [key, value ?? false])), rules);
	const levelOf = (rule: LintRule) => {
		const name = LintConfig.key(rule);
		if (effective.enabled.get(name) !== true) return "off";
		return effective.severity.get(name) === "warning" ? "warn" : "error";
	};
	const defaults = known.find(([key]) => key.toUpperCase() === "DEFAULT")?.[1];
	const base =
		known.some(([key]) => key.toUpperCase() === "DEFAULT") && !defaults
			? "off"
			: defaults === "warning"
				? "warn"
				: "error";
	const lint: Record<string, string> = { default: base, no_invisible_characters: "warn" };
	const settings: Record<string, Table> = {};
	for (const rule of rules) {
		const alias = aliasOf(rule);
		const level = levelOf(rule);
		if (level !== base) lint[lintKeyFor(alias)] = level;
		const kept = Object.entries(effective.settings.get(LintConfig.key(rule)) ?? {}).filter(([key, value]) => {
			const isKept = isConfig({ markdown: { rules: { [alias]: Object.fromEntries([[key, value]]) } } });
			if (!isKept) note(`${alias} ${key}`, "okfit cannot hold this setting or its value");
			return isKept;
		});
		if (kept.length > 0) settings[alias] = Object.fromEntries(kept);
	}

	const isScoped = files.some((glob) => !glob.startsWith("!"));
	if (!isScoped)
		for (const glob of files) note(`globs ${JSON.stringify(glob)}`, "it leaves out files, and none are named");
	const markdown = {
		...(isScoped ? { files } : {}),
		...(exclude.length > 0 ? { exclude } : {}),
	};
	const head = `# Imported from ${shown(path)}. The rules are markdownlint's; no_invisible_characters is okfit's own.`;
	const parts = [
		[head, ...notes].join("\n"),
		printed({ lint: { markdown: lint } }),
		...(Object.keys(markdown).length === 0
			? []
			: [
					"# The files outside every bundle. A wildcard enters no directory that starts with a dot: name it, as in .github/**/*.md.",
					printed({ markdown }),
				]),
		...Object.entries(settings).map(([alias, table]) => printed({ markdown: { rules: { [alias]: table } } })),
	];
	// The printer heads a table that holds only tables; those lines say nothing.
	const bare = parts.map((part) =>
		(part ?? "").replace(/^\[(?:lint|markdown|markdown\.rules)\]\n\n(?=\[)/gm, "").trim(),
	);
	return Result.succeed(`${bare.join("\n\n")}\n`);
};

/** A config that holds the one glob, where `key` of the options file goes. */
const tables = (globs: ReadonlyArray<string>, key: string): Table => ({
	markdown:
		key === "ignores"
			? { exclude: globs }
			: { files: globs.every((glob) => glob.startsWith("!")) ? ["*.md", ...globs] : globs },
});

/**
 * {@link markdownlintToToml} of the file at `path`, which is the only file it reads. It writes nothing.
 *
 * @public
 */
export const importMarkdownlint = Effect.fn("Repository.importMarkdownlint")(function* (path: string) {
	const refusal = (reason: MarkdownImportError["reason"]) => new MarkdownImportError({ path, reason });
	if (isProgram(path)) return yield* refusal("program");
	const fs = yield* FileSystem.FileSystem;
	const text = yield* fs.stream(path, { bytesToRead: MAX_BYTES + 1 }).pipe(
		Stream.runCollect,
		Effect.mapError(() => refusal("unreadable")),
	);
	const bytes = Buffer.concat(text);
	if (bytes.length > MAX_BYTES) return yield* refusal("too-large");
	return yield* Effect.fromResult(markdownlintToToml(path, new TextDecoder().decode(bytes)));
});
