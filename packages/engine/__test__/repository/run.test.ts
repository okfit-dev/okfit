import { execFileSync } from "node:child_process";
import { realpathSync, rmSync, symlinkSync } from "node:fs";
import { join, relative } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Git, GitCommandError } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import { Effect, Layer, Option, Path } from "effect";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import { buildConfigLayer } from "../../src/config/layer.js";
import { resolveProjectConfig } from "../../src/config/resolve.js";
import { resolveBundleSet } from "../../src/config/set.js";
import { repositoryCandidate } from "../../src/repository/files.js";
import { lintRepository } from "../../src/repository/run.js";
import { machineEnv } from "../utils/configEnv.js";
import { git, initRepo, withDir } from "../utils/git.js";
import { TestPlatform } from "../utils/platform.js";
import { recordingPlatform } from "../utils/references.js";
import { entryNamed, setAt, writeTree } from "../utils/set.js";
import { concept, own } from "../utils/setGraph.js";

const platform = Layer.mergeAll(Git.layer, GitFixture.layer).pipe(Layer.provideMerge(TestPlatform));

/** Two trailing-space findings' worth of nothing else: one line with one trailing space. */
const DIRTY = "# T\n\nText. \n";
const LINT = '[lint.markdown]\nno_trailing_spaces = "warn"\n';
const config = (markdown: string, more = "") =>
	`[bundle]\npath = "okf"\nprofile = "none"\n${more}${LINT}[markdown]\n${markdown}\n`;
const ALL = 'files = ["**/*.md"]';
const BASE = { "okf/index.md": DIRTY, "okf/README.md": DIRTY, "README.md": DIRTY };

const lint = (dir: string) =>
	Effect.gen(function* () {
		return yield* lintRepository(yield* setAt(dir));
	}).pipe(Effect.provide(platform));

/** The run over a project of `files`; `prepare` runs once they are written. */
const over = <A, E, R>(
	files: Readonly<Record<string, string>>,
	body: (run: Effect.Success<ReturnType<typeof lint>>, dir: string) => Effect.Effect<A, E, R>,
	prepare: (dir: string) => void = initRepo,
) =>
	withDir("okfit-repo-", (dir) =>
		Effect.gen(function* () {
			yield* writeTree(dir, { ...BASE, ...files });
			prepare(dir);
			return yield* body(yield* lint(dir), dir);
		}),
	);
const none = () => {};
const sameFiles = (expected: ReadonlyArray<string>) => (run: { readonly files: ReadonlyArray<string> }) =>
	Effect.sync(() => assert.deepStrictEqual(run.files, expected));

describe("lintRepository", () => {
	it.effect(
		"finds what the markdown rules say of a file outside every bundle, and leaves the bundle's to its run",
		() =>
			over({ "okfit.toml": config(ALL) }, (run) =>
				Effect.sync(() => {
					assert.deepStrictEqual(run.files, ["README.md"]);
					assert.deepStrictEqual(
						run.diagnostics.map(({ file, code, severity, range }) => [file, code, severity, range?.line]),
						[["README.md", "markdown/no-trailing-spaces", "warning", 2]],
					);
					assert.isTrue(run.diagnostics[0]?.fix?.safe);
					assert.deepStrictEqual(run.unread, []);
				}),
			),
	);

	it.effect("finds a hard-wrapped paragraph there too, once a level asks", () =>
		over(
			{
				"okfit.toml": config(ALL, '[lint]\nhard_wrapped_paragraph = "error"\n'),
				"README.md": "# T\n\nOne\ntwo.\n",
				"docs/a.md": "# T\n\n<!-- okfit-disable-next-line hard-wrapped-paragraph -->\nOne\ntwo.\n",
			},
			(run) =>
				Effect.sync(() => {
					assert.deepStrictEqual(
						run.diagnostics.map(({ file, code, severity, range }) => [file, code, severity, range?.line]),
						[["README.md", "hard-wrapped-paragraph", "error", 2]],
					);
					assert.isTrue(run.diagnostics[0]?.fix?.safe);
				}),
		),
	);

	it.effect("asks neither git nor the disk when the config names no files", () =>
		withDir("okfit-repo-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...BASE, "okfit.toml": config('exclude = ["x.md"]') });
				const set = yield* setAt(dir);
				const calls: Array<string> = [];
				const recorder = GitFixture.recorder();
				const run = yield* lintRepository(set).pipe(
					Effect.provide(Layer.merge(recordingPlatform(calls), recorder.layerTest({}))),
				);
				assert.deepStrictEqual([run.files, run.diagnostics, calls, recorder.calls], [[], [], [], []]);
			}),
		),
	);

	it.effect("takes tracked and untracked files, less what git ignores, exclude names, and a dot segment", () =>
		over(
			{
				"okfit.toml": config(
					'files = ["**/*.md", "**/*.mdx", "docs/**"]\nexclude = ["**/CHANGELOG.md", "docs/gen/**"]',
				),
				".gitignore": "ignored.md\n",
				"ignored.md": DIRTY,
				"CHANGELOG.md": DIRTY,
				".hidden/a.md": DIRTY,
				"docs/a.mdx": DIRTY,
				"docs/b.ts": DIRTY,
				"docs/new.md": DIRTY,
				"docs/gen/c.md": DIRTY,
				"node_modules/x/README.md": DIRTY,
			},
			sameFiles(["README.md", "docs/a.mdx", "docs/new.md"]),
			(dir) => {
				initRepo(dir);
				git(dir, ["add", "README.md", "docs/a.mdx", "node_modules/x/README.md"]);
			},
		),
	);

	it.effect("takes the untracked files of a project that is a directory of its repository, and none beside it", () =>
		withDir("okfit-repo-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "sub");
				yield* writeTree(project, { ...BASE, "okfit.toml": config(ALL), "docs/a.md": DIRTY, "docs/b.md": DIRTY });
				yield* writeTree(dir, { "beside.md": DIRTY });
				initRepo(dir);
				git(dir, ["add", "sub/docs/a.md"]);
				yield* sameFiles(["README.md", "docs/a.md", "docs/b.md"])(yield* lint(project));
			}),
		),
	);

	it.effect("never takes an ignored file for the untracked one whose path from the git root it has", () =>
		withDir("okfit-repo-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "pkg");
				yield* writeTree(project, {
					...BASE,
					"okfit.toml": config(ALL),
					"docs/new.md": DIRTY,
					"pkg/docs/new.md": DIRTY,
				});
				yield* writeTree(dir, { ".gitignore": "/pkg/pkg/\n" });
				initRepo(dir);
				yield* sameFiles(["README.md", "docs/new.md"])(yield* lint(project));
			}),
		),
	);

	it.effect("says why there is no file when git ignores the project's own directory", () =>
		withDir("okfit-repo-", (dir) =>
			Effect.gen(function* () {
				const project = join(dir, "out/project");
				yield* writeTree(project, { ...BASE, "okfit.toml": config(ALL) });
				yield* writeTree(dir, { ".gitignore": "out/\n" });
				initRepo(dir);
				const run = yield* lint(project);
				assert.deepStrictEqual(run.files, []);
				assert.deepStrictEqual(run.unread, [{ file: ".", reason: "git ignores the project's directory" }]);
				// A project with nothing to list is no news.
				yield* writeTree(dir, { "plain/okfit.toml": config(ALL), "plain/okf/index.md": DIRTY });
				assert.deepStrictEqual((yield* lint(join(dir, "plain"))).unread, []);
			}),
		),
	);

	it.effect("fails when the globs together are more than can be compiled, and gives no empty list", () =>
		withDir("okfit-repo-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...BASE,
					"okfit.toml": config(
						// Each compiles alone: a class of this kind costs a regular expression of its own.
						`files = ${JSON.stringify(["**/*.md", ...Array.from({ length: 3000 }, (_, at) => `d${at}/[[:alpha:]]x${at}*.md`)])}`,
					),
				});
				initRepo(dir);
				const error = yield* Effect.flip(lint(dir));
				if (error._tag !== "RepositoryFilesError") return assert.fail(error._tag);
				assert.include(error.message, "[markdown] files");
				// The path test of the editor says yes, so that the listing is asked and its failure told.
				const set = yield* setAt(dir);
				const path = yield* Path.Path.pipe(Effect.provide(TestPlatform));
				assert.strictEqual(repositoryCandidate(set, path)(join(dir, "README.md")), "README.md");
			}),
		),
	);

	it.effect("is not stopped by a FIFO whose name a glob selects", () =>
		over(
			{ "okfit.toml": config(ALL) },
			(run) => Effect.sync(() => assert.deepStrictEqual(run.files, ["README.md"])),
			(dir) => execFileSync("mkfifo", [join(dir, "pipe.md")]),
		),
	);

	it.effect("leaves out a link, a file behind one, and a tracked file that is gone", () =>
		over(
			{ "okfit.toml": config(ALL), "gone.md": DIRTY, "docs/a.md": DIRTY },
			sameFiles(["README.md", "docs/a.md"]),
			(dir) => {
				initRepo(dir);
				symlinkSync("README.md", join(dir, "link.md"));
				symlinkSync("README.md", join(dir, "tracked-link.md"));
				symlinkSync("docs", join(dir, "linked"));
				git(dir, ["add", "gone.md", "tracked-link.md", "linked"]);
				rmSync(join(dir, "gone.md"));
			},
		),
	);

	it.effect("never takes a file of a bundle or a checkout, mounted or refused, git or no git", () =>
		Effect.gen(function* () {
			const files = {
				"okfit.toml": config(
					ALL,
					'[bundles.more]\npath = "more"\n[bundles.gone]\npath = "gone"\n[checkouts.kb]\nrepo = "o/kb"\npath = "kb"\nbundles = ["team"]\n',
				),
				"more/index.md": DIRTY,
				"kb/team/a.md": concept(),
				"kb/README.md": DIRTY,
				"other/kb/README.md": DIRTY,
			};
			yield* over(files, sameFiles(["README.md", "other/kb/README.md"]));
			yield* over(files, sameFiles(["README.md", "other/kb/README.md"]), none);
		}),
	);

	it.effect("walks a project with no repository, and enters no directory a glob or the config leaves out", () =>
		over(
			{
				"okfit.toml": config('files = ["*.md", "docs/**/*.md", "gone/x.md"]\nexclude = ["docs/b.md"]'),
				"docs/a.md": DIRTY,
				"docs/b.md": DIRTY,
				"docs/deep/node_modules/c.md": DIRTY,
				"docs/deep/c.md": DIRTY,
				"src/d.md": DIRTY,
			},
			(run, dir) =>
				Effect.gen(function* () {
					assert.deepStrictEqual(run.files, ["README.md", "docs/a.md", "docs/deep/c.md"]);
					const set = yield* setAt(dir);
					const calls: Array<string> = [];
					yield* lintRepository(set).pipe(
						Effect.provide(Layer.merge(recordingPlatform(calls), Git.layer.pipe(Layer.provide(TestPlatform)))),
					);
					const listed = calls.filter((call) => call.startsWith("readDirectory"));
					assert.isTrue(listed.length > 0, "the recorder sees a listing");
					for (const place of ["src", "okf", "node_modules"])
						assert.isFalse(
							listed.some((call) => call.endsWith(`/${place}`)),
							`${place} is not listed`,
						);
				}),
			none,
		),
	);

	/** The directories a walk over `files` lists, relative to the project. */
	const walkedIn = (files: Readonly<Record<string, string>>) =>
		withDir("okfit-repo-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...BASE, ...files });
				const set = yield* setAt(dir);
				const calls: Array<string> = [];
				const run = yield* lintRepository(set).pipe(
					Effect.provide(Layer.merge(recordingPlatform(calls), Git.layer.pipe(Layer.provide(TestPlatform)))),
				);
				const root = realpathSync(dir);
				const listed = calls.flatMap((call) =>
					call.startsWith("readDirectory ") ? [relative(root, call.slice("readDirectory ".length))] : [],
				);
				return { run, listed: listed.toSorted() };
			}),
		);

	it.effect(
		"a walk reads no directory that is a bundle, that exclude leaves out whole, or below another repository",
		() =>
			Effect.gen(function* () {
				const { listed, run } = yield* walkedIn({
					"okfit.toml": config('files = ["**/*.md"]\nexclude = ["docs/gen/**", "**/vendor/**", "docs/*.md"]'),
					"docs/a.md": DIRTY,
					"docs/keep/a.md": DIRTY,
					"docs/gen/deep/c.md": DIRTY,
					"docs/keep/vendor/deep/c.md": DIRTY,
					"clone/.git/HEAD": "ref: refs/heads/main\n",
					"clone/README.md": DIRTY,
					"clone/deep/README.md": DIRTY,
				});
				assert.deepStrictEqual(run.files, ["README.md", "docs/keep/a.md"]);
				// The other repository is known by what its own directory holds, so that one is read and nothing below it.
				assert.deepStrictEqual(listed, ["", "clone", "docs", "docs/keep"]);
			}),
	);

	it.effect("walks where git is not installed and no repository is above, and fails below one", () =>
		withDir("okfit-repo-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...BASE, "okfit.toml": config(ALL) });
				const set = yield* setAt(dir);
				const missing = new GitCommandError({
					kind: "failed",
					args: ["ls-files"],
					cwd: dir,
					stderr: "",
					detail: "git is not installed (or the working directory does not exist)",
				});
				const run = lintRepository(set).pipe(
					Effect.provide(Layer.merge(TestPlatform, Git.layerTest({ lsFiles: () => Effect.fail(missing) }))),
				);
				assert.deepStrictEqual((yield* run).files, ["README.md"]);
				initRepo(dir);
				assert.include((yield* Effect.flip(run)).message, "git is not installed");
			}),
		),
	);

	it.effect("follows no link out of the project in a walk", () =>
		withDir("okfit-out-", (outside) =>
			Effect.gen(function* () {
				yield* writeTree(outside, { "secret.md": DIRTY });
				yield* over({ "okfit.toml": config(ALL) }, sameFiles(["README.md"]), (dir) => {
					symlinkSync(outside, join(dir, "out"));
					symlinkSync(join(outside, "secret.md"), join(dir, "out.md"));
				});
			}),
		),
	);

	it.effect("fails, and gives no shorter list, when git cannot answer", () =>
		withDir("okfit-repo-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...BASE, "okfit.toml": config(ALL) });
				const set = yield* setAt(dir);
				const refused = Git.layerTest({
					lsFiles: () =>
						Effect.fail(
							new GitCommandError({
								kind: "failed",
								args: ["ls-files"],
								cwd: dir,
								exitCode: 128,
								stderr: "",
								detail: "dubious",
							}),
						),
				});
				const error = yield* Effect.flip(lintRepository(set).pipe(Effect.provide(Layer.merge(TestPlatform, refused))));
				assert.strictEqual(error._tag, "RepositoryFilesError");
				assert.include(error.message, "dubious");
			}),
		),
	);

	it.effect("applies overrides by path and by the kind file, which no bundle file has", () =>
		over(
			{
				"okfit.toml": `${config(ALL)}[overrides.a]\nkinds = ["file"]\n[overrides.a.lint.markdown]\nno_trailing_spaces = "error"\n[overrides.b]\nfiles = ["docs/**"]\n[overrides.b.lint.markdown]\nno_trailing_spaces = "off"\n[overrides.c]\nkinds = ["concept", "index", "log", "bundle-file"]\n[overrides.c.lint.markdown]\nno_trailing_spaces = "off"\n`,
				"docs/a.md": DIRTY,
				"index.md": DIRTY,
			},
			(run) =>
				Effect.sync(() =>
					assert.deepStrictEqual(
						run.diagnostics.map(({ file, severity }) => [file, severity]),
						[
							["README.md", "error"],
							["index.md", "error"],
						],
					),
				),
		),
	);

	it.effect("obeys the file's own comments, and judges only what the markdown rules could say", () =>
		over(
			{
				"okfit.toml": config(ALL).replace(
					LINT,
					`${LINT.replace("[lint.markdown]", '[lint]\nsuppression_unused = "warn"\n[lint.markdown]')}`,
				),
				"README.md": "# T\n\n<!-- okfit-disable-next-line markdown/no-trailing-spaces -->\nText. \n",
				"b.md":
					"# T\n\n<!-- okfit-disable markdown/no-trailing-spaces -->\n\n<!-- okfit-disable broken-links -->\n\nText.\n",
			},
			(run) =>
				Effect.sync(() =>
					assert.deepStrictEqual(
						run.diagnostics.map(({ file, code, range }) => [file, code, range?.line]),
						[["b.md", "suppression-unused", 2]],
					),
				),
		),
	);

	it.effect("says which file it could not judge", () =>
		over({ "okfit.toml": config(ALL), "big.md": `${"x".repeat(1024 * 1024)}\n` }, (run) =>
			Effect.sync(() => {
				assert.deepStrictEqual(run.files, ["README.md"]);
				assert.deepStrictEqual(
					run.unread.map(({ file }) => file),
					["big.md"],
				);
				assert.include(run.unread[0]?.reason, "larger");
			}),
		),
	);

	it.effect("takes no scope from a mounted bundle's config, and says the key is misplaced", () =>
		withDir("okfit-repo-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, {
					...BASE,
					"okfit.toml": `[bundle]\npath = "okf"\nprofile = "none"\n[bundles.more]\npath = "more"\n`,
					"more/okfit.toml": `${own()}[markdown]\nfiles = ["**/*.md"]\nexclude = ["a.md"]\n[markdown.rules.line-length]\nline_length = 1\n`,
					"more/index.md": DIRTY,
				});
				initRepo(dir);
				const set = yield* setAt(dir);
				const more = entryNamed(set, "more");
				assert.deepStrictEqual(
					more.issues.map(({ code }) => code),
					["config-misplaced-key", "config-misplaced-key"],
				);
				assert.include(more.issues[0]?.message, "markdown.files");
				assert.deepStrictEqual(Object.keys(more.config.markdown ?? {}), ["rules"]);
				assert.deepStrictEqual((yield* lint(dir)).files, []);
			}),
		),
	);

	it.effect("takes no scope from a user-level config, and says the key is misplaced", () =>
		withDir("okfit-repo-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, { ...BASE, "xdg/okfit/config.toml": config(ALL) });
				initRepo(dir);
				const resolved = yield* resolveProjectConfig({
					pathArg: Option.some(dir),
					explicitConfigPath: Option.none(),
					cwd: dir,
				}).pipe(
					Effect.provide(buildConfigLayer({ explicitConfigPath: Option.none(), discoveryCwd: dir })),
					Effect.provide(machineEnv(dir)),
				);
				// Control: the file is the one in force.
				assert.strictEqual(resolved.config.bundle?.profile, "none");
				const set = yield* resolveBundleSet(resolved).pipe(Effect.provide(platform));
				assert.isUndefined(set.config.markdown?.files);
				assert.deepStrictEqual(
					set.issues.map(({ code }) => code),
					["config-misplaced-key"],
				);
				assert.deepStrictEqual((yield* lintRepository(set).pipe(Effect.provide(platform))).files, []);
			}),
		),
	);

	it("runs the markdown check, the one for hard-wrapped paragraphs, and no other", () => {
		assert.deepStrictEqual(
			BUILTIN_CHECKS.filter(({ documents }) => documents === "all").map(({ id }) => id),
			["hard-wrapped-paragraph", "markdown"],
		);
	});
});
