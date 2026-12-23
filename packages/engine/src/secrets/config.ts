import { Toml, TomlEdit, TomlFormat } from "@effected/toml";
import { ConfinementError, readConfinedPrefix } from "@okfit/core";
import type { FileSystem } from "effect";
import { Effect, Option, Path, Result } from "effect";
import { isNotFound } from "../config/set.js";

/** Where a project keeps its Betterleaks config, in the order they are looked for. @internal */
export const SECRETS_CONFIG_NAMES: ReadonlyArray<string> = [".config/betterleaks.toml", "betterleaks.toml"];

/** The most a config may hold: what the scanner itself takes. */
const MAX_CONFIG_BYTES = 8 * 1024 * 1024;

/**
 * Why a config gives no scanner, as a closed set: the text that failed is never repeated.
 *
 * @public
 */
export type SecretsConfigProblem = "unreadable" | "malformed" | "no-rules" | "nested-extend";

/**
 * The rules one project is scanned with: the scanner's built-in ones, or a config's.
 *
 * @internal
 */
export type SecretsConfig =
	| { readonly _tag: "BuiltIn" }
	| {
			readonly _tag: "Toml";
			/** The absolute path of the config. */
			readonly path: string;
			/** Its text, with a relative `[extend] path` made absolute. */
			readonly toml: string;
			/** The absolute path of the file it extends. */
			readonly extended: Option.Option<string>;
			/** The text of that file, as it is on disk, where the scanner reads it. */
			readonly extendedText: string;
			/** Whether it has rules or keeps the built-in ones, before the file it extends is asked. */
			readonly hasRules: boolean;
			/** Whether it, or the file it extends, says which paths to pass over. */
			readonly filtersPaths: boolean;
	  }
	| { readonly _tag: "Refused"; readonly path: string; readonly problem: SecretsConfigProblem };

const isTable = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** What okfit reads of a config's text; the scanner reads the rest. */
const readTable = (text: string) => {
	const parsed = Toml.parseResult(text);
	if (Result.isFailure(parsed) || !isTable(parsed.success)) return undefined;
	const { extend, rules, prefilter } = parsed.success;
	const table = isTable(extend) ? extend : {};
	return {
		base: typeof table.path === "string" && table.path !== "" ? table.path : undefined,
		hasRules: (Array.isArray(rules) && rules.length > 0) || table.useDefault === true,
		filtersPaths: typeof prefilter === "string" && prefilter.trim() !== "",
	};
};

/**
 * What the text of a config at `file` says, for a project at `projectRoot`.
 *
 * The scanner resolves a relative `[extend] path` from the directory its process was started in, so the same config would
 * read another file under the editor than under the command line. It is made absolute from the project root, where the
 * `betterleaks` command is run, and every other byte is kept. A config with no rule of its own that extends nothing finds
 * nothing and says nothing, so it is refused rather than read as clean.
 *
 * @internal
 */
export const readSecretsConfig = (path: Path.Path, projectRoot: string, file: string, text: string): SecretsConfig => {
	const table = readTable(text);
	if (table === undefined) return { _tag: "Refused", path: file, problem: "malformed" };
	const { base, hasRules, filtersPaths } = table;
	if (!hasRules && base === undefined) return { _tag: "Refused", path: file, problem: "no-rules" };
	const read = { _tag: "Toml", path: file, extendedText: "", hasRules, filtersPaths } as const;
	if (base === undefined) return { ...read, toml: text, extended: Option.none() };
	const extended = path.resolve(projectRoot, base);
	if (extended === base) return { ...read, toml: text, extended: Option.some(extended) };
	const edits = TomlFormat.modifyResult(text, ["extend", "path"], extended);
	return Result.isFailure(edits)
		? { _tag: "Refused", path: file, problem: "malformed" }
		: { ...read, toml: TomlEdit.applyAll(text, edits.success), extended: Option.some(extended) };
};

/**
 * `config` with the file it extends read from `disk`, where the scanner reads it. That file may keep the built-in rules and
 * may not extend another file: the scanner would look for one from the directory its process was started in.
 */
const withExtended = (config: SecretsConfig, disk: FileSystem.FileSystem): Effect.Effect<SecretsConfig> =>
	Effect.gen(function* () {
		if (config._tag !== "Toml" || Option.isNone(config.extended)) return config;
		const refused = (problem: SecretsConfigProblem): SecretsConfig => ({ _tag: "Refused", path: config.path, problem });
		const text = yield* Effect.option(disk.readFileString(config.extended.value));
		if (Option.isNone(text)) return refused("unreadable");
		const table = readTable(text.value);
		if (table === undefined) return refused("malformed");
		if (table.base !== undefined) return refused("nested-extend");
		if (!config.hasRules && !table.hasRules) return refused("no-rules");
		return { ...config, extendedText: text.value, filtersPaths: config.filtersPaths || table.filtersPaths };
	});

/**
 * The Betterleaks config of the project at `projectRoot`: the first of {@link SECRETS_CONFIG_NAMES} that exists, else the
 * built-in rules. The read is confined to the project, so a config that is a link leading out of it is refused, never
 * passed over for the next name. `disk` is where the file it extends is read, as the scanner reads it: past any open buffer.
 *
 * @internal
 */
export const findSecretsConfig = Effect.fn("Secrets.findConfig")(function* (
	projectRoot: string,
	disk: FileSystem.FileSystem,
): Effect.fn.Return<SecretsConfig, never, FileSystem.FileSystem | Path.Path> {
	const path = yield* Path.Path;
	for (const name of SECRETS_CONFIG_NAMES) {
		const file = path.join(projectRoot, name);
		const read = yield* Effect.result(readConfinedPrefix(projectRoot, file, MAX_CONFIG_BYTES));
		if (Result.isFailure(read)) {
			if (!(read.failure instanceof ConfinementError) && isNotFound(read.failure)) continue;
			return { _tag: "Refused", path: file, problem: "unreadable" };
		}
		const { bytes, size } = read.success;
		if (Number(size) > MAX_CONFIG_BYTES) return { _tag: "Refused", path: file, problem: "unreadable" };
		return yield* withExtended(readSecretsConfig(path, projectRoot, file, new TextDecoder().decode(bytes)), disk);
	}
	return { _tag: "BuiltIn" };
});
