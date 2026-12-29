import type { PluginDefinition } from "@okfit/core";
import { Effect } from "effect";

/**
 * A built-in `hx` whose one bundle check, `hx/c`, reports a finding on each of `files` (a path inside a bundle, or
 * not). A profile is third-party code, so what its findings name is what a front end must not trust.
 */
export const fileNaming = (files: ReadonlyArray<string>): PluginDefinition => ({
	contract: 1,
	name: "hx",
	codes: { c: { description: "A finding on a file.", default: "error" } },
	profiles: { hx: {} },
	checks: (api) => [
		api.Check.make({
			id: "hx/c",
			codes: ["hx/c"],
			source: "profile",
			scope: "bundle",
			status: "implemented",
			kind: "memoized",
			reads: {},
			run: () =>
				Effect.succeed(
					files.map((file) => api.Diagnostic.make({ file, code: "hx/c", severity: "error", message: `on ${file}` })),
				),
		}),
	],
});
