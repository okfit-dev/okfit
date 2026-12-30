import { realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import type { LoadedBundle } from "@okfit/core";
import { Bundle, ConceptId, OkfitConfig } from "@okfit/core";
import type { PlatformError } from "effect";
import { DateTime, Effect, FileSystem, Option, Result } from "effect";
import * as PlatformErrorMod from "effect/PlatformError";
import type { BundleReadOnlyError, MigrationWriteError } from "../../src/errors.js";
import type { MigrationFixKind } from "../../src/migrate/findings.js";
import { migrationFindings } from "../../src/migrate/findings.js";
import type { ApplyMigrationFixesOptions } from "../../src/migrate/fix.js";
import { applyMigrationFixes, planMigrationFixes, writeMigrationPlan } from "../../src/migrate/fix.js";
import { readMarkdownSources } from "../../src/move/sources.js";
import { Derivation } from "../../src/provenance/Derivation.js";
import { Trust } from "../../src/provenance/Trust.js";
import { tally } from "../../src/render/exit.js";
import { collect } from "../../src/render/sort.js";
import { syncGenerated } from "../../src/sync/generated.js";
import { keyRenamesFor } from "../../src/sync/legacyKeys.js";
import { run } from "../../src/validate/run.js";
import type { ProjectSeed } from "../fixtures/bundles.js";
import {
	ERROR_PROJECTS,
	NON_CONCEPT_LINKS_PROJECT,
	UNDECLARED_PROJECT,
	V02_PROJECT,
	V03_PROJECT,
} from "../fixtures/bundles.js";
import { ROOT, mountProject, sessionPlatform } from "../utils/bundle.js";
import { callHook } from "../utils/callHook.js";
import { entryOf } from "../utils/entry.js";
import { TestPlatform } from "../utils/platform.js";

type Exactly<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
// #516: the plan and the apply can fail only on the file system; a failed write also names what landed. An apply given
// a bundle `entry` can also be refused as read-only.
const planErrors: Exactly<Effect.Error<ReturnType<typeof planMigrationFixes>>, PlatformError.PlatformError> = true;
const applyErrors: Exactly<
	Effect.Error<ReturnType<typeof applyMigrationFixes>>,
	PlatformError.PlatformError | MigrationWriteError | BundleReadOnlyError
> = true;

const CONFIG = OkfitConfig.DEFAULTS;
const RENAMES = keyRenamesFor(CONFIG);
const NOW = DateTime.makeUnsafe("2026-11-24T00:00:00Z");
const COMPUTATION = "okf/computations/revenue-ytd.md";
const INDEX = "okf/index.md";
const ID = Option.getOrThrow(ConceptId.fromPath("computations/revenue-ytd.md"));

const on = (seed: ProjectSeed) => sessionPlatform(mountProject(seed));
const load = Bundle.load({ root: ROOT });
/** The file's exact text, a leading BOM included (memfs `readFileString` drops it). */
const read = (file: string) =>
	FileSystem.FileSystem.use((fs) => fs.readFile(`/repo/${file}`)).pipe(
		Effect.map((bytes) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)),
	);

const optionsFor = (
	bundle: LoadedBundle,
	extra: { readonly files?: ReadonlyArray<string>; readonly only?: ReadonlyArray<MigrationFixKind> } = {},
): Omit<ApplyMigrationFixesOptions, "dryRun"> => ({
	bundle,
	config: CONFIG,
	target: "0.3",
	now: NOW,
	entry: entryOf(bundle.root, "read-write"),
	...extra,
});

const apply = (bundle: LoadedBundle, extra: Parameters<typeof optionsFor>[1] = {}) =>
	applyMigrationFixes({ ...optionsFor(bundle, extra), dryRun: false });

/** The plan for a whole other bundle, so one test can hold a "nothing" assertion beside its positive control. */
const planIn = (seed: ProjectSeed) =>
	Effect.gen(function* () {
		return yield* planMigrationFixes(optionsFor(yield* load));
	}).pipe(Effect.provide(on(seed)));

const counts = Effect.gen(function* () {
	const result = yield* run({
		root: ROOT,
		projectRoot: "/repo",
		config: CONFIG,
		profile: Option.none(),
		now: NOW,
		tier: "edit",
	});
	const t = tally(collect(result.report.conformance, result.report.lint, result.profileDiagnostics));
	return {
		errors: t.conformanceErrors + t.lintErrors + t.profileErrors,
		warnings: t.lintWarnings,
		brokenLinks: result.report.lint.filter((d) => d.code === "broken-links").length,
	};
});

describe("migration fixes", () => {
	it("the migration fixes declare only PlatformError, and MigrationWriteError for a failed write (#516)", () => {
		assert.isTrue(planErrors && applyErrors);
	});

	it.effect("V02 -> 0.3 all at once: the computation becomes V03's text and validate is no worse", () =>
		Effect.gen(function* () {
			const before = yield* counts;
			const bundle = yield* load;
			assert.include(
				migrationFindings(bundle, CONFIG, "0.3").map((f) => f.code),
				"computation-locator",
			);
			const plan = yield* apply(bundle);
			assert.deepStrictEqual(plan.refused, []);
			assert.deepStrictEqual(
				plan.edits.map((e) => [e.path, e.fixes]),
				[
					["computations/revenue-ytd.md", ["root-relative-path", "root-relative-path"]],
					["index.md", ["okf-version"]],
				],
			);
			assert.strictEqual(yield* read(COMPUTATION), V03_PROJECT[COMPUTATION]);
			assert.include(yield* read(INDEX), "okf_version: '0.3'\n");
			assert.strictEqual(yield* read(INDEX), (V02_PROJECT[INDEX] as string).replace("'0.2'", "'0.3'"));
			const after = yield* counts;
			assert.isAtMost(after.errors, before.errors);
			assert.isAtMost(after.warnings, before.warnings);
			assert.strictEqual(after.brokenLinks, 0);
			assert.deepStrictEqual(migrationFindings(yield* load, CONFIG, "0.3"), []);
		}).pipe(Effect.provide(on(V02_PROJECT))),
	);

	it.effect("only: okf-version and files: [index.md] write nothing and refuse index.md with the R41 reason", () =>
		Effect.gen(function* () {
			const bundle = yield* load;
			const reason =
				"2 reference(s) still resolve only from the bundle root; fix them first or run without --only/targets";
			for (const extra of [{ only: ["okf-version" as const] }, { files: ["index.md"] }]) {
				const plan = yield* apply(bundle, extra);
				assert.deepStrictEqual(plan.edits, []);
				assert.deepStrictEqual(
					plan.refused.map((r) => [r.file, r.code, r.reason]),
					[["index.md", "okf-version-older", reason]],
				);
				assert.deepStrictEqual(plan.refused[0]?.cause, { _tag: "ReferencesRemain", count: 2, narrowed: true });
				assert.strictEqual(yield* read(INDEX), V02_PROJECT[INDEX]);
				assert.strictEqual(yield* read(COMPUTATION), V02_PROJECT[COMPUTATION]);
			}
		}).pipe(Effect.provide(on(V02_PROJECT))),
	);

	describe("a lost computation holds the version fix back (#479)", () => {
		const FENCE = /```sql\n[^`]*```\n/;
		const PROSE = "okf/computations/prose.md";
		// Depth one: the 0.2 reading takes the section body as the computation, 0.3 finds no fence in it.
		const proseConcept = (text: string): string =>
			text.replace(FENCE, "Run the query.\n").replace("## Computation", "# Computation");
		/** Undeclared, every reference rooted, so the only possible refusal is the computation. */
		const lostSeed: ProjectSeed = {
			...UNDECLARED_PROJECT,
			"okf/computations/revenue-ytd.md": V03_PROJECT[COMPUTATION] as string,
			[PROSE]: proseConcept(V03_PROJECT[COMPUTATION] as string),
		};
		const REASON = "1 Attested Computation(s) would have no computation under OKF 0.3 (§10.3): computations/prose.md";

		it.effect(
			"refuses the version fix while a prose-only computation would be lost, and leaves index.md as it was",
			() =>
				Effect.gen(function* () {
					const plan = yield* apply(yield* load);
					assert.strictEqual(plan.refused.length, 1);
					const refusal = plan.refused[0];
					assert.isTrue(refusal?.reason.startsWith("1 Attested Computation(s) would have no computation"));
					assert.include(refusal?.reason, "prose.md");
					assert.strictEqual(refusal?.file, "index.md");
					assert.strictEqual(refusal?.code, "okf-version-undeclared");
					assert.isFalse(plan.edits.some((e) => e.path === "index.md"));
					assert.strictEqual(yield* read(INDEX), UNDECLARED_PROJECT[INDEX]);
				}).pipe(Effect.provide(on(lostSeed))),
		);

		it.effect("declares the version over an empty Computation section (#497)", () =>
			Effect.gen(function* () {
				const seed: ProjectSeed = {
					...lostSeed,
					[PROSE]: (V03_PROJECT[COMPUTATION] as string)
						.replace(FENCE, "")
						.replace("## Computation\n\n", "# Computation\n# Notes\n\nBody.\n"),
				};
				const plan = yield* planIn(seed);
				assert.deepStrictEqual(plan.refused, []);
				const index = plan.edits.find((e) => e.path === "index.md");
				assert.deepStrictEqual(index?.fixes, ["okf-version"]);
			}),
		);

		it.effect("the lost-computation refusal names the hand edit (#502)", () =>
			Effect.gen(function* () {
				const plan = yield* planIn(lostSeed);
				const reason = plan.refused[0]?.reason ?? "";
				assert.isTrue(
					reason.endsWith(
						'To keep a prose-only Computation section anyway, set okf_version: "0.3" in index.md by hand; the lint computation-missing then reports each one',
					),
					reason,
				);
			}),
		);

		it.effect("an info computation-locator does not hold the version fix back", () =>
			Effect.gen(function* () {
				const seed: ProjectSeed = {
					...lostSeed,
					[PROSE]: (V03_PROJECT[COMPUTATION] as string).replace("## Computation\n", "## Computation\n\nRun it.\n"),
				};
				const plan = yield* planIn(seed);
				assert.deepStrictEqual(plan.refused, []);
				assert.isTrue(plan.edits.some((e) => e.path === "index.md"));
			}),
		);

		it.effect("a narrowed run (--only okf-version, or files) is refused the same", () =>
			Effect.gen(function* () {
				const bundle = yield* load;
				for (const extra of [{ only: ["okf-version" as const] }, { files: ["index.md"] }]) {
					const plan = yield* apply(bundle, extra);
					assert.deepStrictEqual(plan.edits, []);
					assert.strictEqual(plan.refused.length, 1);
					assert.isTrue(plan.refused[0]?.reason.startsWith(REASON));
					assert.strictEqual(yield* read(INDEX), UNDECLARED_PROJECT[INDEX]);
				}
			}).pipe(Effect.provide(on(lostSeed))),
		);

		it.effect("a root-only link, a lost computation and an unreadable file give three refusals", () =>
			Effect.gen(function* () {
				const seed: ProjectSeed = {
					...UNDECLARED_PROJECT,
					[PROSE]: lostSeed[PROSE] as string,
					"okf/bad.md": "---\ntitle: never closed\n\nbody\n",
				};
				yield* Effect.gen(function* () {
					const plan = yield* apply(yield* load, { only: ["okf-version"] });
					assert.strictEqual(plan.refused.length, 3);
					for (const refusal of plan.refused) {
						assert.strictEqual(refusal.file, "index.md");
						assert.strictEqual(refusal.code, "okf-version-undeclared");
					}
					assert.isTrue(plan.refused.some((r) => r.reason.includes("still resolve only from the bundle root")));
					assert.isTrue(plan.refused.some((r) => r.reason.startsWith(REASON)));
					assert.isTrue(plan.refused.some((r) => r.reason.includes("Markdown file(s) could not be read")));
					assert.strictEqual(yield* read(INDEX), UNDECLARED_PROJECT[INDEX]);
				}).pipe(Effect.provide(on(seed)));
			}),
		);

		it.effect("an unreadable index.md in a subdirectory holds the version fix back", () =>
			Effect.gen(function* () {
				// D3: a reserved file the loader could not read counts as unreadable, like any other Markdown file.
				const seed: ProjectSeed = {
					...UNDECLARED_PROJECT,
					"okf/computations/revenue-ytd.md": V03_PROJECT[COMPUTATION] as string,
					"okf/metrics/index.md": "---\ntitle: never closed\n\n* [Revenue](revenue.md)\n",
				};
				const plan = yield* Effect.gen(function* () {
					return yield* apply(yield* load);
				}).pipe(Effect.provide(on(seed)));
				assert.deepStrictEqual(
					plan.refused.map((r) => [r.file, r.reason]),
					[
						[
							"index.md",
							"1 Markdown file(s) could not be read to check their links (unclosed or unparseable frontmatter): metrics/index.md; fix them first",
						],
					],
				);
				assert.isFalse(plan.edits.some((e) => e.path === "index.md"));
			}),
		);

		it.effect("a root-only reference and a lost computation give two refusals", () =>
			Effect.gen(function* () {
				const seed: ProjectSeed = { ...UNDECLARED_PROJECT, [PROSE]: lostSeed[PROSE] as string };
				// Narrowed to the version, so the root-only references are not fixed by this plan and are a cause too.
				const plan = yield* Effect.gen(function* () {
					return yield* planMigrationFixes(optionsFor(yield* load, { only: ["okf-version"] }));
				}).pipe(Effect.provide(on(seed)));
				assert.deepStrictEqual(
					plan.refused.map((r) => [r.file, r.code]),
					[
						["index.md", "okf-version-undeclared"],
						["index.md", "okf-version-undeclared"],
					],
				);
				assert.isTrue(
					plan.refused.some((r) => r.reason.includes("reference(s) still resolve only from the bundle root")),
				);
				assert.isTrue(plan.refused.some((r) => r.reason.startsWith(REASON)));
				assert.isFalse(plan.edits.some((e) => e.path === "index.md"));
				// and applying leaves the root index byte-identical
				yield* Effect.gen(function* () {
					yield* apply(yield* load, { only: ["okf-version"] });
					assert.strictEqual(yield* read(INDEX), UNDECLARED_PROJECT[INDEX]);
				}).pipe(Effect.provide(on(seed)));
			}),
		);
	});

	it.effect("only: root-relative-path writes only the computation and leaves okf_version at 0.2 (control)", () =>
		Effect.gen(function* () {
			const plan = yield* apply(yield* load, { only: ["root-relative-path"] });
			assert.deepStrictEqual(
				plan.edits.map((e) => e.path),
				["computations/revenue-ytd.md"],
			);
			assert.deepStrictEqual(plan.refused, []);
			assert.strictEqual(yield* read(COMPUTATION), V03_PROJECT[COMPUTATION]);
			assert.strictEqual(yield* read(INDEX), V02_PROJECT[INDEX]);
		}).pipe(Effect.provide(on(V02_PROJECT))),
	);

	it.effect("an undeclared root index gains okf_version as the first line of a new block above the body", () =>
		Effect.gen(function* () {
			const plan = yield* apply(yield* load);
			assert.deepStrictEqual(plan.refused, []);
			assert.deepStrictEqual(plan.edits.find((e) => e.path === "index.md")?.fixes, ["okf-version"]);
			assert.strictEqual(yield* read(INDEX), `---\nokf_version: "0.3"\n---\n${UNDECLARED_PROJECT[INDEX] as string}`);
		}).pipe(Effect.provide(on(UNDECLARED_PROJECT))),
	);

	it.effect(
		"an undeclared root index that has frontmatter gets the line first and leaves the other keys byte-identical",
		() =>
			Effect.gen(function* () {
				yield* apply(yield* load);
				assert.strictEqual(
					yield* read(INDEX),
					'---\nokf_version: "0.3"\ntitle: "Acme  analytics"\nlicense: CC-BY-4.0\n---\n\n# Acme\n',
				);
			}).pipe(
				Effect.provide(
					on({ ...V03_PROJECT, [INDEX]: '---\ntitle: "Acme  analytics"\nlicense: CC-BY-4.0\n---\n\n# Acme\n' }),
				),
			),
	);

	it.effect("title before okf_version stays byte-identical, and a plain value is written double-quoted", () =>
		Effect.gen(function* () {
			yield* apply(yield* load);
			assert.strictEqual(yield* read(INDEX), '---\ntitle: "Acme  analytics"\nokf_version: "0.3"\n---\n\n# Acme\n');
		}).pipe(
			Effect.provide(
				on({ ...V03_PROJECT, [INDEX]: '---\ntitle: "Acme  analytics"\nokf_version: 0.2\n---\n\n# Acme\n' }),
			),
		),
	);

	it.effect("unparsable-version plans no edit for the version (control: the 0.2 bundle plans one)", () =>
		Effect.gen(function* () {
			const plan = yield* planMigrationFixes(optionsFor(yield* load));
			assert.deepStrictEqual(plan.edits, []);
			assert.deepStrictEqual(plan.refused, []);
			const control = yield* planIn(V02_PROJECT);
			assert.deepStrictEqual(
				control.edits.map((e) => e.path),
				["computations/revenue-ytd.md", "index.md"],
			);
		}).pipe(Effect.provide(on(ERROR_PROJECTS["unparsable-version"]))),
	);

	describe("a root index whose frontmatter does not parse (final-review finding 3)", () => {
		const duplicate = '---\nokf_version: "0.2"\nokf_version: "0.1"\n---\n\n# B\n';
		const malformed = '---\nokf_version: "0.2"\nbad: [\n---\n\n# B\n';
		const REASON = /^the root index frontmatter does not parse \(.+\); fix it by hand$/;
		// the root-relative fixes sit in the concept; the control is the same bundle with a valid root index
		const scenario = (name: string, index: string) =>
			it.effect(`${name}: the version fix is refused, nothing is written to the index, the rest still applies`, () =>
				Effect.gen(function* () {
					const first = yield* apply(yield* load);
					assert.strictEqual(yield* read(INDEX), index);
					assert.deepStrictEqual(
						first.edits.map((e) => e.path),
						["computations/revenue-ytd.md"],
					);
					assert.strictEqual(first.refused.length, 1);
					assert.strictEqual(first.refused[0]?.file, "index.md");
					assert.strictEqual(first.refused[0]?.code, "okf-version-undeclared");
					assert.match(first.refused[0]?.reason ?? "", REASON);
					assert.strictEqual(yield* read(COMPUTATION), V03_PROJECT[COMPUTATION]);
					// a second run gives the same refusal, still writing nothing to the index
					const second = yield* apply(yield* load);
					assert.deepStrictEqual(second.edits, []);
					assert.strictEqual(second.refused.length, 1);
					assert.match(second.refused[0]?.reason ?? "", REASON);
					assert.strictEqual(yield* read(INDEX), index);
					// control: the same bundle with a valid root index gets its version fixed
					const control = yield* planIn(V02_PROJECT);
					assert.deepStrictEqual(control.refused, []);
					assert.include(
						control.edits.map((e) => e.path),
						"index.md",
					);
				}).pipe(Effect.provide(on({ ...V02_PROJECT, [INDEX]: index }))),
			);
		scenario("a duplicate okf_version key", duplicate);
		scenario("malformed YAML", malformed);
	});

	it.effect("refuses the version for an unclosed root index, with the reason", () =>
		Effect.gen(function* () {
			const plan = yield* apply(yield* load);
			assert.deepStrictEqual(plan.refused, [
				{
					file: "index.md",
					code: "okf-version-undeclared",
					reason:
						"the root index frontmatter opens with --- but never closes; add the closing --- by hand, then fix again",
					cause: { _tag: "IndexUnclosed" },
				},
			]);
			assert.notInclude(
				plan.edits.map((e) => e.path),
				"index.md",
			);
			assert.strictEqual(yield* read(INDEX), "---\ntitle: x\n\n# X\n");
		}).pipe(Effect.provide(on({ ...V02_PROJECT, [INDEX]: "---\ntitle: x\n\n# X\n" }))),
	);

	it.effect("dryRun returns the same plan and every file is byte-identical", () =>
		Effect.gen(function* () {
			const bundle = yield* load;
			const dry = yield* applyMigrationFixes({ ...optionsFor(bundle), dryRun: true });
			assert.strictEqual(yield* read(INDEX), V02_PROJECT[INDEX]);
			assert.strictEqual(yield* read(COMPUTATION), V02_PROJECT[COMPUTATION]);
			assert.deepStrictEqual(dry, yield* planMigrationFixes(optionsFor(bundle)));
			assert.strictEqual(dry.edits.length, 2);
		}).pipe(Effect.provide(on(V02_PROJECT))),
	);

	for (const [name, wrap] of [
		["CRLF", (text: string) => text.replaceAll("\n", "\r\n")],
		["BOM", (text: string) => `﻿${text}`],
	] as const) {
		const original = wrap(V02_PROJECT[INDEX] as string);
		it.effect(`a ${name} root index changes only the value`, () =>
			Effect.gen(function* () {
				yield* apply(yield* load);
				assert.strictEqual(yield* read(INDEX), original.replace("'0.2'", "'0.3'"));
				assert.notStrictEqual(original, V02_PROJECT[INDEX]);
			}).pipe(Effect.provide(on({ ...V02_PROJECT, [INDEX]: original }))),
		);
	}

	describe("R44: trust after a fix", () => {
		const trusted = (text: string, body: string, content: string, recorded: boolean) =>
			text.replace(
				"runtime: sql\n",
				`runtime: sql\ngenerated:\n  by: okfit/test\n  at: 2026-02-01T00:00:00Z\nverified:\n  - by: human:a\n    at: 2026-03-01T00:00:00Z\n${
					recorded
						? `x-okfit-integrity:\n  generated:\n    body: ${body}\n  verified:\n    by: human:a\n    at: 2026-03-01T00:00:00Z\n    content: ${content}\n`
						: ""
				}`,
			);
		/** `V02_PROJECT` whose computation (`text`) is verified by a human and, when `recorded`, digest-bound. */
		const seedWith = (text: string, recorded: boolean) =>
			Effect.gen(function* () {
				const probe = { ...V02_PROJECT, [COMPUTATION]: trusted(text, "", "", false) };
				const bundle = yield* load.pipe(Effect.provide(on(probe)));
				const concept = bundle.concepts.get(ID);
				if (concept === undefined) return yield* Effect.die("probe concept missing");
				const body = yield* Derivation.bodyDigest(concept.document.source);
				const content = yield* Derivation.contentDigest(concept.frontmatter.raw, concept.document.source);
				return { ...V02_PROJECT, [COMPUTATION]: trusted(text, body, content, recorded) } as ProjectSeed;
			});
		const bodyLinkRooted = (V02_PROJECT[COMPUTATION] as string).replace(
			"](metrics/revenue.md)",
			"](/metrics/revenue.md)",
		);

		it.effect("re-records only x-okfit-integrity.generated.body: sync reports unchanged and the tier holds", () =>
			Effect.gen(function* () {
				const seed = yield* seedWith(V02_PROJECT[COMPUTATION] as string, true).pipe(Effect.provide(on(V02_PROJECT)));
				yield* Effect.gen(function* () {
					const bundle = yield* load;
					const before = yield* Trust.signal(bundle.concepts.get(ID) as never, CONFIG, NOW);
					assert.strictEqual(before.integrity, "current");
					assert.strictEqual(before.tier, "human-reviewed");
					const plan = yield* apply(bundle);
					assert.deepStrictEqual(plan.drifts, ["computations/revenue-ytd"]);
					const reloaded = yield* load;
					const synced = yield* syncGenerated(reloaded, {
						provenance: new Map(),
						renames: RENAMES,
						dryRun: true,
						scope: new Set([ID]),
					});
					assert.deepStrictEqual(synced.unchanged, ["computations/revenue-ytd"]);
					assert.deepStrictEqual(synced.written, []);
					const after = yield* Trust.signal(reloaded.concepts.get(ID) as never, CONFIG, NOW);
					assert.strictEqual(after.tier, "human-reviewed");
					const text = yield* read(COMPUTATION);
					// generated.at, the verification and the binding are untouched
					assert.include(text, "generated:\n  by: okfit/test\n  at: 2026-02-01T00:00:00Z\n");
					assert.include(text, "verified:\n  - by: human:a\n    at: 2026-03-01T00:00:00Z\n");
					assert.include(text, "  verified:\n    by: human:a\n    at: 2026-03-01T00:00:00Z\n    content: ");
					const was = seed[COMPUTATION] as string;
					const oldBody = /body: ([0-9a-f]{16})/.exec(was)?.[1] as string;
					const newBody = /body: ([0-9a-f]{16})/.exec(text)?.[1] as string;
					assert.notStrictEqual(newBody, oldBody);
					assert.strictEqual(
						text.replace(newBody, oldBody).replaceAll("](/metrics", "](metrics").replace("resource: /", "resource: "),
						was,
					);
				}).pipe(Effect.provide(on(seed)));
			}),
		);

		/** The same seed with okfit's block under its pre-namespace key, as an unmigrated bundle has it. */
		const legacyOf = (text: string) => text.replace("x-okfit-integrity:", "integrity:");
		const SECOND = "okf/computations/second.md";
		const NEEDS_SYNC = "okfit sync";

		it.effect("a concept still on the old integrity key is refused and its file is byte-identical", () =>
			Effect.gen(function* () {
				const current = yield* seedWith(V02_PROJECT[COMPUTATION] as string, true).pipe(Effect.provide(on(V02_PROJECT)));
				const legacyText = legacyOf(current[COMPUTATION] as string);
				const seed = { ...current, [COMPUTATION]: legacyText } as ProjectSeed;
				yield* Effect.gen(function* () {
					const plan = yield* apply(yield* load, { only: ["root-relative-path"] });
					assert.deepStrictEqual(plan.edits, []);
					assert.isAbove(plan.refused.length, 0);
					for (const refusal of plan.refused) {
						assert.strictEqual(refusal.file, "computations/revenue-ytd.md");
						assert.include(refusal.reason, NEEDS_SYNC);
					}
					assert.strictEqual(yield* read(COMPUTATION), legacyText);
				}).pipe(Effect.provide(on(seed)));
			}),
		);

		it.effect("a bundle mixing a legacy and a migrated concept edits only the migrated one", () =>
			Effect.gen(function* () {
				const current = yield* seedWith(V02_PROJECT[COMPUTATION] as string, true).pipe(Effect.provide(on(V02_PROJECT)));
				const migrated = current[COMPUTATION] as string;
				const legacyText = legacyOf(migrated);
				const seed = { ...current, [COMPUTATION]: legacyText, [SECOND]: migrated } as ProjectSeed;
				yield* Effect.gen(function* () {
					const plan = yield* apply(yield* load, { only: ["root-relative-path"] });
					assert.deepStrictEqual(
						plan.edits.map((e) => e.path),
						["computations/second.md"],
					);
					assert.isAbove(plan.refused.length, 0);
					for (const refusal of plan.refused) {
						assert.strictEqual(refusal.file, "computations/revenue-ytd.md");
						assert.include(refusal.reason, NEEDS_SYNC);
					}
					assert.strictEqual(yield* read(COMPUTATION), legacyText);
					assert.include(yield* read(SECOND), "](/metrics/revenue.md)");
				}).pipe(Effect.provide(on(seed)));
			}),
		);

		it.effect("without a recorded digest no integrity is written (control)", () =>
			Effect.gen(function* () {
				const seed = yield* seedWith(V02_PROJECT[COMPUTATION] as string, false).pipe(Effect.provide(on(V02_PROJECT)));
				yield* Effect.gen(function* () {
					yield* apply(yield* load);
					const text = yield* read(COMPUTATION);
					assert.notInclude(text, "x-okfit-integrity:");
					assert.include(text, "](/metrics/revenue.md)");
				}).pipe(Effect.provide(on(seed)));
			}),
		);

		it.effect("a path-field-only change leaves the body digest alone and is listed in drifts", () =>
			Effect.gen(function* () {
				const seed = yield* seedWith(bodyLinkRooted, true).pipe(Effect.provide(on(V02_PROJECT)));
				yield* Effect.gen(function* () {
					const plan = yield* apply(yield* load);
					assert.deepStrictEqual(
						plan.edits.map((e) => [e.path, e.fixes]),
						[
							["computations/revenue-ytd.md", ["root-relative-path"]],
							["index.md", ["okf-version"]],
						],
					);
					assert.deepStrictEqual(plan.drifts, ["computations/revenue-ytd"]);
					assert.strictEqual(
						yield* read(COMPUTATION),
						(seed[COMPUTATION] as string).replace("resource: references/", "resource: /references/"),
					);
				}).pipe(Effect.provide(on(seed)));
			}),
		);
	});

	describe("hardening", () => {
		const V03_WITH_INDEX = (index: string): ProjectSeed => ({ ...V03_PROJECT, [INDEX]: index });
		const unchangedFiles = (seed: ProjectSeed) =>
			Effect.gen(function* () {
				for (const [file, text] of Object.entries(seed)) assert.strictEqual(yield* read(file), text);
			});

		for (const [name, index, shape] of [
			["a flow-mapping frontmatter", '---\n{okf_version: "0.2", title: Acme}\n---\n\n# Acme\n', "flow-mapping"],
			["an empty okf_version", "---\nokf_version:\ntitle: Acme\n---\n\n# Acme\n", "okf_version-empty"],
			["an alias okf_version", '---\nx: &x "0.2"\nokf_version: *x\n---\n\n# Acme\n', "alias"],
		] as const) {
			it.effect(`${name} is refused in place and the file is untouched`, () =>
				Effect.gen(function* () {
					const seed = V03_WITH_INDEX(index);
					const plan = yield* apply(yield* load);
					assert.strictEqual(plan.refused.length, 1);
					assert.strictEqual(plan.refused[0]?.file, "index.md");
					assert.strictEqual(
						plan.refused[0]?.reason,
						`okf_version cannot be edited in place (${shape}); edit it by hand`,
					);
					assert.isFalse(plan.edits.some((e) => e.path === "index.md"));
					yield* unchangedFiles(seed);
				}).pipe(Effect.provide(on(V03_WITH_INDEX(index)))),
			);
		}

		it.effect(
			"an opening fence with trailing space is refused and the file is untouched (control: no fence at all gets a block)",
			() =>
				Effect.gen(function* () {
					const index = "--- \nokf_version: '0.2'\n---\n\n# Acme\n";
					const plan = yield* apply(yield* load);
					assert.deepStrictEqual(
						plan.refused.map((r) => [r.file, r.reason]),
						[["index.md", 'the opening fence is not exactly "---"; fix it by hand']],
					);
					assert.isFalse(plan.edits.some((e) => e.path === "index.md"));
					assert.strictEqual(yield* read(INDEX), index);
					const control = yield* planIn(UNDECLARED_PROJECT);
					assert.deepStrictEqual(control.refused, []);
					assert.strictEqual(
						control.edits.find((e) => e.path === "index.md")?.text,
						`---\nokf_version: "0.3"\n---\n${UNDECLARED_PROJECT[INDEX] as string}`,
					);
				}).pipe(Effect.provide(on(V03_WITH_INDEX("--- \nokf_version: '0.2'\n---\n\n# Acme\n")))),
		);

		it.effect("a bundle with no root index plans no version edit and creates no file (control: with one it does)", () =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const bundle = yield* load;
				for (const extra of [{}, { only: ["okf-version" as const] }]) {
					const plan = yield* apply(bundle, extra);
					assert.deepStrictEqual(plan.edits, []);
					assert.deepStrictEqual(plan.refused, []);
				}
				assert.isFalse(yield* fs.exists("/repo/okf/index.md"));
				const control = yield* planIn(V03_WITH_INDEX(V02_PROJECT[INDEX] as string));
				assert.deepStrictEqual(
					control.edits.map((e) => e.path),
					["index.md"],
				);
			}).pipe(Effect.provide(on(Object.fromEntries(Object.entries(V03_PROJECT).filter(([path]) => path !== INDEX))))),
		);

		it.effect("a concept with CRLF line endings changes only the inserted slash", () =>
			Effect.gen(function* () {
				const crlf = (V02_PROJECT[COMPUTATION] as string).replaceAll("\n", "\r\n");
				const plan = yield* apply(yield* load, { only: ["root-relative-path"] });
				assert.deepStrictEqual(plan.refused, []);
				const after = yield* read(COMPUTATION);
				assert.strictEqual(after.length, crlf.length + 2);
				assert.strictEqual(after.replace("(/metrics/", "(metrics/").replace("resource: /", "resource: "), crlf);
			}).pipe(
				Effect.provide(
					on({ ...V02_PROJECT, [COMPUTATION]: (V02_PROJECT[COMPUTATION] as string).replaceAll("\n", "\r\n") }),
				),
			),
		);

		it.effect("a concept with a leading BOM keeps it: the loader drops it, the write gives it back", () =>
			Effect.gen(function* () {
				const bundle = yield* load;
				assert.isTrue(bundle.concepts.has(ID));
				const plan = yield* apply(bundle, { only: ["root-relative-path"] });
				assert.deepStrictEqual(plan.refused, []);
				assert.strictEqual(yield* read(COMPUTATION), `\uFEFF${V03_PROJECT[COMPUTATION] as string}`);
			}).pipe(Effect.provide(on({ ...V02_PROJECT, [COMPUTATION]: `\uFEFF${V02_PROJECT[COMPUTATION] as string}` }))),
		);

		it.effect("an integrity layout the plan will not edit keeps the digest and lists the concept in drifts", () =>
			Effect.gen(function* () {
				const base = V02_PROJECT[COMPUTATION] as string;
				const probe = yield* load;
				const body = yield* Derivation.bodyDigest(
					(probe.concepts.get(ID) as NonNullable<unknown> as never as { document: { source: string } }).document.source,
				);
				const flow = `runtime: sql\ngenerated:\n  by: okfit/test\n  at: 2026-02-01T00:00:00Z\nx-okfit-integrity: { generated: { body: ${body} } }\n`;
				const seed = { ...V02_PROJECT, [COMPUTATION]: base.replace("runtime: sql\n", flow) };
				yield* Effect.gen(function* () {
					const plan = yield* apply(yield* load);
					assert.deepStrictEqual(plan.drifts, ["computations/revenue-ytd"]);
					const text = yield* read(COMPUTATION);
					assert.include(text, `x-okfit-integrity: { generated: { body: ${body} } }\n`);
					assert.include(text, "](/metrics/revenue.md)");
					assert.strictEqual(
						text,
						(seed[COMPUTATION] as string)
							.replace("](metrics/", "](/metrics/")
							.replace("resource: references/", "resource: /references/"),
					);
				}).pipe(Effect.provide(on(seed)));
			}).pipe(Effect.provide(on(V02_PROJECT))),
		);
	});

	describe("a root index with a link and a version fix (one edit per file)", () => {
		const INDEX_REL = "index.md";
		const BOTH: ProjectSeed = {
			...NON_CONCEPT_LINKS_PROJECT,
			[INDEX]: '---\nokf_version: "0.2"\n---\n\n# Root\n\n* [A](a.md)\n',
		};
		it.effect("plans exactly one edit for index.md, dry run included, and keeps its link as written", () =>
			Effect.gen(function* () {
				const bundle = yield* load;
				const planned = yield* planMigrationFixes(optionsFor(bundle));
				// A link in a root-level file resolves the same under both rules, so index.md is never a root-only source.
				assert.isFalse(
					migrationFindings(bundle, CONFIG, "0.3").some((f) => f.file === INDEX_REL && f.code === "root-relative-path"),
				);
				const forIndex = planned.edits.filter((e) => e.path === "index.md");
				assert.strictEqual(forIndex.length, 1);
				assert.deepStrictEqual(forIndex[0]?.fixes, ["okf-version"]);
				const dry = yield* applyMigrationFixes({ ...optionsFor(bundle), dryRun: true });
				assert.strictEqual(dry.edits.filter((e) => e.path === "index.md").length, 1);
				yield* apply(bundle);
				assert.strictEqual(yield* read(INDEX), '---\nokf_version: "0.3"\n---\n\n# Root\n\n* [A](a.md)\n');
			}).pipe(Effect.provide(on(BOTH))),
		);
	});

	describe("a link out of the bundle (#489)", () => {
		const OUTSIDE = "# Outside\n\nSee [a](a.md).\n";
		const LINKS_OUT = "links out of the bundle, so it is not written";
		/** A bundle on the real disk beside an `outside/` directory; the bundle is `dir/okf`. */
		const onDisk = (seed: ProjectSeed) =>
			Effect.gen(function* () {
				const dir = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-fix-")));
				yield* Effect.addFinalizer(() => Effect.promise(() => rm(dir, { recursive: true, force: true })));
				for (const [file, text] of Object.entries(seed)) {
					yield* Effect.promise(async () => {
						await mkdir(dirname(join(dir, file)), { recursive: true });
						await writeFile(join(dir, file), text);
					});
				}
				yield* Effect.promise(() => mkdir(join(dir, "outside"), { recursive: true }));
				yield* Effect.promise(() => writeFile(join(dir, "outside", "x.md"), OUTSIDE));
				return dir;
			});
		const text = (dir: string, file: string) => Effect.promise(() => readFile(join(dir, file), "utf8"));
		const seed: ProjectSeed = {
			...NON_CONCEPT_LINKS_PROJECT,
			"okf/index.md": '---\nokf_version: "0.2"\n---\n\n# Root\n\n* [A](a.md)\n',
		};
		/** Swap `okf/sub` for a link to a directory outside holding the same files (`dir/moved`). */
		const swapSubForLink = (dir: string) =>
			Effect.promise(async () => {
				await rename(join(dir, "okf", "sub"), join(dir, "moved"));
				await symlink(join(dir, "moved"), join(dir, "okf", "sub"));
			});
		const versionRefusal = (plan: { refused: ReadonlyArray<{ file: string; reason: string }> }) =>
			plan.refused.find((r) => r.file === "index.md" && r.reason.includes("link out of the bundle"));

		it.effect("a file under a directory that links out of the bundle is never fixed", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				yield* Effect.promise(() => symlink(join(dir, "outside"), join(dir, "okf", "notes")));
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				const plan = yield* applyMigrationFixes({ ...optionsFor(bundle), dryRun: false });
				assert.isFalse(plan.edits.some((e) => e.path.startsWith("notes/")));
				assert.isTrue(plan.edits.some((e) => e.path === "sub/README.md"));
				assert.strictEqual(yield* text(dir, "outside/x.md"), OUTSIDE);
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a symlink that stays inside the bundle is refused, never written through, and holds the version", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				yield* Effect.promise(() => symlink(join(dir, "okf", "sub", "README.md"), join(dir, "okf", "sub", "alias.md")));
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				const plan = yield* applyMigrationFixes({ ...optionsFor(bundle), dryRun: false });
				assert.isTrue(
					plan.refused.some(
						(r) =>
							r.file === "sub/alias.md" &&
							r.reason === "sub/alias.md is a link to sub/README.md, so it is not written; fix the file it points to",
					),
				);
				assert.isFalse(plan.edits.some((e) => e.path === "sub/alias.md"));
				// The target is fixed through its own path, and the alias's unfixed reference holds the version.
				assert.isTrue(plan.edits.some((e) => e.path === "sub/README.md"));
				assert.isFalse(plan.edits.some((e) => e.path === "index.md"));
				assert.strictEqual(yield* text(dir, "outside/x.md"), OUTSIDE);
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		const ALIAS_SEED: ProjectSeed = {
			...V03_PROJECT,
			"okf/index.md": '---\nokf_version: "0.2"\n---\n\n# Root\n',
			"okf/x.md": "---\ntype: note\n---\n\nRoot x\n",
			"okf/a/x.md": "---\ntype: note\n---\n\nA x\n",
			"okf/a/one.md": "---\ntype: note\n---\n\nSee [x](x.md).\n",
		};
		const aliasDir = () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(ALIAS_SEED);
				yield* Effect.promise(async () => {
					await mkdir(join(dir, "okf", "c"), { recursive: true });
					await symlink(join("..", "a", "one.md"), join(dir, "okf", "c", "alias.md"));
				});
				return dir;
			});

		it.effect("a link to a concept never rewrites the target's meaning (alias refused, target kept relative)", () =>
			Effect.gen(function* () {
				const dir = yield* aliasDir();
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				for (const dryRun of [true, false]) {
					const plan = yield* applyMigrationFixes({ ...optionsFor(bundle), dryRun });
					assert.isTrue(
						plan.refused.some((r) => r.file === "c/alias.md" && r.reason.includes("is a link to a/one.md")),
					);
					assert.isFalse(plan.edits.some((e) => e.path === "c/alias.md" || e.path === "a/one.md"));
					assert.isFalse(plan.edits.some((e) => e.path === "index.md"));
				}
				assert.include(yield* text(dir, "okf/a/one.md"), "[x](x.md)");
				assert.notInclude(yield* text(dir, "okf/a/one.md"), "(/x.md)");
				assert.include(yield* text(dir, "okf/index.md"), '"0.2"');
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a link made after the plan is refused at write time", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				const plan = yield* planMigrationFixes(optionsFor(bundle));
				yield* Effect.promise(async () => {
					await rename(join(dir, "okf", "sub", "b.md"), join(dir, "okf", "sub", "b2.md"));
					await symlink("b2.md", join(dir, "okf", "sub", "b.md"));
				});
				const written = yield* writeMigrationPlan(bundle, plan, false);
				assert.isFalse(written.edits.some((e) => e.path === "sub/b.md"));
				assert.isTrue(
					written.refused.some((r) => r.file === "sub/b.md" && r.reason.includes("is a link to sub/b2.md")),
				);
				assert.notInclude(yield* text(dir, "okf/sub/b2.md"), "(/");
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a dangling link reached through a directory link that stays inside is a link out, not an alias", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				const plan = yield* planMigrationFixes(optionsFor(bundle));
				assert.isTrue(plan.edits.some((e) => e.path === "sub/b.md"));
				// `sub` becomes a link to `sub-real`, where `b.md` is a link to a file that does not exist.
				yield* Effect.promise(async () => {
					await rename(join(dir, "okf", "sub"), join(dir, "okf", "sub-real"));
					await symlink(join(dir, "okf", "sub-real", "nothere.md"), join(dir, "okf", "sub-real", "b.md.tmp"));
					await rm(join(dir, "okf", "sub-real", "b.md"));
					await rename(join(dir, "okf", "sub-real", "b.md.tmp"), join(dir, "okf", "sub-real", "b.md"));
					await symlink("sub-real", join(dir, "okf", "sub"));
				});
				const written = yield* writeMigrationPlan(bundle, plan, false);
				assert.isFalse(written.edits.some((e) => e.path === "sub/b.md"));
				// The linking-out reason, not "is a link to sub-real/b.md": a dangling link on the way is an escape.
				assert.isTrue(written.refused.some((r) => r.file === "sub/b.md" && r.reason.includes(LINKS_OUT)));
				assert.isFalse(written.refused.some((r) => r.file === "sub/b.md" && r.reason.includes("is a link to")));
				assert.strictEqual(yield* text(dir, "outside/x.md"), OUTSIDE);
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a directory swapped for a link that stays inside is named by the file's real path and not written", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				const plan = yield* planMigrationFixes(optionsFor(bundle));
				assert.isTrue(plan.edits.some((e) => e.path === "sub/b.md"));
				yield* Effect.promise(async () => {
					await rename(join(dir, "okf", "sub"), join(dir, "okf", "sub-real"));
					await symlink("sub-real", join(dir, "okf", "sub"));
				});
				const written = yield* writeMigrationPlan(bundle, plan, false);
				assert.isFalse(written.edits.some((e) => e.path === "sub/b.md"));
				assert.isTrue(
					written.refused.some(
						(r) =>
							r.file === "sub/b.md" &&
							r.reason === "sub/b.md is a link to sub-real/b.md, so it is not written; fix the file it points to",
					),
				);
				assert.notInclude(yield* text(dir, "okf/sub-real/b.md"), "(/");
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect(
			"a directory linked out after the load is refused, a dry run reports it, and nothing outside is written",
			() =>
				Effect.gen(function* () {
					const dir = yield* onDisk(seed);
					const bundle = yield* Bundle.load({ root: join(dir, "okf") });
					yield* swapSubForLink(dir);
					const before = yield* Effect.promise(() =>
						Promise.all(
							["b.md", "README.md", "index.md", "log.md"].map((f) => readFile(join(dir, "moved", f), "utf8")),
						),
					);
					for (const dryRun of [true, false]) {
						const plan = yield* applyMigrationFixes({ ...optionsFor(bundle), dryRun });
						assert.isFalse(plan.edits.some((e) => e.path.startsWith("sub/")));
						assert.isTrue(plan.refused.some((r) => r.file === "sub/b.md" && r.reason === `sub/b.md ${LINKS_OUT}`));
						// The version fix is refused with its own coherent reason, naming the files that link out.
						const version = versionRefusal(plan);
						assert.isDefined(version);
						assert.include(version?.reason ?? "", "sub/README.md");
						assert.isFalse(plan.edits.some((e) => e.path === "index.md"));
					}
					const after = yield* Effect.promise(() =>
						Promise.all(
							["b.md", "README.md", "index.md", "log.md"].map((f) => readFile(join(dir, "moved", f), "utf8")),
						),
					);
					assert.deepStrictEqual(after, before);
				}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect(
			"a file edited between the plan and the write is refused, keeps the edit, and withholds the version",
			() =>
				Effect.gen(function* () {
					const dir = yield* onDisk(seed);
					const bundle = yield* Bundle.load({ root: join(dir, "okf") });
					const plan = yield* planMigrationFixes(optionsFor(bundle));
					assert.isTrue(plan.edits.some((e) => e.path === "sub/b.md"));
					const edited = `${yield* text(dir, "okf/sub/b.md")}\nAn edit made after the load.\n`;
					yield* Effect.promise(() => writeFile(join(dir, "okf", "sub", "b.md"), edited));
					const written = yield* writeMigrationPlan(bundle, plan, false);
					assert.strictEqual(yield* text(dir, "okf/sub/b.md"), edited);
					assert.isFalse(written.edits.some((e) => e.path === "sub/b.md"));
					const refusal = written.refused.find((r) => r.file === "sub/b.md");
					assert.include(refusal?.reason ?? "", "changed after the plan was made");
					assert.include(yield* text(dir, "okf/index.md"), 'okf_version: "0.2"');
					assert.isTrue(written.edits.some((e) => e.path === "sub/README.md"));
					// Control: an untouched file is written.
					const clean = yield* onDisk(seed);
					const cleanBundle = yield* Bundle.load({ root: join(clean, "okf") });
					const cleanWritten = yield* writeMigrationPlan(
						cleanBundle,
						yield* planMigrationFixes(optionsFor(cleanBundle)),
						false,
					);
					assert.deepStrictEqual(cleanWritten.refused, []);
				}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a rename that fails on the second file fails with the files already written named", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				const plan = yield* planMigrationFixes(optionsFor(bundle));
				const order = plan.edits.filter((e) => !e.fixes.includes("okf-version")).map((e) => e.path);
				assert.isAtLeast(order.length, 2);
				const fs = yield* FileSystem.FileSystem;
				let renames = 0;
				const faulty: FileSystem.FileSystem = {
					...fs,
					rename: (from, to) =>
						++renames >= 2
							? Effect.fail(
									PlatformErrorMod.systemError({
										_tag: "PermissionDenied",
										module: "FileSystem",
										method: "rename",
										pathOrDescriptor: String(to),
									}),
								)
							: fs.rename(from, to),
				};
				const error = yield* writeMigrationPlan(bundle, plan, false).pipe(
					Effect.provideService(FileSystem.FileSystem, faulty),
					Effect.flip,
				);
				assert.strictEqual(error._tag, "MigrationWriteError");
				assert.deepStrictEqual(error.written, [order[0]]);
				assert.strictEqual(error.file, order[1]);
				assert.include(error.message, `already written: ${order[0]}`);
				assert.include(yield* text(dir, "okf/index.md"), 'okf_version: "0.2"');
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		// `isConfinementRefusal` is the one test for a refusal: a root that is gone is a "confine" failure too (the
		// `realPath` of the root), but it is no link and no refusal, so it is an error and not a `refused` entry.
		it.effect("a bundle root that is gone at write time fails the write: it is not a refused link", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				const plan = yield* planMigrationFixes(optionsFor(bundle));
				assert.isAbove(plan.edits.length, 0, "control: the plan has edits to write");
				yield* Effect.promise(() => rm(join(dir, "okf"), { recursive: true }));
				const exit = yield* writeMigrationPlan(bundle, plan, false).pipe(Effect.result);
				if (Result.isSuccess(exit)) {
					assert.fail(`expected the write to fail, got refused ${JSON.stringify(exit.success.refused)}`);
				} else {
					assert.strictEqual(exit.failure._tag, "MigrationWriteError");
				}
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a bundle root that is gone when the plan reads the root index is not a link out", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				yield* Effect.promise(() => rm(join(dir, "okf"), { recursive: true }));
				const error = yield* Effect.flip(planMigrationFixes(optionsFor(bundle)));
				// The plan fails with the file-system error itself, not a `refused` entry worded as a link.
				assert.strictEqual(error._tag, "PlatformError");
				assert.strictEqual(error.reason._tag, "NotFound");
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a link swapped in between the plan and the write is refused before the write", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				const plan = yield* planMigrationFixes(optionsFor(bundle));
				assert.isTrue(plan.edits.some((e) => e.path === "sub/b.md"));
				yield* swapSubForLink(dir);
				const before = yield* text(dir, "moved/b.md");
				const dry = yield* writeMigrationPlan(bundle, plan, true);
				assert.strictEqual(dry, plan);
				const written = yield* writeMigrationPlan(bundle, plan, false);
				assert.strictEqual(yield* text(dir, "moved/b.md"), before);
				assert.isFalse(written.edits.some((e) => e.path.startsWith("sub/")));
				assert.deepStrictEqual(
					written.refused.filter((r) => r.file.startsWith("sub/")).map((r) => [r.file, r.code, r.reason]),
					plan.edits
						.filter((e) => e.path.startsWith("sub/"))
						.map((e) => [e.path, "root-relative-path", `${e.path} ${LINKS_OUT}`]),
				);
				// The version waits while a path fix was refused at write time, so index.md keeps its old declaration.
				assert.include(yield* text(dir, "okf/index.md"), 'okf_version: "0.2"');
				assert.isFalse(written.edits.some((e) => e.path === "index.md" && e.fixes.includes("okf-version")));
				const version = written.refused.find((r) => r.file === "index.md" && r.code === "okf-version-older");
				assert.include(version?.reason ?? "", "refused when they were written");
				// Control: nothing was refused at write time, so the same plan writes the version.
				const clean = yield* onDisk(seed);
				const cleanBundle = yield* Bundle.load({ root: join(clean, "okf") });
				const cleanPlan = yield* planMigrationFixes(optionsFor(cleanBundle));
				const cleanWritten = yield* writeMigrationPlan(cleanBundle, cleanPlan, false);
				assert.deepStrictEqual(cleanWritten.refused, []);
				assert.include(yield* text(clean, "okf/index.md"), 'okf_version: "0.3"');
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		/**
		 * A plan whose read of `sub/b.md` runs `swap` the instant before it reads (after the plan's own link check passed),
		 * and, when given, `undo` at the verdict's first look at the root. Both points are fixed by the kit's documented call
		 * order, not by counting: a confined `readText` is `realPath(root)`, the check, `open(real)`, the read, the check
		 * (it never resolves the root again), so the only `open` of the file is the read (the bundle was loaded before the
		 * hook was provided), and the next `realPath` of the root is the first call of the `checkConfined` that classifies
		 * the refusal. `state` says whether each ran, so a hook that
		 * never fired fails loudly instead of leaving a vacuous test.
		 */
		const raceAtPlanRead = (dir: string, swap: (target: string) => void, undo?: (target: string) => void) => {
			const target = realpathSync(join(dir, "okf", "sub", "b.md"));
			const root = join(dir, "okf");
			const state = { fired: false, undone: false };
			const platform = callHook((method, path) => {
				if (!state.fired) {
					if (method === "open" && path === target) {
						state.fired = true;
						swap(target);
					}
					return;
				}
				if (undo !== undefined && !state.undone && method === "realPath" && path === root) {
					state.undone = true;
					undo(target);
				}
			});
			return { platform, state, target };
		};
		const planUnderRace = (dir: string, race: ReturnType<typeof raceAtPlanRead>) =>
			Effect.gen(function* () {
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				return yield* planMigrationFixes(optionsFor(bundle)).pipe(Effect.provide(race.platform));
			});
		const swapForInBundleLink = (target: string) => {
			renameSync(target, join(dirname(target), "b2.md"));
			symlinkSync("b2.md", target);
		};

		it.effect(
			"a link that stays inside, swapped in during the plan's read, is named and does not block the version",
			() =>
				Effect.gen(function* () {
					const dir = yield* onDisk(seed);
					const race = raceAtPlanRead(dir, swapForInBundleLink);
					const plan = yield* planUnderRace(dir, race);
					assert.isTrue(race.state.fired, "the swap must land at the plan's read of sub/b.md");
					assert.deepStrictEqual(
						plan.refused.filter((r) => r.file === "sub/b.md").map((r) => r.reason),
						["sub/b.md is a link to sub/b2.md, so it is not written; fix the file it points to"],
					);
					assert.isUndefined(versionRefusal(plan), "an alias is not a link out of the bundle");
					assert.isFalse(plan.edits.some((e) => e.path === "sub/b.md"));
				}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a link out of the bundle swapped in during the plan's read is links-out and holds the version", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const race = raceAtPlanRead(dir, (target) => {
					rmSync(target);
					symlinkSync(join(dir, "outside", "x.md"), target);
				});
				const plan = yield* planUnderRace(dir, race);
				assert.isTrue(race.state.fired, "the swap must land at the plan's read of sub/b.md");
				assert.isTrue(plan.refused.some((r) => r.file === "sub/b.md" && r.reason === `sub/b.md ${LINKS_OUT}`));
				assert.include(versionRefusal(plan)?.reason ?? "", "sub/b.md");
				assert.strictEqual(yield* text(dir, "outside/x.md"), OUTSIDE);
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a swap undone before the verdict reads as changed while it was read, not as a link", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const race = raceAtPlanRead(dir, swapForInBundleLink, (target) => {
					rmSync(target);
					renameSync(join(dirname(target), "b2.md"), target);
				});
				const plan = yield* planUnderRace(dir, race);
				assert.isTrue(race.state.fired, "the swap must land at the plan's read of sub/b.md");
				assert.isTrue(race.state.undone, "the swap must be undone at the verdict's first look at the root");
				assert.deepStrictEqual(
					plan.refused.filter((r) => r.file === "sub/b.md").map((r) => r.reason),
					["sub/b.md changed while it was read; try again"],
				);
				assert.isUndefined(versionRefusal(plan), "a changed file is not a link out of the bundle");
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		/**
		 * After the load, `okf/sub` becomes a link to `okf/X`, which is inside the bundle, and `okf/X/b.md` becomes a link to
		 * `to`: the check refuses at the FIRST link (`sub`, whose target is inside), while the file's whole real path is `to`.
		 * Lexical arithmetic on the first link's target (`X` plus the rest of the path) reads this as an inside alias even
		 * when `to` is outside the bundle.
		 */
		const nestUnderInsideLink = (dir: string, to: string) =>
			Effect.promise(async () => {
				await mkdir(join(dir, "okf", "Y"), { recursive: true });
				await writeFile(join(dir, "okf", "Y", "real.md"), "---\ntype: note\n---\n\nInside\n");
				await rename(join(dir, "okf", "sub"), join(dir, "okf", "X"));
				await rm(join(dir, "okf", "X", "b.md"));
				await symlink(to, join(dir, "okf", "X", "b.md"));
				await symlink(join(dir, "okf", "X"), join(dir, "okf", "sub"));
			});

		it.effect("a link under a link, the lower one leaving the bundle, is a link out and holds the version", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				yield* nestUnderInsideLink(dir, join(dir, "outside", "x.md"));
				const plan = yield* planMigrationFixes(optionsFor(bundle));
				assert.deepStrictEqual(
					plan.refused.filter((r) => r.file === "sub/b.md").map((r) => r.reason),
					[`sub/b.md ${LINKS_OUT}`],
				);
				assert.include(versionRefusal(plan)?.reason ?? "", "sub/b.md");
				assert.isFalse(plan.edits.some((e) => e.path === "index.md"));
				assert.strictEqual(yield* text(dir, "outside/x.md"), OUTSIDE);
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a link under a link, both staying inside, names the true final location and is not a link out", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				yield* nestUnderInsideLink(dir, join(dir, "okf", "Y", "real.md"));
				const plan = yield* planMigrationFixes(optionsFor(bundle));
				assert.deepStrictEqual(
					plan.refused.filter((r) => r.file === "sub/b.md").map((r) => r.reason),
					["sub/b.md is a link to Y/real.md, so it is not written; fix the file it points to"],
				);
				assert.isUndefined(versionRefusal(plan), "an alias is not a link out of the bundle");
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a link to a root file whose name begins with two dots is an inside link, not a link out", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk({
					...V03_PROJECT,
					"okf/index.md": '---\nokf_version: "0.2"\n---\n\n# Root\n',
					"okf/x.md": "---\ntype: note\n---\n\nRoot x\n",
					"okf/..foo.md": "---\ntype: note\n---\n\nSee [x](x.md).\n",
				});
				yield* Effect.promise(async () => {
					await mkdir(join(dir, "okf", "a"), { recursive: true });
					await symlink(join("..", "..foo.md"), join(dir, "okf", "a", "alias.md"));
				});
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				const plan = yield* planMigrationFixes(optionsFor(bundle));
				assert.deepStrictEqual(
					plan.refused.filter((r) => r.file === "a/alias.md").map((r) => r.reason),
					["a/alias.md is a link to ..foo.md, so it is not written; fix the file it points to"],
				);
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a file linked out after the load is neither read nor written, and the version waits", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				yield* Effect.promise(async () => {
					await rm(join(dir, "okf", "sub", "README.md"));
					await symlink(join(dir, "outside", "x.md"), join(dir, "okf", "sub", "README.md"));
				});
				const plan = yield* applyMigrationFixes({ ...optionsFor(bundle), dryRun: false });
				assert.isFalse(plan.edits.some((e) => e.path === "sub/README.md"));
				assert.include(versionRefusal(plan)?.reason ?? "", "sub/README.md");
				assert.strictEqual(yield* text(dir, "outside/x.md"), OUTSIDE);
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a narrowed run reports a file linked out after the load instead of dropping it", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				yield* Effect.promise(async () => {
					await rm(join(dir, "okf", "sub", "README.md"));
					await symlink(join(dir, "outside", "x.md"), join(dir, "okf", "sub", "README.md"));
				});
				const plan = yield* planMigrationFixes(optionsFor(bundle, { only: ["root-relative-path"] }));
				const refusals = plan.refused.filter((r) => r.file === "sub/README.md");
				assert.deepStrictEqual(
					refusals.map((r) => r.reason),
					[`sub/README.md ${LINKS_OUT}, and any reference in it is unchecked`],
				);
				assert.deepStrictEqual(
					refusals.map((r) => r.code),
					["markdown-links-out"],
				);
				assert.isFalse(plan.edits.some((e) => e.path === "sub/README.md"));
				// Control: with the link gone the file is planned and nothing is refused for it.
				const fine = yield* onDisk(seed);
				const fineBundle = yield* Bundle.load({ root: join(fine, "okf") });
				const finePlan = yield* planMigrationFixes(optionsFor(fineBundle, { only: ["root-relative-path"] }));
				assert.isFalse(finePlan.refused.some((r) => r.file === "sub/README.md"));
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a subdirectory index linked out after the load is neither read nor written, and the version waits", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk(seed);
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				yield* Effect.promise(async () => {
					await rm(join(dir, "okf", "sub", "index.md"));
					await symlink(join(dir, "outside", "x.md"), join(dir, "okf", "sub", "index.md"));
				});
				const plan = yield* applyMigrationFixes({ ...optionsFor(bundle), dryRun: false });
				assert.isFalse(plan.edits.some((e) => e.path === "sub/index.md"));
				assert.include(versionRefusal(plan)?.reason ?? "", "sub/index.md");
				assert.strictEqual(yield* text(dir, "outside/x.md"), OUTSIDE);
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);

		it.effect("a root index linked out after the load is refused and the version is not declared outside", () =>
			Effect.gen(function* () {
				const dir = yield* onDisk({ ...V03_PROJECT, [INDEX]: V02_PROJECT[INDEX] as string });
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				yield* Effect.promise(async () => {
					await rm(join(dir, "okf", "index.md"));
					await symlink(join(dir, "outside", "x.md"), join(dir, "okf", "index.md"));
				});
				const plan = yield* applyMigrationFixes({ ...optionsFor(bundle), dryRun: false });
				assert.isFalse(plan.edits.some((e) => e.path === "index.md"));
				assert.include(versionRefusal(plan)?.reason ?? "", "index.md");
				assert.strictEqual(yield* text(dir, "outside/x.md"), OUTSIDE);
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);
	});

	it.effect("on the real disk a BOM root index keeps its first three bytes and changes only the value", () =>
		Effect.gen(function* () {
			const dir = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-fix-")));
			yield* Effect.addFinalizer(() => Effect.promise(() => rm(dir, { recursive: true, force: true })));
			const original = `\uFEFF${V02_PROJECT[INDEX] as string}`;
			const seed: ProjectSeed = { ...V03_PROJECT, [INDEX]: original };
			for (const [file, text] of Object.entries(seed)) {
				yield* Effect.promise(async () => {
					await mkdir(dirname(join(dir, file)), { recursive: true });
					await writeFile(join(dir, file), text);
				});
			}
			const bundle = yield* Bundle.load({ root: join(dir, "okf") });
			const plan = yield* applyMigrationFixes({ ...optionsFor(bundle), dryRun: false });
			assert.deepStrictEqual(plan.refused, []);
			const bytes = yield* Effect.promise(() => readFile(join(dir, INDEX)));
			assert.deepStrictEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
			assert.strictEqual(bytes.toString("utf8"), original.replace("'0.2'", "'0.3'"));
		}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
	);

	it.effect("on the real disk a BOM concept keeps exactly one BOM and changes only the inserted slash", () =>
		Effect.gen(function* () {
			const dir = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-fix-")));
			yield* Effect.addFinalizer(() => Effect.promise(() => rm(dir, { recursive: true, force: true })));
			const original = `\uFEFF${V02_PROJECT[COMPUTATION] as string}`;
			const seed: ProjectSeed = { ...V02_PROJECT, [COMPUTATION]: original };
			for (const [file, text] of Object.entries(seed)) {
				yield* Effect.promise(async () => {
					await mkdir(dirname(join(dir, file)), { recursive: true });
					await writeFile(join(dir, file), text);
				});
			}
			const bundle = yield* Bundle.load({ root: join(dir, "okf") });
			assert.isTrue(bundle.concepts.has(ID));
			const plan = yield* applyMigrationFixes({
				...optionsFor(bundle, { only: ["root-relative-path"] }),
				dryRun: false,
			});
			assert.deepStrictEqual(plan.refused, []);
			const bytes = yield* Effect.promise(() => readFile(join(dir, COMPUTATION)));
			assert.deepStrictEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
			assert.notDeepEqual([...bytes.subarray(3, 6)], [0xef, 0xbb, 0xbf]);
			assert.strictEqual(bytes.toString("utf8"), `\uFEFF${V03_PROJECT[COMPUTATION] as string}`);
		}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
	);

	describe("Markdown that is not a concept (#480)", () => {
		const LINKED = ["sub/README.md", "sub/b.md", "sub/index.md", "sub/log.md"];
		const seed = NON_CONCEPT_LINKS_PROJECT;
		const remaining = Effect.gen(function* () {
			const bundle = yield* load;
			const { sources } = yield* readMarkdownSources(bundle, { reserved: true });
			return migrationFindings(bundle, CONFIG, "0.3", sources);
		});

		it.effect("roots the non-concept links and the concept link, then declares the version", () =>
			Effect.gen(function* () {
				const plan = yield* apply(yield* load);
				assert.deepStrictEqual(plan.refused, []);
				assert.deepStrictEqual(
					plan.edits.map((e) => [e.path, e.fixes]),
					[
						["index.md", ["okf-version"]],
						["sub/README.md", ["root-relative-path"]],
						["sub/b.md", ["root-relative-path"]],
						["sub/index.md", ["root-relative-path"]],
						["sub/log.md", ["root-relative-path"]],
					],
				);
				for (const file of LINKED) {
					assert.strictEqual(yield* read(`okf/${file}`), (seed[`okf/${file}`] as string).replace("(a.md)", "(/a.md)"));
				}
				assert.isTrue((yield* read(INDEX)).includes('okf_version: "0.3"'));
				assert.deepStrictEqual(yield* remaining, []);
			}).pipe(Effect.provide(on(seed))),
		);

		it.effect("--only okf-version is refused while a README link stays root-only", () =>
			Effect.gen(function* () {
				const readme = {
					...seed,
					"okf/sub/b.md": (seed["okf/sub/b.md"] as string).replace("(a.md)", "(../a.md)"),
					"okf/sub/index.md": "# Sub\n\n* [B](b.md)\n",
					"okf/sub/log.md": "# Log\n\n## 2026-01-01\n\n* Linked [b](b.md).\n",
				};
				const plan = yield* Effect.gen(function* () {
					return yield* apply(yield* load, { only: ["okf-version"] });
				}).pipe(Effect.provide(on(readme)));
				assert.deepStrictEqual(plan.edits, []);
				assert.deepStrictEqual(
					plan.refused.map((r) => [r.file, r.reason]),
					[
						[
							"index.md",
							"1 reference(s) still resolve only from the bundle root; fix them first or run without --only/targets",
						],
					],
				);
			}),
		);

		it.effect("refuses the version fix while a Markdown file cannot be read", () =>
			Effect.gen(function* () {
				const plan = yield* apply(yield* load);
				assert.deepStrictEqual(
					plan.refused.map((r) => [r.file, r.code, r.reason]),
					[
						[
							"index.md",
							"okf-version-undeclared",
							"1 Markdown file(s) could not be read to check their links (unclosed or unparseable frontmatter): bad.md; fix them first",
						],
					],
				);
				assert.notInclude(
					plan.edits.map((e) => e.path),
					"index.md",
				);
				assert.strictEqual(yield* read(INDEX), seed[INDEX]);
			}).pipe(Effect.provide(on({ ...seed, "okf/bad.md": "---\ntitle: never closed\n\nbody\n" }))),
		);

		it.effect("a BOM on a README survives the fix", () =>
			Effect.gen(function* () {
				const dir = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "okfit-fix-")));
				yield* Effect.addFinalizer(() => Effect.promise(() => rm(dir, { recursive: true, force: true })));
				const original = `\uFEFF${seed["okf/sub/README.md"] as string}`;
				for (const [file, text] of Object.entries({ ...seed, "okf/sub/README.md": original })) {
					yield* Effect.promise(async () => {
						await mkdir(dirname(join(dir, file)), { recursive: true });
						await writeFile(join(dir, file), text);
					});
				}
				const bundle = yield* Bundle.load({ root: join(dir, "okf") });
				const plan = yield* applyMigrationFixes({ ...optionsFor(bundle), dryRun: false });
				assert.deepStrictEqual(plan.refused, []);
				const bytes = yield* Effect.promise(() => readFile(join(dir, "okf/sub/README.md")));
				assert.deepStrictEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
				assert.notDeepEqual([...bytes.subarray(3, 6)], [0xef, 0xbb, 0xbf]);
				assert.strictEqual(bytes.toString("utf8"), original.replace("(a.md)", "(/a.md)"));
			}).pipe(Effect.scoped, Effect.provide(TestPlatform)),
		);
	});
});
