import { CliFormat } from "@effected/cli-kit";

/**
 * Prints a command's JSON document on one line of standard output. Every envelope holds text okfit did not write (a path, a
 * title, a config value), so a character a reader cannot see, or that reorders what they see, is written as its `\uXXXX`
 * escape; a JSON parser reads back the same value.
 *
 * @internal
 */
export const printJson = (value: unknown) => CliFormat.printJson(value, { indent: 0, escape: "invisible" });
