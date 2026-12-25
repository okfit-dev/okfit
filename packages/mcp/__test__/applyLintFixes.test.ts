import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { assert, describe, it } from "@effect/vitest";
import { Bundle } from "@okfit/core";
import { Derivation } from "@okfit/profiles";
import type { FileSystem } from "effect";
import { Effect, PlatformError } from "effect";
import type { ApplyLintFixesFound } from "../src/index.js";
import { copyFixtureProject, copyMountedSetProject } from "./utils/fixtureProject.js";
import { PlatformLayer, makeHarness } from "./utils/harness.js";
import { treeDigest } from "./utils/treeDigest.js";

const RULES = `
[markdown]
files = ["*.md", "docs/**"]
[lint.markdown]
no_trailing_spaces = "warn"
no_multiple_blanks = "warn"
no_reversed_links = "warn"
`;
const concept = (body: string, extra = "") =>
	`---\ntype: Metric\ntitle: T\ndescription: d\n${extra}---\n\n# T\n\n${body}\n`;
const DIRTY = "Text. \n\n\n\nMore.";
const CLEAN = "Text.\n\nMore.";
const TRAILING = "markdown/no-trailing-spaces";
const BLANKS = "markdown/no-multiple-blanks";

const read = (file: string) => readFileSync(file, "utf8");

const opened = (wrapFileSystem?: (fs: FileSystem.FileSystem) => FileSystem.FileSystem) =>
	Effect.gen(function* () {
		const root = yield* copyFixtureProject("project");
		const config = `${root}/.config/okfit.toml`;
		writeFileSync(config, `${read(config)}\n${RULES}`);
		writeFileSync(`${root}/bundle/metrics/dirty.md`, concept(DIRTY));
		writeFileSync(`${root}/README.md`, `# R\n\n${DIRTY}\n`);
		mkdirSync(`${root}/docs`);
		writeFileSync(`${root}/docs/a.md`, `# A\n\n${DIRTY}\n`);
		writeFileSync(`${root}/notes.txt`, DIRTY);
		execFileSync("git", ["init", "-q"], { cwd: root });
		const harness = yield* makeHarness(root, wrapFileSystem === undefined ? {} : { wrapFileSystem });
		yield* harness.initialize;
		const call = (args: Record<string, unknown>) => harness.callTool("apply_lint_fixes", args);
		return {
			root,
			harness,
			call,
			fix: (args: Record<string, unknown>) =>
				Effect.map(call(args), (result) => {
					assert.notOk(result.isError, result.content[0]?.text);
					return result.structuredContent as ApplyLintFixesFound;
				}),
			refused: (args: Record<string, unknown>) =>
				Effect.map(call(args), (result) => {
					assert.isTrue(result.isError);
					return result.content[0]?.text ?? "";
				}),
		};
	});

describe("apply_lint_fixes", { timeout: 60_000 }, () => {
	it.effect("dry_run answers the plan and writes nothing; the real call writes it, and a third finds nothing", () =>
		Effect.gen(function* () {
			const { fix, root } = yield* opened();
			const before = yield* treeDigest(`${root}/bundle`);
			const plan = yield* fix({ dry_run: true });
			assert.isTrue(plan.ok && plan.dry_run && plan.settled);
			assert.strictEqual(plan.bundle_root, `${root}/bundle`);
			assert.deepStrictEqual(plan.applied, [{ path: "metrics/dirty.md", codes: [BLANKS, TRAILING] }]);
			assert.strictEqual(yield* treeDigest(`${root}/bundle`), before);

			const done = yield* fix({});
			assert.deepStrictEqual([done.applied, done.dry_run], [plan.applied, false]);
			assert.strictEqual(read(`${root}/bundle/metrics/dirty.md`), concept(CLEAN));
			assert.strictEqual(
				read(`${root}/README.md`),
				`# R\n\n${DIRTY}\n`,
				"a file outside the bundle is not in the call",
			);
			assert.deepStrictEqual((yield* fix({})).applied, []);
		}).pipe(Effect.scoped),
	);

	it.effect("files and codes narrow it, and an unknown one is refused before anything is written", () =>
		Effect.gen(function* () {
			const { fix, refused, root } = yield* opened();
			writeFileSync(`${root}/bundle/metrics/second.md`, concept(DIRTY));
			assert.include(yield* refused({ files: ["no/such"] }), "no/such");
			assert.include(yield* refused({ codes: ["markdown/nope"] }), "markdown/nope");
			assert.include(yield* refused({ files: ["docs/a.md"] }), "outside: true");
			assert.strictEqual(read(`${root}/bundle/metrics/second.md`), concept(DIRTY));
			const done = yield* fix({ files: ["metrics/second"], codes: [TRAILING] });
			assert.deepStrictEqual(done.applied, [{ path: "metrics/second.md", codes: [TRAILING] }]);
			assert.strictEqual(read(`${root}/bundle/metrics/second.md`), concept("Text.\n\n\n\nMore."));
			assert.strictEqual(read(`${root}/bundle/metrics/dirty.md`), concept(DIRTY));
		}).pipe(Effect.scoped),
	);

	it.effect("a suggestion is never applied", () =>
		Effect.gen(function* () {
			const { fix, root } = yield* opened();
			const text = concept("See (this)[https://example.com].");
			writeFileSync(`${root}/bundle/metrics/dirty.md`, text);
			assert.deepStrictEqual((yield* fix({})).applied, []);
			assert.strictEqual(read(`${root}/bundle/metrics/dirty.md`), text);
		}).pipe(Effect.scoped),
	);

	it.effect("outside: true writes only the files of [markdown] files", () =>
		Effect.gen(function* () {
			const { fix, harness, refused, root } = yield* opened();
			const bundle = yield* treeDigest(`${root}/bundle`);
			for (const file of ["notes.txt", "bundle/metrics/dirty.md", "../x.md"])
				assert.include(yield* refused({ outside: true, files: [file] }), file);
			const one = yield* fix({ outside: true, files: ["./docs/a.md"], dry_run: true });
			assert.deepStrictEqual(
				one.applied.map(({ path }) => path),
				["docs/a.md"],
			);
			const done = yield* fix({ outside: true });
			assert.deepStrictEqual([done.bundle, done.bundle_root, done.project_root, done.drifts], [null, null, root, []]);
			assert.deepStrictEqual(
				done.applied.map(({ path }) => path),
				["README.md", "docs/a.md"],
			);
			assert.strictEqual(read(`${root}/README.md`), `# R\n\n${CLEAN}\n`);
			assert.strictEqual(yield* treeDigest(`${root}/bundle`), bundle);
			const both = yield* harness.callTool("apply_lint_fixes", { outside: true, bundle: "bundle" });
			assert.deepInclude(both.structuredContent as object, { ok: false });
			writeFileSync(`${root}/.config/okfit.toml`, read(`${root}/.config/okfit.toml`).replace(/^files = .*$/m, ""));
			assert.include(yield* refused({ outside: true }), "[markdown] files");
		}).pipe(Effect.scoped),
	);

	it.effect("names the verified concepts it changed and leaves verified and the config as they are", () =>
		Effect.gen(function* () {
			const { fix, root } = yield* opened();
			const bound = (content: string, body: string) =>
				concept(
					body,
					`verified:\n  - by: human:ann\n    at: 2026-03-01T00:00:00Z\nx-okfit-integrity:\n  verified:\n    by: human:ann\n    at: 2026-03-01T00:00:00Z\n    content: ${content}\n`,
				);
			const parsed = Bundle.parseFile("dirty.md", bound("0000000000000000", DIRTY)).concept;
			assert.isDefined(parsed);
			const digest = yield* Derivation.contentDigest(parsed.frontmatter.raw, parsed.document.source);
			writeFileSync(`${root}/bundle/metrics/dirty.md`, bound(digest, DIRTY));
			writeFileSync(`${root}/bundle/metrics/unverified.md`, concept(DIRTY));
			const config = read(`${root}/.config/okfit.toml`);
			for (const dry_run of [true, false]) {
				const done = yield* fix({ dry_run });
				assert.lengthOf(done.applied, 2);
				assert.deepStrictEqual(done.drifts, ["metrics/dirty"]);
			}
			assert.strictEqual(read(`${root}/bundle/metrics/dirty.md`), bound(digest, CLEAN));
			assert.strictEqual(read(`${root}/.config/okfit.toml`), config);
		}).pipe(Effect.scoped, Effect.provide(PlatformLayer)),
	);

	it.effect("a link and a file that changed since the plan are refused as data", () =>
		Effect.gen(function* () {
			let opens = 0;
			let swapAt = -1;
			const { fix, root } = yield* opened((fs) => ({
				...fs,
				open: (at, options) =>
					Effect.suspend(() => {
						if (String(at).endsWith("metrics/dirty.md") && ++opens === swapAt)
							writeFileSync(String(at), concept("Someone else's."));
						return fs.open(at, options);
					}),
			}));
			symlinkSync("dirty.md", `${root}/bundle/metrics/link.md`);
			const plan = yield* fix({ dry_run: true });
			assert.isTrue(
				plan.refused.some(({ file, reason }) => file === "metrics/link.md" && reason.includes("is a link to")),
			);
			// The last read of a plan is the one ahead of the write, so the same call opens the file that often again.
			assert.isAtLeast(opens, 2);
			swapAt = opens;
			opens = 0;
			const done = yield* fix({ files: ["metrics/dirty"] });
			assert.deepStrictEqual(done.applied, []);
			assert.deepStrictEqual(
				done.refused.map(({ file, reason }) => [file, reason.includes("changed after the plan was made")]),
				[["metrics/dirty.md", true]],
			);
			assert.strictEqual(read(`${root}/bundle/metrics/dirty.md`), concept("Someone else's."));
		}).pipe(Effect.scoped),
	);

	it.effect("a write that fails is an error that names the files already written", () =>
		Effect.gen(function* () {
			const { refused } = yield* opened((fs) => ({
				...fs,
				rename: (from, to) =>
					String(to).endsWith("docs/a.md")
						? Effect.fail(
								PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method: "rename" }),
							)
						: fs.rename(from, to),
			}));
			const text = yield* refused({ outside: true });
			assert.include(text, "docs/a.md");
			assert.include(text, "already written: README.md");
		}).pipe(Effect.scoped),
	);

	it.effect("a read-only bundle is refused as data and left as it was; a dry run plans it", () =>
		Effect.gen(function* () {
			const root = yield* copyMountedSetProject();
			const file = `${root}/mounts/knowledge/infra/metrics/dirty.md`;
			mkdirSync(`${root}/mounts/knowledge/infra/metrics`, { recursive: true });
			writeFileSync(file, concept(DIRTY));
			const config = `${root}/mounts/knowledge/infra/okfit.toml`;
			writeFileSync(config, `${read(config)}\n[lint.markdown]\nno_trailing_spaces = "warn"\n`);
			const harness = yield* makeHarness(root);
			yield* harness.initialize;
			const before = yield* treeDigest(`${root}/mounts`);
			const write = yield* harness.callTool("apply_lint_fixes", { bundle: "infra" });
			assert.notOk(write.isError, write.content[0]?.text);
			const refusal = write.structuredContent as {
				ok: boolean;
				error: { _tag: string; bundle: string; message: string; remediation: { hint: string } };
			};
			assert.deepStrictEqual(
				[refusal.ok, refusal.error._tag, refusal.error.bundle],
				[false, "BundleReadOnly", "infra"],
			);
			assert.include(refusal.error.message, "is read-only");
			assert.include(refusal.error.remediation.hint, "dry_run: true");
			const dry = (yield* harness.callTool("apply_lint_fixes", { bundle: "infra", dry_run: true }))
				.structuredContent as ApplyLintFixesFound;
			assert.deepStrictEqual(dry.applied, [{ path: "metrics/dirty.md", codes: [TRAILING] }]);
			assert.strictEqual(yield* treeDigest(`${root}/mounts`), before);
		}).pipe(Effect.scoped),
	);
});
