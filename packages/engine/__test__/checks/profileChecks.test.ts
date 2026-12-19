import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { CoreChecks } from "@okfit/core";
import { Publications, Trust } from "@okfit/profiles";
import { Effect, Exit, Option } from "effect";
import { BUILTIN_CHECKS } from "../../src/checks/registry.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeForFolders, make as makePinned } from "../../src/engine/Engine.js";
import type { BundleInputs, EventOutcome } from "../../src/engine/events.js";
import { PUBLICATION_FILE, PUBLISHED_PROJECT, PUBLISHED_TREE, projectWith } from "../fixtures/profileChecks.js";
import { ROOT, sessionConfig } from "../utils/bundle.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, inputsAt, pinned } from "../utils/engine.js";
import { macrotask } from "../utils/factGraph.js";
import { added, changed, folderAt } from "../utils/folders.js";
import { heldNodes, platformOver } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { softwareProject } from "../utils/profiles.js";
import { contextOf, rootOf } from "../utils/references.js";
import { writeTree } from "../utils/set.js";

// The profiles' lints as registered checks: `verified-drift` is built in under every profile, and `publications` is
// software-project's own, so it runs for a root only while that root's profile is software-project (R6, Review Focus 5).

const PUBLICATION_CODES = ["publication-drift", "publication-orphan"];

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

/** An engine with the root pinned under `inputs` and validated once on the full tier. */
const started = (inputs: Partial<BundleInputs> = {}) =>
	Effect.gen(function* () {
		const engine = yield* makePinned({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [pinned(inputsAt(ROOT, { config: sessionConfig(), ...inputs }))]);
		const first = yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return { engine, first };
	});

/** Pins the root again under `inputs` and validates it on the full tier. */
const repin = (engine: EngineShape, inputs: Partial<BundleInputs>) =>
	Effect.gen(function* () {
		yield* committing(engine, [pinned(inputsAt(ROOT, { config: sessionConfig(), ...inputs }))]);
		return yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
	});

describe("the profiles' lints as checks", () => {
	it.effect("registers verified-drift as built in, and publications through software-project alone", () =>
		Effect.gen(function* () {
			const software = yield* softwareProject;
			assert.isTrue(BUILTIN_CHECKS.includes(Trust.check));
			assert.isFalse(BUILTIN_CHECKS.includes(Publications.check));
			assert.deepStrictEqual(software.checks, [Publications.check]);
			assert.isFalse(software.checks.some((check) => check.id === Trust.check.id));
		}),
	);

	describe("verified-drift", () => {
		it.effect("reports an unbound verification for every profile, and a keystroke elsewhere reruns nothing of it", () =>
			Effect.gen(function* () {
				const PUBLISHING = Option.some(yield* softwareProject);
				for (const profile of [Option.none(), PUBLISHING]) {
					const { engine, first } = yield* started({ profile });
					assert.include(ran(first), "verified-drift:b.md");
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
				assert.include(ran(first), "verified-drift:b.md");
				const off = yield* repin(engine, { config: sessionConfig({ verified_drift: "off" }) });
				assert.deepStrictEqual(ranBeyondDisk(off), []);
				assert.deepStrictEqual(
					(yield* codesOf(engine, "b.md")).filter((code) => code === "verified-drift"),
					[],
				);
				assert.deepStrictEqual(yield* resultsOf(engine, "verified-drift"), []);
				const back = yield* repin(engine, { config: sessionConfig({ verified_drift: "error" }) });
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
				assert.notInclude(ran(none.first), "publications:");
				assert.deepStrictEqual(
					(yield* codesOf(none.engine, PUBLICATION_FILE)).filter((code) => PUBLICATION_CODES.includes(code)),
					[],
				);
				const { engine, first } = yield* started({ profile: PUBLISHING });
				assert.include(ran(first), "publications:");
				const codes = (yield* codesOf(engine, PUBLICATION_FILE)).filter((code) => PUBLICATION_CODES.includes(code));
				assert.deepStrictEqual(codes.toSorted(), ["publication-drift", "publication-orphan"]);
				assert.lengthOf(yield* resultsOf(engine, "publications"), 1);
			}).pipe(Effect.provide(enginePlatform(PUBLISHED_TREE))),
		);

		it.effect(
			"switching the profile away drops the findings and releases the stored result; switching back runs it",
			() =>
				Effect.gen(function* () {
					const PUBLISHING = Option.some(yield* softwareProject);
					const { engine } = yield* started({ profile: PUBLISHING });
					assert.lengthOf(yield* resultsOf(engine, "publications"), 1);
					const away = yield* repin(engine, { profile: Option.none() });
					assert.notInclude(ran(away), "publications:");
					assert.deepStrictEqual(
						(yield* codesOf(engine, PUBLICATION_FILE)).filter((code) => PUBLICATION_CODES.includes(code)),
						[],
					);
					assert.deepStrictEqual(yield* resultsOf(engine, "publications"), []);
					// Everything that was not the profile's still holds: the built-in checks are not rerun for it.
					assert.deepStrictEqual(ranBeyondDisk(away), []);
					const back = yield* repin(engine, { profile: PUBLISHING });
					assert.include(ran(back), "publications:");
					assert.deepStrictEqual(
						(yield* codesOf(engine, PUBLICATION_FILE)).filter((code) => PUBLICATION_CODES.includes(code)).toSorted(),
						["publication-drift", "publication-orphan"],
					);
				}).pipe(Effect.provide(enginePlatform(PUBLISHED_TREE))),
		);

		it.effect("a code set to off drops its findings only; both off stops the check", () =>
			Effect.gen(function* () {
				const PUBLISHING = Option.some(yield* softwareProject);
				const { engine } = yield* started({ profile: PUBLISHING });
				const driftOff = yield* repin(engine, {
					profile: PUBLISHING,
					config: sessionConfig({ publication_drift: "off" }),
				});
				assert.deepStrictEqual(ranBeyondDisk(driftOff), ["publications:"]);
				assert.deepStrictEqual(
					(yield* codesOf(engine, PUBLICATION_FILE)).filter((code) => PUBLICATION_CODES.includes(code)),
					["publication-orphan"],
				);
				yield* repin(engine, {
					profile: PUBLISHING,
					config: sessionConfig({ publication_drift: "off", publication_orphan: "off" }),
				});
				assert.deepStrictEqual(yield* resultsOf(engine, "publications"), []);
			}).pipe(Effect.provide(enginePlatform(PUBLISHED_TREE))),
		);

		it.effect("an id both lists hold is a defect at registration", () =>
			Effect.gen(function* () {
				const clash = {
					...(yield* softwareProject),
					checks: [CoreChecks.stale],
				};
				const engine = yield* makePinned({ disabledChecks: NO_GIT_CHECKS });
				yield* committing(engine, [pinned(inputsAt(ROOT, { config: sessionConfig(), profile: Option.some(clash) }))]);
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
					const engine = yield* makeForFolders({ disabledChecks: NO_GIT_CHECKS });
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
					assert.include(ran(first), `publications:`);
					assert.deepStrictEqual(yield* publication(), ["publication-drift", "publication-orphan"]);

					yield* writeTree(dir, { "okfit.toml": projectWith("none") });
					const away = yield* engine.dispatch(eventOf([changed(toml)], { tier: "full" }));
					assert.notInclude(ran(away), "publications:");
					assert.deepStrictEqual(yield* publication(), []);

					yield* writeTree(dir, { "okfit.toml": projectWith("software-project") });
					const back = yield* engine.dispatch(eventOf([changed(toml)], { tier: "full" }));
					assert.include(ran(back), "publications:");
					assert.deepStrictEqual(yield* publication(), ["publication-drift", "publication-orphan"]);

					yield* writeTree(dir, { "okfit.toml": "this = is = not toml\n" });
					const rejected = yield* engine.dispatch(eventOf([changed(toml)], { tier: "full" }));
					assert.deepStrictEqual(rejected.rejected, [toml]);
					assert.deepStrictEqual(yield* publication(), ["publication-drift", "publication-orphan"]);
				}),
			).pipe(Effect.provide(platformOver())),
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

		it.effect("keeps a Publication's resource findings, then publication findings, then reference findings", () =>
			Effect.gen(function* () {
				const PUBLISHING = Option.some(yield* softwareProject);
				const engine = yield* makePinned({ disabledChecks: NO_GIT_CHECKS });
				yield* committing(engine, [pinned(inputsAt(ROOT, { config: sessionConfig(), profile: PUBLISHING }))]);
				yield* engine.dispatch(
					eventOf([], {
						validate: [ROOT],
						tier: "full",
						references: new Map([[ROOT, contextOf([rootOf("kit", undefined)])]]),
					}),
				);
				const lint = Option.getOrThrow(yield* engine.result(ROOT)).report.lint;
				const own = lint.filter(({ file }) => file === PUBLICATION_FILE).map(({ code }) => code);
				// Non-vacuity: both kinds are reported in the file, so the order says something.
				assert.deepStrictEqual(
					own.filter(
						(code) =>
							code.startsWith("source-resource-") || code.startsWith("publication-") || code.startsWith("reference-"),
					),
					["source-resource-missing", "publication-drift", "publication-orphan", "reference-undeclared"],
				);
			}).pipe(Effect.provide(enginePlatform({ ...PUBLISHED_TREE, [`${ROOT}/publications/page.md`]: CITING }))),
		);
	});
});
