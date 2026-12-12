import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { MarkdownDocument } from "@effected/markdown";
import { MemoryFileSystem } from "@effected/memfs";
import { Concept, ConceptId, LoadedBundle, LoadedConcept, OkfitConfig } from "@okfit/core";
import { Effect, FileSystem, Layer, Option, Result } from "effect";

import { denyAccess, seedPlatform } from "../utils/bundle.js";
import { lintSurfaces } from "../utils/lints.js";

const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
const emptyDocument = Result.getOrThrow(MarkdownDocument.parseResult(""));

const surfaceAt = (path: string, resource: string): LoadedConcept =>
	LoadedConcept.make({
		id: Option.getOrThrow(ConceptId.normalize(path)),
		path,
		frontmatter: Concept.make({ type: "Surface", extensions: {}, raw: {}, resource }),
		document: emptyDocument,
		computationBody: Option.none(),
	});

const bundleOf = (root: string, ...concepts: ReadonlyArray<LoadedConcept>): LoadedBundle =>
	LoadedBundle.make({
		root,
		files: concepts.map((c) => c.path),
		directories: [""],
		concepts: new Map(concepts.map((c) => [c.id, c])),
		indexes: new Map(),
		logs: new Map(),
		diagnostics: [],
	});

/** A repo with an `okf/` bundle root; `setup` creates directories under the repo. */
const withRepo = <A, E, R>(
	setup: (repo: string) => Promise<void>,
	body: (bundleRoot: string) => Effect.Effect<A, E, R>,
) =>
	Effect.gen(function* () {
		const repo = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-lint-surfaces-")));
		try {
			yield* Effect.promise(async () => {
				await mkdir(join(repo, "okf", "surfaces"), { recursive: true });
				await setup(repo);
			});
			return yield* body(join(repo, "okf"));
		} finally {
			yield* Effect.promise(() => rm(repo, { recursive: true, force: true }));
		}
	});

describe("validate/surfaces lintSurfaces", () => {
	it.effect("silent when the glob matches a directory", () =>
		withRepo(
			(repo) => mkdir(join(repo, "packages", "a"), { recursive: true }).then(() => undefined),
			(root) =>
				Effect.gen(function* () {
					const bundle = bundleOf(root, surfaceAt("surfaces/pkgs.md", "../../packages/*"));
					const diagnostics = yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, dirname(bundle.root)).pipe(
						Effect.provide(platform),
					);
					assert.deepStrictEqual(diagnostics, []);
				}),
		),
	);

	it.effect("warns surface-unmatched when the glob matches nothing", () =>
		withRepo(
			(repo) => mkdir(join(repo, "packages"), { recursive: true }).then(() => undefined),
			(root) =>
				Effect.gen(function* () {
					const bundle = bundleOf(root, surfaceAt("surfaces/pkgs.md", "../../packages/*"));
					const diagnostics = yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, dirname(bundle.root)).pipe(
						Effect.provide(platform),
					);
					assert.strictEqual(diagnostics.length, 1);
					assert.strictEqual(diagnostics[0]?.code, "surface-unmatched");
					assert.strictEqual(diagnostics[0]?.severity, "warning");
					assert.strictEqual(diagnostics[0]?.file, "surfaces/pkgs.md");
					assert.include(diagnostics[0]?.message ?? "", '"../../packages/*"');
				}),
		),
	);

	it.effect("warns, not fails, when the static prefix does not exist", () =>
		withRepo(
			async () => undefined,
			(root) =>
				Effect.gen(function* () {
					const bundle = bundleOf(root, surfaceAt("surfaces/pkgs.md", "../../packages/*"));
					const diagnostics = yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, dirname(bundle.root)).pipe(
						Effect.provide(platform),
					);
					assert.strictEqual(diagnostics.length, 1);
					assert.strictEqual(diagnostics[0]?.code, "surface-unmatched");
				}),
		),
	);

	it.effect("warns, not fails, when the static prefix is a file", () =>
		withRepo(
			(repo) => writeFile(join(repo, "README.md"), "x"),
			(root) =>
				Effect.gen(function* () {
					const bundle = bundleOf(root, surfaceAt("surfaces/pkgs.md", "../../README.md/*"));
					const diagnostics = yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, dirname(bundle.root)).pipe(
						Effect.provide(platform),
					);
					assert.strictEqual(diagnostics.length, 1);
					assert.strictEqual(diagnostics[0]?.code, "surface-unmatched");
				}),
		),
	);

	it.effect("matches a multi-segment glob", () =>
		withRepo(
			(repo) =>
				mkdir(join(repo, "packages", "a"), { recursive: true }).then(() =>
					writeFile(join(repo, "packages", "a", "README.md"), "x"),
				),
			(root) =>
				Effect.gen(function* () {
					const hit = bundleOf(root, surfaceAt("surfaces/pkgs.md", "../../packages/*/README.md"));
					assert.deepStrictEqual(
						yield* lintSurfaces(hit, OkfitConfig.DEFAULTS, dirname(hit.root)).pipe(Effect.provide(platform)),
						[],
					);
					const miss = bundleOf(root, surfaceAt("surfaces/pkgs.md", "../../packages/*/docs"));
					const diagnostics = yield* lintSurfaces(miss, OkfitConfig.DEFAULTS, dirname(miss.root)).pipe(
						Effect.provide(platform),
					);
					assert.strictEqual(diagnostics.length, 1);
				}),
		),
	);

	it.effect("matches a recursive ** glob", () =>
		withRepo(
			(repo) =>
				mkdir(join(repo, "packages", "a", "deep"), { recursive: true }).then(() =>
					writeFile(join(repo, "packages", "a", "deep", "x.md"), "x"),
				),
			(root) =>
				Effect.gen(function* () {
					const bundle = bundleOf(root, surfaceAt("surfaces/pkgs.md", "../../packages/**/x.md"));
					assert.deepStrictEqual(
						yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, dirname(bundle.root)).pipe(Effect.provide(platform)),
						[],
					);
				}),
		),
	);

	it.effect("warns with the compile message when the glob does not compile", () =>
		withRepo(
			(repo) => mkdir(join(repo, "packages"), { recursive: true }).then(() => undefined),
			(root) =>
				Effect.gen(function* () {
					const bundle = bundleOf(root, surfaceAt("surfaces/pkgs.md", "../../packages/[a"));
					const diagnostics = yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, dirname(bundle.root)).pipe(
						Effect.provide(platform),
					);
					assert.strictEqual(diagnostics.length, 1);
					assert.strictEqual(diagnostics[0]?.code, "surface-unmatched");
				}),
		),
	);

	it.effect("bounds the walk to the glob depth and skips node_modules and dot-directories", () =>
		withRepo(
			(repo) =>
				mkdir(join(repo, "packages", "a", "node_modules", "x"), { recursive: true })
					.then(() => mkdir(join(repo, "packages", "a", "deep", "deeper"), { recursive: true }))
					.then(() => mkdir(join(repo, "packages", ".hidden"), { recursive: true }))
					.then(() => writeFile(join(repo, "packages", "a", "README.md"), "x")),
			(root) =>
				Effect.gen(function* () {
					const recorder = MemoryFileSystem.recorder();
					const counting = MemoryFileSystem.layerSpied(recorder.spies).pipe(Layer.provide(NodeFileSystem.layer));
					const bundle = bundleOf(root, surfaceAt("surfaces/pkgs.md", "../../packages/*/README.md"));
					const diagnostics = yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, dirname(bundle.root)).pipe(
						Effect.provide(Layer.mergeAll(counting, NodePath.layer)),
					);
					assert.deepStrictEqual(diagnostics, []);
					assert.deepStrictEqual(
						recorder.paths("readDirectory").map((call) => call.slice(call.indexOf("packages"))),
						["packages", join("packages", "a")],
					);
				}),
		),
	);

	for (const [name, resource] of [
		["a brace", "../../{.github,docs}/*.md"],
		["a character class", "../../[.]github/*.md"],
		["an extglob", "../../@(.github|docs)/*.md"],
	] as const) {
		it.effect(`walks a dot-directory named through ${name}`, () =>
			withRepo(
				(repo) =>
					mkdir(join(repo, ".github"), { recursive: true }).then(() => writeFile(join(repo, ".github", "a.md"), "x")),
				(root) =>
					Effect.gen(function* () {
						const bundle = bundleOf(root, surfaceAt("surfaces/pkgs.md", resource));
						assert.deepStrictEqual(
							yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, dirname(bundle.root)).pipe(Effect.provide(platform)),
							[],
						);
					}),
			),
		);
	}

	it.effect("does not descend into symlinked directories, so a cycle under ** terminates", () =>
		withRepo(
			async (repo) => {
				await mkdir(join(repo, "packages", "a"), { recursive: true });
				await writeFile(join(repo, "packages", "a", "x.txt"), "x");
				await symlink("..", join(repo, "packages", "a", "l1"));
				await symlink("..", join(repo, "packages", "a", "l2"));
			},
			(root) =>
				Effect.gen(function* () {
					const bundle = bundleOf(root, surfaceAt("surfaces/pkgs.md", "../../packages/**/*.md"));
					const diagnostics = yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, dirname(bundle.root)).pipe(
						Effect.provide(platform),
					);
					assert.strictEqual(diagnostics.length, 1);
					assert.strictEqual(diagnostics[0]?.code, "surface-unmatched");
				}),
		),
	);

	it.effect("walks node_modules when the pattern names it", () =>
		withRepo(
			(repo) => mkdir(join(repo, "packages", "a", "node_modules", "x"), { recursive: true }).then(() => undefined),
			(root) =>
				Effect.gen(function* () {
					const bundle = bundleOf(root, surfaceAt("surfaces/pkgs.md", "../../packages/*/node_modules/*"));
					assert.deepStrictEqual(
						yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, dirname(bundle.root)).pipe(Effect.provide(platform)),
						[],
					);
				}),
		),
	);

	it.effect("splits on the resource as written when the bundle root path contains a metacharacter", () =>
		Effect.gen(function* () {
			const base = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-lint-[surfaces]-")));
			try {
				yield* Effect.promise(async () => {
					await mkdir(join(base, "okf", "surfaces"), { recursive: true });
					await mkdir(join(base, "packages", "a"), { recursive: true });
				});
				const bundle = bundleOf(join(base, "okf"), surfaceAt("surfaces/pkgs.md", "../../packages/*"));
				assert.deepStrictEqual(
					yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, dirname(bundle.root)).pipe(Effect.provide(platform)),
					[],
				);
			} finally {
				yield* Effect.promise(() => rm(base, { recursive: true, force: true }));
			}
		}),
	);

	it.effect("ignores literal resources (source-resource-missing owns them)", () =>
		withRepo(
			async () => undefined,
			(root) =>
				Effect.gen(function* () {
					const bundle = bundleOf(root, surfaceAt("surfaces/docs.md", "../../docs"));
					const diagnostics = yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, dirname(bundle.root)).pipe(
						Effect.provide(platform),
					);
					assert.deepStrictEqual(diagnostics, []);
				}),
		),
	);

	it.effect("returns [] and makes no fs call when surface_unmatched is off", () =>
		Effect.gen(function* () {
			const config: OkfitConfig = {
				...OkfitConfig.DEFAULTS,
				lint: { ...OkfitConfig.DEFAULTS.lint, surface_unmatched: "off", resource_outside_project: "off" },
			};
			const bundle = bundleOf("/does/not/exist", surfaceAt("surfaces/pkgs.md", "../../packages/*"));
			const diagnostics = yield* lintSurfaces(bundle, config, dirname(bundle.root)).pipe(
				Effect.provide(Layer.mergeAll(MemoryFileSystem.layerDying, NodePath.layer)),
			);
			assert.deepStrictEqual(diagnostics, []);
		}),
	);

	describe("a glob with a leading slash", () => {
		const seed = { "/repo/okf/surfaces/.keep": "", "/repo/okf/modules/a.md": "x" };
		const run = (resource: string) =>
			lintSurfaces(bundleOf("/repo/okf", surfaceAt("surfaces/pkgs.md", resource)), OkfitConfig.DEFAULTS, "/repo").pipe(
				Effect.map((diagnostics) => diagnostics.map((d) => d.code)),
				Effect.provide(seedPlatform(seed)),
			);

		it.effect("resolves from the bundle root, not from the Surface's directory", () =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* run("/modules/**/*.md"), []);
				// Control: the same glob without the slash is relative to surfaces/, which has no modules/.
				assert.deepStrictEqual(yield* run("modules/**/*.md"), ["surface-unmatched"]);
			}),
		);
	});

	describe("containment (R1, R13)", () => {
		const seed = {
			"/repo/okf/surfaces/.keep": "",
			"/repo/packages/a/x.md": "x",
			"/repo/packages/link": MemoryFileSystem.symlink("/elsewhere/a"),
			"/elsewhere/a/x.md": "x",
		};
		const run = (resource: string) => {
			const touched: Array<string> = [];
			return Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const bundle = bundleOf("/repo/okf", surfaceAt("surfaces/pkgs.md", resource));
				const diagnostics = yield* lintSurfaces(bundle, OkfitConfig.DEFAULTS, "/repo");
				// the guard is armed: a direct access under /elsewhere is refused and recorded
				const before = touched.length;
				yield* Effect.flip(fs.readDirectory("/elsewhere/a"));
				assert.strictEqual(touched.length, before + 1);
				return { codes: diagnostics.map((d) => d.code), touched: touched.slice(0, before) };
			}).pipe(Effect.provide(seedPlatform(seed, denyAccess(touched, [], "/elsewhere"))));
		};

		it.effect("a glob prefix outside the project is one resource-outside-project and never touched", () =>
			Effect.gen(function* () {
				const outside = yield* run("../../../elsewhere/**/*.md");
				assert.deepStrictEqual(outside, { codes: ["resource-outside-project"], touched: [] });
				// control: the same glob inside the project matches and reports nothing
				assert.deepStrictEqual(yield* run("../../packages/**/*.md"), { codes: [], touched: [] });
			}),
		);

		it.effect("a symlinked prefix that leaves the project is outside and is never walked", () =>
			Effect.gen(function* () {
				assert.deepStrictEqual(yield* run("../../packages/link/**/*.md"), {
					codes: ["resource-outside-project"],
					touched: [],
				});
			}),
		);
	});
});
