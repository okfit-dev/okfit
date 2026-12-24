/**
 * @module-tag e2e
 */

// `okfit lint --fix` through the built bin: what it writes, what it reports, and the exit code of what remains.

import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { JsonEnvelope } from "@okfit/engine";
import { Effect } from "effect";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";
import { setProject } from "./utils/set.js";

const RULES = `
[lint]
broken_links = "error"

[lint.markdown]
no_trailing_spaces = "error"
no_multiple_blanks = "error"
`;
const CONFIG = `[bundle]\npath = "okf"\nprofile = "none"\n${RULES}`;
const page = (body: string) => `---\ntype: Note\ntitle: A note\ndescription: A note.\n---\n\n# A note\n\n${body}\n`;
const BAD = page("One.   \n\n\n\nTwo.");
const GOOD = page("One.\n\nTwo.");
const PROJECT = {
	".config/okfit.toml": CONFIG,
	"okf/index.md": "# Index\n\n- [a](a.md)\n- [b](b.md)\n",
	"okf/a.md": BAD,
	"okf/b.md": page("See [none](none.md).   "),
};

const inSandbox = (seed: Record<string, string>) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		yield* Effect.promise(() => writeSeedInto(sandbox.cwd, seed));
		return {
			cwd: sandbox.cwd,
			run: (...args: ReadonlyArray<string>) =>
				runOkfit(["lint", ...args], {
					cwd: sandbox.cwd,
					env: { ...sandbox.env, GIT_CONFIG_SYSTEM: "/dev/null", OKFIT_NOW: "2026-10-01T00:00:00Z" },
				}).pipe(Effect.provide(TestPlatform)),
			read: (file: string) => Effect.promise(() => readFile(join(sandbox.cwd, file), "utf8")),
		};
	});

const envelopeOf = ({ stdout }: { readonly stdout: string }) => JSON.parse(stdout) as JsonEnvelope;

describe("okfit lint --fix", () => {
	it.effect("--dry-run prints the plan, writes nothing and exits as the report does", () =>
		Effect.gen(function* () {
			const { run, read } = yield* inSandbox(PROJECT);
			const plain = yield* run();
			const dry = yield* run("--fix", "--dry-run");
			assert.isTrue(
				dry.stdout.startsWith(
					"Would fix 2 files\n  a.md: markdown/no-multiple-blanks, markdown/no-trailing-spaces\n  b.md: markdown/no-trailing-spaces\n",
				),
				dry.stdout,
			);
			assert.isTrue(dry.stdout.endsWith(plain.stdout), dry.stdout);
			assert.deepStrictEqual([dry.exitCode, plain.exitCode], [1, 1]);
			assert.strictEqual(yield* read("okf/a.md"), BAD);
		}),
	);

	it.effect("applies the safe fixes, then reports what remains and exits with its code", () =>
		Effect.gen(function* () {
			const { run, read } = yield* inSandbox(PROJECT);
			const fixed = yield* run("--fix");
			assert.isTrue(fixed.stdout.startsWith("Fixed 2 files\n"), fixed.stdout);
			assert.strictEqual(yield* read("okf/a.md"), GOOD);
			// The broken link has no fix, so it is what remains.
			assert.include(fixed.stdout, "broken-links");
			assert.include(fixed.stderr, "1 errors,");
			assert.strictEqual(fixed.exitCode, 1);

			const { run: again } = yield* inSandbox({ ...PROJECT, "okf/b.md": page("Fine.   ") });
			const clean = yield* again("--fix");
			assert.strictEqual(clean.exitCode, 0, clean.stdout + clean.stderr);
			assert.strictEqual((yield* again("--fix")).stdout, "Fixed 0 files\n");
		}),
	);

	it.effect("--code takes a code or a namespace, and targets narrow it", () =>
		Effect.gen(function* () {
			const { run, read } = yield* inSandbox(PROJECT);
			yield* run("--fix", "--code", "broken-links");
			assert.strictEqual(yield* read("okf/a.md"), BAD);
			yield* run("--fix", "--code", "markdown/no-trailing-spaces", "okf/a.md");
			assert.strictEqual(yield* read("okf/a.md"), BAD.replace("One.   ", "One."));
			assert.strictEqual(yield* read("okf/b.md"), PROJECT["okf/b.md"]);
			yield* run("--fix", "--code", "markdown");
			assert.strictEqual(yield* read("okf/a.md"), GOOD);
		}),
	);

	it.effect("refuses an unknown --code, and --code or --dry-run without --fix (exit 64)", () =>
		Effect.gen(function* () {
			const { run, read } = yield* inSandbox(PROJECT);
			for (const [args, says] of [
				[["--fix", "--code", "nope"], "--code nope"],
				[["--fix", "--code", "markdown/nope"], "--code markdown/nope"],
				[["--code", "markdown"], "--code requires --fix"],
				[["--dry-run"], "--dry-run requires --fix"],
			] as const) {
				const refused = yield* run(...args);
				assert.strictEqual(refused.exitCode, 64, refused.stderr);
				assert.include(refused.stderr, says);
			}
			const json = yield* run("--dry-run", "--format", "json");
			assert.strictEqual(JSON.parse(json.stdout).error.tag, "ValidateUsageError");
			assert.strictEqual(yield* read("okf/a.md"), BAD);
		}),
	);

	it.effect("JSON: lint_fixes says what was done, and is there only with --fix", () =>
		Effect.gen(function* () {
			const { run } = yield* inSandbox(PROJECT);
			assert.notProperty(envelopeOf(yield* run("--format", "json")), "lint_fixes");
			const dry = envelopeOf(yield* run("--fix", "--dry-run", "--format", "json"));
			const done = envelopeOf(yield* run("--fix", "--format", "json"));
			const bundles = [
				{
					bundle: "okf",
					applied: [
						{ path: "a.md", codes: ["markdown/no-multiple-blanks", "markdown/no-trailing-spaces"] },
						{ path: "b.md", codes: ["markdown/no-trailing-spaces"] },
					],
					refused: [],
					drifts: [],
					settled: true,
				},
			];
			assert.deepStrictEqual(dry.lint_fixes, { dry_run: true, bundles });
			assert.deepStrictEqual(done.lint_fixes, { dry_run: false, bundles });
			assert.deepStrictEqual(
				done.diagnostics.map(({ code }) => code),
				["broken-links"],
			);
			assert.isTrue(dry.diagnostics.length > 1);
		}),
	);

	it.effect("joins hard-wrapped paragraphs once the config asks for it, in a bundle and outside", () =>
		Effect.gen(function* () {
			const wrapped = "One\ntwo  \nthree\nfour.";
			const joined = "One two  \nthree four.";
			const project = {
				...PROJECT,
				"okf/a.md": page(wrapped),
				"okf/b.md": page("Fine."),
				"README.md": `# Readme\n\n${wrapped}\n`,
			};
			const { run, read } = yield* inSandbox(project);
			assert.notInclude((yield* run()).stdout, "hard-wrapped-paragraph");
			const on = CONFIG.replace("[lint]\n", '[lint]\nhard_wrapped_paragraph = "error"\n');
			const asking = yield* inSandbox({
				...project,
				".config/okfit.toml": `${on}\n[markdown]\nfiles = ["README.md"]\n`,
			});
			const dry = yield* asking.run("--fix", "--dry-run", "--code", "hard-wrapped-paragraph");
			assert.include(dry.stdout, "a.md: hard-wrapped-paragraph");
			assert.include(dry.stdout, "README.md: hard-wrapped-paragraph");
			assert.strictEqual(dry.exitCode, 1);
			const fixed = yield* asking.run("--fix");
			assert.strictEqual(fixed.exitCode, 0, fixed.stdout + fixed.stderr);
			assert.strictEqual(yield* asking.read("okf/a.md"), page(joined));
			assert.strictEqual(yield* asking.read("README.md"), `# Readme\n\n${joined}\n`);
			assert.strictEqual(yield* read("okf/a.md"), page(wrapped));
		}),
	);

	it.effect("names a verified concept its edit makes drift, and leaves its verification as it is", () =>
		Effect.gen(function* () {
			const sandbox = yield* Effect.promise(() => makeSandbox());
			yield* Effect.promise(async () => {
				await writeSeedInto(sandbox.cwd, PROJECT);
				await writeFile(
					join(sandbox.env.HOME ?? "", ".gitconfig"),
					"[user]\n\tname = Ada\n\temail = ada@example.com\n",
				);
			});
			const env = { ...sandbox.env, GIT_CONFIG_SYSTEM: "/dev/null", OKFIT_NOW: "2026-10-01T00:00:00Z" };
			const run = (...args: ReadonlyArray<string>) =>
				runOkfit(args, { cwd: sandbox.cwd, env }).pipe(Effect.provide(TestPlatform));
			const file = join(sandbox.cwd, "okf/a.md");
			const verified = yield* run("verify", "a");
			assert.strictEqual(verified.exitCode, 0, verified.stderr);
			const before = yield* Effect.promise(() => readFile(file, "utf8"));
			const fixed = yield* run("lint", "--fix");
			assert.include(fixed.stdout, "Integrity drifted (re-verify with okfit verify): a\n");
			const frontmatter = (text: string) => text.slice(0, text.indexOf("# A note"));
			assert.strictEqual(frontmatter(yield* Effect.promise(() => readFile(file, "utf8"))), frontmatter(before));
		}),
	);
});

describe("okfit lint --fix over a bundle set", () => {
	/** The scenario with the rules on and one bad page in the project's own bundle and in `kit`. */
	const set = (sharedAccess: "read" | "read-write") => {
		const seed: Record<string, string> = { ...setProject({ sharedAccess }) };
		for (const file of ["okfit.toml", "bundles/shared/kit/okfit.toml"])
			seed[file] = `${seed[file]}\n[lint.markdown]\nno_trailing_spaces = "error"\n`;
		return { ...seed, "okf/bad.md": page("One.   "), "bundles/shared/kit/bad.md": page("One.   ") };
	};

	it.effect("fixes every writable bundle, skips a read-only one with a note and still reports it", () =>
		Effect.gen(function* () {
			const { run, read } = yield* inSandbox(set("read"));
			const fixed = yield* run("--fix", "--format", "json");
			assert.include(fixed.stderr, 'note: skipped bundle "kit": read-only');
			assert.strictEqual(yield* read("okf/bad.md"), page("One."));
			assert.strictEqual(yield* read("bundles/shared/kit/bad.md"), page("One.   "));
			const { lint_fixes, diagnostics } = envelopeOf(fixed);
			assert.deepStrictEqual(
				lint_fixes?.bundles
					.filter(({ bundle }) => bundle === "okf" || bundle === "kit")
					.map((one) => [one.bundle, one.applied.length, one.skipped]),
				[
					["okf", 1, undefined],
					["kit", 0, "read-only"],
				],
			);
			assert.isTrue(diagnostics.some(({ bundle, code }) => bundle === "kit" && code === "markdown/no-trailing-spaces"));
			assert.strictEqual(fixed.exitCode, 1);
		}),
	);

	it.effect("refuses a read-only bundle that is named, allows a dry run of it, and fixes a writable one", () =>
		Effect.gen(function* () {
			const closed = yield* inSandbox(set("read"));
			const refused = yield* closed.run("--fix", "--bundle", "kit");
			assert.strictEqual(refused.exitCode, 64, refused.stderr);
			assert.include(refused.stderr, 'Bundle "kit" is read-only');
			assert.include((yield* closed.run("--fix", "--dry-run", "--bundle", "kit")).stdout, "Would fix 1 file\n");
			const open = yield* inSandbox(set("read-write"));
			yield* open.run("--fix", "--bundle", "kit");
			assert.strictEqual(yield* open.read("bundles/shared/kit/bad.md"), page("One."));
			assert.strictEqual(yield* open.read("okf/bad.md"), page("One.   "));
		}),
	);

	it.effect("a bundle whose write fails exits 3 and does not stop the others", () =>
		Effect.gen(function* () {
			const { cwd, run, read } = yield* inSandbox(set("read-write"));
			const kit = join(cwd, "bundles/shared/kit");
			yield* Effect.promise(() => chmod(kit, 0o555));
			const fixed = yield* run("--fix", "--format", "json").pipe(
				Effect.ensuring(Effect.promise(() => chmod(kit, 0o755))),
			);
			assert.strictEqual(fixed.exitCode, 3, fixed.stderr);
			assert.include(fixed.stderr, "could not write bad.md");
			assert.strictEqual(yield* read("okf/bad.md"), page("One."));
			const failed = envelopeOf(fixed).lint_fixes?.bundles.find(({ bundle }) => bundle === "kit")?.failed;
			assert.deepStrictEqual([failed?.exit_code, failed?.written], [3, []]);
		}),
	);
});
