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
 * @internal
 */
export type SecretsConfigProblem = "unreadable" | "malformed" | "no-rules";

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
	  }
	| { readonly _tag: "Refused"; readonly path: string; readonly problem: SecretsConfigProblem };

const isTable = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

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
	const parsed = Toml.parseResult(text);
	if (Result.isFailure(parsed) || !isTable(parsed.success))
		return { _tag: "Refused", path: file, problem: "malformed" };
	const { extend, rules } = parsed.success;
	const table = isTable(extend) ? extend : {};
	const base = typeof table.path === "string" && table.path !== "" ? table.path : undefined;
	const ownRules = Array.isArray(rules) && rules.length > 0;
	if (!ownRules && base === undefined && table.useDefault !== true)
		return { _tag: "Refused", path: file, problem: "no-rules" };
	if (base === undefined) return { _tag: "Toml", path: file, toml: text, extended: Option.none() };
	const extended = path.resolve(projectRoot, base);
	if (extended === base) return { _tag: "Toml", path: file, toml: text, extended: Option.some(extended) };
	const edits = TomlFormat.modifyResult(text, ["extend", "path"], extended);
	return Result.isFailure(edits)
		? { _tag: "Refused", path: file, problem: "malformed" }
		: { _tag: "Toml", path: file, toml: TomlEdit.applyAll(text, edits.success), extended: Option.some(extended) };
};

/**
 * The Betterleaks config of the project at `projectRoot`: the first of {@link SECRETS_CONFIG_NAMES} that exists, else the
 * built-in rules. The read is confined to the project, so a config that is a link leading out of it is refused, never
 * passed over for the next name.
 *
 * @internal
 */
export const findSecretsConfig = Effect.fn("Secrets.findConfig")(function* (
	projectRoot: string,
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
		return readSecretsConfig(path, projectRoot, file, new TextDecoder().decode(bytes));
	}
	return { _tag: "BuiltIn" };
});
