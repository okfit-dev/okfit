/**
 * @module-tag e2e
 */

// A checkout of a code repository gives the bundle that repository has at home: read here, never written from here, and
// its findings are its own to fix. Spawns the built bin.

import { existsSync } from "node:fs";
import { appendFile, chmod, readFile } from "node:fs/promises";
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
			readonly uncounted?: {
				readonly errors: number;
				readonly warnings: number;
				readonly info: number;
				readonly migration_findings?: number;
			};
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
			// Links to code, an override and a reference of its own: each is judged from the repository's directory.
			const sandbox = yield* sandboxed({
				...project(),
				"lib/.config/okfit.toml": `repo = "acme/lib"\n${lib["lib/.config/okfit.toml"]}[references.self]\nrepo = "acme/lib"\n[overrides.loose]\nfiles = ["okf/loose/**"]\nlint = { broken_links = "off" }\n`,
				"lib/src/main.ts": "export {};\n",
				"lib/okf/code.md": note("resource: ../src/main.ts\n", "See [main](../src/main.ts).\n"),
				"lib/okf/gone.md": note("resource: ../src/gone.ts\n"),
				"lib/okf/named.md": note("resource: self:src/nothing.ts\n"),
				"lib/okf/loose/one.md": note("", "See [nothing](./missing.md).\n"),
			});
			const named = yield* okfit(sandbox, "validate", "--bundle", "lib", "--format", "json");
			assert.strictEqual(named.exitCode, 2, named.stdout);
			const home = yield* okfit({ ...sandbox, cwd: join(sandbox.cwd, "lib") }, "validate", "--format", "json");
			assert.strictEqual(home.exitCode, 2, home.stdout);
			const strip = (stdout: string) => document(stdout).diagnostics.map(({ bundle: _, ...finding }) => finding);
			assert.deepStrictEqual(strip(named.stdout), strip(home.stdout));
			const codes = new Set(document(home.stdout).diagnostics.map(({ code }) => code));
			assert.includeMembers([...codes], ["broken-links", "source-resource-missing", "reference-missing"]);
			assert.notIncludeMembers([...codes], ["config-unknown-key", "override-unmatched"]);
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

	it.effect(
		"one the user keeps (kind path) is checked whatever ordinary keys its git config holds, and runs none of its programs",
		() =>
			Effect.gen(function* () {
				const sandbox = yield* sandboxed({
					...project(),
					"lib/main.ts": "export {};\n",
					"lib/okf/code.md": note("resource: ../main.ts\n"),
					"monitor.sh": '#!/bin/sh\nprintf ran >> "$(dirname "$0")/ran"\n',
				});
				yield* Effect.promise(async () => {
					await initRepo(join(sandbox.cwd, "lib"), sandbox.env);
					await chmod(join(sandbox.cwd, "monitor.sh"), 0o755);
					await appendFile(
						join(sandbox.cwd, "lib/.git/config"),
						`[commit]\n\ttemplate = .gitmessage\n[core]\n\tfsmonitor = ${join(sandbox.cwd, "monitor.sh")}\n`,
					);
				});
				const all = yield* okfit(sandbox, "validate");
				assert.strictEqual(all.exitCode, 0, all.stdout);
				assert.notInclude(all.stdout, "not checked: ");
				assert.include(all.stdout, "bundle lib (lib/okf): read-only, ");
				assert.isFalse(existsSync(join(sandbox.cwd, "ran")), "a program its git config names ran");
			}),
	);

	it.effect(
		"one okfit manages, whose git config it will not run git under, is not checked, and says so on its one line",
		() =>
			Effect.gen(function* () {
				// A resource is asked of git, so the checkout's own git config has to be judged.
				const sandbox = yield* sandboxed({
					...project('kind = "clone"\n'),
					"lib/main.ts": "export {};\n",
					"lib/okf/code.md": note("resource: ../main.ts\n"),
				});
				yield* Effect.promise(async () => {
					await initRepo(join(sandbox.cwd, "lib"), sandbox.env);
					await appendFile(join(sandbox.cwd, "lib/.git/config"), "[commit]\n\ttemplate = .gitmessage\n");
				});
				const all = yield* okfit(sandbox, "validate");
				assert.strictEqual(all.exitCode, 0, all.stdout);
				assert.include(all.stdout, "bundle lib (lib/okf): read-only, not checked: ");
				assert.include(all.stdout, "commit.template");
				const json = document((yield* okfit(sandbox, "validate", "--format", "json")).stdout);
				assert.deepStrictEqual(json.diagnostics, []);
				assert.include(json.bundles[1]?.reason ?? "", "commit.template");
				const named = yield* okfit(sandbox, "validate", "--bundle", "lib");
				assert.strictEqual(named.exitCode, 1, named.stdout);
				assert.include(named.stdout, "commit.template");
			}),
	);

	it.effect("one with a file that cannot be read stops no command of the project", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxed(project());
			yield* Effect.promise(() => chmod(join(sandbox.cwd, "lib/okf/good.md"), 0));
			for (const args of [["validate"], ["lint"]]) {
				const ran = yield* okfit(sandbox, ...args);
				assert.strictEqual(ran.exitCode, 0, `${args.join(" ")}: ${ran.stdout}${ran.stderr}`);
				assert.include(ran.stdout, "bundle lib (lib/okf): read-only, not checked: ");
			}
			// Only the project's bundle has a file for `idea`, so the other is not opened and there is nothing to note.
			const got = yield* okfit(sandbox, "query", "get", "idea");
			assert.strictEqual(got.exitCode, 0, got.stderr);
			assert.strictEqual(got.stderr, "");
			// No bundle has a file for this id, so the ones that open are searched, and the one that does not is named.
			const nowhere = yield* okfit(sandbox, "query", "get", "nosuch");
			assert.notStrictEqual(nowhere.exitCode, 0, nowhere.stdout);
			assert.match(nowhere.stderr, /lib/);
			for (const args of [["stale"], ["query", "list"], ["graph"]]) {
				const ran = yield* okfit(sandbox, ...args);
				assert.strictEqual(ran.exitCode, 0, `${args.join(" ")}: ${ran.stdout}${ran.stderr}`);
				assert.include(ran.stderr, 'note: could not read bundle "lib"', args.join(" "));
				const named = yield* okfit(sandbox, ...args, "--bundle", "lib");
				assert.notStrictEqual(named.exitCode, 0, `${args.join(" ")} --bundle lib: ${named.stdout}`);
			}
			// A target in it can be looked up nowhere, so why the bundle was not read is the answer, never silence.
			for (const args of [["--bundle", "lib"], ["--bundle", "lib", "lib/okf/bad.md"], ["lib/okf/bad.md"]]) {
				const named = yield* okfit(sandbox, "validate", ...args);
				assert.strictEqual(named.exitCode, 1, `${args.join(" ")}: ${named.stdout}${named.stderr}`);
				assert.include(named.stdout, 'bundle "lib" was not validated: ', args.join(" "));
			}
			const mine = yield* okfit(sandbox, "validate", "idea");
			assert.strictEqual(mine.exitCode, 0, mine.stdout);
			assert.include(mine.stdout, "bundle lib (lib/okf): not checked");
			const stale = yield* okfit(sandbox, "stale");
			assert.include(stale.stdout, "bundle lib (lib/okf): could not be read");
			for (const args of [["stale"], ["query", "list"]]) {
				const { bundles } = document((yield* okfit(sandbox, ...args, "--format", "json")).stdout);
				assert.strictEqual(bundles[1]?.reason, "it could not be read", args.join(" "));
			}
		}),
	);

	it.effect("one that cannot be read is not passed off as clean when it is the only bundle", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxed({
				...lib,
				"okfit.toml": '[checkouts.lib]\nrepo = "acme/lib"\npath = "lib"\n',
			});
			yield* Effect.promise(() => chmod(join(sandbox.cwd, "lib/okf/good.md"), 0));
			for (const target of ["lib/okf/bad.md", "nosuch"]) {
				const ran = yield* okfit(sandbox, "validate", target);
				assert.strictEqual(ran.exitCode, 1, `${target}: ${ran.stdout}${ran.stderr}`);
				assert.include(ran.stdout, "was not validated", target);
			}
			const graph = yield* okfit(sandbox, "graph");
			assert.strictEqual(graph.exitCode, 0, graph.stderr);
			assert.include(graph.stderr, 'note: could not read bundle "lib"');
		}),
	);

	it.effect("the project's own bundle failing is not blamed on it", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxed({
				...project(),
				"lib/.config/okfit.toml": `${lib["lib/.config/okfit.toml"]}[references.app]\nrepo = "acme/app"\npath = "okf"\n`,
				"lib/okf/theirs.md": note("resource: app:idea.md\n"),
			});
			yield* Effect.promise(() => chmod(join(sandbox.cwd, "okf/idea.md"), 0));
			for (const args of [[], ["--bundle", "lib"]]) {
				const ran = yield* okfit(sandbox, "validate", ...args);
				assert.strictEqual(ran.exitCode, 3, `${args.join(" ")}: ${ran.stdout}`);
				assert.notInclude(ran.stdout, 'bundle "lib" was not validated');
			}
		}),
	);

	it.effect("an id both hold is the project's, and one only it holds is found", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxed({ ...project(), "lib/okf/idea.md": note("", "Theirs: [x](./missing.md).\n") });
			const got = yield* okfit(sandbox, "query", "get", "idea");
			assert.strictEqual(got.exitCode, 0, got.stderr);
			assert.notInclude(got.stdout, "Theirs");
			const checked = yield* okfit(sandbox, "validate", "idea");
			assert.strictEqual(checked.exitCode, 0, checked.stdout);
			assert.notInclude(checked.stdout, "missing.md");
			assert.strictEqual((yield* okfit(sandbox, "validate", "bad")).exitCode, 1);
			const other = yield* okfit(sandbox, "query", "get", "untitled");
			assert.strictEqual(other.exitCode, 0, other.stderr);
			yield* Effect.promise(() => initRepo(sandbox.cwd, sandbox.env));
			const moved = yield* okfit(sandbox, "mv", "idea", "thought");
			assert.strictEqual(moved.exitCode, 0, moved.stderr);
			assert.include(yield* Effect.promise(() => readFile(join(sandbox.cwd, "lib/okf/idea.md"), "utf8")), "Theirs");
		}),
	);

	it.effect("what a newer OKF version reads differently in it is counted on its line too", () =>
		Effect.gen(function* () {
			const sandbox = yield* sandboxed({
				...project(),
				"okf/index.md": '---\nokf_version: "0.3"\n---\n\n# Index\n',
			});
			const all = yield* okfit(sandbox, "validate", "--target", "0.3");
			assert.match(
				all.stdout,
				/bundle lib .* \d+ migration findings? \(okfit validate --target 0\.3 --bundle lib lists them\)/,
			);
			const json = document((yield* okfit(sandbox, "validate", "--target", "0.3", "--format", "json")).stdout);
			assert.isAbove(json.bundles[1]?.uncounted?.migration_findings ?? 0, 0);
		}),
	);
});
