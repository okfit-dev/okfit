import { assert, describe, it } from "@effect/vitest";
import type { CommitLogEntry, Git } from "@effected/git";
import { GitStamp, NotARepositoryError, TreeIdentity } from "@effected/git";
import { GitFixture } from "@effected/git/testing";
import type { OkfitConfig } from "@okfit/core";
import { Facts } from "@okfit/core";
import type { Layer } from "effect";
import { DateTime, Effect, FileSystem, Option } from "effect";
import { ENGINE_CHECKS, EngineChecks } from "../../src/checks/engineChecks.js";
import { EngineFacts } from "../../src/checks/engineFacts.js";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { ROOT, sessionConfig } from "../utils/bundle.js";
import { probe } from "../utils/checks.js";
import {
	NO_GIT_CHECKS,
	bundleDropped,
	committing,
	enginePlatform,
	eventOf,
	givenBundle,
	inputsAt,
} from "../utils/engine.js";
import { macrotask, snapshotNodes } from "../utils/factGraph.js";
import { occurrences } from "../utils/occurrences.js";
import { COMMITTED_AT, unmigratedConcept } from "../utils/provenance.js";
import { contextOf, rootOf } from "../utils/references.js";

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
		const engine = yield* makeGivenEngine(untracked ? {} : { disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config }))]);
		const first = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return { engine, first };
	});

/**
 * A repository at `/repo` whose index lists only what `tracked` holds and whose ignore rules cover `ignored`; every call
 * is recorded, and `head.value` is what `HEAD` resolves to now.
 */
const repository = (tracked: ReadonlyArray<string>, ignored: ReadonlyArray<string> = [], top = "/repo") => {
	const recorder = GitFixture.recorder();
	const head = { value: "aaaa" };
	const layer: Layer.Layer<Git> = recorder.layerTest({
		repoRoot: () => Effect.succeed(top),
		treeIdentity: () => Effect.succeed(Option.some(TreeIdentity.make({ toplevel: top, commonDir: `${top}/.git` }))),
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
	it("registers the six, each memoized and document-scope, with the outside state each asks", () => {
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
				["cited-code", "memoized", "document", ["resource-changed"], ["disk"]],
				["secrets", "memoized", "document", ["secret-detected"], ["secrets"]],
			],
		);
		// It reads whole files, so it is the one of them that a keystroke skips although it asks no git.
		assert.deepStrictEqual(
			ENGINE_CHECKS.filter((check) => check.onEdit === "skip").map(({ id }) => id),
			["cited-code"],
		);
		for (const check of ENGINE_CHECKS) assert.isTrue(BUILTIN_CHECKS.includes(check), check.id);
		assert.strictEqual(EngineChecks.resources, ENGINE_CHECKS[0]);
		// `untracked` reads what the references its document cites resolve against, and no more of the context.
		assert.strictEqual(EngineChecks.untracked.reads?.cited, EngineFacts.CitedReferences);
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
				const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [check] });
				yield* committing(engine, [givenBundle(inputsAt(ROOT, { config }))]);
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

	describe("untracked, through a named reference", () => {
		const CITED = "/repo/cited.txt";
		const cite = (value: string, title = "A"): string =>
			`---\ntype: Module\ntitle: ${title}\nresource: ${value}\n---\n\n# ${title}\n\nBody.\n`;
		const FILES = { [CITED]: "cited\n", "/repo/other/theirs.txt": "theirs\n" };
		/** `kit` is the consumer's own repository, `ext` a checkout of another one. */
		const OWN = rootOf("kit", "/repo", "o/own", "", false, true);
		const CHECKOUT = rootOf("ext", "/repo/other", "o/ext");

		const judged = (seed: Record<string, string>, repo: ReturnType<typeof repository>, roots = [OWN, CHECKOUT]) =>
			Effect.gen(function* () {
				const engine = yield* makeGivenEngine({});
				const bundle = inputsAt(ROOT, { config: CONFIG, references: contextOf(roots) });
				yield* engine.dispatch(eventOf([givenBundle(bundle)], { validate: [ROOT], tier: "full" }));
				return engine;
			}).pipe(Effect.provide(enginePlatform({ ...FILES, ...seed }, { git: repo.layer })));

		it.effect("reports an untracked file behind a reference into the consumer's repository, as for a path", () => {
			const repo = repository(["okf/a.md", "okf/b.md"]);
			return Effect.gen(function* () {
				const engine = yield* judged({ [A]: cite("kit:cited.txt"), [B]: cite("../cited.txt", "B") }, repo);
				const byFile = yield* engine.bundleDiagnostics(ROOT);
				const named = (byFile.get("a.md") ?? []).filter(({ code }) => code === "resource-untracked");
				const written = (byFile.get("b.md") ?? []).filter(({ code }) => code === "resource-untracked");
				assert.strictEqual(named.length, 1);
				assert.strictEqual(written.length, 1);
				// The same code, severity and range rule; the message names the value as written.
				assert.strictEqual(named[0]?.severity, written[0]?.severity);
				assert.strictEqual(named[0]?.message, written[0]?.message?.replace("../cited.txt", "kit:cited.txt"));
				// Anchored on the `resource` value itself: the same place, as long as the value written.
				assert.isDefined(named[0]?.range);
				assert.strictEqual(named[0]?.range?.offset, written[0]?.range?.offset);
				assert.strictEqual(named[0]?.range?.length, "kit:cited.txt".length);
			});
		});

		it.effect("reports a gitignored file behind a reference as resource-ignored", () => {
			const repo = repository(["okf/a.md"], ["cited.txt"]);
			return Effect.gen(function* () {
				const engine = yield* judged({ [A]: cite("kit:cited.txt") }, repo);
				assert.deepStrictEqual(
					(yield* codesOf(engine, "a.md")).filter((code) => code.startsWith("resource-")),
					["resource-ignored"],
				);
			});
		});

		it.effect("reports nothing for a tracked file, a missing one, an undeclared name or a descriptor", () => {
			const repo = repository(["okf/a.md", "cited.txt"]);
			return Effect.gen(function* () {
				for (const value of ["kit:cited.txt", "kit:nowhere.txt", "nope:cited.txt", "kit:src/**"]) {
					const engine = yield* judged({ [A]: cite(value) }, repo);
					assert.deepStrictEqual(
						(yield* codesOf(engine, "a.md")).filter((code) => code.startsWith("resource-")),
						[],
						value,
					);
				}
			});
		});

		it.effect("never judges a path that climbs out of the reference's root, whatever it names beyond", () => {
			// `kit` is rooted at `/repo/other`: `../cited.txt` would be `/repo/cited.txt`, a real untracked file.
			const roots = [rootOf("kit", "/repo/other", "o/own", "other", false, true)];
			return Effect.gen(function* () {
				const control = repository(["okf/a.md"]);
				const reached = yield* judged({ [A]: cite("kit:theirs.txt") }, control, roots);
				assert.include(yield* codesOf(reached, "a.md"), "resource-untracked");
				for (const value of ["kit:../cited.txt", "kit:/../cited.txt", "kit:../../repo/cited.txt"]) {
					const repo = repository(["okf/a.md"]);
					const engine = yield* judged({ [A]: cite(value) }, repo, roots);
					// The `references` check says what it makes of the escape; `untracked` says nothing and asks git nothing.
					assert.deepStrictEqual(
						(yield* codesOf(engine, "a.md")).filter((code) => code.startsWith("resource-")),
						[],
						value,
					);
					assert.isFalse(repo.recorder.called("lsFiles"), value);
				}
			});
		});

		it.effect(
			"in a mounted bundle, own is the consumer's repository, and neither reference reaches the checkout's index",
			() => {
				// The bundle sits in the checkout `/repo/ext` of another repository; `kit` is the consumer's (own), `self` that checkout's.
				const MOUNTED = "/repo/ext/okf";
				const mounted = `${MOUNTED}/a.md`;
				const roots = [rootOf("kit", "/repo", "o/own", "", false, true), rootOf("self", "/repo/ext", "o/ext")];
				const through = (value: string, repo: ReturnType<typeof repository>) =>
					Effect.gen(function* () {
						const engine = yield* makeGivenEngine({});
						const bundle = inputsAt(MOUNTED, { config: CONFIG, references: contextOf(roots) });
						yield* engine.dispatch(eventOf([givenBundle(bundle)], { validate: [MOUNTED], tier: "full" }));
						return (yield* engine.bundleDiagnostics(MOUNTED)).get("a.md") ?? [];
					}).pipe(
						Effect.provide(
							enginePlatform(
								{ [mounted]: cite(value), [CITED]: "cited\n", "/repo/ext/inside.txt": "inside\n" },
								{ git: repo.layer },
							),
						),
					);
				return Effect.gen(function* () {
					// The consumer's file lies outside the checkout's work tree: git is asked where the checkout starts, and nothing more.
					const consumer = repository([], [], "/repo/ext");
					const found = yield* through("kit:cited.txt", consumer);
					assert.deepStrictEqual(
						found.filter(({ code }) => code.startsWith("resource-")),
						[],
					);
					assert.isTrue(consumer.recorder.called("repoRoot"));
					for (const member of ["submoduleStatus", "lsFiles", "checkIgnore"] as const) {
						assert.isFalse(consumer.recorder.called(member), member);
					}
					// The checkout's own repository is another one's: skipped, git is not asked at all.
					const checkout = repository([], [], "/repo/ext");
					const skipped = yield* through("self:inside.txt", checkout);
					assert.deepStrictEqual(
						skipped.filter(({ code }) => code.startsWith("resource-")),
						[],
					);
					for (const member of ["repoRoot", "submoduleStatus", "lsFiles", "checkIgnore"] as const) {
						assert.isFalse(checkout.recorder.called(member), member);
					}
				});
			},
		);

		it.effect(
			"skips a file behind a reference into a checkout of another repository, and asks git nothing for it",
			() => {
				const repo = repository(["okf/a.md"]);
				return Effect.gen(function* () {
					const engine = yield* judged({ [A]: cite("ext:theirs.txt") }, repo);
					// Control: the file is there and the reference resolves, so only the checkout's ownership leaves it out.
					assert.deepStrictEqual(yield* codesOf(engine, "a.md"), []);
					for (const member of ["repoRoot", "submoduleStatus", "lsFiles", "checkIgnore"] as const) {
						assert.isFalse(repo.recorder.called(member), member);
					}
					// Control: the same file reached by the own root's name is judged.
					const own = repository(["okf/a.md"]);
					const again = yield* judged({ [A]: cite("kit:other/theirs.txt") }, own);
					assert.include(yield* codesOf(again, "a.md"), "resource-untracked");
					// ...and it does ask git, so the four calls above are the ones a skip spares.
					for (const member of ["repoRoot", "submoduleStatus", "lsFiles", "checkIgnore"] as const) {
						assert.isTrue(own.recorder.called(member), member);
					}
				});
			},
		);
	});

	describe("what a check reads of the references its document cites", () => {
		const C = `${ROOT}/c.md`;
		const cite = (value: string | undefined, title: string): string =>
			`---\ntype: Module\ntitle: ${title}\n${value === undefined ? "" : `resource: ${value}\n`}---\n\n# ${title}\n\nBody.\n`;
		const TREE = {
			[A]: cite("kit:a.txt", "A"),
			[B]: cite("other:b.txt", "B"),
			[C]: cite("https://example.com/c", "C"),
		};
		const rootsAt = (kit: string | undefined, ...more: ReadonlyArray<string>) =>
			contextOf([
				...(kit === undefined ? [] : [rootOf("kit", kit, "o/kit")]),
				rootOf("other", "/repo/other", "o/other"),
				...more.map((name) => rootOf(name, "/repo/more", `o/${name}`)),
			]);

		/** A disk-free check over what `untracked` reads of the references, so a rerun here is its reads moving and nothing else. */
		const watched = () => {
			const watch = probe({
				id: "cited-watch",
				code: "footnote-undefined",
				scope: "document",
				reads: { document: Facts.Document, cited: EngineFacts.CitedReferences },
			});
			const at = (engine: EngineShape, context: ReturnType<typeof contextOf>) =>
				Effect.gen(function* () {
					watch.runs.length = 0;
					yield* engine.dispatch(
						eventOf([givenBundle(inputsAt(ROOT, { config: CONFIG, references: context }))], {
							validate: [ROOT],
							tier: "full",
						}),
					);
					return [...watch.runs].sort();
				});
			const engine = Effect.gen(function* () {
				const built = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [watch.check] });
				yield* committing(built, [givenBundle(inputsAt(ROOT, { config: CONFIG }))]);
				return built;
			});
			return { watch, at, engine };
		};

		it.effect("a moved reference reruns the documents that cite it, and no other", () => {
			const { at, engine } = watched();
			return Effect.gen(function* () {
				const built = yield* engine;
				// The first event runs the check for every document: the control that it runs at all.
				assert.deepStrictEqual(yield* at(built, rootsAt("/repo/kit")), ["a.md", "b.md", "c.md"]);
				// The same declarations rebuilt as new values are not a move.
				assert.deepStrictEqual(yield* at(built, rootsAt("/repo/kit")), []);
				// `kit` lands elsewhere: only `a.md` cites it.
				assert.deepStrictEqual(yield* at(built, rootsAt("/repo/elsewhere")), ["a.md"]);
				// `other` is the one `b.md` cites.
				assert.deepStrictEqual(
					yield* at(
						built,
						contextOf([rootOf("kit", "/repo/elsewhere", "o/kit"), rootOf("other", undefined, "o/other")]),
					),
					["b.md"],
				);
				// A reference no document cites, declared or dropped, moves none of them.
				assert.deepStrictEqual(
					yield* at(
						built,
						contextOf([
							rootOf("kit", "/repo/elsewhere", "o/kit"),
							rootOf("other", undefined, "o/other"),
							rootOf("spare", "/repo/more", "o/spare"),
						]),
					),
					[],
				);
				// `kit` is no longer declared: `a.md` cites a name that resolves to nothing now.
				assert.deepStrictEqual(
					yield* at(
						built,
						contextOf([rootOf("other", undefined, "o/other"), rootOf("spare", "/repo/more", "o/spare")]),
					),
					["a.md"],
				);
			}).pipe(Effect.provide(enginePlatform(TREE)));
		});

		it.effect(
			"dropping the bundle releases what it read of the references, and adding it again reads them afresh",
			() => {
				const { at, engine } = watched();
				return Effect.gen(function* () {
					const built = yield* engine;
					yield* at(built, rootsAt("/repo/kit"));
					const held = (yield* built.snapshot().pipe(Effect.map(snapshotNodes))).filter(
						(node) => node.name === "citedReferences",
					);
					// Control: the family holds a member for each set of cited names while the bundle is there.
					assert.isAbove(held.length, 0);
					yield* built.dispatch(eventOf([bundleDropped()], { validate: "none" }));
					yield* Effect.promise(() => macrotask());
					const after = (yield* built.snapshot().pipe(Effect.map(snapshotNodes))).filter(
						(node) => node.name === "citedReferences",
					);
					assert.deepStrictEqual(after, []);
					yield* committing(built, [givenBundle(inputsAt(ROOT, { config: CONFIG }))]);
					assert.deepStrictEqual(yield* at(built, rootsAt("/repo/kit")), ["a.md", "b.md", "c.md"]);
				}).pipe(Effect.provide(enginePlatform(TREE)));
			},
		);

		it.effect("an edit to a document that changes what it cites reruns it", () => {
			const { at, engine, watch } = watched();
			return Effect.gen(function* () {
				const built = yield* engine;
				const context = rootsAt("/repo/kit");
				yield* at(built, context);
				watch.runs.length = 0;
				const outcome = yield* built.dispatch(
					eventOf([{ _tag: "DocumentOpened", path: C, text: cite("other:c.txt", "C") }], {
						validate: [ROOT],
						tier: "full",
					}),
				);
				assert.deepStrictEqual(
					outcome.checkRuns.filter(({ id }) => id === "cited-watch").map(({ file }) => file),
					["c.md"],
				);
			}).pipe(Effect.provide(enginePlatform(TREE)));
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
			"reruns the git-backed checks and asks git afresh; a plain full event with nothing moved reads the disk again and asks git nothing new",
			() => {
				const repo = repository(["okf/a.md", "okf/b.md"]);
				return Effect.gen(function* () {
					const { engine, first } = yield* started(true);
					assert.includeMembers(owed(first), [`${GIT_CHECK}:a.md`, "untracked:a.md"]);
					// A save with nothing moved: both read the disk, which every full event moves, so both run again; git is not asked
					// again for what it answered at this revision.
					repo.recorder.clear();
					const plain = yield* refreshing(engine, false);
					assert.deepStrictEqual(
						owed(plain).filter((entry) => entry.startsWith(GIT_CHECK)),
						[`${GIT_CHECK}:a.md`, `${GIT_CHECK}:b.md`],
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
