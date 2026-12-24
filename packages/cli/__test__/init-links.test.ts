import { lstat, mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { assert, describe, it } from "@effect/vitest";
import { CliTheme } from "@effected/cli-kit";
import { OkfitPlatform } from "@okfit/engine";
import { Effect, FileSystem, PlatformError, Runtime } from "effect";
import { InitLinkError, refuseLinkedTargets } from "../src/internal/initLinks.js";
import { renderTyped } from "./utils/failureDetails.js";
import type { InitProject } from "./utils/initHarness.js";
import { exists, makeInitProject, removeInitProject, runInit } from "./utils/initHarness.js";

/**
 * `okfit init` writes its scaffold only where nothing is linked: a link at a target, dangling or not, or a link at a
 * directory above one, is refused before a byte is written, so a cloned repository cannot point the scaffold at a file
 * elsewhere.
 */

interface Refused {
	readonly failure: unknown;
	readonly project: InitProject;
	/** A directory beside the project that a link points into. */
	readonly outside: string;
}

/** Sets up the project with `setup`, runs `init` over it (which must fail) and hands the failure to `check` before the project is removed. */
const initOver = <A, E, R>(
	setup: (cwd: string, outside: string) => Promise<void>,
	check: (refused: Refused) => Effect.Effect<A, E, R>,
) =>
	Effect.acquireUseRelease(
		Effect.promise(async () => {
			const project = await makeInitProject();
			const outside = `${project.root}/outside`;
			await mkdir(outside);
			await setup(project.cwd, outside);
			return { project, outside };
		}),
		({ project, outside }) =>
			Effect.gen(function* () {
				const failure = yield* Effect.flip(runInit(project).pipe(Effect.provide(CliTheme.layerTest())));
				return yield* check({ failure, project, outside });
			}),
		({ project }) => Effect.promise(() => removeInitProject(project)),
	);

describe("okfit init refuses to write a scaffold file through a link", () => {
	it.effect("a dangling link at a target is refused, and nothing is created where it points", () =>
		initOver(
			async (cwd, outside) => {
				await mkdir(`${cwd}/okf`);
				await symlink(`${outside}/created-through-link.md`, `${cwd}/okf/index.md`);
			},
			({ failure, project, outside }) =>
				Effect.gen(function* () {
					assert.instanceOf(failure, InitLinkError);
					assert.strictEqual(failure[Runtime.errorExitCode], 64);
					assert.deepStrictEqual(renderTyped(failure), [
						"error: okf/index.md is, or sits under, a symbolic link, so okfit init writes nothing through it; nothing was written",
					]);
					assert.isFalse(yield* Effect.promise(() => exists(`${outside}/created-through-link.md`)));
					assert.deepStrictEqual(yield* Effect.promise(() => readdir(`${project.cwd}/okf`)), ["index.md"]);
				}),
		),
	);

	it.effect("a link to a file that exists is refused the same way, and the file it names is untouched", () =>
		initOver(
			async (cwd, outside) => {
				await writeFile(`${outside}/keep.md`, "keep\n");
				await mkdir(`${cwd}/okf`);
				await symlink(`${outside}/keep.md`, `${cwd}/okf/project.md`);
			},
			({ failure, project, outside }) =>
				Effect.gen(function* () {
					assert.instanceOf(failure, InitLinkError);
					assert.deepStrictEqual(renderTyped(failure), [
						"error: okf/project.md is, or sits under, a symbolic link, so okfit init writes nothing through it; nothing was written",
					]);
					assert.strictEqual(yield* Effect.promise(() => readFile(`${outside}/keep.md`, "utf8")), "keep\n");
					assert.isFalse(yield* Effect.promise(() => exists(`${project.cwd}/okfit.toml`)));
				}),
		),
	);

	it.effect("a dangling link at the bundle directory is refused, and the directory it points to is not made", () =>
		initOver(
			async (cwd, outside) => {
				await symlink(`${outside}/made-through-link`, `${cwd}/okf`);
			},
			({ failure, project, outside }) =>
				Effect.gen(function* () {
					assert.instanceOf(failure, InitLinkError);
					assert.isFalse(yield* Effect.promise(() => exists(`${outside}/made-through-link`)));
					assert.isTrue((yield* Effect.promise(() => lstat(`${project.cwd}/okf`))).isSymbolicLink());
				}),
		),
	);

	// The directories `init` creates come from the profile manifest's `[layout]`, so the refusal covers them too: a link
	// at a layout directory, or at the `index.md` inside one, is refused before a byte is written.
	it.effect("a dangling link at a layout directory is refused, and the directory it points to is not made", () =>
		initOver(
			async (cwd, outside) => {
				await mkdir(`${cwd}/okf`);
				await symlink(`${outside}/made-through-link`, `${cwd}/okf/decisions`);
			},
			({ failure, project, outside }) =>
				Effect.gen(function* () {
					assert.instanceOf(failure, InitLinkError);
					assert.deepStrictEqual(renderTyped(failure), [
						"error: okf/decisions/index.md is, or sits under, a symbolic link, so okfit init writes nothing through it; nothing was written",
					]);
					assert.isFalse(yield* Effect.promise(() => exists(`${outside}/made-through-link`)));
					assert.isFalse(yield* Effect.promise(() => exists(`${project.cwd}/okfit.toml`)));
					assert.deepStrictEqual(yield* Effect.promise(() => readdir(`${project.cwd}/okf`)), ["decisions"]);
				}),
		),
	);

	it.effect("a link at a layout directory's index.md is refused, and the file it names is untouched", () =>
		initOver(
			async (cwd, outside) => {
				await writeFile(`${outside}/keep.md`, "keep\n");
				await mkdir(`${cwd}/okf/modules`, { recursive: true });
				await symlink(`${outside}/keep.md`, `${cwd}/okf/modules/index.md`);
			},
			({ failure, project, outside }) =>
				Effect.gen(function* () {
					assert.instanceOf(failure, InitLinkError);
					assert.deepStrictEqual(renderTyped(failure), [
						"error: okf/modules/index.md is, or sits under, a symbolic link, so okfit init writes nothing through it; nothing was written",
					]);
					assert.strictEqual(yield* Effect.promise(() => readFile(`${outside}/keep.md`, "utf8")), "keep\n");
					assert.isFalse(yield* Effect.promise(() => exists(`${project.cwd}/okfit.toml`)));
					assert.isFalse(yield* Effect.promise(() => exists(`${project.cwd}/okf/decisions`)));
				}),
		),
	);

	it.effect("control: a layout directory that is a link to a directory of the project is still followed", () =>
		Effect.acquireUseRelease(
			Effect.promise(async () => {
				const project = await makeInitProject();
				await mkdir(`${project.cwd}/okf`);
				await mkdir(`${project.cwd}/real-decisions`);
				await symlink(`${project.cwd}/real-decisions`, `${project.cwd}/okf/decisions`);
				return project;
			}),
			(project) =>
				Effect.gen(function* () {
					yield* runInit(project).pipe(Effect.provide(CliTheme.layerTest()));
					assert.isTrue(yield* Effect.promise(() => exists(`${project.cwd}/real-decisions/index.md`)));
				}),
			(project) => Effect.promise(() => removeInitProject(project)),
		),
	);

	// `missing` is absent, so the link dangles and its text leads back to itself: Node answers `NotFound` for every path
	// under it, and a walk that follows the text never returns. It is a link out, refused like any other.
	for (const [name, text] of [
		["okf", "missing/../okf"],
		["okf", "missing/../okf/x"],
	] as const) {
		it.effect(
			`a bundle directory that is a dangling link whose text leads back to itself (${text}) is refused`,
			() =>
				initOver(
					async (cwd) => {
						await symlink(text, `${cwd}/${name}`);
					},
					({ failure, project }) =>
						Effect.gen(function* () {
							assert.instanceOf(failure, InitLinkError);
							assert.isTrue((yield* Effect.promise(() => lstat(`${project.cwd}/${name}`))).isSymbolicLink());
							assert.isFalse(yield* Effect.promise(() => exists(`${project.cwd}/okfit.toml`)));
						}),
				),
			10_000,
		);
	}

	it.effect("control: with no link anywhere init scaffolds", () =>
		Effect.acquireUseRelease(
			Effect.promise(makeInitProject),
			(project) =>
				Effect.gen(function* () {
					yield* runInit(project).pipe(Effect.provide(CliTheme.layerTest()));
					assert.isTrue(yield* Effect.promise(() => exists(`${project.cwd}/okf/index.md`)));
				}),
			(project) => Effect.promise(() => removeInitProject(project)),
		),
	);

	it.effect("control: a bundle directory that is a link to a directory of the project is still followed", () =>
		Effect.acquireUseRelease(
			Effect.promise(async () => {
				const project = await makeInitProject();
				await mkdir(`${project.cwd}/real`);
				await symlink(`${project.cwd}/real`, `${project.cwd}/okf`);
				return project;
			}),
			(project) =>
				Effect.gen(function* () {
					yield* runInit(project).pipe(Effect.provide(CliTheme.layerTest()));
					assert.isTrue(yield* Effect.promise(() => exists(`${project.cwd}/real/index.md`)));
				}),
			(project) => Effect.promise(() => removeInitProject(project)),
		),
	);

	// The check is the only thing between a scaffold and its write, so a check that cannot answer stops the init. It found
	// no link, so it says what failed: the platform's own error, which the CLI exits 3 for.
	it.effect("a check that fails for another reason than a missing file fails with that reason, not as a link", () =>
		Effect.acquireUseRelease(
			Effect.promise(makeInitProject),
			(project) =>
				Effect.gen(function* () {
					const real = yield* FileSystem.FileSystem;
					const denied = {
						...real,
						realPath: (path: string) =>
							Effect.fail(
								PlatformError.systemError({
									_tag: "PermissionDenied",
									module: "FileSystem",
									method: "realPath",
									pathOrDescriptor: path,
								}),
							),
					};
					const failure = yield* Effect.flip(
						refuseLinkedTargets(project.cwd, [`${project.cwd}/okf/index.md`], project.cwd).pipe(
							Effect.provideService(FileSystem.FileSystem, denied),
						),
					);
					assert.isTrue(PlatformError.isPlatformError(failure), String(failure));
					assert.include(String(failure), "PermissionDenied");
				}).pipe(Effect.provide(OkfitPlatform)),
			(project) => Effect.promise(() => removeInitProject(project)),
		),
	);

	it.effect("a bundle path that is a regular file is not called a link, and nothing is written", () =>
		initOver(
			async (cwd) => {
				await writeFile(`${cwd}/okf`, "mine\n");
			},
			({ failure, project }) =>
				Effect.gen(function* () {
					assert.isTrue(PlatformError.isPlatformError(failure), String(failure));
					assert.include(String(failure), `${project.cwd}/okf`);
					assert.strictEqual(yield* Effect.promise(() => readFile(`${project.cwd}/okf`, "utf8")), "mine\n");
					assert.deepStrictEqual(yield* Effect.promise(() => readdir(project.cwd)), ["okf"]);
				}),
		),
	);

	it.effect("a bundle directory that is a link to itself is still refused as a link", () =>
		initOver(
			async (cwd) => {
				await symlink("okf", `${cwd}/okf`);
			},
			({ failure }) => Effect.sync(() => assert.instanceOf(failure, InitLinkError)),
		),
	);

	it.effect("control: a check that finds nothing there (an absent project root) is not a refusal", () =>
		Effect.gen(function* () {
			yield* refuseLinkedTargets("/okfit-no-such-root", ["/okfit-no-such-root/okf/index.md"], "/");
		}).pipe(Effect.provide(OkfitPlatform)),
	);
});
