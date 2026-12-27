/**
 * @module-tag e2e
 */

// A checkout of a code repository gives the bundle that repository has at home: read here, never written from here, and
// its findings are its own to fix. Spawns the built bin.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import type { Sandbox } from "./utils/fixtures.js";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { initRepo } from "./utils/repo.js";
import { note } from "./utils/set.js";

const CONFIG = '[bundle]\npath = "okf"\nprofile = "none"\n';
/** The repository `lib`: one lint error (a broken link), one lint warning (no title) and one conformance error. */
const lib = {
	"lib/.config/okfit.toml": `${CONFIG}[lint]\nbroken_links = "error"\nmissing_title = "warn"\n`,
	"lib/okf/index.md": "# Index\n",
	"lib/okf/good.md": note(),
	"lib/okf/bad.md": note("", "See [nothing](./missing.md).\n"),
	"lib/okf/untitled.md": "---\ntype: Note\ndescription: An idea.\nstatus: stable\n---\n\n# Idea\n",
	"lib/okf/open.md": "---\ntype: Note\n",
};
const project = (checkout = "", idea = note("resource: lib:good.md\n")) => ({
	"okfit.toml": `repo = "acme/app"\n${CONFIG}[lint]\nreference_missing = "error"\n[references.lib]\nrepo = "acme/lib"\npath = "okf"\n[checkouts.lib]\nrepo = "acme/lib"\npath = "lib"\n${checkout}`,
	"okf/index.md": "# Index\n",
	"okf/idea.md": idea,
	...lib,
});

const sandboxed = (seed: Record<string, string>) =>
	Effect.promise(async () => {
		const sandbox = await makeSandbox();
		await writeSeedInto(sandbox.cwd, seed);
		return sandbox;
	});
const okfit = (sandbox: Sandbox, ...args: ReadonlyArray<string>) =>
	runOkfit(args, sandbox).pipe(Effect.provide(TestPlatform));
const document = (stdout: string) =>
	JSON.parse(stdout) as {
		readonly exit_code: number;
		readonly summary: Record<string, number>;
		readonly diagnostics: ReadonlyArray<{ readonly bundle?: string; readonly code: string }>;
		readonly bundles: ReadonlyArray<{
			readonly name: string;
			readonly access: string;
			readonly reason?: string;
			readonly uncounted?: { readonly errors: number; readonly warnings: number; readonly info: number };
		}>;
		readonly checkouts: ReadonlyArray<{ readonly no_bundles?: string }>;
	};

describe("a mounted code repository", () => {
	it.effect("is one line in validate and lint, and its findings leave the exit code alone", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxed(project());
			const all = yield* okfit(sandbox, "validate");
			assert.strictEqual(all.exitCode, 0, all.stdout);
			assert.include(
				all.stdout,
				"bundle lib (lib/okf): read-only, 2 errors, 1 warning (okfit validate --bundle lib lists them)",
			);
			assert.notInclude(all.stdout, "missing.md");

			const json = document((yield* okfit(sandbox, "validate", "--format", "json")).stdout);
			assert.strictEqual(json.exit_code, 0);
			assert.deepStrictEqual(json.diagnostics, []);
			assert.strictEqual(json.summary.conformance_errors, 0);
			assert.strictEqual(json.bundles[1]?.uncounted?.errors, 2);
			assert.strictEqual(json.bundles[1]?.uncounted?.warnings, 1);
			assert.isUndefined(json.bundles[0]?.uncounted);

			const lint = yield* okfit(sandbox, "lint");
			assert.strictEqual(lint.exitCode, 0, lint.stdout);
			assert.include(
				lint.stdout,
				"bundle lib (lib/okf): read-only, 1 error, 1 warning (okfit lint --bundle lib lists them)",
			);
		}),
	);

	it.effect("asked for by name, or by a file of it, reports what it reports at home", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxed(project());
			const named = yield* okfit(sandbox, "validate", "--bundle", "lib", "--format", "json");
			assert.strictEqual(named.exitCode, 2, named.stdout);
			const home = yield* okfit({ ...sandbox, cwd: join(sandbox.cwd, "lib") }, "validate", "--format", "json");
			assert.strictEqual(home.exitCode, 2, home.stdout);
			const strip = (stdout: string) => document(stdout).diagnostics.map(({ bundle: _, ...finding }) => finding);
			assert.deepStrictEqual(strip(named.stdout), strip(home.stdout));
			assert.isAbove(strip(home.stdout).length, 2);
			assert.isUndefined(document(named.stdout).bundles[0]?.uncounted);

			const file = yield* okfit(sandbox, "validate", "lib/okf/bad.md");
			assert.strictEqual(file.exitCode, 1, file.stdout);
			assert.include(file.stdout, "missing.md");
		}),
	);

	it.effect("a broken link of the project into it is the project's error", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxed(project("", note("resource: lib:gone.md\n")));
			const result = yield* okfit(sandbox, "validate", "--format", "json");
			assert.strictEqual(result.exitCode, 1, result.stdout);
			assert.deepStrictEqual(
				document(result.stdout).diagnostics.map(({ bundle, code }) => [bundle, code]),
				[["okf", "reference-missing"]],
			);
		}),
	);

	it.effect("one whose config leads out of it is counted", () =>
		Effect.gen(function* () {
			const seed = { ...project(), "lib/.config/okfit.toml": '[bundle]\npath = "../elsewhere"\n' };
			const result = yield* okfit(yield* sandboxed(seed), "validate");
			assert.strictEqual(result.exitCode, 1, result.stdout);
			assert.include(result.stdout, "outside the repository");
		}),
	);

	it.effect("is never written, whatever its access says", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxed(project('access = "read-write"\n'));
			const read = () => Effect.promise(() => readFile(join(sandbox.cwd, "lib/okf/good.md"), "utf8"));
			const before = yield* read();
			yield* Effect.promise(() => initRepo(sandbox.cwd, sandbox.env));
			const synced = yield* okfit(sandbox, "sync");
			assert.include(synced.stderr, 'note: skipped bundle "lib": read-only (a code repository)', synced.stderr);
			for (const args of [
				["sync", "--bundle", "lib"],
				["new", "Note", "--set", "title=Fresh", "--bundle", "lib"],
				["mv", "good", "better", "--bundle", "lib"],
				["lint", "--fix", "--bundle", "lib"],
			]) {
				const refused = yield* okfit(sandbox, ...args);
				assert.notStrictEqual(refused.exitCode, 0, `${args.join(" ")}: ${refused.stdout}`);
				assert.include(`${refused.stdout}${refused.stderr}`, "read-only", args.join(" "));
			}
			assert.strictEqual(yield* read(), before);
			const warned = yield* okfit(sandbox, "validate");
			assert.strictEqual(warned.exitCode, 0, warned.stdout);
			assert.include(warned.stdout, "does not reach its bundle");
			const context = yield* okfit(sandbox, "context");
			assert.include(context.stdout, "read-only by: a code repository");
		}),
	);

	it.effect("one with no bundle, and a bundle that is not mounted, say why", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxed({
				"okfit.toml": `repo = "acme/app"\n${CONFIG}[checkouts.lib]\nrepo = "acme/lib"\npath = "lib"\n[bundles.plain]\npath = "plain"\n[bundles.gone]\npath = "gone"\n`,
				"okf/index.md": "# Index\n",
				"lib/main.ts": "export {};\n",
				"plain/one.md": note(),
			});
			const listed = yield* okfit(sandbox, "bundles");
			assert.include(
				listed.stdout,
				"bundles: none: it holds no okfit config (looked for .okfit.toml, okfit.toml and .config/okfit.toml)",
			);
			const json = document((yield* okfit(sandbox, "bundles", "--format", "json")).stdout);
			assert.include(json.checkouts[0]?.no_bundles ?? "", "no okfit config");

			const validated = yield* okfit(sandbox, "validate");
			assert.strictEqual(validated.exitCode, 0, validated.stdout);
			assert.include(validated.stdout, "bundle plain (plain): not mounted: its directory holds no okfit.toml");
			assert.include(validated.stdout, "bundle gone (gone): not mounted: nothing is at its path");
			const rows = document((yield* okfit(sandbox, "validate", "--format", "json")).stdout).bundles;
			assert.strictEqual(rows.find((row) => row.name === "gone")?.reason, "nothing is at its path");
			const context = yield* okfit(sandbox, "context");
			assert.include(context.stdout, "not mounted: nothing is at its path");
			assert.include(context.stdout, "it holds no okfit config");
		}),
	);
});
