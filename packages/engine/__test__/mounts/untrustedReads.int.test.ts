/**
 * @module-tag int
 */

// The engine's read-only git calls inside a bundle's repository run in untrusted mode (`Git.withRunOptions`); the write
// path (the restage `git add` of sync --staged) runs under the repository's own config. Where a call refreshes the
// working tree, the repository's `.git/config` names a marker-writing `core.fsmonitor` program, the marker must stay
// absent, and a control shows the marker appears without the mode. `core.fsmonitor` fires only on a call that compares
// the working tree, so the argv of every spawn is also read back from git's trace2 log: a read that ran in the mode
// carries `-c core.fsmonitor=false`, and a control call without the mode does not. Real git in temp directories outside
// the repository, under the kit's `GitFixture` environment.

import { assert, describe, layer } from "@effect/vitest";
import { Git } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { ConceptId } from "@okfit/core";
import { Bundle, OkfitConfig } from "@okfit/core";
import { DateTime, Effect, FileSystem, Layer, Path } from "effect";
import { GitHistory } from "../../src/provenance/GitHistory.js";
import { asConsumerRepository } from "../../src/provenance/RepositoryGit.js";
import { runSync } from "../../src/sync/run.js";
import { committedView } from "../../src/sync/staged.js";
import { entryOf } from "../utils/entry.js";
import { lintUntrackedResources } from "../utils/lints.js";
import { GitFixtureLayer, MODE_KEYS, hookedRepo, isUntrusted, ownSpawns, subcommand } from "../utils/spawns.js";

/** The program and the spawns of everything `Git` ran under it, git's own children left out. */
const traced = <A, E, R>(program: Effect.Effect<A, E, R>) =>
	// Each repository here stands for the consumer's own (the kit's pin form): the reads are granted that trust, as a
	// bundle the resolver placed in no declared checkout is. Without the grant they run strict (repositoryTrust.int).
	Effect.map(GitFixture.recordSpawns(asConsumerRepository(program), { config: MODE_KEYS }), ([result, spawns]) => ({
		result,
		spawns: ownSpawns(spawns),
	}));

const CONCEPT = "---\ntype: Module\ntitle: A\n---\n\n# A\n";
const EDITED = CONCEPT.replace("# A", "# A2");
const STAMP = DateTime.makeUnsafe("2026-09-16T10:00:00Z");
const SyncLayer = Layer.mergeAll(GitHistory.layer).pipe(Layer.provideMerge(GitFixtureLayer));

layer(SyncLayer)("untrusted mode on the engine's read-only git calls", (it) => {
	/** A repository with a committed bundle `okf/` and an unstaged edit to `okf/a.md`, a staged edit when `stage`. */
	const bundleRepo = (stage: boolean) =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const dir = yield* fs.makeTempDirectoryScoped({ prefix: "okfit-untrusted-" });
			const made = yield* hookedRepo(dir, "bundle", {
				"okf/index.md": "# Index\n",
				"okf/log.md": "# Log\n",
				"okf/a.md": CONCEPT,
			});
			yield* fs.writeFileString(path.join(made.repo, "okf", "a.md"), EDITED);
			if (stage) yield* GitFixture.git(made.repo, ["add", "okf/a.md"]);
			return { dir, ...made };
		});

	it.effect("committedView: the unstaged and blob reads run in the mode, the marker stays absent", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const git = yield* Git;
			const made = yield* bundleRepo(false);
			const { marker, arm } = made;
			// git answers physical paths (macOS /var is a link to /private/var), which is what the sync caller passes.
			const repo = yield* fs.realPath(made.repo);
			const bundle = yield* Bundle.load({ root: path.join(repo, "okf") });
			const rels = new Map<ConceptId, string>();
			for (const [id, concept] of bundle.concepts) rels.set(id, `okf/${concept.path}`);
			yield* arm;
			// The control: the same unstaged read without the mode runs the repository's program.
			yield* git.unstagedChanges(repo);
			assert.isTrue(yield* fs.exists(marker), "the control must run the fsmonitor program, or the test proves nothing");
			yield* fs.remove(marker);
			const { result, spawns } = yield* traced(committedView(bundle, repo, rels, new Set()));
			assert.isFalse(yield* fs.exists(marker), "the fsmonitor program ran");
			assert.isAbove(result.concepts.size, 0);
			const subs = new Set(spawns.map(subcommand));
			for (const expected of ["ls-files", "diff", "show"]) assert.isTrue(subs.has(expected), `no ${expected} spawn`);
			assert.deepStrictEqual(
				spawns.filter((spawn) => !isUntrusted(spawn)).map(subcommand),
				[],
				"a read ran outside the mode",
			);
		}),
	);

	it.effect("runSync --staged: every read runs in the mode and the marker stays absent (dry run)", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const git = yield* Git;
			const { repo, marker, arm } = yield* bundleRepo(true);
			yield* arm;
			yield* git.unstagedChanges(repo);
			assert.isTrue(yield* fs.exists(marker), "the control must run the fsmonitor program, or the test proves nothing");
			yield* fs.remove(marker);
			const { spawns } = yield* traced(
				runSync({
					bundleRoot: path.join(repo, "okf"),
					entry: entryOf(path.join(repo, "okf"), "read-write"),
					config: OkfitConfig.DEFAULTS,
					modes: new Set(["generated", "index", "log"]),
					dryRun: true,
					staged: { at: STAMP },
				}),
			);
			assert.isFalse(yield* fs.exists(marker), "the fsmonitor program ran");
			// repoRoot, stagedChanges, the HEAD blob, the log's unstaged read and committedView's ls-files all ran.
			const subs = spawns.map(subcommand);
			for (const expected of ["rev-parse", "diff", "show", "ls-files"]) assert.include(subs, expected);
			assert.deepStrictEqual(
				spawns.filter((spawn) => !isUntrusted(spawn)).map(subcommand),
				[],
				"a read ran outside the mode",
			);
		}),
	);

	it.effect("runSync --staged reads the mode's discovery once per scope, not once per spawn", () =>
		Effect.gen(function* () {
			const path = yield* Path.Path;
			const { repo } = yield* bundleRepo(true);
			const { spawns } = yield* traced(
				runSync({
					bundleRoot: path.join(repo, "okf"),
					entry: entryOf(path.join(repo, "okf"), "read-write"),
					config: OkfitConfig.DEFAULTS,
					modes: new Set(["generated", "index", "log"]),
					dryRun: true,
					staged: { at: STAMP },
				}),
			);
			const discoveries = spawns.filter((spawn) => spawn.argv.includes("--show-scope"));
			// The run's own scope and committedView's: two repositories' worth of reads would be a third.
			assert.isAtMost(discoveries.length, 2);
			assert.isAbove(spawns.length, discoveries.length * 3, "every read ran without its own discovery");
		}),
	);

	it.effect("the write path is not under the mode: the restage `git add` applies the repository's clean filter", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const { repo } = yield* bundleRepo(true);
			// `tooling:index` is rewritten by the index mode and restaged; its clean filter upper-cases what is staged.
			yield* fs.writeFileString(path.join(repo, ".gitattributes"), "okf/index.md filter=up\n");
			yield* GitFixture.git(repo, ["config", "filter.up.clean", "tr a-z A-Z"]);
			const { spawns } = yield* traced(
				runSync({
					bundleRoot: path.join(repo, "okf"),
					entry: entryOf(path.join(repo, "okf"), "read-write"),
					config: OkfitConfig.DEFAULTS,
					modes: new Set(["index"]),
					dryRun: false,
					staged: { at: STAMP },
				}),
			);
			const staged = yield* GitFixture.git(repo, ["show", ":okf/index.md"]);
			assert.strictEqual(staged, staged.toUpperCase(), "the clean filter did not run on the restage");
			assert.include(staged, "[A](A.MD)", "the index was not rewritten before it was restaged");
			// Only the restage ran outside the mode, and it ran as a plain `add`.
			const outside = spawns.filter((spawn) => !isUntrusted(spawn));
			assert.deepStrictEqual(outside.map(subcommand), ["add"]);
		}),
	);

	it.effect("lintUntrackedResources: every query runs in the mode", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const git = yield* Git;
			const { repo } = yield* bundleRepo(false);
			yield* fs.writeFileString(path.join(repo, "notes.txt"), "x\n");
			yield* fs.writeFileString(
				path.join(repo, "okf", "a.md"),
				"---\ntype: Module\ntitle: A\nsources:\n  - resource: ../notes.txt\n---\n\n# A\n",
			);
			const bundle = yield* Bundle.load({ root: path.join(repo, "okf") });
			// The control: without the mode the same query carries no override, so the argv check can tell the two apart.
			const control = yield* traced(git.lsFiles(repo, { pathspec: ["notes.txt"] }));
			assert.deepStrictEqual(control.spawns.filter(isUntrusted), []);
			const { result, spawns } = yield* traced(lintUntrackedResources(bundle, OkfitConfig.DEFAULTS, repo));
			assert.isTrue(
				result.some((d) => d.code === "resource-untracked"),
				"the lint did not reach git",
			);
			const subs = spawns.map(subcommand);
			for (const expected of ["ls-files", "check-ignore"]) assert.include(subs, expected);
			assert.deepStrictEqual(
				spawns.filter((spawn) => !isUntrusted(spawn)).map(subcommand),
				[],
				"a query ran outside the mode",
			);
		}),
	);

	// A config key holding `=` (a filter named `a=b`) cannot be written as a `-c` override, so the kit's mode routes it by
	// the environment instead of failing: the engine's reads work in such a repository, and the planted program stays
	// asleep. (git runs the clean filter of such a section on `git add` and on a status that has to hash the file.)
	describe("a config key holding `=`", () => {
		/** A bundle repository whose own config defines `[filter "a=b"]` over a marker program, applied to `okf/a.md`. */
		const armedWithEquals = Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const made = yield* bundleRepo(true);
			const script = path.join(made.dir, "equals.sh");
			const marker = path.join(made.dir, "equals.marker");
			yield* fs.writeFileString(script, `#!/bin/sh\nprintf ran >> '${marker}'\ncat\n`);
			yield* fs.chmod(script, 0o755);
			yield* GitFixture.git(made.repo, ["config", "filter.a=b.clean", script]);
			yield* fs.writeFileString(path.join(made.repo, ".gitattributes"), "okf/a.md filter=a=b\n");
			// The staged file is rewritten at the same size, so git must hash it (and so run the clean filter) to know it
			// changed. Without this the outcome follows the clock: git re-hashes an unchanged staged file only while its
			// index entry is racily clean, written in the same second as the file.
			yield* fs.writeFileString(path.join(made.repo, "okf", "a.md"), CONCEPT.replace("# A", "# A3"));
			return { ...made, equalsMarker: marker };
		});

		it.effect("sync --staged works, and the planted program never runs (with a raw control that does run it)", () =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const { repo, equalsMarker } = yield* armedWithEquals;
				const { result, spawns } = yield* traced(
					runSync({
						bundleRoot: path.join(repo, "okf"),
						entry: entryOf(path.join(repo, "okf"), "read-write"),
						config: OkfitConfig.DEFAULTS,
						modes: new Set(["index"]),
						dryRun: true,
						staged: { at: STAMP },
					}),
				);
				assert.isDefined(result, "the run answered instead of failing closed");
				assert.isFalse(yield* fs.exists(equalsMarker), "the filter program ran");
				assert.deepStrictEqual(
					spawns.filter((spawn) => !isUntrusted(spawn)).map(subcommand),
					[],
					"a read ran outside the mode",
				);
				// The control: git itself runs that filter when the file is hashed.
				yield* GitFixture.git(repo, ["add", "okf/a.md"]);
				assert.isTrue(yield* fs.exists(equalsMarker), "the control must run the program, or the test proves nothing");
			}),
		);

		it.effect("the untracked-resource lint works too", () =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const { repo, equalsMarker } = yield* armedWithEquals;
				yield* fs.writeFileString(path.join(repo, "notes.txt"), "x\n");
				yield* fs.writeFileString(
					path.join(repo, "okf", "a.md"),
					"---\ntype: Module\ntitle: A\nsources:\n  - resource: ../notes.txt\n---\n\n# A\n",
				);
				const bundle = yield* Bundle.load({ root: path.join(repo, "okf") });
				const found = yield* asConsumerRepository(lintUntrackedResources(bundle, OkfitConfig.DEFAULTS, repo));
				assert.isTrue(
					found.some((d) => d.code === "resource-untracked"),
					"the lint reached git and answered",
				);
				assert.isFalse(yield* fs.exists(equalsMarker), "the filter program ran");
			}),
		);
	});
});
