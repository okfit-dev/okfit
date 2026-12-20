import type { AnyCheck, ProfileApi } from "@okfit/core";
import type { BuiltinProfile } from "@okfit/engine";
import { Effect } from "effect";

/**
 * A built-in `hx` whose one bundle check, `hx/c`, reports a finding on each of `files` (a path inside a bundle, or
 * not). A profile is third-party code, so what its findings name is what a front end must not trust.
 */
export const fileNaming = (files: ReadonlyArray<string>): BuiltinProfile => ({
	manifest: {
		profile: { name: "hx", contract: 1 },
		codes: { c: { description: "A finding on a file.", default: "error" as const } },
		checks: { c: { codes: ["c"], scope: "bundle" as const, kind: "memoized" as const } },
	},
	register: (api: ProfileApi) => ({
		checks: [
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
			}) as AnyCheck,
		],
	}),
});
