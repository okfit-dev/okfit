import { assert, describe, it } from "@effect/vitest";
import { MemoryFileSystem } from "@effected/memfs";
import { Facts, LoadedBundle } from "@okfit/core";
import { Effect, FileSystem, Logger } from "effect";
import { surfaceDiskOf } from "../../src/checks/engineChecks.js";
import { EngineFacts } from "../../src/checks/engineFacts.js";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import type { ReferenceContext } from "../../src/validate/references.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { probe } from "../utils/checks.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";
import { testProfiles } from "../utils/profiles.js";
import { committedTree, unmigratedConcept } from "../utils/provenance.js";
import { rootOf } from "../utils/references.js";

// What a check reads, and so when it reruns: the reads #666 narrowed, each proved in both directions with the exact run
// lists of the engine's own log (the thing that moved reruns, its neighbours do not).

const A = `${ROOT}/a.md`;
const B = `${ROOT}/b.md`;
const C = `${ROOT}/c.md`;

const runsOf = (outcome: EventOutcome, id: string): ReadonlyArray<string> =>
	outcome.checkRuns
		.filter((run) => run.id === id)
		.map(({ file }) => file ?? "")
		.sort();

const at = (engine: EngineShape, tier: "edit" | "full", changes: Parameters<typeof eventOf>[0] = []) =>
	engine.dispatch(eventOf(changes, { validate: [ROOT], tier }));

const codesOf = (engine: EngineShape, file: string) =>
	Effect.map(engine.bundleDiagnostics(ROOT), (byFile) => (byFile.get(file) ?? []).map(({ code }) => code));

describe("superseded-by-unresolved reads its own document's resolution", () => {
	const DEPRECATED = (target: string): string =>
		`---\ntype: Module\ntitle: A\nstatus: deprecated\nsuperseded_by: ${target}\n---\n\n# A\n\nBody.\n`;
	const CHECK = "superseded-by-unresolved";
	const SEED = {
		[A]: DEPRECATED("notes.txt"),
		[B]: moduleConcept("B"),
		[C]: moduleConcept("C", "## Old heading\n\nText."),
		[`${ROOT}/notes.txt`]: "not a concept\n",
	};

	it.effect("reruns for the document whose replacement moved, and for no other", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
			// Control: the first event runs it for every document, and a.md's replacement is a file that is not a concept.
			assert.deepStrictEqual(runsOf(yield* at(engine, "full"), CHECK), ["a.md", "b.md", "c.md"]);
			assert.deepStrictEqual(yield* codesOf(engine, "a.md"), ["superseded-by-unresolved"]);

			// A heading edit moves the slugs every link anchors against, which this check never reads.
			const heading = yield* at(engine, "edit", [
				{ _tag: "DocumentOpened", path: C, text: moduleConcept("C", "## New heading\n\nText.") },
			]);
			assert.deepStrictEqual(runsOf(heading, CHECK), ["c.md"]);

			// A new file moves the walked files: a document that resolves nothing there keeps its result.
			yield* fs.writeFileString(`${ROOT}/z.md`, moduleConcept("Z"));
			const added = yield* at(engine, "full");
			assert.deepStrictEqual(runsOf(added, CHECK), ["z.md"]);
			// Only the deprecated document's resolution read the link targets, so a.md's is the one that was recomputed
			// (z.md's is a new member, computed once); b.md's and c.md's never asked for them.
			assert.deepStrictEqual(
				added.recomputed.filter(({ name }) => name === "supersededBy").map(({ key }) => key),
				[`${ROOT}\0a.md`, `${ROOT}\0z.md`],
			);

			// The replacement goes: only the document that named it is owed, and its finding goes with it.
			yield* fs.remove(`${ROOT}/notes.txt`);
			assert.deepStrictEqual(runsOf(yield* at(engine, "full"), CHECK), ["a.md"]);
			// What the document still says is `broken-links`', which reads every link target.
			assert.deepStrictEqual(yield* codesOf(engine, "a.md"), ["broken-links"]);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it("reads one fact of its own document, and no link target", () => {
		const check = BUILTIN_CHECKS.find(({ id }) => id === CHECK);
		assert.isDefined(check);
		assert.notInclude(Object.values(check?.reads ?? {}), Facts.LinkTargets);
		assert.include(Object.values(check?.reads ?? {}), Facts.SupersededByTarget);
	});
});

describe("a bundle with no references keeps its reference context where it was", () => {
	/** A loaded bundle of nothing: a new value each time, as another bundle's edit leaves one. */
	const bundleNamed = (root: string) =>
		LoadedBundle.make({
			root,
			files: [],
			directories: [""],
			concepts: new Map(),
			indexes: new Map(),
			logs: new Map(),
			diagnostics: [],
		});
	/** The context the set step builds for a bundle that declares no reference: the set's bundles, and no root. */
	const contextOf = (loaded: ReadonlyArray<LoadedBundle>): ReferenceContext => ({
		references: new Map(),
		loaded: new Map(loaded.map((bundle) => [bundle.root, { name: "other", bundle }])),
		localOnly: new Set<string>(),
		declaredIn: "project",
	});

	it.effect("an edit elsewhere in the set does not move what it resolves references against", () => {
		const watch = probe({
			id: "references-watch",
			code: "footnote-undefined",
			scope: "bundle",
			reads: { context: EngineFacts.References },
		});
		return Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [watch.check] });
			const send = (context: ReferenceContext) =>
				Effect.gen(function* () {
					watch.runs.length = 0;
					yield* engine.dispatch(
						eventOf([givenBundle(inputsAt(ROOT, { config: sessionConfig(), references: context }))], {
							validate: [ROOT],
							tier: "full",
						}),
					);
					return [...watch.runs];
				});
			// Control: the first event runs it.
			assert.deepStrictEqual(yield* send(contextOf([bundleNamed("/elsewhere")])), [""]);
			// Another bundle of the set was edited: its loaded value is a new one, and this bundle has no reference to resolve.
			assert.deepStrictEqual(yield* send(contextOf([bundleNamed("/elsewhere")])), []);
			assert.deepStrictEqual(yield* send(contextOf([])), []);
			// A bundle that declares a reference does resolve against what is loaded, and runs it again when that moves.
			const declaring = (loaded: ReadonlyArray<LoadedBundle>): ReferenceContext => ({
				...contextOf(loaded),
				references: new Map([["kit", rootOf("kit", "/repo", "o/n")]]),
			});
			assert.deepStrictEqual(yield* send(declaring([bundleNamed("/elsewhere")])), [""]);
			assert.deepStrictEqual(yield* send(declaring([bundleNamed("/elsewhere")])), [""]);
		}).pipe(Effect.provide(enginePlatform({ [A]: moduleConcept("A") })));
	});
});

describe("a check is told which of its codes are off", () => {
	it.effect("and runs again when that changes", () => {
		const watch = probe({
			id: "off-watch",
			code: "footnote-undefined",
			alsoCodes: ["footnote-source-unknown"],
			scope: "bundle",
			reads: {},
		});
		return Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [watch.check] });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
			yield* at(engine, "full");
			assert.deepStrictEqual(watch.offs, [[]]);
			yield* committing(engine, [
				givenBundle(inputsAt(ROOT, { config: sessionConfig({ footnote_source_unknown: "off" }) })),
			]);
			yield* at(engine, "edit");
			assert.deepStrictEqual(watch.offs, [[], ["footnote-source-unknown"]]);
		}).pipe(Effect.provide(enginePlatform({ [A]: moduleConcept("A") })));
	});
});

describe("a failure of a check is reported for each document it failed on", () => {
	const FILES = { [A]: moduleConcept("A"), [B]: moduleConcept("B"), [C]: moduleConcept("C") };
	const failures = (engine: EngineShape, id: string) =>
		Effect.map(engine.bundleDiagnostics(ROOT), (byFile) =>
			[...byFile].flatMap(([file, found]) =>
				found
					.filter(({ message }) => message.startsWith(`check "${id}" failed`))
					.map(({ message }) => `${file}: ${message}`),
			),
		);

	it.effect("one diagnostic per document, and every document is owed again", () => {
		const failing = probe({
			id: "git-down",
			code: "footnote-undefined",
			scope: "document",
			reads: { document: Facts.Document },
			failWith: () => "git could not be reached",
		});
		return Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [failing.check] });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
			const first = yield* at(engine, "full");
			assert.deepStrictEqual(runsOf(first, "git-down"), ["a.md", "b.md", "c.md"]);
			// The engine keeps every document's own: a run narrowed to one document is still told its check failed. The fold to one
			// finding is the edge's, after the narrowing (`foldCheckFailures`).
			assert.deepStrictEqual(yield* failures(engine, "git-down"), [
				'a.md: check "git-down" failed: git could not be reached',
				'b.md: check "git-down" failed: git could not be reached',
				'c.md: check "git-down" failed: git could not be reached',
			]);
			// A failure is not kept past its event: the next full event runs every document again.
			assert.deepStrictEqual(runsOf(yield* at(engine, "full"), "git-down"), ["a.md", "b.md", "c.md"]);
			assert.lengthOf(yield* failures(engine, "git-down"), 3);
		}).pipe(Effect.provide(enginePlatform(FILES)));
	});

	it.effect("a failure that differs by document is reported for each", () => {
		const failing = probe({
			id: "per-file",
			code: "footnote-undefined",
			scope: "document",
			reads: { document: Facts.Document },
			failWith: (file) => `cannot read ${file}`,
		});
		return Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [failing.check] });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig() }))]);
			yield* at(engine, "full");
			assert.deepStrictEqual(yield* failures(engine, "per-file"), [
				'a.md: check "per-file" failed: cannot read a.md',
				'b.md: check "per-file" failed: cannot read b.md',
				'c.md: check "per-file" failed: cannot read c.md',
			]);
		}).pipe(Effect.provide(enginePlatform(FILES)));
	});
});

describe("the git tier of provenance reads the disk it asks", () => {
	const SEED = { [A]: unmigratedConcept("A"), [B]: unmigratedConcept("B") };
	const GIT = "generated-at-drift-git";

	it("declares both outside states", () => {
		const check = BUILTIN_CHECKS.find(({ id }) => id === GIT);
		assert.deepStrictEqual(check?.requires, ["git", "disk"]);
	});

	it.effect("a full event that moves nothing else runs it again, and asks git no more than before", () => {
		const calls = { count: 0 };
		return Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [
				givenBundle(inputsAt(ROOT, { config: sessionConfig({ generated_at_drift: "warn" }) })),
			]);
			assert.deepStrictEqual(runsOf(yield* at(engine, "full"), GIT), ["a.md", "b.md"]);
			const asked = calls.count;
			assert.isAbove(asked, 0);
			// Nothing moved but the disk, which `GitFacts.locate` reads: the check's last answer about it is as old as the event.
			const again = yield* at(engine, "full");
			assert.deepStrictEqual(runsOf(again, GIT), ["a.md", "b.md"]);
			// Its neighbours that read neither the disk nor git stay where they were, and git's own answers are kept.
			assert.deepStrictEqual(runsOf(again, "generated-at-drift-body"), []);
			assert.strictEqual(calls.count, asked);
			// A keystroke asks neither.
			const typed = yield* at(engine, "edit", [
				{ _tag: "DocumentOpened", path: A, text: unmigratedConcept("A", "2021-01-01T00:00:00Z") },
			]);
			assert.deepStrictEqual(runsOf(typed, GIT), []);
		}).pipe(Effect.provide(enginePlatform(SEED, committedTree({ ...SEED }, calls))));
	});
});

describe("a document that is a link, retargeted to the same bytes", () => {
	const GIT = "generated-at-drift-git";
	const ONE = `${ROOT}/real-one.txt`;
	const TWO = `${ROOT}/real-two.txt`;
	const TEXT = unmigratedConcept("A");

	it.effect("is judged again by git for the file it points at now, with HEAD and the index where they were", () => {
		const asked: Array<string> = [];
		const base = committedTree({ [ONE]: TEXT, [TWO]: TEXT }, { count: 0, shown: asked });
		const recording = enginePlatform({ [ONE]: TEXT, [TWO]: TEXT, [A]: MemoryFileSystem.symlink(ONE) }, base);
		return Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [
				givenBundle(inputsAt(ROOT, { config: sessionConfig({ generated_at_drift: "warn" }) })),
			]);
			const first = yield* at(engine, "full");
			assert.include(runsOf(first, GIT), "a.md");
			assert.include(asked, "okf/real-one.txt");
			assert.notInclude(asked, "okf/real-two.txt");
			// Retargeted to a file with the same bytes: nothing git tracks moved, and the document's text is as it was.
			yield* fs.remove(A);
			yield* fs.symlink(TWO, A);
			const again = yield* at(engine, "full");
			assert.include(runsOf(again, GIT), "a.md");
			assert.include(asked, "okf/real-two.txt", "git is asked about the file the link points at now");
		}).pipe(Effect.provide(recording));
	});
});

describe("a project root of nothing is nobody's", () => {
	const SOURCES = `---\ntype: Module\ntitle: A\nsources:\n  - resource: ../gone.txt\n---\n\n# A\n\nBody.\n`;
	const FILES = { [A]: SOURCES, "/repo/cited.txt": "cited\n" };
	const judged = (projectRoot: string) =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine({});
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig(), projectRoot }))]);
			yield* at(engine, "full");
			return (yield* codesOf(engine, "a.md")).filter(
				(code) => code.startsWith("resource-") || code === "source-resource-missing" || code === "surface-unmatched",
			);
		}).pipe(Effect.provide(enginePlatform(FILES)));

	it.effect("the engine's lints say nothing, as they would not know what is inside the project", () =>
		Effect.gen(function* () {
			// Control: with a project root the cited file that is not there is reported.
			assert.deepStrictEqual(yield* judged("/repo"), ["source-resource-missing"]);
			assert.deepStrictEqual(yield* judged(""), []);
		}),
	);

	it.effect("is warned about once for the root, and a project root that is there is not", () => {
		const logged: Array<string> = [];
		const capture = Logger.make<unknown, void>(({ logLevel, message }) => {
			logged.push(`${logLevel}:${String(Array.isArray(message) ? message.join(" ") : message)}`);
		});
		const gives = (engine: EngineShape, projectRoot: string) =>
			committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig(), projectRoot }))]);
		return Effect.gen(function* () {
			const engine = yield* makeGivenEngine({});
			yield* gives(engine, "/repo");
			assert.deepStrictEqual(logged, []);
			yield* gives(engine, "");
			yield* at(engine, "full");
			yield* gives(engine, "");
			yield* at(engine, "full");
			const warned = logged.filter((line) => line.startsWith("Warn:"));
			assert.lengthOf(warned, 1);
			assert.include(warned[0] ?? "", "empty project root");
			assert.include(warned[0] ?? "", ROOT);
		}).pipe(Effect.provide(Logger.layer([capture])), Effect.provide(enginePlatform(FILES)));
	});
});

describe("a check id the engine does not have, asked to be switched off", () => {
	it.effect("is named in one warning, and the ids it does have are not", () => {
		const logged: Array<string> = [];
		const capture = Logger.make<unknown, void>(({ logLevel, message }) => {
			logged.push(`${logLevel}:${String(Array.isArray(message) ? message.join(" ") : message)}`);
		});
		return Effect.gen(function* () {
			// `untracked` is a check, `config-local-tracked`, `private-concept-named` and `checkout-unsettled` are the set step's findings and `software-project/publications` a profile's check.
			yield* makeGivenEngine({
				disabledChecks: new Set([
					"untracked",
					"config-local-tracked",
					"private-concept-named",
					"checkout-unsettled",
					"software-project/publications",
					"untracked-typo",
				]),
			});
			const warned = logged.filter((line) => line.startsWith("Warn:"));
			assert.lengthOf(warned, 1);
			assert.include(warned[0] ?? "", "untracked-typo");
			assert.notInclude(warned[0] ?? "", '"untracked"');
			assert.notInclude(warned[0] ?? "", "config-local-tracked");
			assert.notInclude(warned[0] ?? "", "private-concept-named");
			assert.notInclude(warned[0] ?? "", "checkout-unsettled");
			assert.notInclude(warned[0] ?? "", "software-project/publications");
			// Control: a set of known ids says nothing.
			logged.length = 0;
			yield* makeGivenEngine({ disabledChecks: new Set(["untracked"]) });
			assert.deepStrictEqual(logged, []);
		}).pipe(Effect.provide(Logger.layer([capture])), Effect.provide(testProfiles), Effect.provide(enginePlatform({})));
	});
});

describe("the surfaces check's compiled patterns belong to the disk that answers them", () => {
	const stub = () => ({
		realPath: () => Effect.succeed("/"),
		matches: () => Effect.succeed([] as ReadonlyArray<string>),
	});

	it("one disk keeps one compiled pattern per source, and another disk keeps its own", () => {
		const first = stub();
		const second = stub();
		const one = surfaceDiskOf(first);
		assert.strictEqual(surfaceDiskOf(first), one);
		assert.strictEqual(one.compile("src/**/*.ts"), one.compile("src/**/*.ts"));
		const other = surfaceDiskOf(second);
		assert.notStrictEqual(other.compile("src/**/*.ts"), one.compile("src/**/*.ts"));
	});
});
