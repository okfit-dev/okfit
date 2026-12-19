import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { MarkdownDocument, MarkdownParseOptions } from "@effected/markdown";
import { MemoryFileSystem } from "@effected/memfs";
import { Concept, ConceptId, LoadedBundle, LoadedConcept, OkfitConfig } from "@okfit/core";
import { Effect, FileSystem, Layer, Option, Result } from "effect";

import { denyAccess, seedPlatform } from "../utils/bundle.js";
import { git, lsFilesPathspecs } from "../utils/git.js";
import { lintUntrackedResources } from "../utils/lints.js";
import { TestPlatform } from "../utils/platform.js";
import { contextOf, rootOf } from "../utils/references.js";
import { ConsumerTrust } from "../utils/trust.js";

// The lint reads the consumer's own repository: granted its trust (a submodule url there is local).
const platform = Layer.mergeAll(Git.layer, GitFixture.layer, ConsumerTrust).pipe(Layer.provideMerge(TestPlatform));
const FRONTMATTER_OPTIONS = MarkdownParseOptions.make({ frontmatter: true });

const put = async (root: string, rel: string, text = "x\n"): Promise<void> => {
	await mkdir(dirname(join(root, rel)), { recursive: true });
	await writeFile(join(root, rel), text);
};

const conceptWith = (resources: ReadonlyArray<string>): LoadedConcept =>
	LoadedConcept.make({
		id: Option.getOrThrow(ConceptId.normalize("thing.md")),
		path: "thing.md",
		frontmatter: Concept.make({
			type: "Module",
			extensions: {},
			raw: {},
			sources: resources.map((resource) => ({ resource })),
		}),
		document: Result.getOrThrow(MarkdownDocument.parseResult("", FRONTMATTER_OPTIONS)),
		computationBody: Option.none(),
	});

const bundleAt = (root: string, concept: LoadedConcept): LoadedBundle =>
	LoadedBundle.make({
		root,
		files: [concept.path],
		directories: [""],
		concepts: new Map([[concept.id, concept]]),
		indexes: new Map(),
		logs: new Map(),
		diagnostics: [],
	});

/** A temp dir, optionally a git repo with a bundle at `okf/`; cleaned up after. */
const withRepo = <A, E, R>(
	init: boolean,
	setup: (repo: string) => Promise<void>,
	body: (repo: string) => Effect.Effect<A, E, R>,
) =>
	Effect.acquireUseRelease(
		Effect.promise(async () => {
			const repo = await realpath(await mkdtemp(join(tmpdir(), "okfit-untracked-")));
			if (init) git(repo, ["init", "-q"]);
			await setup(repo);
			return repo;
		}),
		body,
		(repo) => Effect.promise(() => rm(repo, { recursive: true, force: true })),
	);

const lint = (repo: string, ...resources: Array<string>) =>
	lintUntrackedResources(bundleAt(join(repo, "okf"), conceptWith(resources)), OkfitConfig.DEFAULTS, repo).pipe(
		Effect.provide(platform),
	);

const summary = (ds: ReadonlyArray<{ code: string; severity: string }>) => ds.map((d) => `${d.code}:${d.severity}`);

describe("lintUntrackedResources (issue #279)", () => {
	it.effect(
		"flags a gitignored file as resource-ignored (error) and an untracked one as resource-untracked (warn)",
		() =>
			withRepo(
				true,
				async (repo) => {
					await put(repo, ".gitignore", "secret/\n");
					await put(repo, "secret/plan.md");
					await put(repo, "new.md");
					await put(repo, "kept.md");
					await put(repo, "okf/thing.md");
					git(repo, ["add", ".gitignore", "kept.md"]);
					git(repo, ["commit", "-qm", "init"]);
				},
				(repo) =>
					Effect.gen(function* () {
						const ds = yield* lint(repo, "../secret/plan.md", "../new.md", "../kept.md");
						assert.deepStrictEqual(summary(ds), ["resource-ignored:error", "resource-untracked:warning"]);
						assert.strictEqual(ds[0]?.file, "thing.md");
					}),
			),
	);

	it.effect("does not flag an untracked file once it is staged", () =>
		withRepo(
			true,
			async (repo) => {
				await put(repo, "new.md");
				await put(repo, "okf/thing.md");
				git(repo, ["add", "new.md"]);
			},
			(repo) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(yield* lint(repo, "../new.md"), []);
				}),
		),
	);

	it.effect("treats a directory as tracked when it holds a tracked file, and flags a wholly ignored directory", () =>
		withRepo(
			true,
			async (repo) => {
				await put(repo, ".gitignore", "build/\n");
				await put(repo, "src/a.ts");
				await put(repo, "build/out.js");
				await put(repo, "okf/thing.md");
				git(repo, ["add", ".gitignore", "src"]);
			},
			(repo) =>
				Effect.gen(function* () {
					const ds = yield* lint(repo, "../src", "../build");
					assert.deepStrictEqual(summary(ds), ["resource-ignored:error"]);
				}),
		),
	);

	it.effect("ignores missing files, URLs and globs (other lints own them)", () =>
		withRepo(
			true,
			async (repo) => {
				await put(repo, "okf/thing.md");
			},
			(repo) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(yield* lint(repo, "../missing.md", "https://example.com/x", "../*.md"), []);
				}),
		),
	);

	it.effect("skips a bundle outside a git repository", () =>
		withRepo(
			false,
			async (repo) => {
				await put(repo, "new.md");
				await put(repo, "okf/thing.md");
			},
			(repo) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(yield* lint(repo, "../new.md"), []);
				}),
		),
	);

	it.effect("resolves a path inside a submodule against the submodule's own index", () =>
		withRepo(
			true,
			async (repo) => {
				const sub = await realpath(await mkdtemp(join(tmpdir(), "okfit-untracked-sub-")));
				await put(sub, "tracked.md");
				await put(sub, ".gitignore", "ignored.md\n");
				git(sub, ["init", "-q"]);
				git(sub, ["add", "."]);
				git(sub, ["commit", "-qm", "sub"]);
				await put(sub, "ignored.md");
				await put(sub, "loose.md");
				// `-c protocol.file.allow=always`: a local-path submodule is refused otherwise.
				git(repo, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "vendor/lib"]);
				await put(repo, "vendor/lib/ignored.md");
				await put(repo, "vendor/lib/loose.md");
				await put(repo, "okf/thing.md");
				git(repo, ["commit", "-qm", "add sub"]);
			},
			(repo) =>
				Effect.gen(function* () {
					const ds = yield* lint(
						repo,
						"../vendor/lib",
						"../vendor/lib/tracked.md",
						"../vendor/lib/ignored.md",
						"../vendor/lib/loose.md",
					);
					assert.deepStrictEqual(summary(ds), ["resource-ignored:error", "resource-untracked:warning"]);
				}),
		),
	);

	it.effect("judges a file behind a reference into the consumer's own repository, and skips one into a checkout", () =>
		withRepo(
			true,
			async (repo) => {
				await put(repo, ".gitignore", "secret/\n");
				await put(repo, "secret/plan.md");
				await put(repo, "new.md");
				await put(repo, "kept.md");
				await put(repo, "okf/thing.md");
				await put(repo, "checkout/loose.md");
				git(repo, ["add", ".gitignore", "kept.md"]);
				git(repo, ["commit", "-qm", "init"]);
			},
			(repo) =>
				Effect.gen(function* () {
					const context = contextOf([
						rootOf("kit", repo, "o/own", "", false, true),
						rootOf("ext", join(repo, "checkout"), "o/ext"),
					]);
					const through = (...resources: Array<string>) =>
						lintUntrackedResources(
							bundleAt(join(repo, "okf"), conceptWith(resources)),
							OkfitConfig.DEFAULTS,
							repo,
							context,
						).pipe(Effect.provide(platform));
					// The same three files as the first test, reached by name: the same findings, in the same order.
					assert.deepStrictEqual(summary(yield* through("kit:secret/plan.md", "kit:new.md", "kit:kept.md")), [
						"resource-ignored:error",
						"resource-untracked:warning",
					]);
					// A file the checkout holds that its repository does not track is that repository's finding, not ours.
					assert.deepStrictEqual(yield* through("ext:loose.md"), []);
					// Control: the same file, reached as a plain path of this repository, is judged.
					assert.deepStrictEqual(summary(yield* through("kit:checkout/loose.md")), ["resource-untracked:warning"]);
					// Without a context a named reference is skipped, as before.
					assert.deepStrictEqual(yield* lint(repo, "kit:new.md"), []);
				}),
		),
	);

	it.effect("returns [] without touching git when both codes are off", () =>
		Effect.gen(function* () {
			const config: OkfitConfig = {
				...OkfitConfig.DEFAULTS,
				lint: { ...OkfitConfig.DEFAULTS.lint, resource_ignored: "off", resource_untracked: "off" },
			};
			const ds = yield* lintUntrackedResources(
				bundleAt("/does/not/exist", conceptWith(["../x.md"])),
				config,
				"/does",
			).pipe(Effect.provide(platform));
			assert.deepStrictEqual(ds, []);
		}),
	);
});

describe("lintUntrackedResources containment (R1)", () => {
	it.effect(
		"never reaches git or /elsewhere for a symlink out of the project, and still classifies an in-repo path",
		() => {
			const touched: Array<string> = [];
			const recorder = GitFixture.recorder();
			const git = recorder.layerTest({
				repoRoot: () => Effect.succeed("/repo"),
				submoduleStatus: () => Effect.succeed([]),
				lsFiles: () => Effect.succeed([]),
				checkIgnore: () => Effect.succeed([]),
			});
			const platform = Layer.mergeAll(
				seedPlatform(
					{
						"/repo/okf/.keep": "",
						"/repo/loose.md": "x",
						"/repo/link": MemoryFileSystem.symlink("/elsewhere/real"),
						"/elsewhere/real": "secret",
					},
					denyAccess(touched, [], "/elsewhere"),
				),
				git,
			);
			const run = (...resources: Array<string>) =>
				lintUntrackedResources(bundleAt("/repo/okf", conceptWith(resources)), OkfitConfig.DEFAULTS, "/repo");
			return Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				assert.deepStrictEqual(yield* run("../link"), []);
				assert.deepStrictEqual(lsFilesPathspecs(recorder), []);
				assert.deepStrictEqual(recorder.callsTo("repoRoot"), []);
				assert.deepStrictEqual(touched, []);
				// control: an in-repo path the double answers as untracked is reported and reaches git
				assert.deepStrictEqual(summary(yield* run("../link", "../loose.md")), ["resource-untracked:warning"]);
				// the check asks for the whole index, one answer per repository shared by every document, so no pathspec
				assert.deepStrictEqual(lsFilesPathspecs(recorder), [[]]);
				// a value that leaves the project lexically is silent here too (lintResources reports it)
				assert.deepStrictEqual(yield* run("../../elsewhere/real"), []);
				// the guard is armed
				yield* Effect.flip(fs.exists("/elsewhere/real"));
				assert.deepStrictEqual(touched, ["exists /elsewhere/real"]);
			}).pipe(Effect.provide(platform));
		},
	);
});
