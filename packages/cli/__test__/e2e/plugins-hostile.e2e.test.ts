/**
 * @module-tag e2e
 */

// A plugin written carelessly, or to do harm, through the built bin: whatever its module exports, returns, throws or leaves
// rejected, `okfit validate --format json` prints its whole report on stdout, says what is wrong with the plugin in a
// finding, and ends with the exit code that report has.

import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { makeSandbox } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { RECIPES, seedPluginProject, write } from "./utils/plugins.js";

interface Report {
	readonly diagnostics: ReadonlyArray<{ readonly code: string; readonly message: string }>;
}

/** The module of a plugin whose one check has `fields`; `okfit` and `check` are in scope there. */
const checking = (fields: string, before = ""): string =>
	`${before}
export default {
	contract: 1,
	name: "recipes",
	types: { Recipe: { description: "One dish." } },
	codes: { x: { description: "x", default: "warn" } },
	profiles: { home: {} },
	checks: (okfit) => {
		const check = {
			id: "recipes/x", codes: ["recipes/x"], source: "profile", scope: "document", status: "implemented",
			kind: "memoized", reads: {}, run: () => okfit.Effect.succeed([]),
		};
		return [Object.assign(check, ${fields})];
	},
};
`;

const LOAD = "plugin-unloadable";
const RUN = "recipes/x";

/** What the module does, its text, the code of its finding and words of it; no finding when the module is only untidy. */
const CASES: ReadonlyArray<readonly [string, string, string | undefined, string]> = [
	["a refresh that is a word", checking('{ kind: "opaque", refresh: "often" }'), LOAD, "refresh policy"],
	["a refresh that reads null", checking('{ kind: "opaque", refresh: { reads: null } }'), LOAD, "refresh policy"],
	[
		"a refresh whose reads are changed once it was judged",
		checking(
			`{
				kind: "opaque",
				refresh: ((shared) => {
					queueMicrotask(() => { shared.reads.late = null; });
					setTimeout(() => { shared.reads = null; }, 0);
					return shared;
				})({ reads: {}, check: () => false }),
			}`,
		),
		undefined,
		"",
	],
	["a run that is async and throws", checking('{ run: async () => { throw new Error("late"); } }'), RUN, "a promise"],
	[
		"a run that gives rejected promises",
		checking("{ run: () => okfit.Effect.succeed([Promise.reject(1)]) }"),
		RUN,
		"malformed",
	],
	[
		"a finding that throws while it is read",
		checking('{ run: () => okfit.Effect.succeed([{ get code() { throw new Error("getter"); } }]) }'),
		RUN,
		"getter",
	],
	[
		"checks that hold a rejected promise",
		RECIPES.replace("checks: (okfit) => [", '$&Promise.reject(new Error("late")),'),
		LOAD,
		"a promise",
	],
	[
		"a rejected promise as its default export",
		'export default Promise.reject(new Error("late"));\n',
		LOAD,
		"a promise",
	],
];

/** What the project reports with `module` as its plugin's. */
const report = (module: string) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		yield* Effect.promise(() => seedPluginProject(sandbox.cwd));
		yield* Effect.promise(() => write(join(sandbox.cwd, "tools", "recipes.js"), module));
		const run = yield* runOkfit(["validate", "--format", "json", "--skip-provenance"], sandbox);
		const { diagnostics } = JSON.parse(run.stdout) as Report;
		return { ...run, cwd: sandbox.cwd, found: diagnostics.filter(({ code }) => code === LOAD || code === RUN) };
	});

describe("a hostile or careless plugin, through the built bin", () => {
	for (const [name, module, code, says] of CASES) {
		it.live(`${name}: the report is whole and the exit code its own`, () =>
			Effect.gen(function* () {
				const { found, exitCode, stderr, cwd } = yield* report(module);
				assert.deepStrictEqual(
					found.map((finding) => finding.code),
					code === undefined ? [] : [code],
				);
				if (code !== undefined) assert.include(found[0]?.message, says);
				// A plugin that did not load is an error of the config; what a check says is at its code's own level, a warning.
				assert.strictEqual(exitCode, code === LOAD ? 1 : 0, stderr);
				assert.notInclude(stderr, "unhandledRejection");
				assert.notInclude(stderr, cwd);
			}).pipe(Effect.provide(NodeServices.layer)),
		);
	}

	it.live("a rejection it leaves behind is one line on stderr, and changes neither the report nor the exit code", () =>
		Effect.gen(function* () {
			const { stdout: control, exitCode: expected } = yield* report(checking("{}"));
			for (const module of [
				checking("{}", 'Promise.reject(new Error("floating"));'),
				checking(
					'{ run: () => { globalThis.once ??= Promise.reject(new Error("floating")); return okfit.Effect.succeed([]); } }',
				),
			]) {
				const { stdout, stderr, exitCode, cwd } = yield* report(module);
				assert.strictEqual(exitCode, expected, stderr);
				assert.strictEqual(stdout.length, control.length);
				const lines = stderr.split("\n").filter((line) => line.includes("floating"));
				assert.lengthOf(lines, 1, stderr);
				assert.match(lines[0] ?? "", /^okfit: unhandledRejection: floating \(.*plugin/u);
				assert.notInclude(stderr, cwd);
			}
		}).pipe(Effect.provide(NodeServices.layer)),
	);
});
