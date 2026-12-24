import { importMarkdownlint } from "@okfit/engine";
import { Console, Effect } from "effect";
import { Argument, Command } from "effect/cli";

const pathArg = Argument.File("path").pipe(
	Argument.withDescription("a markdownlint or markdownlint-cli2 options file, in JSON, JSONC or YAML"),
);

/**
 * `okfit markdown import <path>`: the one place okfit reads a markdownlint options file. The engine makes every character
 * of the text it prints a visible one, so it goes out as it is: a cleaner here would change what the TOML says.
 *
 * @internal
 */
export const markdownImportCommand = Command.make("import", { path: pathArg }, ({ path }) =>
	importMarkdownlint(path).pipe(Effect.flatMap((toml) => Console.log(toml.trimEnd()))),
).pipe(
	Command.withDescription(
		"Print the okfit.toml tables that lint Markdown as a markdownlint or markdownlint-cli2 options file does, with a " +
			"comment for each setting okfit has no equivalent of. It writes nothing, reads only that file, and never runs a " +
			".cjs or .mjs config. okfit reads no such file when it lints.",
	),
);

/**
 * `okfit markdown`: a group with no handler of its own, so bare it prints its help.
 *
 * @internal
 */
export const markdownCommand = Command.make("markdown", {}).pipe(
	Command.withDescription("Move a project's Markdown rules to okfit."),
	Command.withSubcommands([markdownImportCommand]),
);
