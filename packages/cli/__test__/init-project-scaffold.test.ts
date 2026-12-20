import { mkdir, readdir, writeFile } from "node:fs/promises";
import { assert, describe, it } from "@effect/vitest";
import { CliTheme } from "@effected/cli-kit";
import { Effect } from "effect";
import { TestConsole } from "effect/testing";
import type { InitProject } from "./utils/initHarness.js";
import { makeInitProject, readText, removeInitProject, runInit } from "./utils/initHarness.js";

/** Runs `body` over a fresh init project whose explicit config file holds `config`. */
const withConfig = <A, E, R>(
	config: string,
	body: (project: InitProject, configPath: string) => Effect.Effect<A, E, R>,
) =>
	Effect.acquireUseRelease(
		Effect.promise(async () => {
			const project = await makeInitProject();
			await writeFile(`${project.cwd}/custom.toml`, config);
			return project;
		}),
		(project) => body(project, `${project.cwd}/custom.toml`),
		(project) => Effect.promise(() => removeInitProject(project)),
	);

const ESC = String.fromCodePoint(0x1b);

describe("okfit init writes project.md through the Project scaffold", () => {
	it.effect("a configured Project scaffold is the file, and the root index lists it by what it says", () =>
		withConfig(
			[
				"[types.Project.scaffold]",
				'frontmatter = { title = "{title}", description = "A custom project.", status = "stable" }',
				'body = "# {title}\\n\\nCustom body.\\n"',
				"[types.Project.scaffold.options.title]",
				'description = "The name."',
				"required = true",
			].join("\n"),
			(project, config) =>
				Effect.gen(function* () {
					yield* runInit(project, { config, profile: "none" }).pipe(Effect.provide(CliTheme.layerTest()));
					const written = yield* Effect.promise(() => readText(`${project.cwd}/okf/project.md`));
					assert.include(written, "description: A custom project.");
					assert.include(written, "status: stable");
					assert.include(written, "Custom body.");
					const index = yield* Effect.promise(() => readText(`${project.cwd}/okf/index.md`));
					assert.include(index, "(project.md) - A custom project.");
				}),
		),
	);

	it.effect("the default profile writes the text init always wrote, with nothing said on stderr about it", () =>
		Effect.acquireUseRelease(
			Effect.promise(makeInitProject),
			(project) =>
				Effect.gen(function* () {
					yield* runInit(project).pipe(Effect.provide(CliTheme.layerTest()));
					const written = yield* Effect.promise(() => readText(`${project.cwd}/okf/project.md`));
					assert.isTrue(
						written.startsWith(
							"---\ntype: Project\ntitle: cwd\ndescription: What this project is, its boundaries, and its non-goals.\nstatus: draft\n---\n\n# cwd\n\n## Purpose\n",
						),
					);
					assert.notInclude((yield* TestConsole.errorLines).map(String).join("\n"), "Project scaffold");
				}),
			(project) => Effect.promise(() => removeInitProject(project)),
		),
	);

	it.effect("a Project scaffold that cannot make the file falls back to the template and says so once", () =>
		withConfig(
			[
				"[types.Project.scaffold]",
				'frontmatter = { title = "{title}", owner = "{owner}" }',
				"[types.Project.scaffold.options.title]",
				'description = "The name."',
				"required = true",
				"[types.Project.scaffold.options.owner]",
				'description = "Who owns it."',
				"required = true",
			].join("\n"),
			(project, config) =>
				Effect.gen(function* () {
					yield* runInit(project, { config, profile: "none" }).pipe(Effect.provide(CliTheme.layerTest()));
					const written = yield* Effect.promise(() => readText(`${project.cwd}/okf/project.md`));
					assert.include(written, "description: What this project is, its boundaries, and its non-goals.");
					const notes = (yield* TestConsole.errorLines).map(String).filter((line) => line.includes("Project scaffold"));
					assert.strictEqual(notes.length, 1);
					assert.include(notes[0] ?? "", 'the option "owner" is required');
					assert.include(notes[0] ?? "", "wrote the built-in project.md");
					assert.include(notes[0] ?? "", "could not make project.md");
					assert.notInclude(notes[0] ?? "", "directory");
					assert.notInclude(notes[0] ?? "", ESC);
				}),
		),
	);

	it.effect("a project directory name the scaffold refuses never reaches stderr raw: the note shows it cleaned", () =>
		Effect.acquireUseRelease(
			Effect.promise(async () => {
				const project = await makeInitProject();
				// The directory is named with an escape sequence and a right-to-left override, built from code points.
				const hostile = { ...project, cwd: `${project.root}/proj${ESC}[31m${String.fromCodePoint(0x202e)}x` };
				await mkdir(hostile.cwd, { recursive: true });
				return hostile;
			}),
			(project) =>
				Effect.gen(function* () {
					yield* runInit(project).pipe(Effect.provide(CliTheme.layerTest()));
					const notes = (yield* TestConsole.errorLines).map(String).filter((line) => line.includes("Project scaffold"));
					assert.strictEqual(notes.length, 1);
					assert.notInclude(notes[0] ?? "", ESC);
					assert.notInclude(notes[0] ?? "", String.fromCodePoint(0x202e));
					assert.include(notes[0] ?? "", "wrote the built-in project.md");
					// the cause is the directory's name, so the note says that and does not blame the scaffold's own definition
					assert.include(notes[0] ?? "", "the project directory's name");
					assert.notInclude(notes[0] ?? "", "could not make");
					// the file is the one init always wrote: the template, whatever the directory is called
					const written = yield* Effect.promise(() => readText(`${project.cwd}/okf/project.md`));
					assert.include(written, "type: Project");
				}),
			(project) => Effect.promise(() => removeInitProject(project)),
		),
	);
});

describe("a scaffold that sets a key only a human or okfit writes", () => {
	it.effect("okfit init refuses the config that declares it, and writes nothing", () =>
		withConfig(
			[
				"[types.Project.scaffold]",
				'frontmatter = { title = "{title}", verified = ["sneaky"], "x-okfit-integrity" = "sha256-AAAA" }',
				"[types.Project.scaffold.options.title]",
				'description = "The name."',
				"required = true",
			].join("\n"),
			(project, config) =>
				Effect.gen(function* () {
					const failure = yield* Effect.flip(
						runInit(project, { config, profile: "none" }).pipe(Effect.provide(CliTheme.layerTest())),
					);
					assert.include(String(failure instanceof Error ? failure.message : failure), "verified");
					const files = yield* Effect.promise(() => readdir(project.cwd));
					assert.notInclude(files, "okf");
				}),
		),
	);
});
