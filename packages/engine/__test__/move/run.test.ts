import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeCrypto } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import type { MemoryFileSystemInterleave } from "@effected/memfs";
import { MemoryFileSystem } from "@effected/memfs";
import type { ActorPattern, LoadedBundle } from "@okfit/core";
import { Bundle, Graph, OkfitConfig } from "@okfit/core";
import { DateTime, Effect, Exit, FileSystem, Layer, Runtime } from "effect";
import { MoveError, MoveWriteError } from "../../src/errors.js";
import { planMove, runMove } from "../../src/move/run.js";
import { Trust } from "../../src/provenance/Trust.js";
import { syncGenerated } from "../../src/sync/generated.js";
import { keyRenamesFor } from "../../src/sync/legacyKeys.js";
import type { ProjectSeed } from "../fixtures/bundles.js";
import { V02_PROJECT, V03_PROJECT } from "../fixtures/bundles.js";
import { BODY, DIGEST, bindBodies, bindFixtures } from "../utils/binding.js";
import { projectPlatform } from "../utils/bundle.js";
import { entryOf, setOf } from "../utils/entry.js";
import { faultEveryCall } from "../utils/everyCall.js";
import { HANG_TIMEOUT } from "../utils/linkFixture.js";
import type { TestServices } from "../utils/platform.js";
import { TestPlatform } from "../utils/platform.js";

const AT = DateTime.makeUnsafe("2026-09-16T12:00:00Z");
const config = OkfitConfig.merge(OkfitConfig.DEFAULTS, {
	types: {
		Decision: { fields: { supersedes: { description: "Superseded.", kind: "path" } } },
		Convention: {},
		Publication: {},
	},
	actors: { humans: ["human:ada" as ActorPattern] },
	extensions: {},
});

const verified = `verified:\n  - by: human:ada\n    at: 2026-09-01T00:00:00Z\nx-okfit-integrity:\n  verified:\n    by: human:ada\n    at: 2026-09-01T00:00:00Z\n    content: ${DIGEST}\n`;
const decision = (title: string, extra: string, body: string) =>
	`---\ntype: Decision\ntitle: ${title}\n${extra}---\n\n# ${title}\n\n${body}\n`;

const files: Record<string, string> = {
	"index.md": "# Index\n\n* [B](decisions/b.md)\n",
	"log.md": "# Log\n",
	"decisions/a.md": decision("A", verified, "See [b](b.md)."),
	"decisions/b.md": decision("B", verified, "See [c](../conventions/c.md)."),
	"decisions/d.md": decision("D", "supersedes: b.md\n", "Replaces b."),
	"decisions/f.md": decision("F", 'supersedes: "b.md"\n', 'See [x][d].\n\n[d]: ../decisions/b.md "b.md here"'),
	"conventions/c.md": "---\ntype: Convention\ntitle: C\n---\n\n# C\n\nSee [x](../decisions/b.md).\n",
	"publications/p.md": "---\ntype: Publication\ntitle: P\nx-okfit-renders:\n  - path: ../decisions/b.md\n---\n\n# P\n",
};

const snapshot = async (dir: string, base = dir): Promise<Record<string, string>> => {
	const out: Record<string, string> = {};
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isSymbolicLink()) out[full.slice(base.length + 1)] = "->";
		else if (entry.isDirectory()) Object.assign(out, await snapshot(full, base));
		else out[full.slice(base.length + 1)] = await readFile(full, "utf8");
	}
	return out;
};

const withBundle = <A, E>(
	body: (project: string, okf: string) => Effect.Effect<A, E, TestServices>,
	extra: Record<string, string> = {},
) =>
	Effect.gen(function* () {
		const project = yield* Effect.promise(async () => realpath(await mkdtemp(join(tmpdir(), "okfit-move-"))));
		const okf = join(project, "okf");
		yield* Effect.promise(async () => {
			for (const [name, text] of Object.entries({ ...files, ...extra })) {
				await mkdir(join(okf, name, ".."), { recursive: true });
				await writeFile(join(okf, name), text);
			}
			await writeFile(join(project, "outside.md"), "# outside\n");
		});
		yield* bindFixtures(okf, ["decisions/a.md", "decisions/b.md"]);
		return yield* body(project, okf).pipe(
			Effect.ensuring(Effect.promise(() => rm(project, { recursive: true, force: true }))),
		);
	}).pipe(Effect.provide(TestPlatform));

/** The set of the memfs suites: the one bundle at `/repo/okf`. */
const repoSet = setOf([entryOf("/repo/okf", "read-write")]);

const base = (okf: string, cwd: string, from: string, to: string) => ({
	from,
	to,
	cwd,
	bundleRoot: okf,
	entry: entryOf(okf, "read-write"),
	set: setOf([entryOf(okf, "read-write")]),
	config,
	now: AT,
});

const refusal = (effect: Effect.Effect<unknown, unknown, TestServices>) =>
	Effect.gen(function* () {
		const exit = yield* Effect.exit(effect);
		const error = Exit.findErrorOption(exit);
		assert.isTrue(error._tag === "Some");
		return error._tag === "Some" ? error.value : undefined;
	});

describe("runMove", () => {
	it.effect("rewrites the image and the link when a link holds an image with the same destination", () => {
		const badge = (to: string) =>
			`# Badge\n\n[![b](${to})](${to}) [b](${to})\n\n[![b](${to}) ![b](${to})](<${to}> "t")\n\n![b [c](${to})](${to})\n`;
		return withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					yield* runMove({ ...base(okf, okf, "decisions/b", "topics/beta"), dryRun: false });
					const after = yield* Effect.promise(() => snapshot(okf));
					const before = "![b [c](../decisions/b.md)](";
					assert.strictEqual(
						after["notes/badge.md"],
						badge("../topics/beta.md").replace("![b [c](../topics/beta.md)](", before),
					);
				}),
			{ "notes/badge.md": badge("../decisions/b.md") },
		);
	});

	it.effect("renames in place, rewrites every referrer's spelling and leaves the moved bytes alone", () =>
		withBundle((_project, okf) =>
			Effect.gen(function* () {
				const before = yield* Effect.promise(() => snapshot(okf));
				const { plan } = yield* runMove({
					...base(okf, okf, "decisions/b", "decisions/beta"),
					dryRun: false,
				});
				const after = yield* Effect.promise(() => snapshot(okf));
				assert.strictEqual(after["decisions/a.md"], before["decisions/a.md"]?.replace("(b.md)", "(beta.md)"));
				assert.strictEqual(
					after["conventions/c.md"],
					before["conventions/c.md"]?.replace("../decisions/b.md", "../decisions/beta.md"),
				);
				assert.strictEqual(
					after["decisions/d.md"],
					before["decisions/d.md"]?.replace("supersedes: b.md", "supersedes: beta.md"),
				);
				assert.strictEqual(
					after["publications/p.md"],
					before["publications/p.md"]?.replace("../decisions/b.md", "../decisions/beta.md"),
				);
				assert.strictEqual(
					after["decisions/f.md"],
					before["decisions/f.md"]
						?.replace('supersedes: "b.md"', 'supersedes: "beta.md"')
						.replace("[d]: ../decisions/b.md", "[d]: beta.md"),
				);
				assert.strictEqual(after["decisions/beta.md"], before["decisions/b.md"]);
				assert.isUndefined(after["decisions/b.md"]);
				assert.strictEqual(after["index.md"], before["index.md"]);
				assert.strictEqual(after["log.md"], before["log.md"]);
				assert.deepStrictEqual(plan.drifts, ["decisions/a"]);
				assert.deepStrictEqual(
					plan.edits.map((edit) => [edit.path, edit.count]),
					[
						["conventions/c.md", 1],
						["decisions/a.md", 1],
						["decisions/beta.md", 0],
						["decisions/d.md", 1],
						["decisions/f.md", 2],
						["publications/p.md", 1],
					],
				);
				const bundle = yield* Bundle.load({ root: okf });
				const moved = bundle.concepts.get("decisions/beta" as never);
				if (moved === undefined) return yield* Effect.die(new Error("moved concept missing"));
				assert.strictEqual((yield* Trust.signal(moved, config, AT)).integrity, "current");
			}),
		),
	);

	it.effect("moves across directories, recomputes the moved file's links and reports both drifts", () =>
		withBundle((_project, okf) =>
			Effect.gen(function* () {
				const { plan } = yield* runMove({
					...base(okf, okf, "decisions/b", "topics/deep/beta"),
					dryRun: false,
				});
				const after = yield* Effect.promise(() => snapshot(okf));
				assert.include(after["topics/deep/beta.md"], "(../../conventions/c.md)");
				assert.include(after["decisions/a.md"], "(../topics/deep/beta.md)");
				assert.isUndefined(after["decisions/b.md"]);
				assert.deepStrictEqual(plan.drifts, ["decisions/a", "decisions/b"]);
			}),
		),
	);

	it.effect("a dry run plans the same move and writes nothing", () =>
		withBundle((_project, okf) =>
			Effect.gen(function* () {
				const before = yield* Effect.promise(() => snapshot(okf));
				const options = base(okf, okf, "decisions/b", "decisions/beta");
				const planned = yield* planMove(options);
				const dry = yield* runMove({ ...options, dryRun: true });
				assert.deepStrictEqual(dry.plan, planned);
				assert.isTrue(dry.dryRun);
				assert.deepStrictEqual(yield* Effect.promise(() => snapshot(okf)), before);
			}),
		),
	);

	it.effect("refuses an unusable destination or an unknown source and writes nothing", () =>
		withBundle((project, okf) =>
			Effect.gen(function* () {
				const before = yield* Effect.promise(() => snapshot(okf));
				const reason = (to: string, from = "decisions/b") =>
					refusal(runMove({ ...base(okf, okf, from, to), dryRun: false })).pipe(
						Effect.map((error) => (error instanceof MoveError ? error.reason : (error as { _tag: string })._tag)),
					);
				assert.strictEqual(yield* reason("decisions/a"), "destination-exists");
				assert.strictEqual(yield* reason(join(project, "outside")), "outside-bundle");
				assert.strictEqual(yield* reason("decisions/index"), "reserved");
				assert.strictEqual(yield* reason("decisions/b"), "same-path");
				assert.strictEqual(yield* reason("decisions/my file"), "invalid-name");
				assert.strictEqual(yield* reason("decisions/my\tfile"), "invalid-name");
				assert.strictEqual(yield* reason("decisions/new", "decisions/ghost"), "TargetResolutionError");
				assert.deepStrictEqual(yield* Effect.promise(() => snapshot(okf)), before);
			}),
		),
	);

	it.effect(
		"refuses a reserved file name in any letter case as a destination, and moves from an `Index.md` concept",
		() =>
			withBundle(
				(_project, okf) =>
					Effect.gen(function* () {
						const before = yield* Effect.promise(() => snapshot(okf));
						const reason = (to: string, from = "decisions/b") =>
							refusal(runMove({ ...base(okf, okf, from, to), dryRun: false })).pipe(
								Effect.map((error) => (error instanceof MoveError ? error.reason : (error as { _tag: string })._tag)),
							);
						// The exact-case names are refused, at the root and below it (the control for the rest).
						for (const to of ["index.md", "log.md", "decisions/index.md", "decisions/log"]) {
							assert.strictEqual(yield* reason(to), "reserved", to);
						}
						// The same names in any other case get the same refusal, whatever the directory.
						for (const to of [
							"Index.md",
							"INDEX.MD",
							"Index",
							"LOG.md",
							"sub/Log.md",
							"decisions/iNdEx.md",
							"sub/deep/LOG",
						]) {
							assert.strictEqual(yield* reason(to), "reserved", to);
						}
						// A directory named like a reserved file, in any case, is refused as `index.md/` already is.
						for (const to of [
							"index.md/",
							"INDEX.MD/",
							"log.md/",
							"index.md/x",
							"sub/INDEX.md/x",
							"LOG.MD/x",
							"decisions/Log.md/deep/x",
						]) {
							assert.strictEqual(yield* reason(to), "reserved", to);
						}
						assert.deepStrictEqual(yield* Effect.promise(() => snapshot(okf)), before);
						// An ordinary destination is unaffected, a near miss included.
						assert.strictEqual(yield* reason("decisions/a"), "destination-exists");
						yield* runMove({ ...base(okf, okf, "decisions/b", "decisions/index-of-things"), dryRun: false });
						// Control: a directory whose name only starts like a reserved file is an ordinary directory.
						yield* runMove({ ...base(okf, okf, "decisions/d", "index.mdx/x"), dryRun: false });
						// A concept that is already called `Index.md` is an ordinary concept: it can be moved to an ordinary name.
						yield* runMove({ ...base(okf, okf, "notes/Index", "notes/renamed"), dryRun: false });
						const after = yield* Effect.promise(() => snapshot(okf));
						assert.isDefined(after["notes/renamed.md"]);
						assert.isDefined(after["index.mdx/x.md"]);
						assert.isUndefined(after["notes/Index.md"]);
					}),
				{ "notes/Index.md": "---\ntype: Convention\ntitle: Idx\n---\n\n# Idx\n" },
			),
	);

	it.effect(
		"refuses while a bundle Markdown file cannot be read, and writes nothing; the same bundle without it moves",
		() =>
			Effect.gen(function* () {
				yield* withBundle(
					(_project, okf) =>
						Effect.gen(function* () {
							const before = yield* Effect.promise(() => snapshot(okf));
							const error = yield* refusal(
								runMove({ ...base(okf, okf, "decisions/b", "decisions/beta"), dryRun: false }),
							);
							assert.isTrue(error instanceof MoveError);
							if (error instanceof MoveError) {
								assert.strictEqual(error.reason, "unloaded-files");
								assert.include(error.detail ?? "", "notes/broken.md");
								assert.include(error.message, "okfit validate");
							}
							assert.deepStrictEqual(yield* Effect.promise(() => snapshot(okf)), before);
						}),
					{ "notes/broken.md": "---\ntype: Decision\ntitle: Broken\n\nSee [b](../decisions/b.md).\n" },
				);
				// Control: without the unreadable file the same move succeeds.
				yield* withBundle((_project, okf) =>
					Effect.gen(function* () {
						yield* runMove({ ...base(okf, okf, "decisions/b", "decisions/beta"), dryRun: false });
						const after = yield* Effect.promise(() => snapshot(okf));
						assert.isDefined(after["decisions/beta.md"]);
					}),
				);
			}),
	);

	it.effect("rewrites a link in a frontmatter-less Markdown file on disk, and leaves one without a link alone", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					const before = yield* Effect.promise(() => snapshot(okf));
					yield* runMove({ ...base(okf, okf, "decisions/b", "decisions/beta"), dryRun: false });
					const after = yield* Effect.promise(() => snapshot(okf));
					assert.strictEqual(
						after["notes/untyped.md"],
						before["notes/untyped.md"]?.replace("../decisions/b.md", "../decisions/beta.md"),
					);
					assert.strictEqual(after["notes/plain.md"], before["notes/plain.md"]);
				}),
			{
				"notes/untyped.md": "# No frontmatter\n\nSee [b](../decisions/b.md).\n",
				"notes/plain.md": "# Plain\n\nSee [c](../conventions/c.md).\n",
			},
		),
	);

	it.effect("rebases an angle-bracketed body link with a space in a moved concept", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					yield* runMove({ ...base(okf, okf, "decisions/s", "deep/er/s"), dryRun: false });
					const after = yield* Effect.promise(() => snapshot(okf));
					assert.include(after["deep/er/s.md"], "[x](<../../docs/my file.md>)");
					assert.include(after["deep/er/s.md"], "[x](<../../docs/my file.md>)");
				}),
			{
				"docs/my file.md": "---\ntype: Convention\ntitle: Spaced\n---\n\n# Spaced\n",
				"decisions/s.md": decision("S", "", "See [x](<../docs/my file.md>)."),
			},
		),
	);

	it.effect("plans a move across a bundle that contains URL autolinks, footnote autolinks and URL resources", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					const plan = yield* planMove(base(okf, okf, "decisions/b", "decisions/beta"));
					assert.strictEqual(plan.to, "decisions/beta.md");
				}),
			{
				"decisions/u.md": decision(
					"U",
					"resource: https://x/y\n",
					"<https://x.example/a> [t](https://x/b.md)\n\nN[^1].\n\n[^1]: See <https://x.example/n>.",
				),
			},
		),
	);

	it.effect("an unrelated unlocatable link does not block a move", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					const plan = yield* planMove(base(okf, okf, "decisions/b", "decisions/beta"));
					assert.strictEqual(plan.to, "decisions/beta.md");
					assert.isFalse(plan.edits.some((edit) => edit.path === "decisions/e.md"));
				}),
			{ "decisions/b_c.md": decision("BC", "", "x"), "decisions/e.md": decision("E", "", "Escaped [x](b\\_c.md).") },
		),
	);

	it.effect("fails with unrewritable, listing the link, when an unlocatable link names the moved file", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					const before = yield* Effect.promise(() => snapshot(okf));
					const error = yield* refusal(
						runMove({ ...base(okf, okf, "decisions/b_c", "decisions/gamma"), dryRun: false }),
					);
					assert.isTrue(error instanceof MoveError);
					if (error instanceof MoveError) {
						assert.strictEqual(error.reason, "unrewritable");
						assert.include(error.detail ?? "", "decisions/e.md: b_c.md");
					}
					assert.deepStrictEqual(yield* Effect.promise(() => snapshot(okf)), before);
				}),
			{ "decisions/b_c.md": decision("BC", "", "x"), "decisions/e.md": decision("E", "", "Escaped [x](b\\_c.md).") },
		),
	);

	it.effect("resolves the destination from the cwd-relative path or the id (R5')", () =>
		withBundle((project, okf) =>
			Effect.gen(function* () {
				const to = (cwd: string, dest: string) =>
					planMove(base(okf, cwd, "decisions/b", dest)).pipe(Effect.map((plan) => plan.to));
				assert.strictEqual(yield* to(join(okf, "decisions"), "beta.md"), "decisions/beta.md");
				assert.strictEqual(yield* to(project, "okf/topics/beta.md"), "topics/beta.md");
				assert.strictEqual(yield* to(project, "topics/beta"), "topics/beta.md");
			}),
		),
	);

	it.effect("refuses a destination that climbs out of the bundle, from inside okf/ and from the project root", () =>
		withBundle((project, okf) =>
			Effect.gen(function* () {
				const before = yield* Effect.promise(() => snapshot(project));
				for (const [cwd, to] of [
					[okf, "../x"],
					[okf, "../outside"],
					[okf, "decisions/../../x"],
					[project, "../x"],
					[project, "../../escape"],
					[project, "decisions/../../x"],
				] as const) {
					const error = yield* refusal(runMove({ ...base(okf, cwd, "decisions/b", to), dryRun: false }));
					assert.isTrue(error instanceof MoveError, `${cwd} ${to}`);
					if (error instanceof MoveError) assert.strictEqual(error.reason, "outside-bundle", `${cwd} ${to}`);
				}
				assert.deepStrictEqual(yield* Effect.promise(() => snapshot(project)), before);
			}),
		),
	);

	it.effect("refuses to move the bundle's project file, in a plan and a run, writing nothing", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					const before = yield* Effect.promise(() => snapshot(okf));
					for (const dryRun of [true, false]) {
						const error = yield* refusal(runMove({ ...base(okf, okf, "project", "decisions/project"), dryRun }));
						assert.isTrue(error instanceof MoveError);
						if (error instanceof MoveError) {
							assert.strictEqual(error.reason, "project-file");
							assert.include(error.message, "project.md");
						}
					}
					assert.deepStrictEqual(yield* Effect.promise(() => snapshot(okf)), before);
				}),
			{ "project.md": "---\ntype: Project\ntitle: P\n---\n\n# P\n" },
		),
	);

	it.effect("refuses a destination that goes through a symlinked directory pointing outside the bundle", () =>
		withBundle((project, okf) =>
			Effect.gen(function* () {
				yield* Effect.promise(async () => {
					await mkdir(join(project, "elsewhere"));
					await symlink(join(project, "elsewhere"), join(okf, "linkdir"));
				});
				const before = yield* Effect.promise(() => snapshot(project));
				for (const [cwd, to] of [
					[okf, "linkdir/x"],
					[project, "linkdir/x"],
					[project, "okf/linkdir/x"],
					[okf, "linkdir"],
					[okf, "linkdir/new/deep"],
				] as const) {
					const error = yield* refusal(runMove({ ...base(okf, cwd, "decisions/b", to), dryRun: false }));
					assert.isTrue(error instanceof MoveError, `${cwd} ${to}`);
					if (error instanceof MoveError) assert.strictEqual(error.reason, "outside-bundle", `${cwd} ${to}`);
				}
				assert.deepStrictEqual(yield* Effect.promise(() => snapshot(project)), before);
			}),
		),
	);

	it.effect("a bare id from the project root still falls back to the id reading", () =>
		withBundle((project, okf) =>
			Effect.gen(function* () {
				const plan = yield* planMove(base(okf, project, "decisions/b", "conventions/y"));
				assert.strictEqual(plan.to, "conventions/y.md");
			}),
		),
	);

	it.effect("a dangling symlinked directory fails the move before any referrer is written", () =>
		withBundle((project, okf) =>
			Effect.gen(function* () {
				yield* Effect.promise(() => symlink(join(project, "nonexistent"), join(okf, "linkdir")));
				const before = yield* Effect.promise(() => snapshot(project));
				const exit = yield* Effect.exit(runMove({ ...base(okf, okf, "decisions/b", "linkdir/x"), dryRun: false }));
				assert.isTrue(Exit.isFailure(exit));
				assert.deepStrictEqual(yield* Effect.promise(() => snapshot(project)), before);
			}),
		),
	);

	// A dangling link whose text leads back to itself (`missing` is absent): a walk that follows the text to find where
	// it leads used to never return. The move must fail, quickly and writing nothing, whether it is planned or run.
	for (const [name, text] of [
		["alias", "missing/../alias"],
		["grow", "missing/../grow/x"],
	] as const) {
		it.effect(
			`a destination under a dangling link whose text leads back to itself (${name} -> ${text}) fails the move before any write`,
			() =>
				withBundle((project, okf) =>
					Effect.gen(function* () {
						yield* Effect.promise(() => symlink(text, join(okf, name)));
						const before = yield* Effect.promise(() => snapshot(project));
						for (const dryRun of [true, false]) {
							const error = yield* refusal(runMove({ ...base(okf, okf, "decisions/b", `${name}/x`), dryRun }));
							assert.instanceOf(error, MoveError, `dryRun ${dryRun}`);
							if (error instanceof MoveError) assert.strictEqual(error.reason, "outside-bundle", `dryRun ${dryRun}`);
						}
						assert.deepStrictEqual(yield* Effect.promise(() => snapshot(project)), before);
					}),
				),
			HANG_TIMEOUT,
		);
	}

	it.effect("a destination naming an existing bundle directory, or ending in a slash, moves into it", () =>
		withBundle((project, okf) =>
			Effect.gen(function* () {
				const to = (cwd: string, dest: string) =>
					planMove(base(okf, cwd, "decisions/b", dest)).pipe(Effect.map((plan) => plan.to));
				assert.strictEqual(yield* to(okf, "conventions"), "conventions/b.md");
				assert.strictEqual(yield* to(okf, "conventions/"), "conventions/b.md");
				assert.strictEqual(yield* to(project, "okf/conventions"), "conventions/b.md");
				assert.strictEqual(yield* to(okf, "topics/deep/"), "topics/deep/b.md");
				assert.strictEqual(yield* to(okf, "/conventions"), "conventions/b.md");
				const error = yield* refusal(planMove(base(okf, okf, "decisions/b", "decisions")));
				assert.isTrue(error instanceof MoveError);
				if (error instanceof MoveError) assert.strictEqual(error.reason, "same-path");
			}),
		),
	);

	it.effect("a leading slash is the id spelling when the absolute reading is outside the bundle", () =>
		withBundle((_project, okf) =>
			Effect.gen(function* () {
				const plan = yield* planMove(base(okf, okf, "decisions/b", "/decisions/walk2"));
				assert.strictEqual(plan.to, "decisions/walk2.md");
				const nested = yield* planMove(base(okf, okf, "decisions/b", "/topics/walk2.md"));
				assert.strictEqual(nested.to, "topics/walk2.md");
			}),
		),
	);
});

describe("planMove over an OKF 0.3 bundle (memfs)", () => {
	const base: ProjectSeed = V03_PROJECT;
	const platform = Layer.mergeAll(projectPlatform(base), NodeCrypto.layerDigest);
	const pathsConfig: OkfitConfig = { ...OkfitConfig.DEFAULTS, types: { Metric: {}, "Attested Computation": {} } };
	const plan = (from: string, to: string, project: ProjectSeed = base) =>
		planMove({ from, to, cwd: "/repo/okf", bundleRoot: "/repo/okf", config: pathsConfig, now: AT, set: repoSet }).pipe(
			Effect.provide(Layer.mergeAll(projectPlatform(project), NodeCrypto.layerDigest)),
		);

	it.effect("rewrites superseded_by, keeping its leading /", () =>
		Effect.gen(function* () {
			const result = yield* plan("metrics/margin", "metrics/gross-margin");
			const legacy = result.edits.find((edit) => edit.path === "metrics/margin-legacy.md");
			assert.isDefined(legacy);
			assert.include(legacy?.text, "superseded_by: /metrics/gross-margin.md\n");
			assert.notInclude(legacy?.text, "superseded_by: /metrics/margin.md");
			// Control: a move that no concept's superseded_by names leaves margin-legacy.md untouched.
			const other = yield* plan("metrics/revenue", "metrics/net-revenue");
			assert.isUndefined(other.edits.find((edit) => edit.path === "metrics/margin-legacy.md"));
			assert.isDefined(other.edits.find((edit) => edit.path === "computations/revenue-ytd.md"));
		}).pipe(Effect.provide(platform)),
	);

	it.effect("rewrites the top-level computation, executor, attester and a single-mapping sources", () =>
		Effect.gen(function* () {
			const project: ProjectSeed = {
				...base,
				"okf/computations/revenue-ytd.md":
					"---\ntype: Attested Computation\ntitle: Revenue year to date\ndescription: Sums revenue.\nstatus: stable\nruntime: sql\n" +
					"computation: ../metrics/margin.md\nexecutor:\n  resource: /metrics/margin.md\nattester:\n  resource: ../metrics/margin.md\n" +
					"sources:\n  resource: /metrics/margin.md\n---\n\n# Revenue year to date\n\nText.\n",
			};
			const result = yield* plan("metrics/margin", "metrics/gross-margin", project);
			const text = result.edits.find((edit) => edit.path === "computations/revenue-ytd.md")?.text ?? "";
			assert.include(text, "computation: ../metrics/gross-margin.md\n");
			assert.include(text, "executor:\n  resource: /metrics/gross-margin.md\n");
			assert.include(text, "attester:\n  resource: ../metrics/gross-margin.md\n");
			assert.include(text, "sources:\n  resource: /metrics/gross-margin.md\n");
			assert.notInclude(text, "/margin.md");
		}).pipe(Effect.provide(platform)),
	);
});

describe("planMove with non-concept Markdown (memfs)", () => {
	const config2: OkfitConfig = { ...OkfitConfig.DEFAULTS, types: { Metric: {}, "Attested Computation": {} } };
	const platformFor = (project: ProjectSeed) => Layer.mergeAll(projectPlatform(project), NodeCrypto.layerDigest);
	const plan = (project: ProjectSeed, from = "metrics/margin", to = "metrics/gross-margin") =>
		planMove({ from, to, cwd: "/repo/okf", bundleRoot: "/repo/okf", config: config2, now: AT, set: repoSet }).pipe(
			Effect.provide(platformFor(project)),
		);
	/** The bundle once the plan is applied: edited texts written, the moved file under its new name. */
	const applied = (project: ProjectSeed, result: Effect.Success<ReturnType<typeof plan>>) =>
		Effect.gen(function* () {
			const next: Record<string, string> = { ...project };
			delete next[`okf/${result.from}`];
			for (const edit of result.edits) next[`okf/${edit.path}`] = edit.text;
			return yield* Bundle.load({ root: "/repo/okf" }).pipe(Effect.provide(platformFor(next)));
		});
	const kind = (bundle: LoadedBundle, from: string, raw: string) => {
		const resolved = Graph.resolve(bundle, from, raw);
		return resolved._tag === "node" ? `${resolved.kind}:${resolved.id}` : resolved._tag;
	};

	it.effect("rewrites ./, ../, rooted and anchored links in typeless files; an unlinked one is byte-identical", () =>
		Effect.gen(function* () {
			const project: ProjectSeed = {
				...V03_PROJECT,
				"okf/README.md":
					"# Notes\n\nSee [a](./metrics/margin.md), [b](/metrics/margin.md#why) and [c](./metrics/revenue.md).\n",
				"okf/modules/notes.md": "# Notes\n\nSee [m](../metrics/margin.md).\n",
				"okf/modules/unrelated.md": "# Unrelated\n\nSee [r](../metrics/revenue.md).\n",
			};
			const result = yield* plan(project);
			const text = (path: string) => result.edits.find((edit) => edit.path === path)?.text;
			assert.strictEqual(
				text("README.md"),
				"# Notes\n\nSee [a](./metrics/gross-margin.md), [b](/metrics/gross-margin.md#why) and [c](./metrics/revenue.md).\n",
			);
			assert.strictEqual(text("modules/notes.md"), "# Notes\n\nSee [m](../metrics/gross-margin.md).\n");
			// Control: a typeless file with no link to the moved concept is not in the plan at all.
			assert.isUndefined(text("modules/unrelated.md"));
			const bundle = yield* applied(project, result);
			assert.strictEqual(kind(bundle, "README.md", "./metrics/gross-margin.md"), "concept:metrics/gross-margin");
			assert.strictEqual(kind(bundle, "README.md", "/metrics/gross-margin.md#why"), "concept:metrics/gross-margin");
			assert.strictEqual(
				kind(bundle, "modules/notes.md", "../metrics/gross-margin.md"),
				"concept:metrics/gross-margin",
			);
			// Control: the old spelling no longer resolves.
			assert.notStrictEqual(kind(bundle, "README.md", "./metrics/margin.md"), "concept:metrics/margin");
		}),
	);

	it.effect("reads the core path fields of a typeless file that has a frontmatter block", () =>
		Effect.gen(function* () {
			const project: ProjectSeed = {
				...V03_PROJECT,
				"okf/notes/draft.md":
					"---\ntitle: Draft\nresource: ../metrics/margin.md\nsuperseded_by: /metrics/margin.md\n---\n\n# Draft\n\nSee [m](../metrics/margin.md).\n",
			};
			const result = yield* plan(project);
			assert.strictEqual(
				result.edits.find((edit) => edit.path === "notes/draft.md")?.text,
				"---\ntitle: Draft\nresource: ../metrics/gross-margin.md\nsuperseded_by: /metrics/gross-margin.md\n---\n\n# Draft\n\nSee [m](../metrics/gross-margin.md).\n",
			);
			// Control: a typeless file's drift is not tracked, so nothing is listed as drifted for it.
			assert.notInclude(result.drifts, "notes/draft");
		}),
	);

	it.effect("refuses an unclosed frontmatter fence; the same bundle without it moves", () =>
		Effect.gen(function* () {
			const broken: ProjectSeed = {
				...V03_PROJECT,
				"okf/notes/broken.md": "---\ntitle: Broken\n\nSee [m](../metrics/margin.md).\n",
			};
			const error = yield* Effect.flip(plan(broken));
			assert.isTrue(error instanceof MoveError);
			if (error instanceof MoveError) {
				assert.strictEqual(error.reason, "unloaded-files");
				assert.strictEqual(error.detail, "notes/broken.md");
			}
			const ok = yield* plan(V03_PROJECT);
			assert.isDefined(ok.edits.find((edit) => edit.path === "metrics/margin-legacy.md"));
		}),
	);

	it.effect("rewrites a bare link that resolved only through the v0.2 root fallback to one that resolves", () =>
		Effect.gen(function* () {
			const project: ProjectSeed = {
				...V02_PROJECT,
				"okf/notes/readme.md": "# Notes\n\nSee [m](metrics/margin.md).\n",
			};
			const before = yield* Bundle.load({ root: "/repo/okf" }).pipe(Effect.provide(platformFor(project)));
			assert.strictEqual(kind(before, "notes/readme.md", "metrics/margin.md"), "concept:metrics/margin");
			const result = yield* plan(project);
			const edited = result.edits.find((edit) => edit.path === "notes/readme.md");
			assert.isDefined(edited);
			const bundle = yield* applied(project, result);
			const raw = /\]\(([^)]*)\)/.exec(edited?.text ?? "")?.[1] ?? "";
			assert.notStrictEqual(raw, "metrics/margin.md");
			assert.strictEqual(kind(bundle, "notes/readme.md", raw), "concept:metrics/gross-margin");
		}),
	);

	it.effect("a dry run lists the README among the rewritten files and writes nothing; a real run writes it", () =>
		Effect.gen(function* () {
			const run = (dryRun: boolean) =>
				runMove({
					from: "metrics/margin",
					to: "metrics/gross-margin",
					cwd: "/repo/okf",
					bundleRoot: "/repo/okf",
					entry: entryOf("/repo/okf", "read-write"),
					set: repoSet,
					config: config2,
					now: AT,
					dryRun,
				});
			const fs = yield* FileSystem.FileSystem;
			const dry = yield* run(true);
			assert.deepStrictEqual(
				dry.plan.edits.filter((edit) => edit.path === "README.md").map((edit) => edit.count),
				[1],
			);
			assert.strictEqual(yield* fs.readFileString("/repo/okf/README.md"), "# Notes\n\nSee [a](./metrics/margin.md).\n");
			assert.isTrue(yield* fs.exists("/repo/okf/metrics/margin.md"));
			// Control: the same move without --dry-run writes the README.
			yield* run(false);
			assert.strictEqual(
				yield* fs.readFileString("/repo/okf/README.md"),
				"# Notes\n\nSee [a](./metrics/gross-margin.md).\n",
			);
		}).pipe(
			Effect.provide(platformFor({ ...V03_PROJECT, "okf/README.md": "# Notes\n\nSee [a](./metrics/margin.md).\n" })),
		),
	);
});

describe("mv and a BOM on a real disk (#456)", () => {
	it.effect("keeps the BOM of a concept, a non-concept and the moved file when it rewrites their links", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					const bundle = yield* Bundle.load({ root: okf });
					// Control: the BOM-prefixed concept loads with its frontmatter intact.
					assert.isTrue(bundle.concepts.has("notes/bom-concept" as never));
					assert.isTrue(
						bundle.diagnostics.some((d) => d.file === "notes/bom-readme.md" && d.code === "frontmatter-missing"),
					);
					yield* runMove({ ...base(okf, okf, "decisions/b", "decisions/beta"), dryRun: false });
					const after = yield* Effect.promise(() => snapshot(okf));
					// The read strips the BOM, so the plan puts back the one each file had: exactly one, never doubled.
					assert.strictEqual(
						after["notes/bom-concept.md"],
						"\uFEFF---\ntype: Convention\ntitle: Bom\n---\n\nSee [b](../decisions/beta.md).\n",
					);
					assert.strictEqual(after["notes/bom-readme.md"], "\uFEFF# Readme\n\nSee [b](../decisions/beta.md).\n");
					// The moved file had a BOM and keeps it (it is written once, at its old path, then renamed).
					assert.isTrue(after["decisions/beta.md"]?.startsWith("\uFEFF---"));
					assert.isFalse(after["decisions/beta.md"]?.startsWith("\uFEFF\uFEFF"));
				}),
			{
				"notes/bom-concept.md": "\uFEFF---\ntype: Convention\ntitle: Bom\n---\n\nSee [b](../decisions/b.md).\n",
				"notes/bom-readme.md": "\uFEFF# Readme\n\nSee [b](../decisions/b.md).\n",
				"decisions/b.md": `\uFEFF${files["decisions/b.md"]}`,
			},
		),
	);
});

describe("mv keeps a BOM only on the files that had one (#456)", () => {
	const bom = "\uFEFF";
	it.effect("a plain file referring to a BOM file gains no BOM; a BOM file edited twice keeps exactly one", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					// decisions/b.md carries a BOM and is edited as the moved file (its own link to c.md is recomputed);
					// a.md and c.md are plain and refer to it; bom-ref.md carries a BOM and refers to it.
					yield* runMove({ ...base(okf, okf, "decisions/b", "topics/deep/beta"), dryRun: false });
					const after = yield* Effect.promise(() => snapshot(okf));
					const beta = after["topics/deep/beta.md"] ?? "";
					assert.isTrue(beta.startsWith(`${bom}---`));
					assert.include(beta, "(../../conventions/c.md)");
					assert.isFalse(beta.startsWith(bom + bom));
					assert.include(after["decisions/a.md"], "(../topics/deep/beta.md)");
					assert.include(after["conventions/c.md"], "(../topics/deep/beta.md)");
					assert.isFalse((after["decisions/a.md"] ?? "").startsWith(bom));
					assert.isFalse((after["conventions/c.md"] ?? "").startsWith(bom));
					assert.isTrue((after["notes/bom-ref.md"] ?? "").startsWith(`${bom}---`));
					assert.isFalse((after["notes/bom-ref.md"] ?? "").startsWith(bom + bom));
					assert.include(after["notes/bom-ref.md"], "(../topics/deep/beta.md)");
				}),
			{
				"decisions/b.md": `${bom}${files["decisions/b.md"]}`,
				"notes/bom-ref.md": `${bom}---\ntype: Convention\ntitle: R\n---\n\nSee [b](../decisions/b.md).\n`,
			},
		),
	);
});

describe("mv re-records the body digest of a concept it only re-links (#488)", () => {
	const concept = (integrity: string) =>
		`---\ntype: Convention\ntitle: Ref\ngenerated:\n  by: okfit/test\n  at: 2026-02-01T00:00:00Z\nverified:\n  - by: human:ada\n    at: 2026-03-01T00:00:00Z\n${integrity}---\n\nSee [b](../decisions/b.md).\n`;
	const block = (body: string) =>
		`x-okfit-integrity:\n  generated:\n    body: ${body}\n  verified:\n    by: human:ada\n    at: 2026-03-01T00:00:00Z\n    content: ${DIGEST}\n`;
	const REF = "notes/ref.md";
	const bodyLine = /body: ([0-9a-f]{16})/;
	/** Run `syncGenerated` for real over the bundle, scoped to `ids`, with a commit instant well after the stamp. */
	const syncCommitted = (okf: string, id: string, expectUnchanged: ReadonlyArray<string>) =>
		Effect.gen(function* () {
			const bundle = yield* Bundle.load({ root: okf });
			const synced = yield* syncGenerated(bundle, {
				provenance: new Map([[id as never, { _tag: "committed", at: DateTime.makeUnsafe("2026-11-25T00:00:00Z") }]]),
				renames: keyRenamesFor(config),
				dryRun: false,
				scope: new Set([id as never]),
			});
			assert.deepStrictEqual(synced.unchanged, expectUnchanged);
			assert.deepStrictEqual(synced.written, []);
		});

	it.effect("a link-only rewrite re-records the body digest and keeps generated.at through the next sync (#488)", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					yield* bindFixtures(okf, [REF]);
					yield* bindBodies(okf, [REF]);
					const before = yield* Effect.promise(() => snapshot(okf));
					const { plan } = yield* runMove({ ...base(okf, okf, "decisions/b", "decisions/beta"), dryRun: false });
					const after = yield* Effect.promise(() => snapshot(okf));
					const was = before[REF] ?? "";
					const now = after[REF] ?? "";
					const oldBody = bodyLine.exec(was)?.[1] as string;
					const newBody = bodyLine.exec(now)?.[1] as string;
					assert.notStrictEqual(newBody, oldBody);
					// Only the body: line and the link text changed; generated, verified and the binding are byte-identical.
					assert.strictEqual(
						now,
						was.replace(oldBody, newBody).replace("(../decisions/b.md)", "(../decisions/beta.md)"),
					);
					const frontmatter = (text: string) => text.slice(0, text.indexOf("\n---\n", 4));
					assert.strictEqual(frontmatter(now).replace(newBody, oldBody), frontmatter(was));
					assert.include(now, "generated:\n  by: okfit/test\n  at: 2026-02-01T00:00:00Z\n");
					assert.include(now, "verified:\n  - by: human:ada\n    at: 2026-03-01T00:00:00Z\n");
					assert.include(now, "  verified:\n    by: human:ada\n    at: 2026-03-01T00:00:00Z\n    content: ");
					assert.include(plan.drifts, "notes/ref");
					// A real sync (committed provenance) reads the digest as current and leaves generated.at alone.
					yield* syncCommitted(okf, "notes/ref", ["notes/ref"]);
					const synced = yield* Effect.promise(() => readFile(join(okf, REF), "utf8"));
					assert.strictEqual(synced, now);
				}),
			{ [REF]: concept(block(BODY)) },
		),
	);

	it.effect("a digest already stale before the move is left stale", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					yield* bindFixtures(okf, [REF]);
					const before = yield* Effect.promise(() => snapshot(okf));
					yield* runMove({ ...base(okf, okf, "decisions/b", "decisions/beta"), dryRun: false });
					const after = yield* Effect.promise(() => snapshot(okf));
					assert.strictEqual(after[REF], before[REF]?.replace("(../decisions/b.md)", "(../decisions/beta.md)"));
					assert.include(after[REF], "body: 0123456789abcdef\n");
				}),
			{ [REF]: concept(block("0123456789abcdef")) },
		),
	);

	it.effect("an integrity block mv cannot edit is listed in drifts and left unedited", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					yield* bindBodies(okf, [REF]);
					const before = yield* Effect.promise(() => snapshot(okf));
					const { plan } = yield* runMove({ ...base(okf, okf, "decisions/b", "decisions/beta"), dryRun: false });
					const after = yield* Effect.promise(() => snapshot(okf));
					// The flow-style block cannot be spliced: only the link changes, and the concept is listed.
					assert.strictEqual(after[REF], before[REF]?.replace("(../decisions/b.md)", "(../decisions/beta.md)"));
					assert.include(plan.drifts, "notes/ref");
				}),
			{ [REF]: concept(`x-okfit-integrity: { generated: { body: ${BODY} } }\n`) },
		),
	);

	it.effect("the moved file itself is re-recorded and keeps generated.at through the next sync", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					yield* bindFixtures(okf, ["notes/mv.md"]);
					yield* bindBodies(okf, ["notes/mv.md"]);
					const was = yield* Effect.promise(() => readFile(join(okf, "notes/mv.md"), "utf8"));
					const { plan } = yield* runMove({ ...base(okf, okf, "notes/mv", "topics/deep/mv"), dryRun: false });
					const now = yield* Effect.promise(() => readFile(join(okf, "topics/deep/mv.md"), "utf8"));
					const oldBody = bodyLine.exec(was)?.[1] as string;
					const newBody = bodyLine.exec(now)?.[1] as string;
					assert.notStrictEqual(newBody, oldBody);
					// The link changed because the file moved; only that and the body: line differ.
					assert.strictEqual(
						now,
						was.replace(oldBody, newBody).replace("(../decisions/b.md)", "(../../decisions/b.md)"),
					);
					assert.include(plan.drifts, "notes/mv");
					yield* syncCommitted(okf, "topics/deep/mv", ["topics/deep/mv"]);
					assert.strictEqual(yield* Effect.promise(() => readFile(join(okf, "topics/deep/mv.md"), "utf8")), now);
				}),
			{ "notes/mv.md": concept(block(BODY)) },
		),
	);

	it.effect("a concept carrying both key spellings is not re-recorded (the rename comes first)", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					yield* bindFixtures(okf, [REF]);
					yield* bindBodies(okf, [REF]);
					const before = yield* Effect.promise(() => snapshot(okf));
					yield* runMove({ ...base(okf, okf, "decisions/b", "decisions/beta"), dryRun: false });
					const after = yield* Effect.promise(() => snapshot(okf));
					assert.strictEqual(after[REF], before[REF]?.replace("(../decisions/b.md)", "(../decisions/beta.md)"));
				}),
			{ [REF]: concept(`integrity:\n  generated:\n    body: ${BODY}\n${block(BODY)}`) },
		),
	);
});

// `okfit mv` never writes through a link: an alias is refused at plan time, and a link that appears after the plan is
// refused at write time with the files already written named.
describe("mv never writes through a link", () => {
	const real = "---\ntype: Convention\ntitle: Real\n---\n\n# Real\n\nSee [c](c.md).\n";
	const c = "---\ntype: Convention\ntitle: C\n---\n\n# C\n";
	const docs = { "docs/real.md": real, "docs/c.md": c };
	const alias = (okf: string) => Effect.promise(() => symlink("real.md", join(okf, "docs/alias.md")));
	const moveError = (effect: Effect.Effect<unknown, unknown, TestServices>) =>
		refusal(effect).pipe(
			Effect.map((error) => {
				assert.instanceOf(error, MoveError);
				return error as MoveError;
			}),
		);

	it.effect("refuses to move an in-bundle alias, and writes nothing (its target would get the alias's links)", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					yield* alias(okf);
					const before = yield* Effect.promise(() => snapshot(okf));
					const error = yield* moveError(runMove({ ...base(okf, okf, "docs/alias", "deep/er/alias2"), dryRun: false }));
					assert.strictEqual(error.reason, "symlinked");
					assert.include(error.detail, "docs/alias.md");
					assert.deepStrictEqual(yield* Effect.promise(() => snapshot(okf)), before);
				}),
			docs,
		),
	);

	it.effect("control: the same move of the file the alias points to rewrites its links as usual", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					yield* runMove({ ...base(okf, okf, "docs/real", "deep/er/real2"), dryRun: false });
					const moved = yield* Effect.promise(() => readFile(join(okf, "deep/er/real2.md"), "utf8"));
					assert.include(moved, "[c](../../docs/c.md)");
				}),
			docs,
		),
	);

	it.effect("an alias beside its target reads through to the target's rewrite and is left a link", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					yield* alias(okf);
					yield* runMove({ ...base(okf, okf, "docs/c", "docs/c2"), dryRun: false });
					assert.include(yield* Effect.promise(() => readFile(join(okf, "docs/real.md"), "utf8")), "[c](c2.md)");
					assert.isTrue(
						yield* Effect.promise(() => lstat(join(okf, "docs/alias.md")).then((info) => info.isSymbolicLink())),
					);
					assert.include(yield* Effect.promise(() => readFile(join(okf, "docs/alias.md"), "utf8")), "[c](c2.md)");
				}),
			docs,
		),
	);

	it.effect("refuses a move whose links an alias in another directory would get differently, a dry run included", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					// `../c.md` from a/ and from b/ both name the top-level c.md; once c moves into a/, each needs its own spelling.
					yield* Effect.promise(() => symlink("../a/real.md", join(okf, "b/alias.md")));
					const before = yield* Effect.promise(() => snapshot(okf));
					for (const dryRun of [true, false]) {
						const error = yield* moveError(runMove({ ...base(okf, okf, "c", "a/c"), dryRun }));
						assert.strictEqual(error.reason, "symlinked");
						assert.strictEqual(error.detail, "b/alias.md");
					}
					assert.deepStrictEqual(yield* Effect.promise(() => snapshot(okf)), before);
				}),
			{ "a/real.md": "---\ntype: Convention\ntitle: Real\n---\n\nSee [c](../c.md).\n", "b/keep.md": c, "c.md": c },
		),
	);

	it.effect("control: without the alias the same move rewrites the referrer", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					yield* runMove({ ...base(okf, okf, "c", "a/c"), dryRun: false });
					assert.include(yield* Effect.promise(() => readFile(join(okf, "a/real.md"), "utf8")), "[c](c.md)");
				}),
			{ "a/real.md": "---\ntype: Convention\ntitle: Real\n---\n\nSee [c](../c.md).\n", "b/keep.md": c, "c.md": c },
		),
	);

	it.effect(
		"refuses to move a file that an alias names, listing each alias, a dry run included (it would be left dangling)",
		() =>
			withBundle(
				(_project, okf) =>
					Effect.gen(function* () {
						// Neither alias needs a link rewritten: the move used to go ahead and leave both pointing at nothing.
						yield* alias(okf);
						yield* Effect.promise(() => symlink("../docs/real.md", join(okf, "b/alias2.md")));
						const before = yield* Effect.promise(() => snapshot(okf));
						for (const dryRun of [true, false]) {
							const error = yield* moveError(runMove({ ...base(okf, okf, "docs/real", "deep/er/real2"), dryRun }));
							assert.strictEqual(error.reason, "aliased");
							assert.strictEqual(error.detail, "b/alias2.md\ndocs/alias.md");
							assert.strictEqual(error[Runtime.errorExitCode], 64);
							assert.strictEqual(error.message.split("\n").length, 3, "the sentence, then one line per alias");
						}
						assert.deepStrictEqual(yield* Effect.promise(() => snapshot(okf)), before);
					}),
				{ ...docs, "b/keep.md": c },
			),
	);

	it.effect("refuses the same when the alias would also need a link rewritten", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					// `real.md` links to itself, so the alias (same text, read from its own path) has a link to the moved file too.
					yield* alias(okf);
					const before = yield* Effect.promise(() => snapshot(okf));
					const error = yield* moveError(runMove({ ...base(okf, okf, "docs/real", "deep/er/real2"), dryRun: false }));
					assert.strictEqual(error.reason, "aliased");
					assert.strictEqual(error.detail, "docs/alias.md");
					assert.deepStrictEqual(yield* Effect.promise(() => snapshot(okf)), before);
				}),
			{ ...docs, "docs/real.md": `${real}\nSee [self](real.md).\n` },
		),
	);

	it.effect("control: an alias of another file does not stop the move of this one", () =>
		withBundle(
			(_project, okf) =>
				Effect.gen(function* () {
					yield* alias(okf);
					yield* runMove({ ...base(okf, okf, "docs/c", "deep/er/c2"), dryRun: false });
					assert.include(yield* Effect.promise(() => readFile(join(okf, "deep/er/c2.md"), "utf8")), "# C");
				}),
			docs,
		),
	);

	// A swap right after the plan lands before the first call runMove makes after it, the check of the destination's
	// directories. Every file system method is counted, so the tests do not depend on which call that is.
	const onEveryCall = (change: MemoryFileSystemInterleave) =>
		Effect.provide(MemoryFileSystem.layerFaulty(faultEveryCall(change)));
	type MoveBase = ReturnType<typeof base>;
	/**
	 * Runs `options` with `swap` made once: just before the first file system call that follows the plan's last one, or
	 * just before the first `rename` (the atomic replacement of the first referrer, so after the writes began). The plan's
	 * calls are counted by a dry run.
	 */
	const runSwapped = (when: "after the plan" | "rename", options: MoveBase, swap: () => Promise<void>) =>
		Effect.gen(function* () {
			if (when === "rename") {
				const change = MemoryFileSystem.interleave(() => Effect.promise(swap));
				const exit = yield* Effect.exit(
					runMove({ ...options, dryRun: false }).pipe(Effect.provide(MemoryFileSystem.layerFaulty({ rename: change }))),
				);
				return { exit, change };
			}
			let planned = 0;
			const counting = MemoryFileSystem.interleave(() => Effect.void, {
				when: () => {
					planned++;
					return false;
				},
			});
			yield* runMove({ ...options, dryRun: true }).pipe(onEveryCall(counting));
			assert.isAbove(planned, 0, "the plan's calls must have been counted");
			let seen = 0;
			const change = MemoryFileSystem.interleave(() => Effect.promise(swap), { when: () => ++seen === planned + 1 });
			const exit = yield* Effect.exit(runMove({ ...options, dryRun: false }).pipe(onEveryCall(change)));
			return { exit, change };
		});
	const referrers = ["conventions/c.md", "decisions/a.md", "decisions/d.md", "decisions/f.md", "publications/p.md"];
	const cases = [
		{
			name: "a referrer",
			method: "rename",
			to: "decisions/beta",
			link: "okf/publications/p.md",
			refused: "publications/p.md",
			written: referrers.slice(0, -1),
		},
		{
			name: "the moved file",
			method: "rename",
			to: "decisions/beta",
			link: "okf/decisions/b.md",
			refused: "decisions/b.md",
			written: referrers,
		},
		{
			name: "the destination directory before the writes",
			method: "after the plan",
			to: "notes/b2",
			link: "okf/notes",
			refused: "notes/b2.md",
			written: [],
		},
	] as const;

	for (const item of cases) {
		it.effect(`a link swapped in at ${item.name} after the plan is refused, and the error lists what was written`, () =>
			withBundle(
				(project, okf) =>
					Effect.gen(function* () {
						const outsideDir = join(project, "elsewhere");
						yield* Effect.promise(() => mkdir(outsideDir));
						const swap = async () => {
							const target = join(project, item.link);
							await rename(target, `${target}.moved`);
							await symlink(item.link === "okf/notes" ? outsideDir : join(project, "outside.md"), target);
						};
						const { exit, change } = yield* runSwapped(item.method, base(okf, okf, "decisions/b", item.to), swap);
						assert.strictEqual(change.ran, 1, "the swap must have run");
						const error = yield* moveError(exit);
						assert.strictEqual(error.reason, "write-refused");
						assert.deepStrictEqual(error.detail?.split("\n"), [item.refused, ...item.written]);
						assert.strictEqual(
							yield* Effect.promise(() => readFile(join(project, "outside.md"), "utf8")),
							"# outside\n",
						);
						assert.deepStrictEqual(yield* Effect.promise(() => readdir(outsideDir)), []);
						// Nothing was moved: the source is still where it was, and nothing exists at the destination.
						const exists = (file: string) =>
							Effect.promise(() =>
								readFile(join(okf, file), "utf8").then(
									() => true,
									() => false,
								),
							);
						assert.isTrue(
							yield* exists(item.link === "okf/decisions/b.md" ? "decisions/b.md.moved" : "decisions/b.md"),
						);
						assert.isFalse(yield* exists(`${item.to}.md`));
					}),
				{ "notes/readme.md": "# Notes\n" },
			),
		);
	}

	// The files are written by then, so this is a failed write with a way to finish, not a refusal. The moved file's links
	// read the same from `notes/`, so a second run is safe; `unchanged.test.ts` follows the advice where it is not.
	it.effect(
		"a link swapped in at the destination directory during the writes fails the move, and nothing is moved",
		() =>
			withBundle(
				(project, okf) =>
					Effect.gen(function* () {
						const outsideDir = join(project, "elsewhere");
						yield* Effect.promise(() => mkdir(outsideDir));
						const { exit, change } = yield* runSwapped(
							"rename",
							base(okf, okf, "decisions/b", "notes/b2"),
							async () => {
								await rename(join(okf, "notes"), join(okf, "notes.moved"));
								await symlink(outsideDir, join(okf, "notes"));
							},
						);
						assert.strictEqual(change.ran, 1, "the swap must have run");
						const error = yield* refusal(exit);
						assert.instanceOf(error, MoveWriteError);
						const { file, written, finish } = error as MoveWriteError;
						assert.deepStrictEqual(
							{ file, written, finish },
							{ file: "notes/b2.md", written: [...referrers, "decisions/b.md"], finish: "run-again" },
						);
						assert.deepStrictEqual(yield* Effect.promise(() => readdir(outsideDir)), []);
						assert.include(yield* Effect.promise(() => readFile(join(okf, "decisions/b.md"), "utf8")), "# B");
					}),
				{ "notes/readme.md": "# Notes\n" },
			),
	);

	for (const file of ["publications/p.md", "decisions/b.md"]) {
		it.effect(`a link swapped in at ${file} before the first write refuses the move with nothing written`, () =>
			withBundle((project, okf) =>
				Effect.gen(function* () {
					const before = yield* Effect.promise(() => snapshot(okf));
					const { exit, change } = yield* runSwapped(
						"after the plan",
						base(okf, okf, "decisions/b", "decisions/beta"),
						async () => {
							await rename(join(okf, file), join(okf, `${file}.moved`));
							await symlink(join(project, "outside.md"), join(okf, file));
						},
					);
					assert.strictEqual(change.ran, 1, "the swap must have run");
					const error = yield* moveError(exit);
					assert.strictEqual(error.reason, "changed-during-read");
					assert.strictEqual(error.detail, file);
					assert.strictEqual(yield* Effect.promise(() => readFile(join(project, "outside.md"), "utf8")), "# outside\n");
					const { [file]: swapped, ...rest } = before;
					assert.deepStrictEqual(yield* Effect.promise(() => snapshot(okf)), {
						...rest,
						[file]: "->",
						[`${file}.moved`]: swapped,
					});
				}),
			),
		);
	}

	it.effect(
		"a link swapped in right after the plan, before the destination's directories are made, gets nothing made through it",
		() =>
			withBundle(
				(project, okf) =>
					Effect.gen(function* () {
						const outsideDir = join(project, "elsewhere");
						yield* Effect.promise(() => mkdir(outsideDir));
						const options = base(okf, okf, "decisions/b", "notes/fresh/deeper/b2");
						const { exit, change } = yield* runSwapped("after the plan", options, async () => {
							await rename(join(okf, "notes"), join(okf, "notes.moved"));
							await symlink(outsideDir, join(okf, "notes"));
						});
						assert.strictEqual(change.ran, 1, "the swap must have run");
						const error = yield* moveError(exit);
						assert.strictEqual(error.reason, "write-refused");
						assert.strictEqual(error.detail, "notes/fresh/deeper/b2.md");
						// Nothing was made outside the bundle, through the link: not a directory, not a file.
						assert.deepStrictEqual(yield* Effect.promise(() => readdir(outsideDir)), []);
					}),
				{ "notes/readme.md": "# Notes\n" },
			),
	);

	// The destination's directories are made one level at a time, each checked as it is made: a link swapped in at the first
	// level, after it was made and before the second is, can have that one next level made through it (an empty directory),
	// and nothing deeper, and no file.
	it.effect("a link swapped in after the first missing directory is made gets nothing made beyond it", () =>
		withBundle(
			(project, okf) =>
				Effect.gen(function* () {
					const outsideDir = join(project, "elsewhere");
					yield* Effect.promise(() => mkdir(outsideDir));
					let made = 0;
					const swap = MemoryFileSystem.interleave(
						() =>
							Effect.promise(async () => {
								await rename(join(okf, "notes/fresh"), join(okf, "notes/fresh.moved"));
								await symlink(outsideDir, join(okf, "notes/fresh"));
							}),
						{ when: () => ++made === 2 },
					);
					const error = yield* moveError(
						runMove({ ...base(okf, okf, "decisions/b", "notes/fresh/deeper/deepest/b2"), dryRun: false }).pipe(
							Effect.provide(MemoryFileSystem.layerFaulty({ makeDirectory: swap })),
						),
					);
					assert.strictEqual(swap.ran, 1, "the swap must have run: the second directory is a call of its own");
					assert.strictEqual(error.reason, "write-refused");
					assert.strictEqual(error.detail, "notes/fresh/deeper/deepest/b2.md");
					// At most the one empty directory just below the link; never the level under it, and never a file.
					const outside = yield* Effect.promise(() => readdir(outsideDir, { recursive: true }));
					assert.isTrue(
						outside.length === 0 || (outside.length === 1 && outside[0] === "deeper"),
						`outside the bundle: ${outside.join(", ")}`,
					);
					// Nothing was moved.
					assert.include(yield* Effect.promise(() => readFile(join(okf, "decisions/b.md"), "utf8")), "# B");
				}),
			{ "notes/readme.md": "# Notes\n" },
		),
	);

	for (const method of ["after the plan", "rename"] as const) {
		it.effect(`control: the same run with a no-op at ${method} moves the file`, () =>
			withBundle(
				(_project, okf) =>
					Effect.gen(function* () {
						const { exit, change } = yield* runSwapped(method, base(okf, okf, "decisions/b", "notes/b2"), () =>
							Promise.resolve(),
						);
						assert.strictEqual(change.ran, 1, "the call was reached, and nothing was swapped");
						assert.isTrue(Exit.isSuccess(exit));
						assert.include(yield* Effect.promise(() => readFile(join(okf, "notes/b2.md"), "utf8")), "# B");
					}),
				{ "notes/readme.md": "# Notes\n" },
			),
		);
	}
});

describe("MoveError.list", () => {
	it("keeps one item per line and turns a line break inside an item into a space", () => {
		assert.strictEqual(
			MoveError.list(["a.md", "b\nerror: forged.md", "c\r\nd\re\u2028f"]),
			"a.md\nb error: forged.md\nc d e f",
		);
		// Control: items with no break are joined as they are.
		assert.strictEqual(MoveError.list(["a.md", "b.md"]), "a.md\nb.md");
		assert.strictEqual(MoveError.list([]), "");
	});
});
