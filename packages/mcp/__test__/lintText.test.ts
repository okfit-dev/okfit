import { rmSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { SecretEngine } from "@okfit/engine";
import { Effect, FileSystem, Layer } from "effect";
import type { LintTextFound } from "../src/index.js";
import { LINT_TEXT_FINDINGS, LINT_TEXT_LIMIT } from "../src/index.js";
import { copyFixtureProject, copyMountedSetProject } from "./utils/fixtureProject.js";
import { PlatformLayer, makeHarness } from "./utils/harness.js";
import { treeDigest } from "./utils/treeDigest.js";

const RULES = `
[lint.markdown]
no_trailing_spaces = "warn"
no_duplicate_heading = "error"
[overrides.docs]
files = ["docs/**"]
[overrides.docs.lint.markdown]
no_trailing_spaces = "error"
[overrides.concepts]
kinds = ["concept"]
[overrides.concepts.lint.markdown]
no_trailing_spaces = "off"
[overrides.outside]
kinds = ["file"]
[overrides.outside.lint.markdown]
no_duplicate_heading = "off"
`;
const DIRTY = "# T\n\nText. \n";
const CONCEPT = `---\ntype: Metric\ntitle: T\ndescription: d\n---\n\n${DIRTY}`;
const TRAILING = "markdown/no-trailing-spaces";
const WORD = "PLANTED";

/** Finds `PLANTED` wherever it stands. */
const scanner = Layer.succeed(SecretEngine, {
	make: () =>
		Effect.succeed({
			scan: (text: string) =>
				Effect.succeed({
					skipped: false,
					findings: text.split("\n").flatMap((line, at) => {
						const column = line.indexOf(WORD) + 1;
						const location = { start_line: at + 1, end_line: at + 1 };
						return column === 0
							? []
							: [{ rule: "r", location: { ...location, start_column: column, end_column: column + WORD.length - 1 } }];
					}),
				}),
		}),
});

const opened = (rules = RULES) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const root = yield* copyFixtureProject("project");
		const file = `${root}/.config/okfit.toml`;
		yield* fs.writeFileString(file, `${yield* fs.readFileString(file)}\n${rules}`);
		const harness = yield* makeHarness(root);
		yield* harness.initialize;
		return {
			root,
			call: (args: Record<string, unknown>) => harness.callTool("lint_text", args),
			lint: (args: Record<string, unknown>) =>
				Effect.map(harness.callTool("lint_text", args), (result) => {
					assert.notOk(result.isError, JSON.stringify(result.content));
					return result.structuredContent as unknown as LintTextFound;
				}),
		};
	});
const codesOf = ({ diagnostics }: LintTextFound) => diagnostics.map(({ code, severity }) => [code, severity]);

describe("lint_text", { timeout: 60_000 }, () => {
	it.effect("judges the text as the file path names: outside the bundles, or in the bundle it lies in", () =>
		Effect.gen(function* () {
			const { lint } = yield* opened();
			const bare = yield* lint({ text: DIRTY });
			assert.deepStrictEqual([bare.bundle, bare.path, bare.total, bare.fixable], [null, null, 1, 1]);
			assert.deepStrictEqual(codesOf(bare), [[TRAILING, "warning"]]);
			assert.deepStrictEqual(bare.diagnostics[0]?.range?.line, 2);
			assert.deepStrictEqual(codesOf(yield* lint({ text: DIRTY, path: "docs/new.md" })), [[TRAILING, "error"]]);
			const inBundle = yield* lint({ text: CONCEPT, path: "bundle/metrics/new.md" });
			assert.deepStrictEqual([inBundle.bundle, inBundle.path, inBundle.total], ["bundle", "metrics/new.md", 0]);
			const named = yield* lint({ text: "# T\n\n## A\n\n## A\n", bundle: "bundle", path: "metrics/new.md" });
			assert.deepStrictEqual(codesOf(named), [["markdown/no-duplicate-heading", "error"]]);
		}).pipe(Effect.provide(PlatformLayer), Effect.scoped),
	);

	it.effect("says how many rules are on, so that no finding is not read as clean", () =>
		Effect.gen(function* () {
			const { lint } = yield* opened('\n[lint.markdown]\nno_invisible_characters = "off"\n');
			const { rules_on, total } = yield* lint({ text: DIRTY });
			assert.deepStrictEqual([rules_on, total], [0, 0]);
		}).pipe(Effect.provide(PlatformLayer), Effect.scoped),
	);

	it.effect("reads no file path names and writes nothing", () =>
		Effect.gen(function* () {
			const { root, lint } = yield* opened();
			const before = yield* treeDigest(root);
			// The bundle's own file is clean of this; the answer is about the text.
			assert.strictEqual((yield* lint({ text: DIRTY, path: "docs/none.md" })).total, 1);
			assert.strictEqual(yield* treeDigest(root), before);
			rmSync(`${root}/bundle`, { recursive: true });
			assert.strictEqual((yield* lint({ text: CONCEPT, path: "bundle/metrics/new.md" })).bundle, "bundle");
		}).pipe(Effect.provide(PlatformLayer), Effect.scoped),
	);

	it.effect("refuses a text that is too long and a path that leaves its root, and echoes neither", () =>
		Effect.gen(function* () {
			const { call } = yield* opened();
			const long = yield* call({ text: "z".repeat(LINT_TEXT_LIMIT + 1) });
			assert.isTrue(long.isError);
			assert.isBelow(JSON.stringify(long).length, 1000);
			for (const path of ["../x.md", "/etc/x.md", "C:\\x.md", "a/../../x.md", ""])
				assert.isTrue((yield* call({ text: DIRTY, path })).isError, path);
			const unknown = yield* call({ text: DIRTY, bundle: "nope" });
			assert.strictEqual((unknown.structuredContent as { readonly ok?: boolean }).ok, false);
		}).pipe(Effect.provide(PlatformLayer), Effect.scoped),
	);

	it.effect("answers a bounded number of findings and the count of all", () =>
		Effect.gen(function* () {
			const { lint } = yield* opened();
			const many = yield* lint({ text: "Text. \n\n".repeat(LINT_TEXT_FINDINGS + 50) });
			assert.deepStrictEqual([many.diagnostics.length, many.total], [LINT_TEXT_FINDINGS, LINT_TEXT_FINDINGS + 50]);
		}).pipe(Effect.provide(PlatformLayer), Effect.scoped),
	);

	it.effect("quotes no secret of the text in a message, and says it held one", () =>
		Effect.gen(function* () {
			const text = `# T\n\n## Key ${WORD}\n\n## Key ${WORD}\n`;
			const { call, lint } = yield* opened('\n[lint.markdown]\nno_duplicate_heading = "error"\n');
			const found = yield* lint({ text });
			assert.deepStrictEqual(codesOf(found), [["markdown/no-duplicate-heading", "error"]]);
			assert.strictEqual(found.secrets.masked, 2);
			assert.notInclude(JSON.stringify(yield* call({ text })), WORD);
			// The control: the message does quote the heading.
			assert.include((yield* lint({ text: text.replaceAll(WORD, "plain") })).diagnostics[0]?.message, "Key plain");
		}).pipe(Effect.provide(scanner), Effect.provide(PlatformLayer), Effect.scoped),
	);

	it.effect("judges a text for a mounted bundle by that bundle's own rules", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			const result = yield* harness.callTool("lint_text", { text: "# T\n", bundle: "infra", path: "decisions/new.md" });
			assert.strictEqual((result.structuredContent as unknown as LintTextFound).bundle, "infra");
		}).pipe(Effect.scoped),
	);
});
