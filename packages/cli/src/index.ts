/**
 * `@okfit/cli`: the `okfit` command. Its interface is the command line and
 * its JSON output, whose schemas are in `@okfit/engine`; `./main` runs it.
 * The programs behind the commands are in `@okfit/engine` too: import from
 * there. This barrel holds the version alone.
 *
 * @packageDocumentation
 */

export { CLI_VERSION } from "./version.js";
