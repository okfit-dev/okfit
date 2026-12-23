/**
 * @module-tag e2e
 */

// `okfit lint` over the Markdown files outside every bundle (`[markdown] files`), through the built bin.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { JsonEnvelope } from "@okfit/engine";
import { Effect } from "effect";
import { makeSandbox, writeSeedInto } from "./utils/fixtures.js";
import { runOkfit } from "./utils/okfit.js";
import { TestPlatform } from "./utils/platform.js";

const CONFIG = `[bundle]\npath = "okf"\nprofile = "none"\n\n[lint.markdown]\nno_trailing_spaces = "error"\n`;
const SCOPE = `\n[markdown]\nfiles = ["**/*.md"]\nexclude = ["CHANGELOG.md"]\n`;
const DIRTY = "# T\n\nText. \n";
const FIXED = "# T\n\nText.\n";
const page = (body: string) => `---\ntype: Note\ntitle: A note\ndescription: A note.\n---\n\n# A note\n\n${body}\n`;
const PROJECT = {
	"okfit.toml": `${CONFIG}${SCOPE}`,
	"okf/index.md": "# Index\n\n- [a](a.md)\n",
	"okf/a.md": page("One. "),
	"README.md": DIRTY,
	"CHANGELOG.md": DIRTY,
	"docs/guide.md": DIRTY,
};
const MOUNTED = {
	"okfit.toml": `${CONFIG}[bundles.kb]\npath = "kb"\naccess = "read"\n${SCOPE}`,
	"kb/okfit.toml": '[bundle]\nprofile = "none"\n\n[lint.markdown]\nno_trailing_spaces = "error"\n',
	"kb/index.md": "# Index\n\n- [b](b.md)\n",
	"kb/b.md": page("One. "),
};

const inSandbox = (seed: Record<string, string>) =>
	Effect.gen(function* () {
		const sandbox = yield* Effect.promise(() => makeSandbox());
		yield* Effect.promise(() => writeSeedInto(sandbox.cwd, seed));
		return {
			run: (...args: ReadonlyArray<string>) =>
				runOkfit(["lint", ...args], {
					cwd: sandbox.cwd,
					env: { ...sandbox.env, GIT_CONFIG_SYSTEM: "/dev/null", OKFIT_NOW: "2026-10-01T00:00:00Z" },
				}).pipe(Effect.provide(TestPlatform)),
			read: (file: string) => Effect.promise(() => readFile(join(sandbox.cwd, file), "utf8")),
		};
	});

const envelopeOf = ({ stdout }: { readonly stdout: string }) => JSON.parse(stdout) as JsonEnvelope;
const placesOf = (envelope: JsonEnvelope) =>
	envelope.diagnostics
		.filter(({ code }) => code === "markdown/no-trailing-spaces")
		.map(({ bundle, file }) => [bundle, file]);

describe("okfit lint over the files outside the bundles", () => {
	it.effect("prints them under their own heading, after the bundle's", () =>
		Effect.gen(function* () {
			const { run } = yield* inSandbox(PROJECT);
			const { stdout, stderr, exitCode } = yield* run();
			assert.strictEqual(exitCode, 1);
			assert.match(
				stdout,
				/bundle okf \(okf\)\n[\s\S]*a\.md:\d+:\d+ error markdown\/no-trailing-spaces [\s\S]*files outside the bundles \(\.\)\nREADME\.md:3:6 error markdown\/no-trailing-spaces .*\ndocs\/guide\.md:3:6 error /,
			);
			assert.notInclude(stdout, "CHANGELOG");
			assert.include(stderr, "2 errors, 0 warnings, 0 info in 2 files outside the bundles (.)");
		}),
	);

	it.effect("says them in the JSON envelope with no bundle, and what was linted", () =>
		Effect.gen(function* () {
			const { run } = yield* inSandbox(PROJECT);
			const envelope = envelopeOf(yield* run("--format", "json"));
			assert.deepStrictEqual(envelope.repository, { files: 2, unread: [] });
			assert.deepStrictEqual(placesOf(envelope), [
				[undefined, "README.md"],
				[undefined, "docs/guide.md"],
				["okf", "a.md"],
			]);
			assert.strictEqual(envelope.summary.lint_errors, 3);
		}),
	);

	it.effect("has neither the key nor a line of them when the config names no files, and for --bundle", () =>
		Effect.gen(function* () {
			const plain = yield* inSandbox({ ...PROJECT, "okfit.toml": CONFIG });
			const scoped = yield* inSandbox(PROJECT);
			for (const ran of [plain.run("--format", "json"), scoped.run("--bundle", "okf", "--format", "json")]) {
				const envelope = envelopeOf(yield* ran);
				assert.isFalse("repository" in envelope);
				assert.deepStrictEqual(placesOf(envelope), [["okf", "a.md"]]);
			}
			assert.notInclude((yield* plain.run()).stderr, "outside the bundles");
		}),
	);

	it.effect("takes a path and a glob as targets beside a concept id, and 64 for one outside the scope", () =>
		Effect.gen(function* () {
			const { run } = yield* inSandbox(PROJECT);
			const places = (...targets: ReadonlyArray<string>) =>
				Effect.map(run(...targets, "--format", "json"), (result) => placesOf(envelopeOf(result)));
			assert.deepStrictEqual(yield* places("README.md"), [[undefined, "README.md"]]);
			assert.deepStrictEqual(yield* places("docs/*.md"), [[undefined, "docs/guide.md"]]);
			assert.deepStrictEqual(yield* places("a"), [["okf", "a.md"]]);
			assert.deepStrictEqual(yield* places("a", "README.md"), [
				[undefined, "README.md"],
				["okf", "a.md"],
			]);
			for (const outside of ["CHANGELOG.md", "nowhere/*.md"]) {
				assert.strictEqual((yield* run(outside)).exitCode, 64, outside);
			}
		}),
	);
});

describe("okfit lint --fix over the files outside the bundles", () => {
	it.effect("writes them beside the bundle's, and nothing outside the scope", () =>
		Effect.gen(function* () {
			const { run, read } = yield* inSandbox(PROJECT);
			const dry = yield* run("--fix", "--dry-run");
			assert.include(
				dry.stdout,
				"files outside the bundles: Would fix 2 files\n  README.md: markdown/no-trailing-spaces",
			);
			assert.strictEqual(yield* read("README.md"), DIRTY);
			const { stdout, exitCode } = yield* run("--fix");
			assert.strictEqual(exitCode, 0, stdout);
			for (const file of ["README.md", "docs/guide.md"]) assert.strictEqual(yield* read(file), FIXED);
			assert.strictEqual(yield* read("okf/a.md"), page("One."));
			assert.strictEqual(yield* read("CHANGELOG.md"), DIRTY);
		}),
	);

	it.effect("writes only the file a target names, and says so in JSON", () =>
		Effect.gen(function* () {
			const { run, read } = yield* inSandbox(PROJECT);
			const envelope = envelopeOf(yield* run("README.md", "--fix", "--format", "json"));
			assert.deepStrictEqual(envelope.lint_fixes, {
				dry_run: false,
				bundles: [],
				repository: {
					applied: [{ path: "README.md", codes: ["markdown/no-trailing-spaces"] }],
					refused: [],
					settled: true,
				},
			});
			assert.strictEqual(yield* read("okf/a.md"), page("One. "));
			assert.strictEqual(yield* read("docs/guide.md"), DIRTY);
			const bundleOnly = envelopeOf(yield* run("a", "--fix", "--format", "json"));
			assert.isFalse("repository" in (bundleOnly.lint_fixes ?? {}));
			assert.strictEqual(yield* read("docs/guide.md"), DIRTY);
		}),
	);

	it.effect("leaves a read-only bundle alone and still fixes the project's own files", () =>
		Effect.gen(function* () {
			const { run, read } = yield* inSandbox({ ...PROJECT, ...MOUNTED });
			yield* run("--fix");
			assert.strictEqual(yield* read("kb/b.md"), page("One. "));
			assert.strictEqual(yield* read("README.md"), FIXED);
		}),
	);
});
