import { assert, describe, it } from "@effect/vitest";
import type { MemoryFileSystemFaults, MemoryFileSystemSeed } from "@effected/memfs";
import type { OkfitConfig } from "@okfit/core";
import { Diagnostic, DiagnosticFix } from "@okfit/core";
import { Effect, FileSystem, Option, PlatformError } from "effect";
import type { Engine } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { ApplyFixesOptions } from "../../src/fixes/apply.js";
import { applyFixes } from "../../src/fixes/apply.js";
import type { ConceptSignal } from "../../src/provenance/Trust.js";
import { SHAPE_CONFIG_TYPES, SHAPE_DOCUMENTS } from "../fixtures/shapes.js";
import { ROOT, moduleConcept } from "../utils/bundle.js";
import { NOW, NO_GIT_CHECKS, committing, enginePlatform, eventOf } from "../utils/engine.js";
import { entryOf } from "../utils/entry.js";
import { exact, givenWith } from "../utils/fixes.js";

// `applyFixes`: the plan over a real engine, and the guarded writes of it.

const LINT = {
	lint: {
		broken_links: "warn",
		markdown: { no_trailing_spaces: "warn", blanks_around_headings: "warn", no_multiple_blanks: "warn" },
	},
} as const satisfies Partial<OkfitConfig>;

const BAD = moduleConcept("A", "Body.   \n\n\n\n## Next\nText.");
const GOOD = moduleConcept("A", "Body.\n\n## Next\n\nText.");

/** A validated engine over the seed, and `applyFixes` on it. `wrap` stands between the two. */
const applying = (
	options: Partial<Omit<ApplyFixesOptions, "engine">> = {},
	config: Partial<OkfitConfig> = LINT,
	wrap: (engine: Engine) => Engine = (engine) => engine,
) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [givenWith(config)]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT] }));
		return yield* applyFixes({
			engine: wrap(engine),
			entry: entryOf(ROOT, "read-write"),
			now: NOW,
			tier: "full",
			dryRun: false,
			...options,
		});
	});

/** The engine with `then` run once the plan is made, before anything is written. */
const afterPlan =
	(then: Effect.Effect<unknown>) =>
	(engine: Engine): Engine => {
		let asked = 0;
		return {
			...engine,
			signals: (root) =>
				Effect.andThen(
					Effect.suspend(() => (++asked === 2 ? then : Effect.void)),
					engine.signals(root),
				),
		};
	};

const on = (seed: MemoryFileSystemSeed, faults?: MemoryFileSystemFaults) =>
	Effect.provide(enginePlatform(seed, faults === undefined ? {} : { faults }));

describe("applyFixes", () => {
	it.effect("fixes every file in rounds until nothing is left, and names the codes", () =>
		Effect.gen(function* () {
			const done = yield* applying();
			assert.deepStrictEqual(
				done.edits.map(({ path, codes }) => [path, codes]),
				[
					["a.md", ["markdown/blanks-around-headings", "markdown/no-multiple-blanks", "markdown/no-trailing-spaces"]],
					["index.md", ["markdown/no-trailing-spaces"]],
				],
			);
			assert.deepStrictEqual([done.refused, done.drifts, done.settled], [[], [], true]);
			assert.strictEqual(yield* exact("a.md"), GOOD);
			assert.strictEqual(yield* exact("index.md"), "# Index\n\nSee.\n");
		}).pipe(on({ [`${ROOT}/a.md`]: BAD, [`${ROOT}/b.md`]: GOOD, [`${ROOT}/index.md`]: "# Index\n\nSee.   \n" })),
	);

	it.effect("keeps CRLF line endings and a byte order mark, together and apart", () =>
		Effect.gen(function* () {
			yield* applying();
			assert.strictEqual(yield* exact("bom.md"), `\uFEFF${GOOD}`);
			assert.strictEqual(yield* exact("crlf.md"), GOOD.replaceAll("\n", "\r\n"));
			assert.strictEqual(yield* exact("both.md"), `\uFEFF${GOOD.replaceAll("\n", "\r\n")}`);
		}).pipe(
			on({
				[`${ROOT}/bom.md`]: `\uFEFF${BAD}`,
				[`${ROOT}/crlf.md`]: BAD.replaceAll("\n", "\r\n"),
				[`${ROOT}/both.md`]: `\uFEFF${BAD.replaceAll("\n", "\r\n")}`,
			}),
		),
	);

	it.effect("a dry run plans the same and writes nothing, in a read-only bundle too", () =>
		Effect.gen(function* () {
			const done = yield* applying({ dryRun: true, entry: entryOf(ROOT, "read") });
			assert.strictEqual(done.edits[0]?.text, GOOD);
			assert.strictEqual(yield* exact("a.md"), BAD);
		}).pipe(on({ [`${ROOT}/a.md`]: BAD })),
	);

	it.effect("a read-only bundle is refused before anything is planned", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(applying({ entry: entryOf(ROOT, "read") }));
			assert.strictEqual(error._tag, "BundleReadOnlyError");
			assert.strictEqual(yield* exact("a.md"), BAD);
		}).pipe(on({ [`${ROOT}/a.md`]: BAD })),
	);

	it.effect("files, codes and a namespace narrow it", () =>
		Effect.gen(function* () {
			const pathsOf = (options: Partial<ApplyFixesOptions>) =>
				Effect.map(applying({ ...options, dryRun: true }), ({ edits }) =>
					edits.map(({ path, codes }) => [path, codes.length]),
				);
			assert.deepStrictEqual(yield* pathsOf({ files: new Set(["b.md"]) }), [["b.md", 3]]);
			assert.deepStrictEqual(yield* pathsOf({ codes: ["markdown/no-trailing-spaces"] }), [
				["a.md", 1],
				["b.md", 1],
			]);
			assert.lengthOf(yield* pathsOf({ codes: ["markdown"] }), 2);
			assert.deepStrictEqual(yield* pathsOf({ codes: ["broken-links"] }), []);
			assert.deepStrictEqual(yield* pathsOf({ codes: [] }), []);
		}).pipe(on({ [`${ROOT}/a.md`]: BAD, [`${ROOT}/b.md`]: BAD })),
	);

	it.effect("never fixes a suppressed finding, and never applies a suggestion", () => {
		const quiet = moduleConcept("A", "<!-- okfit-disable-next-line markdown/no-trailing-spaces -->\nBody.   ");
		return Effect.gen(function* () {
			const done = yield* applying(
				{},
				{ ...LINT, types: SHAPE_CONFIG_TYPES(), lint: { ...LINT.lint, shape_section_missing: "warn" } },
			);
			assert.deepStrictEqual(done.edits, []);
			assert.strictEqual(yield* exact("a.md"), quiet);
		}).pipe(
			on({ [`${ROOT}/a.md`]: quiet, [`${ROOT}/runbook-missing.md`]: SHAPE_DOCUMENTS["runbook-missing.md"] ?? "" }),
		);
	});

	it.effect("a file changed between the plan and the write is refused and kept; the others are written", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const done = yield* applying(
				{},
				LINT,
				afterPlan(Effect.orDie(fs.writeFileString(`${ROOT}/a.md`, "someone else's"))),
			);
			assert.deepStrictEqual(
				done.refused.map(({ file, reason }) => [file, reason]),
				[["a.md", "a.md changed after the plan was made, so it is not written; run it again"]],
			);
			assert.deepStrictEqual(
				done.edits.map(({ path }) => path),
				["b.md"],
			);
			assert.strictEqual(yield* exact("a.md"), "someone else's");
			assert.strictEqual(yield* exact("b.md"), GOOD);
		}).pipe(on({ [`${ROOT}/a.md`]: BAD, [`${ROOT}/b.md`]: BAD })),
	);

	it.effect("nothing is written through a link, and a dry run says so too", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			yield* fs.symlink("a.md", `${ROOT}/link.md`);
			for (const dryRun of [true, false]) {
				const done = yield* applying({ dryRun, files: new Set(["link.md"]) });
				assert.deepStrictEqual(done.edits, []);
				assert.deepStrictEqual(
					done.refused.map(({ reason }) => reason),
					["link.md is a link to a.md, so it is not written; fix the file it points to"],
				);
			}
			assert.strictEqual(yield* exact("a.md"), BAD);
		}).pipe(on({ [`${ROOT}/a.md`]: BAD })),
	);

	it.effect("a file that turned into a link out of the bundle after the plan is refused", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const swap = Effect.gen(function* () {
				yield* fs.remove(`${ROOT}/a.md`);
				yield* fs.symlink("/repo/outside.md", `${ROOT}/a.md`);
			});
			const done = yield* applying({}, LINT, afterPlan(Effect.orDie(swap)));
			assert.deepStrictEqual(
				done.refused.map(({ reason }) => reason),
				["a.md links out of the bundle, so it is not written"],
			);
			assert.strictEqual(yield* fs.readFileString("/repo/outside.md"), BAD);
		}).pipe(on({ [`${ROOT}/a.md`]: BAD, "/repo/outside.md": BAD })),
	);

	it.effect("a write that fails names the files already written, and nothing is rolled back", () =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(applying());
			if (error._tag !== "FixWriteError") return assert.fail(error._tag);
			assert.deepStrictEqual([error.file, error.written], ["b.md", ["a.md"]]);
			assert.strictEqual(yield* exact("a.md"), GOOD);
			assert.strictEqual(yield* exact("b.md"), BAD);
		}).pipe(
			on(
				{ [`${ROOT}/a.md`]: BAD, [`${ROOT}/b.md`]: BAD },
				{
					rename: (_from, to) =>
						String(to).endsWith("b.md")
							? Effect.fail(
									PlatformError.systemError({ _tag: "NoSpace" as never, module: "FileSystem", method: "rename" }),
								)
							: undefined,
				},
			),
		),
	);

	it.effect("lists the concepts whose verification it ended, and only those", () =>
		Effect.gen(function* () {
			// A signal as the trust fact gives it; which text keeps a verification current is `Trust`'s own suite.
			let asked = 0;
			const signal = (integrity: string) => ({ integrity }) as ConceptSignal;
			const done = yield* applying({}, LINT, (engine) => ({
				...engine,
				signals: () =>
					Effect.sync(() => {
						const first = ++asked === 1;
						return Option.some(
							new Map([
								["a", signal(first ? "current" : "drifted")],
								["b", signal("current")],
								["c", signal("drifted")],
							]),
						);
					}),
			}));
			assert.lengthOf(done.edits, 3);
			assert.deepStrictEqual(done.drifts, ["a"]);
		}).pipe(on({ [`${ROOT}/a.md`]: BAD, [`${ROOT}/b.md`]: BAD, [`${ROOT}/c.md`]: BAD })),
	);

	it.effect("a fix that would change what a concept attests is refused, whichever check gave it", () => {
		const attested = BAD.replace(
			"title: A\n",
			"title: A\nverified:\n  - by: human:ann\n    at: 2026-03-01T00:00:00Z\n",
		);
		const rewriting = (from: string, to: string) => (engine: Engine) => ({
			...engine,
			fixes: (root: string) =>
				Effect.map(engine.fixes(root), (found) =>
					found.map((one) => {
						const [first] = one.diagnostics;
						const offset = one.text.indexOf(from);
						if (first?.fix === undefined || offset < 0) return { ...one, diagnostics: [] };
						const edits = [{ offset, length: from.length, content: to }];
						const fix = DiagnosticFix.make({ title: "Rewrite", safe: true, edits });
						return { ...one, diagnostics: [Diagnostic.make({ ...first, code: "acme/x", fix })] };
					}),
				),
		});
		return Effect.gen(function* () {
			const done = yield* applying({}, LINT, rewriting("human:ann", "human:bob"));
			assert.deepStrictEqual(done.edits, []);
			assert.deepStrictEqual(done.refused, [
				{
					file: "a.md",
					codes: ["acme/x"],
					reason:
						"a.md has a fix that changes verified, generated or a recorded digest, so it is not written; fix it by hand",
				},
			]);
			assert.strictEqual(yield* exact("a.md"), attested);
			// Another key of the frontmatter is the check's to fix.
			assert.lengthOf((yield* applying({ dryRun: true }, LINT, rewriting("title: A", "title: B"))).edits, 1);
		}).pipe(on({ [`${ROOT}/a.md`]: attested }));
	});

	it.effect("closes the documents it opened, so the next validation reads the disk", () =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [givenWith(LINT)]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT] }));
			const options = { engine, entry: entryOf(ROOT, "read-write"), now: NOW, tier: "full" } as const;
			yield* applyFixes({ ...options, dryRun: true });
			yield* engine.dispatch(eventOf([], { validate: [ROOT] }));
			assert.strictEqual((yield* engine.fixes(ROOT))[0]?.text, BAD);
		}).pipe(on({ [`${ROOT}/a.md`]: BAD })),
	);

	it.effect("a file that is not UTF-8, or is gone or closed by then, is refused, and the others are written", () => {
		let closed = false;
		const denied = PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method: "open" });
		return Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const bytes = new Uint8Array([...new TextEncoder().encode(BAD), 0xff, 0x0a]);
			yield* fs.writeFile(`${ROOT}/latin.md`, bytes);
			const later = Effect.andThen(
				Effect.sync(() => {
					closed = true;
				}),
				Effect.orDie(fs.remove(`${ROOT}/gone.md`)),
			);
			for (const dryRun of [true, false]) {
				closed = false;
				yield* fs.writeFileString(`${ROOT}/gone.md`, BAD);
				const done = yield* applying({ dryRun }, LINT, afterPlan(later));
				assert.deepStrictEqual(
					done.refused.map(({ file, reason }) => [file, reason]),
					[
						["closed.md", "closed.md cannot be read (PermissionDenied), so it is not written"],
						["gone.md", "gone.md is not there any more, so it is not written"],
						["latin.md", "latin.md is not UTF-8 text, so it is not written"],
					],
				);
				assert.deepStrictEqual(
					done.edits.map(({ path }) => path),
					["a.md", "z.md"],
				);
			}
			assert.strictEqual(yield* exact("a.md"), GOOD);
			assert.deepStrictEqual(yield* fs.readFile(`${ROOT}/latin.md`), bytes);
		}).pipe(
			on(
				{ [`${ROOT}/a.md`]: BAD, [`${ROOT}/closed.md`]: BAD, [`${ROOT}/z.md`]: BAD },
				{ open: (file) => (closed && String(file).endsWith("closed.md") ? Effect.fail(denied) : undefined) },
			),
		);
	});

	it.effect("a file whose fixes keep changing each other is refused, and the others are written", () =>
		Effect.gen(function* () {
			const plain = moduleConcept("B");
			const done = yield* applying({}, LINT, (engine) => ({
				...engine,
				fixes: (root) =>
					Effect.map(engine.fixes(root), (found) => {
						const still = found.find(({ file }) => file === "b.md");
						const [first] = still?.diagnostics ?? [];
						if (still === undefined || first?.fix === undefined) return found;
						// The same spaces, one more at each round.
						const fix = DiagnosticFix.make({
							...first.fix,
							edits: [{ offset: still.text.length, length: 0, content: "x   " }],
						});
						return found.map((one) =>
							one === still ? { ...one, diagnostics: [Diagnostic.make({ ...first, fix })] } : one,
						);
					}),
			}));
			assert.deepStrictEqual(done.refused, [
				{
					file: "b.md",
					codes: ["markdown/no-trailing-spaces"],
					reason: "b.md has fixes that keep changing each other, so it is not written; fix it by hand",
				},
			]);
			assert.isFalse(done.settled);
			assert.strictEqual(yield* exact("a.md"), GOOD);
			assert.strictEqual(yield* exact("b.md"), `${plain}   `);
		}).pipe(on({ [`${ROOT}/a.md`]: BAD, [`${ROOT}/b.md`]: `${moduleConcept("B")}   ` })),
	);
});
