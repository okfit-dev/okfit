import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Bundle, OkfitConfig, Scaffold } from "@okfit/core";
import { DateTime, Effect, Layer, Option, Path, Result } from "effect";
import type { ScaffoldOptions } from "../../src/init/scaffold.js";
import {
	CONFIG_RELATIVE_PATH,
	KNOWLEDGE_REPO_CONFIG,
	configValue,
	files,
	knowledgeRepoTargets,
	targetPaths,
} from "../../src/init/scaffold.js";
import { withDir } from "../utils/git.js";
import { softwareProjectConfig, softwareProjectLayout } from "../utils/profiles.js";
import { setAt, tryResolvedAt, writeTree } from "../utils/set.js";

const OPTIONS: ScaffoldOptions = {
	projectRoot: "/tmp/my-repo",
	bundleRoot: "/tmp/my-repo/okf",
	layout: softwareProjectLayout,
	profileName: "software-project",
	projectTitle: "my-repo",
	today: "2026-09-05",
	okfVersion: "0.2",
};

describe("CONFIG_RELATIVE_PATH", () => {
	it("writes the config to .config/okfit.toml", () => {
		assert.strictEqual(CONFIG_RELATIVE_PATH, ".config/okfit.toml");
	});
});

describe("targetPaths", () => {
	it("lists all three project-level config names in targetPaths", () => {
		assert.deepStrictEqual(targetPaths(OPTIONS), [
			"/tmp/my-repo/.okfit.toml",
			"/tmp/my-repo/okfit.toml",
			"/tmp/my-repo/.config/okfit.toml",
			"/tmp/my-repo/okf/index.md",
			"/tmp/my-repo/okf/log.md",
			"/tmp/my-repo/okf/project.md",
			"/tmp/my-repo/okf/modules/index.md",
			"/tmp/my-repo/okf/decisions/index.md",
			"/tmp/my-repo/okf/conventions/index.md",
			"/tmp/my-repo/okf/interfaces/index.md",
			"/tmp/my-repo/okf/references/index.md",
			"/tmp/my-repo/okf/runbooks/index.md",
			"/tmp/my-repo/okf/glossary/index.md",
			"/tmp/my-repo/okf/limitations/index.md",
			"/tmp/my-repo/okf/models/index.md",
			"/tmp/my-repo/okf/gotchas/index.md",
			"/tmp/my-repo/okf/consumers/index.md",
			"/tmp/my-repo/okf/roadmaps/index.md",
			"/tmp/my-repo/okf/measurements/index.md",
			"/tmp/my-repo/okf/invariants/index.md",
			"/tmp/my-repo/okf/incidents/index.md",
			"/tmp/my-repo/okf/surfaces/index.md",
			"/tmp/my-repo/okf/publications/index.md",
			"/tmp/my-repo/okf/flows/index.md",
			"/tmp/my-repo/okf/fixtures/index.md",
		]);
		assert.strictEqual(targetPaths(OPTIONS).length, 6 + softwareProjectLayout.directories.length);
	});
});

describe("configValue", () => {
	it("is the thin override: bundle.path/profile plus an empty extensions record, nothing else (K-23)", () => {
		assert.deepStrictEqual(configValue({ ...OPTIONS, bundlePath: "okf" }), {
			bundle: { path: "okf", profile: "software-project" },
			extensions: {},
		});
	});
});

describe("files", () => {
	it.effect("project.md is what the software-project manifest's Project scaffold renders, byte for byte", () =>
		Effect.gen(function* () {
			const written = (yield* files(OPTIONS)).find((entry) => entry.path === "/tmp/my-repo/okf/project.md");
			const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, softwareProjectConfig);
			const definition = Result.getOrThrow(Scaffold.of("Project", config));
			const rendered = Result.getOrThrow(
				Scaffold.render(definition, { title: "my-repo" }, { now: DateTime.makeUnsafe("2026-09-05T00:00:00Z") }),
			);
			assert.strictEqual(rendered.file, "project.md");
			assert.deepStrictEqual(rendered.pending, []);
			assert.strictEqual(rendered.text, written?.contents);
		}),
	);

	it.effect("renders project.md's frontmatter with exactly four keys, byte-for-byte (K-26)", () =>
		files(OPTIONS).pipe(
			Effect.map((entries) => {
				const project = entries.find((entry) => entry.path === "/tmp/my-repo/okf/project.md");
				assert.strictEqual(
					project?.contents,
					[
						"---",
						"type: Project",
						"title: my-repo",
						"description: What this project is, its boundaries, and its non-goals.",
						"status: draft",
						"---",
						"",
						"# my-repo",
						"",
						"## Purpose",
						"",
						"Describe what this project is for in one paragraph.",
						"",
						"## Boundaries",
						"",
						"Describe what this project owns and what it deliberately leaves to others.",
						"",
						"## Non-goals",
						"",
						"List what this project will not do, so a reader never infers it from silence.",
						"",
					].join("\n"),
				);
				return undefined;
			}),
		),
	);

	it.effect("renders the root index.md via Derive.renderIndex over the synthesized project concept (K-27, K-59)", () =>
		files(OPTIONS).pipe(
			Effect.map((entries) => {
				const index = entries.find((entry) => entry.path === "/tmp/my-repo/okf/index.md");
				assert.strictEqual(
					index?.contents,
					[
						"---",
						"okf_version: '0.2'",
						"---",
						"",
						"# Project",
						"",
						"* [my-repo](project.md) - What this project is, its boundaries, and its non-goals.",
						"",
						"# Subdirectories",
						"",
						"* [consumers](consumers/index.md)",
						"* [conventions](conventions/index.md)",
						"* [decisions](decisions/index.md)",
						"* [fixtures](fixtures/index.md)",
						"* [flows](flows/index.md)",
						"* [glossary](glossary/index.md)",
						"* [gotchas](gotchas/index.md)",
						"* [incidents](incidents/index.md)",
						"* [interfaces](interfaces/index.md)",
						"* [invariants](invariants/index.md)",
						"* [limitations](limitations/index.md)",
						"* [measurements](measurements/index.md)",
						"* [models](models/index.md)",
						"* [modules](modules/index.md)",
						"* [publications](publications/index.md)",
						"* [references](references/index.md)",
						"* [roadmaps](roadmaps/index.md)",
						"* [runbooks](runbooks/index.md)",
						"* [surfaces](surfaces/index.md)",
						"",
					].join("\n"),
				);
				return undefined;
			}),
		),
	);

	it.effect("renders log.md via Derive.renderLog: a # Log title, then today's entry (K-25, issue #30)", () =>
		files(OPTIONS).pipe(
			Effect.map((entries) => {
				const log = entries.find((entry) => entry.path === "/tmp/my-repo/okf/log.md");
				assert.strictEqual(
					log?.contents,
					"# Log\n\n## 2026-09-05\n\n* Initialized the bundle with the software-project profile\n",
				);
				return undefined;
			}),
		),
	);

	it.effect("renders every per-directory index.md as a literal H1, nothing else (K-27, K-59)", () =>
		files(OPTIONS).pipe(
			Effect.map((entries) => {
				for (const [directory, heading] of [
					["modules", "Modules"],
					["decisions", "Decisions"],
					["conventions", "Conventions"],
					["interfaces", "Interfaces"],
					["references", "References"],
					["runbooks", "Runbooks"],
					["glossary", "Glossary"],
					["limitations", "Limitations"],
					["models", "Models"],
					["gotchas", "Gotchas"],
					["consumers", "Consumers"],
					["roadmaps", "Roadmaps"],
					["measurements", "Measurements"],
					["invariants", "Invariants"],
					["incidents", "Incidents"],
					["surfaces", "Surfaces"],
					["publications", "Publications"],
					["flows", "Flows"],
					["fixtures", "Fixtures"],
				] as const) {
					const entry = entries.find((candidate) => candidate.path === `/tmp/my-repo/okf/${directory}/index.md`);
					assert.strictEqual(entry?.contents, `# ${heading}\n`);
				}
				assert.strictEqual(entries.length, 22);
				return undefined;
			}),
		),
	);

	describe("files okfVersion", () => {
		const rootIndex = (okfVersion: string) =>
			files({ ...OPTIONS, okfVersion }).pipe(
				Effect.map((entries) => entries.find((entry) => entry.path === "/tmp/my-repo/okf/index.md")?.contents ?? ""),
			);

		it.effect("writes the okfVersion it is given into the root index", () =>
			Effect.gen(function* () {
				assert.include(yield* rootIndex("0.3"), "okf_version: '0.3'");
				// control: another value lands instead, so the option is what decides
				const older = yield* rootIndex("0.2");
				assert.include(older, "okf_version: '0.2'");
				assert.notInclude(older, "0.3");
			}),
		);
	});

	it.effect("a 0.2 root index carries only okf_version; a 0.3 index carries title and description (#468, §8.1)", () =>
		Effect.gen(function* () {
			const entries = yield* files({ ...OPTIONS, okfVersion: "0.2" });
			const text = entries.find((entry) => entry.path === "/tmp/my-repo/okf/index.md")?.contents ?? "";
			assert.match(text, /^---\nokf_version: '0\.2'\n---\n/);
			assert.notInclude(text, "title:");
			assert.notInclude(text, "description:");
			// control: the same keys are what a 0.3 index writes, so the assertion reads the frontmatter, not a stray word
			const current = (yield* files({ ...OPTIONS, okfVersion: "0.3" })).find(
				(entry) => entry.path === "/tmp/my-repo/okf/index.md",
			)?.contents;
			assert.include(current, "title: my-repo");
			assert.include(current, "description:");
		}),
	);

	it.effect("writes the bundle title and description, and Bundle.load reads them back clean (OKF 0.3 §8.1)", () =>
		Effect.gen(function* () {
			const entries = yield* files({ ...OPTIONS, okfVersion: "0.3" });
			const seed = Object.fromEntries(entries.map((entry) => [entry.path, entry.contents]));
			const bundle = yield* Bundle.load({ root: "/tmp/my-repo/okf" }).pipe(
				Effect.provide(Layer.merge(Path.layer, MemoryFileSystem.layerWith(seed))),
			);
			const root = bundle.indexes.get("");
			assert.strictEqual(root?.title, "my-repo");
			assert.strictEqual(root?.description, "What this project is, how it is built, and why it is built that way.");
			assert.strictEqual(root?.okfVersion, "0.3");
			assert.isFalse(bundle.diagnostics.some((diagnostic) => diagnostic.code === "index-metadata-invalid"));
			// control: the decode is live, so a different title in the seed reads back differently
			const other = yield* Bundle.load({ root: "/tmp/my-repo/okf" }).pipe(
				Effect.provide(
					Layer.merge(
						Path.layer,
						MemoryFileSystem.layerWith({
							...seed,
							"/tmp/my-repo/okf/index.md": "---\ntitle: Other\n---\n\n# Project\n",
						}),
					),
				),
			);
			assert.strictEqual(other.indexes.get("")?.title, "Other");
		}),
	);
});

describe("KNOWLEDGE_REPO_CONFIG (okfit init --knowledge-repo)", () => {
	it("is exactly this text: the schema directive, discovery, no [bundle], a commented [contribute]", () => {
		assert.strictEqual(
			KNOWLEDGE_REPO_CONFIG,
			[
				"#:schema https://raw.githubusercontent.com/spencerbeggs/okfit/main/schemas/1.0/config.json",
				"",
				"[bundle_set]",
				'discover = ["*/okfit.toml"]',
				"",
				"# How to contribute to this knowledge repository. Uncomment to set a policy.",
				"# [contribute]",
				'# flow = "pull-request"',
				'# branch = "okf/{topic}"',
				'# merge = "auto-squash"',
				"# signed = true",
				'# needs_approval = [".github/**", "**/okfit.toml"]',
				"",
			].join("\n"),
		);
		assert.notInclude(KNOWLEDGE_REPO_CONFIG, "[bundle]");
	});

	it("targets okfit.toml at the project root and checks all three config names", () => {
		const { file, paths } = knowledgeRepoTargets("/tmp/kr");
		assert.strictEqual(file.path, "/tmp/kr/okfit.toml");
		assert.deepStrictEqual(paths, ["/tmp/kr/.okfit.toml", "/tmp/kr/okfit.toml", "/tmp/kr/.config/okfit.toml"]);
	});

	it.effect("resolves through the real resolver as a set with no bundle of its own and no issues", () =>
		withDir("okfit-kr-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { "okfit.toml": KNOWLEDGE_REPO_CONFIG, "patterns/okfit.toml": '[bundle]\npath = "."\n' });
				const set = yield* setAt(dir);
				assert.isTrue(Option.isNone(set.own));
				assert.deepStrictEqual(set.issues, []);
				assert.deepStrictEqual(
					set.bundles.map((bundle) => bundle.name),
					["patterns"],
				);
			}),
		),
	);

	it.effect("decodes once the [contribute] block is uncommented", () =>
		withDir("okfit-kr-", (dir) =>
			Effect.gen(function* () {
				const uncommented = KNOWLEDGE_REPO_CONFIG.split("\n")
					.map((line) => (line.startsWith("# [") || /^# \w+ = /.test(line) ? line.slice(2) : line))
					.join("\n");
				assert.include(uncommented, "\n[contribute]\n");
				yield* writeTree(dir, { "okfit.toml": uncommented });
				const resolved = yield* tryResolvedAt(dir);
				assert.deepStrictEqual(resolved.fileConfig.contribute, {
					flow: "pull-request",
					branch: "okf/{topic}",
					merge: "auto-squash",
					signed: true,
					needs_approval: [".github/**", "**/okfit.toml"],
				});
				assert.deepStrictEqual(resolved.fileConfig.bundle_set, { discover: ["*/okfit.toml"] });
				assert.isUndefined(resolved.fileConfig.bundle);
			}),
		),
	);
});
