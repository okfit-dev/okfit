import { assert, describe, it } from "@effect/vitest";
import type { CommitLogEntry, Git } from "@effected/git";
import { GitStamp, NotARepositoryError, TreeIdentity } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { OkfitConfig } from "@okfit/core";
import type { Layer } from "effect";
import { DateTime, Effect, FileSystem, Option } from "effect";
import { ENGINE_CHECKS, EngineChecks } from "../../src/checks/engineChecks.js";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { make as makePinned } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { ROOT, sessionConfig } from "../utils/bundle.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, inputsAt, pinned } from "../utils/engine.js";
import { occurrences } from "../utils/occurrences.js";
import { COMMITTED_AT, unmigratedConcept } from "../utils/provenance.js";

// The engine's own lints as registered checks: what each is, what an event reruns, and what a refresh request owes them.

const A = `${ROOT}/a.md`;
const B = `${ROOT}/b.md`;

/** `a.md` cites a file on disk (one level above the bundle), and a glob no file matches. */
const CITING = (extra = ""): string =>
	`---\ntype: Module\ntitle: A\nresource: ../cited.txt\nsources:\n  - resource: ../gone.txt\n${extra}---\n\n# A\n\nBody.\n`;
const PLAIN = `---\ntype: Module\ntitle: B\n---\n\n# B\n\nBody.\n`;
const SEED = { [A]: CITING(), [B]: PLAIN, "/repo/cited.txt": "cited\n" };

/** The checks of the engine's own lints that ran in an event, as `id:file`. */
const ran = (outcome: EventOutcome) =>
	outcome.checkRuns
		.filter(({ id }) => ENGINE_CHECKS.some((check) => check.id === id))
		.map(({ id, file }) => `${id}:${file ?? ""}`);

const codesOf = (engine: EngineShape, file: string) =>
	Effect.map(engine.bundleDiagnostics(ROOT), (byFile) => (byFile.get(file) ?? []).map(({ code }) => code));

const CONFIG = sessionConfig({ resource_untracked: "warn", resource_ignored: "warn", generated_at_drift: "warn" });

const started = (untracked: boolean, config = CONFIG) =>
	Effect.gen(function* () {
		const engine = yield* makePinned(untracked ? {} : { disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [pinned(inputsAt(ROOT, { config }))]);
		const first = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return { engine, first };
	});

/**
 * A repository at `/repo` whose index lists only what `tracked` holds and whose ignore rules cover `ignored`; every call
 * is recorded, and `head.value` is what `HEAD` resolves to now.
 */
const repository = (tracked: ReadonlyArray<string>, ignored: ReadonlyArray<string> = []) => {
	const recorder = GitFixture.recorder();
	const head = { value: "aaaa" };
	const layer: Layer.Layer<Git> = recorder.layerTest({
		repoRoot: () => Effect.succeed("/repo"),
		treeIdentity: () => Effect.succeed(Option.some(TreeIdentity.make({ toplevel: "/repo", commonDir: "/repo/.git" }))),
		stamp: () => Effect.sync(() => GitStamp.make({ head: head.value })),
		submoduleStatus: () => Effect.succeed([]),
		lsFiles: () => Effect.succeed(tracked.map((path) => ({ path })) as never),
		checkIgnore: (_cwd, paths) => Effect.succeed(paths.filter((path) => ignored.includes(path))),
		show: () => Effect.succeed(Option.none()),
		log: (_cwd, options) =>
			Effect.succeed([
				{
					sha: "0123456789abcdef0123456789abcdef01234567",
					authoredAt: DateTime.makeUnsafe(COMMITTED_AT),
					committedAt: DateTime.makeUnsafe(COMMITTED_AT),
					authorName: "Author",
					authorEmail: "author@example.com",
					paths: options?.paths ?? [],
				},
			] as unknown as ReadonlyArray<CommitLogEntry>),
	});
	return { layer, recorder, head };
};

describe("the engine's own lints as checks", () => {
	it("registers the four, each memoized and document-scope, with the outside state each asks", () => {
		assert.deepStrictEqual(
			ENGINE_CHECKS.map((check) => [check.id, check.kind, check.scope, check.codes, check.requires]),
			[
				["resources", "memoized", "document", ["source-resource-missing", "resource-outside-project"], ["disk"]],
				["untracked", "memoized", "document", ["resource-ignored", "resource-untracked"], ["git", "disk"]],
				["surfaces", "memoized", "document", ["surface-unmatched", "resource-outside-project"], ["disk"]],
				[
					"references",
					"memoized",
					"document",
					["reference-undeclared", "reference-not-mounted", "reference-missing", "reference-local-only"],
					["disk"],
				],
			],
		);
		for (const check of ENGINE_CHECKS) assert.isTrue(BUILTIN_CHECKS.includes(check), check.id);
		assert.strictEqual(EngineChecks.resources, ENGINE_CHECKS[0]);
		// `untracked` reads no reference context: a named reference is skipped, as the coarse lint skipped it.
		assert.notProperty(EngineChecks.untracked.reads ?? {}, "references");
	});

	it.effect(
		"resources reports the missing file, per document, and a keystroke reruns it for the edited document alone",
		() =>
			Effect.gen(function* () {
				const { engine, first } = yield* started(false);
				assert.deepStrictEqual(
					ran(first).filter((entry) => entry.startsWith("resources:")),
					["resources:a.md", "resources:b.md"],
				);
				assert.deepStrictEqual(yield* codesOf(engine, "a.md"), ["source-resource-missing"]);
				assert.deepStrictEqual(yield* codesOf(engine, "b.md"), []);
				const keystroke = yield* engine.dispatch(
					eventOf([{ _tag: "DocumentOpened", path: A, text: CITING("x-note: edited\n") }], {
						validate: [ROOT],
						tier: "edit",
					}),
				);
				assert.deepStrictEqual(
					ran(keystroke).filter((entry) => entry.startsWith("resources:") || entry.startsWith("surfaces:")),
					["resources:a.md", "surfaces:a.md"],
				);
				// The finding is the file's, still.
				assert.deepStrictEqual(yield* codesOf(engine, "a.md"), ["source-resource-missing"]);
			}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a file that appears is found by the next full event, and a keystroke does not look for it", () =>
		Effect.gen(function* () {
			const { engine, first } = yield* started(false);
			const fileSystem = yield* FileSystem.FileSystem;
			assert.strictEqual(occurrences(ran(first), "resources:a.md"), 1, "resources:a.md");
			assert.deepStrictEqual(yield* codesOf(engine, "a.md"), ["source-resource-missing"]);
			// The cited file now exists. A keystroke in the other document reruns nothing for a.md and reads no disk for it.
			yield* fileSystem.writeFileString("/repo/gone.txt", "now here\n");
			const keystroke = yield* engine.dispatch(
				eventOf([{ _tag: "DocumentOpened", path: B, text: `${PLAIN}More.\n` }], { validate: [ROOT], tier: "edit" }),
			);
			assert.isFalse(ran(keystroke).includes("resources:a.md"));
			assert.deepStrictEqual(yield* codesOf(engine, "a.md"), ["source-resource-missing"]);
			// The next full event reads the disk again: the check ran for a.md and the finding is gone.
			const save = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			assert.strictEqual(occurrences(ran(save), "resources:a.md"), 1, "resources:a.md");
			assert.deepStrictEqual(yield* codesOf(engine, "a.md"), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	describe("the two lints that report resource-outside-project each report their own finding, once", () => {
		const OUTSIDE = "---\ntype: Module\ntitle: A\nresource: ../../outside.txt\n---\n\n# A\n\nBody.\n";
		const OUTSIDE_SURFACE = "---\ntype: Surface\ntitle: S\nresource: ../../outside/**/*.ts\n---\n\n# S\n\nBody.\n";
		/** The session's config with the Surface type declared, so the Surface document is one the config knows. */
		const SURFACES_CONFIG: OkfitConfig = { ...CONFIG, types: { Module: {}, Surface: {} } };
		const only = (
			check: (typeof ENGINE_CHECKS)[number],
			seed: Record<string, string>,
			file: string,
			config: OkfitConfig = CONFIG,
		) =>
			Effect.gen(function* () {
				const engine = yield* makePinned({ disabledChecks: NO_GIT_CHECKS }, { checks: [check] });
				yield* committing(engine, [pinned(inputsAt(ROOT, { config }))]);
				yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
				return yield* codesOf(engine, file);
			}).pipe(Effect.provide(enginePlatform(seed)));

		it.effect("resources reports a value that leaves the project, and surfaces does not report it", () =>
			Effect.gen(function* () {
				assert.deepStrictEqual(
					(yield* only(EngineChecks.resources, { [A]: OUTSIDE }, "a.md")).filter(
						(code) => code === "resource-outside-project",
					),
					["resource-outside-project"],
				);
				assert.notInclude(yield* only(EngineChecks.surfaces, { [A]: OUTSIDE }, "a.md"), "resource-outside-project");
			}),
		);

		it.effect("surfaces reports a glob that leaves the project, and resources does not report it", () =>
			Effect.gen(function* () {
				assert.deepStrictEqual(
					(yield* only(EngineChecks.surfaces, { [A]: OUTSIDE_SURFACE }, "a.md", SURFACES_CONFIG)).filter(
						(code) => code === "resource-outside-project",
					),
					["resource-outside-project"],
				);
				assert.notInclude(
					yield* only(EngineChecks.resources, { [A]: OUTSIDE_SURFACE }, "a.md", SURFACES_CONFIG),
					"resource-outside-project",
				);
			}),
		);
	});

	describe("untracked", () => {
		it.effect(
			"reports a cited file git does not track, runs on a full event only, and spawns no git on a keystroke",
			() => {
				const repo = repository(["okf/a.md", "okf/b.md"]);
				return Effect.gen(function* () {
					const { engine, first } = yield* started(true);
					assert.deepStrictEqual(
						ran(first).filter((entry) => entry.startsWith("untracked:")),
						["untracked:a.md", "untracked:b.md"],
					);
					assert.deepStrictEqual(yield* codesOf(engine, "a.md"), ["resource-untracked", "source-resource-missing"]);
					repo.recorder.clear();
					const keystroke = yield* engine.dispatch(
						eventOf([{ _tag: "DocumentOpened", path: B, text: `${PLAIN}More.\n` }], {
							validate: [ROOT],
							tier: "edit",
						}),
					);
					assert.isFalse(ran(keystroke).some((entry) => entry.startsWith("untracked:")));
					assert.deepStrictEqual(repo.recorder.calls, []);
					// The finding kept from the last full event, for the file the keystroke did not edit, is still reported.
					assert.strictEqual(
						occurrences(yield* codesOf(engine, "a.md"), "resource-untracked"),
						1,
						"resource-untracked",
					);
				}).pipe(Effect.provide(enginePlatform(SEED, { git: repo.layer })));
			},
		);

		it.effect("reports a gitignored file as resource-ignored", () => {
			const repo = repository(["okf/a.md", "okf/b.md"], ["cited.txt"]);
			return Effect.gen(function* () {
				const { engine, first } = yield* started(true);
				assert.strictEqual(occurrences(ran(first), "untracked:a.md"), 1, "untracked:a.md");
				assert.strictEqual(occurrences(yield* codesOf(engine, "a.md"), "resource-ignored"), 1, "resource-ignored");
				assert.notInclude(yield* codesOf(engine, "a.md"), "resource-untracked");
			}).pipe(Effect.provide(enginePlatform(SEED, { git: repo.layer })));
		});

		it.effect("outside a repository answers nothing, with no failure diagnostic", () => {
			const recorder = GitFixture.recorder();
			const layer = recorder.layerTest({
				repoRoot: () => Effect.fail(new NotARepositoryError({ cwd: "/repo/okf" })),
				treeIdentity: () => Effect.succeed(Option.none()),
			});
			return Effect.gen(function* () {
				const { engine, first } = yield* started(true);
				assert.isTrue(ran(first).includes("untracked:a.md"));
				assert.deepStrictEqual(yield* codesOf(engine, "a.md"), ["source-resource-missing"]);
			}).pipe(Effect.provide(enginePlatform(SEED, { git: layer })));
		});

		it.effect("is never run when the engine is told to leave the git-backed lint out", () => {
			const repo = repository(["okf/a.md", "okf/b.md"]);
			return Effect.gen(function* () {
				const { engine, first } = yield* started(false);
				// Control: the engine's other checks ran, so a bare absence of `untracked` is not an empty registry.
				assert.strictEqual(occurrences(ran(first), "resources:a.md"), 1, "resources:a.md");
				assert.isFalse(ran(first).some((entry) => entry.startsWith("untracked:")));
				assert.deepStrictEqual(yield* codesOf(engine, "a.md"), ["source-resource-missing"]);
				assert.isFalse(repo.recorder.called("lsFiles"));
			}).pipe(Effect.provide(enginePlatform(SEED, { git: repo.layer })));
		});
	});

	describe("a refresh request", () => {
		const SEEDED = {
			[A]: unmigratedConcept("A").replace("title: A\n", "title: A\nresource: ../cited.txt\n"),
			[B]: PLAIN,
			"/repo/cited.txt": "cited\n",
		};
		const GIT_CHECK = "generated-at-drift-git";
		const owed = (outcome: EventOutcome) =>
			outcome.checkRuns
				.filter(({ id }) => id === GIT_CHECK || id === "untracked")
				.map(({ id, file }) => `${id}:${file ?? ""}`);
		const refreshing = (engine: EngineShape, refresh: boolean) =>
			engine.dispatch({ ...eventOf([], { validate: [ROOT], tier: "full" }), refresh });

		it.effect(
			"reruns the git-backed checks and asks git afresh; a plain full event with nothing moved reuses them",
			() => {
				const repo = repository(["okf/a.md", "okf/b.md"]);
				return Effect.gen(function* () {
					const { engine, first } = yield* started(true);
					assert.includeMembers(owed(first), [`${GIT_CHECK}:a.md`, "untracked:a.md"]);
					// A save with nothing moved: the git checks stand (the disk checks are read again on every full event).
					repo.recorder.clear();
					const plain = yield* refreshing(engine, false);
					assert.deepStrictEqual(
						owed(plain).filter((entry) => entry.startsWith(GIT_CHECK)),
						[],
					);
					assert.isFalse(repo.recorder.called("show"));
					// A refresh request: both run again for every document, and git is asked again for what it answered before.
					repo.recorder.clear();
					const refreshed = yield* refreshing(engine, true);
					assert.includeMembers(owed(refreshed), [
						`${GIT_CHECK}:a.md`,
						`${GIT_CHECK}:b.md`,
						"untracked:a.md",
						"untracked:b.md",
					]);
					for (const member of ["stamp", "show", "lsFiles", "checkIgnore"] as const) {
						assert.isTrue(repo.recorder.called(member), member);
					}
				}).pipe(Effect.provide(enginePlatform(SEEDED, { git: repo.layer })));
			},
		);

		it.effect("is not honoured on a keystroke: an edit-tier event reruns nothing it did not owe", () => {
			const repo = repository(["okf/a.md", "okf/b.md"]);
			return Effect.gen(function* () {
				const { engine } = yield* started(true);
				repo.recorder.clear();
				const keystroke = yield* engine.dispatch({ ...eventOf([], { validate: [ROOT], tier: "edit" }), refresh: true });
				assert.deepStrictEqual(owed(keystroke), []);
				assert.deepStrictEqual(repo.recorder.calls, []);
			}).pipe(Effect.provide(enginePlatform(SEEDED, { git: repo.layer })));
		});
	});
});
