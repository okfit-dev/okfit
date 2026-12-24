import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { CoreChecks } from "@okfit/core";
import { Trust } from "@okfit/profiles";
import { DateTime, Effect, Exit, Option } from "effect";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeEngineWith, makeGivenEngine } from "../../src/engine/Engine.js";
import type { BundleInputs, EventOutcome } from "../../src/engine/events.js";
import { PUBLICATION_FILE, PUBLISHED_PROJECT, PUBLISHED_TREE, projectWith } from "../fixtures/profileChecks.js";
import { ROOT, moduleConcept, sessionConfig } from "../utils/bundle.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt } from "../utils/engine.js";
import { macrotask } from "../utils/factGraph.js";
import { added, changed, folderAt } from "../utils/folders.js";
import { heldNodes, platformOver } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { occurrences } from "../utils/occurrences.js";
import { softwareProject } from "../utils/profiles.js";
import { contextOf, rootOf } from "../utils/references.js";
import { writeTree } from "../utils/set.js";

// The profiles' lints as registered checks: `verified-drift` is built in under every profile, and `publications` is
// software-project's own, so it runs for a root only while that root's profile is software-project (R6, Review Focus 5).

const PUBLICATIONS = "software-project/publications";
const PUBLICATION_CODES = ["software-project/publication-drift", "software-project/publication-orphan"];
/** What `ran` calls the one run of the profile's `publications` check: its id, then no file (it is a bundle check). */
const PUBLICATIONS_RUN = `${PUBLICATIONS}:`;

const ran = (outcome: EventOutcome) => outcome.checkRuns.map(({ id, file }) => `${id}:${file ?? ""}`);

/** The checks that read the disk are rerun by every full event; what an event owes beyond them is what a test asks about. */
const DISK_CHECKS = BUILTIN_CHECKS.filter((check) => check.requires?.includes("disk")).map((check) => check.id);
const ranBeyondDisk = (outcome: EventOutcome) =>
	ran(outcome).filter((entry) => !DISK_CHECKS.some((id) => entry.startsWith(`${id}:`)));

/** The codes of a file's diagnostics, in report order. */
const codesOf = (engine: EngineShape, file: string) =>
	Effect.map(engine.bundleDiagnostics(ROOT), (byFile) => (byFile.get(file) ?? []).map(({ code }) => code));

/** The `result` nodes the fact graph holds for the check `id`. */
const resultsOf = (engine: EngineShape, id: string) =>
	Effect.gen(function* () {
		yield* Effect.promise(macrotask);
		return (yield* heldNodes(engine)).filter((node) => node.startsWith(`result[${id}\0`));
	});

/** An engine with the root given under `inputs` and validated once on the full tier. */
const started = (inputs: Partial<BundleInputs> = {}) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig(), ...inputs }))]);
		const first = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return { engine, first };
	});

/** Gives the root again under `inputs` and validates it on the full tier. */
const regive = (engine: EngineShape, inputs: Partial<BundleInputs>) =>
	Effect.gen(function* () {
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig(), ...inputs }))]);
		return yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
	});

describe("the profiles' lints as checks", () => {
	it.effect("registers verified-drift as built in, and publications through software-project alone", () =>
		Effect.gen(function* () {
			const software = yield* softwareProject;
			assert.isTrue(BUILTIN_CHECKS.includes(Trust.check));
			assert.isFalse(BUILTIN_CHECKS.some((check) => check.id === PUBLICATIONS));
			assert.deepStrictEqual(
				software.checks.map((check) => check.id),
				["software-project/project", PUBLICATIONS],
			);
			assert.isFalse(software.checks.some((check) => check.id === Trust.check.id));
		}),
	);

	describe("verified-drift", () => {
		it.effect("reports an unbound verification for every profile, and a keystroke elsewhere reruns nothing of it", () =>
			Effect.gen(function* () {
				const PUBLISHING = Option.some(yield* softwareProject);
				for (const profile of [Option.none(), PUBLISHING]) {
					const { engine, first } = yield* started({ profile });
					assert.strictEqual(occurrences(ran(first), "verified-drift:b.md"), 1, "verified-drift:b.md");
					assert.deepStrictEqual(
						(yield* codesOf(engine, "b.md")).filter((code) => code === "verified-drift"),
						["verified-drift"],
					);
					const keystroke = yield* engine.dispatch(
						eventOf(
							[{ _tag: "DocumentChanged", path: `${ROOT}/a.md`, text: "---\ntype: Module\ntitle: A\n---\n\nMore.\n" }],
							{
								validate: [ROOT],
								tier: "edit",
							},
						),
					);
					assert.deepStrictEqual(
						ran(keystroke).filter((entry) => entry.startsWith("verified-drift")),
						["verified-drift:a.md"],
					);
				}
			}).pipe(Effect.provide(enginePlatform(PUBLISHED_TREE))),
		);

		it.effect("set to off drops its findings and reruns nothing else; set back, it runs for each document again", () =>
			Effect.gen(function* () {
				const { engine, first } = yield* started();
				assert.strictEqual(occurrences(ran(first), "verified-drift:b.md"), 1, "verified-drift:b.md");
				const off = yield* regive(engine, { config: sessionConfig({ verified_drift: "off" }) });
				assert.deepStrictEqual(ranBeyondDisk(off), []);
				assert.deepStrictEqual(
					(yield* codesOf(engine, "b.md")).filter((code) => code === "verified-drift"),
					[],
				);
				assert.deepStrictEqual(yield* resultsOf(engine, "verified-drift"), []);
				const back = yield* regive(engine, { config: sessionConfig({ verified_drift: "error" }) });
				assert.deepStrictEqual(
					ran(back).filter((entry) => entry.startsWith("verified-drift")),
					[
						"verified-drift:a.md",
						"verified-drift:b.md",
						"verified-drift:publications/page.md",
						"verified-drift:surfaces/readme.md",
					],
				);
				const found = (yield* engine.bundleDiagnostics(ROOT))
					.get("b.md")
					?.find(({ code }) => code === "verified-drift");
				assert.strictEqual(found?.severity, "error");
			}).pipe(Effect.provide(enginePlatform(PUBLISHED_TREE))),
		);
	});

	describe("publications", () => {
		it.effect("runs under software-project once, reports each code once, and under no profile does not run", () =>
			Effect.gen(function* () {
				const PUBLISHING = Option.some(yield* softwareProject);
				const none = yield* started({ profile: Option.none() });
				assert.notInclude(ran(none.first), PUBLICATIONS_RUN);
				assert.deepStrictEqual(
					(yield* codesOf(none.engine, PUBLICATION_FILE)).filter((code) => PUBLICATION_CODES.includes(code)),
					[],
				);
				const { engine, first } = yield* started({ profile: PUBLISHING });
				assert.strictEqual(occurrences(ran(first), PUBLICATIONS_RUN), 1, PUBLICATIONS_RUN);
				const codes = (yield* codesOf(engine, PUBLICATION_FILE)).filter((code) => PUBLICATION_CODES.includes(code));
				assert.deepStrictEqual(codes.toSorted(), PUBLICATION_CODES);
				assert.lengthOf(yield* resultsOf(engine, PUBLICATIONS), 1);
			}).pipe(Effect.provide(enginePlatform(PUBLISHED_TREE))),
		);

		it.effect(
			"switching the profile away drops the findings and releases the stored result; switching back runs it",
			() =>
				Effect.gen(function* () {
					const PUBLISHING = Option.some(yield* softwareProject);
					const { engine } = yield* started({ profile: PUBLISHING });
					assert.lengthOf(yield* resultsOf(engine, PUBLICATIONS), 1);
					const away = yield* regive(engine, { profile: Option.none() });
					assert.notInclude(ran(away), PUBLICATIONS_RUN);
					assert.deepStrictEqual(
						(yield* codesOf(engine, PUBLICATION_FILE)).filter((code) => PUBLICATION_CODES.includes(code)),
						[],
					);
					assert.deepStrictEqual(yield* resultsOf(engine, PUBLICATIONS), []);
					// Everything that was not the profile's still holds: the built-in checks are not rerun for it. The one exception is
					// `scaffold-invalid`: a scaffold's file pattern takes its directory from the profile's layout, so the fact it reads
					// changes with the profile.
					assert.deepStrictEqual(ranBeyondDisk(away), ["scaffold-invalid:"]);
					const back = yield* regive(engine, { profile: PUBLISHING });
					assert.strictEqual(occurrences(ran(back), PUBLICATIONS_RUN), 1, PUBLICATIONS_RUN);
					assert.deepStrictEqual(
						(yield* codesOf(engine, PUBLICATION_FILE)).filter((code) => PUBLICATION_CODES.includes(code)).toSorted(),
						PUBLICATION_CODES,
					);
				}).pipe(Effect.provide(enginePlatform(PUBLISHED_TREE))),
		);

		it.effect("a code set to off drops its findings only; both off stops the check", () =>
			Effect.gen(function* () {
				const PUBLISHING = Option.some(yield* softwareProject);
				const { engine } = yield* started({ profile: PUBLISHING });
				const driftOff = yield* regive(engine, {
					profile: PUBLISHING,
					config: sessionConfig({ "software-project": { publication_drift: "off" } }),
				});
				assert.deepStrictEqual(ranBeyondDisk(driftOff), [PUBLICATIONS_RUN]);
				assert.deepStrictEqual(
					(yield* codesOf(engine, PUBLICATION_FILE)).filter((code) => PUBLICATION_CODES.includes(code)),
					[PUBLICATION_CODES[1]],
				);
				yield* regive(engine, {
					profile: PUBLISHING,
					config: sessionConfig({ "software-project": { publication_drift: "off", publication_orphan: "off" } }),
				});
				assert.deepStrictEqual(yield* resultsOf(engine, PUBLICATIONS), []);
			}).pipe(Effect.provide(enginePlatform(PUBLISHED_TREE))),
		);

		it.effect("an id both lists hold is a defect at registration", () =>
			Effect.gen(function* () {
				const clash = {
					...(yield* softwareProject),
					checks: [CoreChecks.stale],
				};
				const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
				yield* committing(engine, [
					givenBundle(inputsAt(ROOT, { config: sessionConfig(), profile: Option.some(clash) })),
				]);
				const exit = yield* Effect.exit(engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" })));
				assert.isTrue(Exit.isFailure(exit));
				assert.include(
					String(Exit.isFailure(exit) ? exit.cause : ""),
					`Two checks are registered under the id "stale"`,
				);
			}).pipe(Effect.provide(enginePlatform(PUBLISHED_TREE))),
		);
	});

	describe("a config change mid-session", () => {
		it.effect("moves the publication findings with the profile, and a rejected edit keeps the last good ones", () =>
			withDir("okfit-pc-", (dir) =>
				Effect.gen(function* () {
					const toml = join(dir, "okfit.toml");
					const page = join(dir, "okf", PUBLICATION_FILE);
					yield* writeTree(dir, { "okfit.toml": projectWith("software-project"), ...PUBLISHED_PROJECT });
					const engine = yield* makeEngineWith({ disabledChecks: NO_GIT_CHECKS });
					yield* committing(engine, [added(folderAt(dir))]);
					const publication = () =>
						Effect.map(engine.diagnosticsFor(page), (found) =>
							found
								.map(({ code }) => code)
								.filter((code) => PUBLICATION_CODES.includes(code))
								.toSorted(),
						);
					const roots = (yield* engine.bundles()).map((bundle) => bundle.root);
					const first = yield* engine.dispatch(eventOf([], { validate: roots, tier: "full" }));
					assert.strictEqual(occurrences(ran(first), PUBLICATIONS_RUN), 1, PUBLICATIONS_RUN);
					assert.deepStrictEqual(yield* publication(), PUBLICATION_CODES);

					yield* writeTree(dir, { "okfit.toml": projectWith("none") });
					const away = yield* engine.dispatch(eventOf([changed(toml)], { tier: "full" }));
					assert.notInclude(ran(away), PUBLICATIONS_RUN);
					assert.deepStrictEqual(yield* publication(), []);

					yield* writeTree(dir, { "okfit.toml": projectWith("software-project") });
					const back = yield* engine.dispatch(eventOf([changed(toml)], { tier: "full" }));
					assert.strictEqual(occurrences(ran(back), PUBLICATIONS_RUN), 1, PUBLICATIONS_RUN);
					assert.deepStrictEqual(yield* publication(), PUBLICATION_CODES);

					yield* writeTree(dir, { "okfit.toml": "this = is = not toml\n" });
					const rejected = yield* engine.dispatch(eventOf([changed(toml)], { tier: "full" }));
					assert.deepStrictEqual(rejected.rejected, [toml]);
					assert.deepStrictEqual(yield* publication(), PUBLICATION_CODES);
				}),
			).pipe(Effect.provide(platformOver())),
		);
	});

	describe("a long drift message", () => {
		// Thirty renders, each a stale concept: the one drift message passes 500 characters. A profile's text is cleaned of
		// control and bidi characters but never cut, so the remediation at the tail of the built-in profile's message stays.
		const SOURCES = Array.from({ length: 30 }, (_, index) => `source-${String(index).padStart(2, "0")}`);
		const LONG_PUBLICATION = `---\ntype: Publication\ntitle: Page\nresource: ../README.md\nx-okfit-surface: ../surfaces/readme.md\nx-okfit-renders:\n${SOURCES.map(
			(name) => `  - path: ../${name}.md\n    body: "0000000000000000"\n`,
		).join("")}---\n\n# Page\n`;
		const LONG_TREE = {
			...PUBLISHED_TREE,
			[`${ROOT}/publications/page.md`]: LONG_PUBLICATION,
			...Object.fromEntries(SOURCES.map((name) => [`${ROOT}/${name}.md`, moduleConcept(name)])),
		};

		it.effect("keeps the whole message, the remediation at its tail included", () =>
			Effect.gen(function* () {
				const PUBLISHING = Option.some(yield* softwareProject);
				const { engine } = yield* started({ profile: PUBLISHING });
				const drift = ((yield* engine.bundleDiagnostics(ROOT)).get(PUBLICATION_FILE) ?? []).find(
					({ code }) => code === "software-project/publication-drift",
				);
				assert.isDefined(drift);
				const message = drift?.message ?? "";
				assert.isAbove(message.length, 500);
				assert.isTrue(
					message.endsWith("; re-render it, then run okfit sync --publication publications/page"),
					message.slice(-120),
				);
			}).pipe(Effect.provide(enginePlatform(LONG_TREE))),
		);
	});

	describe("the order of one file's findings", () => {
		// A Publication whose renders drift, one of them an orphan, whose resource is not there and which cites a reference no
		// one declared. The report gave a file's resource findings, then its publication findings, then its reference
		// findings. `publications` runs once for the bundle (its scope key is no file), so a sort by scope key alone would
		// put its findings ahead of every document's.
		const CITING = PUBLISHED_TREE[`${ROOT}/publications/page.md`].replace(
			"---\n\n# Page",
			"sources:\n  - resource: nope:file.md\n---\n\n# Page",
		);

		it.effect(
			"keeps a Publication's resource findings, then reference findings in core's lint, and its publication findings in the profile's",
			() =>
				Effect.gen(function* () {
					const PUBLISHING = Option.some(yield* softwareProject);
					const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
					const bundle = inputsAt(ROOT, {
						config: sessionConfig(),
						profile: PUBLISHING,
						references: contextOf([rootOf("kit", undefined)]),
					});
					yield* engine.dispatch(eventOf([givenBundle(bundle)], { validate: [ROOT], tier: "full" }));
					const run = Option.getOrThrow(yield* engine.result(ROOT));
					const own = (found: ReadonlyArray<{ readonly file: string; readonly code: string }>) =>
						found.filter(({ file }) => file === PUBLICATION_FILE).map(({ code }) => code);
					// Core's lint findings of the file keep their order: the resource findings, then the reference findings.
					assert.deepStrictEqual(
						own(run.report.lint).filter((code) => code.startsWith("source-resource-") || code.startsWith("reference-")),
						["source-resource-missing", "reference-undeclared"],
					);
					// The profile's own findings are the run's `profileDiagnostics`, not core's lint, and come in code order.
					assert.deepStrictEqual(own(run.profileDiagnostics), PUBLICATION_CODES);
					// The session shows them together, sorted by file, range and code.
					assert.deepStrictEqual(
						(yield* codesOf(engine, PUBLICATION_FILE)).filter(
							(code) =>
								code.startsWith("source-resource-") ||
								code.startsWith("software-project/") ||
								code.startsWith("reference-"),
						),
						["source-resource-missing", ...PUBLICATION_CODES, "reference-undeclared"],
					);
				}).pipe(Effect.provide(enginePlatform({ ...PUBLISHED_TREE, [`${ROOT}/publications/page.md`]: CITING }))),
		);
	});
	it.effect("a full event that moves nothing the two read keeps their results and reruns neither", () =>
		Effect.gen(function* () {
			const PUBLISHING = Option.some(yield* softwareProject);
			const { engine } = yield* started({ profile: PUBLISHING });
			const held = (id: string) => resultsOf(engine, id);
			const before = { publications: yield* held(PUBLICATIONS), drift: yield* held("verified-drift") };
			assert.lengthOf(before.publications, 1);
			assert.isAbove(before.drift.length, 0);
			const found = (file: string) =>
				Effect.map(codesOf(engine, file), (codes) =>
					codes.filter((code) => code === "verified-drift" || PUBLICATION_CODES.includes(code)),
				);
			const findingsBefore = [yield* found("b.md"), yield* found(PUBLICATION_FILE)];
			// The clock moves, so a check that reads it is owed: the event is a real one, and the two still do not rerun.
			const again = yield* engine.dispatch({
				...eventOf([], { validate: [ROOT], tier: "full" }),
				now: DateTime.makeUnsafe("2026-10-05T00:00:00Z"),
			});
			assert.isTrue(ran(again).some((entry) => entry.startsWith("generated-at-future:")));
			assert.deepStrictEqual(
				ran(again).filter((entry) => entry.startsWith(PUBLICATIONS_RUN) || entry.startsWith("verified-drift:")),
				[],
			);
			assert.deepStrictEqual(yield* held(PUBLICATIONS), before.publications);
			assert.deepStrictEqual(yield* held("verified-drift"), before.drift);
			assert.deepStrictEqual([yield* found("b.md"), yield* found(PUBLICATION_FILE)], findingsBefore);
			assert.strictEqual(findingsBefore.flat().length, 3);
		}).pipe(Effect.provide(enginePlatform(PUBLISHED_TREE))),
	);

	describe("a set of two bundles under different profiles", () => {
		const OTHER = "/repo/okf2";
		const SET_TREE = {
			...PUBLISHED_TREE,
			...Object.fromEntries(Object.entries(PUBLISHED_TREE).map(([file, text]) => [file.replace(ROOT, OTHER), text])),
		};
		const runsOf = (outcome: EventOutcome, id: string, root: string) =>
			outcome.checkRuns.filter((run) => run.id === id && run.root === root).map(({ file }) => file ?? "");
		const publicationCodes = (engine: EngineShape, root: string) =>
			Effect.map(engine.bundleDiagnostics(root), (byFile) =>
				(byFile.get(PUBLICATION_FILE) ?? []).map(({ code }) => code).filter((code) => PUBLICATION_CODES.includes(code)),
			);
		const results = (engine: EngineShape, id: string) =>
			Effect.map(resultsOf(engine, id), (nodes) =>
				nodes.map((node) => node.replace(`result[${id}\0`, "").split("\0")[0]),
			);
		const both = (engine: EngineShape, tier: "edit" | "full" = "full") =>
			engine.dispatch(eventOf([], { validate: [ROOT, OTHER], tier }));
		const started = Effect.gen(function* () {
			const PUBLISHING = Option.some(yield* softwareProject);
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [
				givenBundle(inputsAt(ROOT, { config: sessionConfig(), profile: PUBLISHING })),
				givenBundle(inputsAt(OTHER, { config: sessionConfig(), profile: Option.none() })),
			]);
			return { engine, PUBLISHING, first: yield* both(engine) };
		});

		it.effect(
			"runs publications for the bundle whose profile has it and for no other, and verified-drift for both",
			() =>
				Effect.gen(function* () {
					const { engine, first } = yield* started;
					assert.deepStrictEqual(runsOf(first, PUBLICATIONS, ROOT), [""]);
					assert.deepStrictEqual(runsOf(first, PUBLICATIONS, OTHER), []);
					// Control: a check every profile has ran for both, so the second root was validated at all.
					assert.isTrue(runsOf(first, "verified-drift", ROOT).includes("b.md"));
					assert.isTrue(runsOf(first, "verified-drift", OTHER).includes("b.md"));
					assert.deepStrictEqual((yield* publicationCodes(engine, ROOT)).toSorted(), PUBLICATION_CODES);
					assert.deepStrictEqual(yield* publicationCodes(engine, OTHER), []);
					assert.deepStrictEqual(yield* results(engine, PUBLICATIONS), [ROOT]);
				}).pipe(Effect.provide(enginePlatform(SET_TREE))),
		);

		it.effect("one root's profile change reruns publications for that root alone and keeps the other's result", () =>
			Effect.gen(function* () {
				const { engine, PUBLISHING } = yield* started;
				// The second root takes the profile: its publications run, the first root's is not rerun.
				yield* committing(engine, [givenBundle(inputsAt(OTHER, { config: sessionConfig(), profile: PUBLISHING }))]);
				const gained = yield* both(engine);
				assert.deepStrictEqual(runsOf(gained, PUBLICATIONS, OTHER), [""]);
				assert.deepStrictEqual(runsOf(gained, PUBLICATIONS, ROOT), []);
				assert.deepStrictEqual((yield* results(engine, PUBLICATIONS)).toSorted(), [ROOT, OTHER]);
				assert.deepStrictEqual((yield* publicationCodes(engine, OTHER)).toSorted(), PUBLICATION_CODES);
				// The first root drops it: its result is released, the second's stays and is not rerun.
				yield* committing(engine, [givenBundle(inputsAt(ROOT, { config: sessionConfig(), profile: Option.none() }))]);
				const lost = yield* both(engine);
				assert.deepStrictEqual(runsOf(lost, PUBLICATIONS, ROOT), []);
				assert.deepStrictEqual(runsOf(lost, PUBLICATIONS, OTHER), []);
				assert.deepStrictEqual(yield* results(engine, PUBLICATIONS), [OTHER]);
				assert.deepStrictEqual(yield* publicationCodes(engine, ROOT), []);
				assert.deepStrictEqual((yield* publicationCodes(engine, OTHER)).toSorted(), PUBLICATION_CODES);
			}).pipe(Effect.provide(enginePlatform(SET_TREE))),
		);
	});
});
