import { assert, describe, it } from "@effect/vitest";
import { MarkdownEdit } from "@effected/markdown";
import type { Diagnostic, OkfitConfig } from "@okfit/core";
import { Effect, FileSystem, Layer } from "effect";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import { ProfileResolver } from "../../src/profiles/resolver.js";
import { SHAPE_CONFIG_TYPES, SHAPE_DOCUMENTS } from "../fixtures/shapes.js";
import { ROOT, moduleConcept } from "../utils/bundle.js";
import { NO_GIT_CHECKS, committing, edited, enginePlatform, eventOf, validating } from "../utils/engine.js";
import { fixing, givenWith } from "../utils/fixes.js";

// `Engine.fixesIn`: the findings of one document that carry a fix, over the text the caller holds. `Engine.fixes`: those of
// the last validation. A profile's fix is third-party data, cleaned and checked where its finding is admitted.

const SPACES = { markdown: { no_trailing_spaces: "warn" } } as const;
const A = moduleConcept("A", "Body.   ");
const SEED = { [`${ROOT}/a.md`]: A, [`${ROOT}/b.md`]: moduleConcept("B") };

const engineWith = (config: Partial<OkfitConfig>, tier: "edit" | "full" = "full") =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [givenWith(config)]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier }));
		return engine;
	});

const applied = (text: string, found: ReadonlyArray<Diagnostic>) =>
	found.map(({ fix }) => MarkdownEdit.applyAll(text, fix?.edits ?? []));

describe("Engine.fixesIn", () => {
	it.effect("answers over the text it is given, not the one last validated, and moves no result", () =>
		Effect.gen(function* () {
			const engine = yield* engineWith({ lint: SPACES });
			assert.deepStrictEqual(applied(A, yield* engine.fixesIn(ROOT, "a.md", A)), [moduleConcept("A", "Body.")]);
			const moved = `${A}\nMore.   \n`;
			const over = yield* engine.fixesIn(ROOT, "a.md", moved);
			assert.lengthOf(over, 2);
			assert.isTrue(over.every(({ fix, severity }) => fix?.safe === true && severity === "warning"));
			assert.deepStrictEqual(yield* engine.fixesIn(ROOT, "a.md", moduleConcept("A")), []);
			const { changed } = yield* validating(engine);
			assert.strictEqual(changed.size, 0);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("leaves out a suppressed finding, one that is off and one that is off at the file", () =>
		Effect.gen(function* () {
			const engine = yield* engineWith({ lint: SPACES });
			const fixesOf = (comment: string) =>
				Effect.map(engine.fixesIn(ROOT, "a.md", moduleConcept("A", `${comment}\nBody.   `)), (found) => found.length);
			assert.strictEqual(yield* fixesOf("<!-- a comment -->"), 1);
			assert.strictEqual(yield* fixesOf("<!-- okfit-disable-next-line markdown/no-trailing-spaces -->"), 0);
			assert.strictEqual(yield* fixesOf("<!-- okfit-disable-file markdown/* -->"), 0);
			assert.deepStrictEqual(yield* (yield* engineWith({})).fixesIn(ROOT, "a.md", A), []);
			const there = yield* engineWith({
				lint: SPACES,
				overrides: { quiet: { files: ["okf/a.md"], lint: { markdown: { no_trailing_spaces: "off" } } } },
			});
			assert.deepStrictEqual(yield* there.fixesIn(ROOT, "a.md", A), []);
			assert.lengthOf(yield* there.fixesIn(ROOT, "b.md", A), 1);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("gives a missing section's insert as a suggestion, following the committed config", () => {
		const FILE = "runbook-missing.md";
		const TEXT = SHAPE_DOCUMENTS[FILE] ?? "";
		return Effect.gen(function* () {
			const config = { types: SHAPE_CONFIG_TYPES(), lint: { shape_section_missing: "warn" } } as const;
			const engine = yield* engineWith(config);
			const found = yield* engine.fixesIn(ROOT, FILE, TEXT);
			assert.deepStrictEqual(
				found.map(({ code, fix }) => [code, fix?.title, fix?.safe]),
				[["shape-section-missing", 'Insert section "Steps"', false]],
			);
			assert.deepStrictEqual(applied(TEXT, found), [TEXT.replace("## End state", "## Steps\n\n## End state")]);
			assert.deepStrictEqual(yield* engine.fixesIn(ROOT, FILE, "# No concept\n"), []);
			yield* committing(engine, [givenWith({ ...config, types: { Runbook: { shape: false } } })]);
			assert.deepStrictEqual(yield* engine.fixesIn(ROOT, FILE, TEXT), []);
		}).pipe(Effect.provide(enginePlatform({ [`${ROOT}/${FILE}`]: TEXT })));
	});

	it.effect("is empty for a root the engine holds nothing of", () =>
		Effect.gen(function* () {
			const engine = yield* engineWith({ lint: SPACES });
			assert.deepStrictEqual(yield* engine.fixesIn("/elsewhere", "a.md", A), []);
			assert.deepStrictEqual(yield* engine.fixes("/elsewhere"), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("is empty for a bundle that was never validated", () =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [givenWith({ lint: SPACES })]);
			assert.deepStrictEqual(yield* engine.fixesIn(ROOT, "a.md", A), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("is empty for a file the bundle does not load, and for a link in it or out of it", () =>
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			yield* fs.symlink("a.md", `${ROOT}/inside.md`);
			yield* fs.symlink("/repo/outside.md", `${ROOT}/out.md`);
			yield* fs.symlink("real", `${ROOT}/linked`);
			const engine = yield* engineWith({ lint: SPACES });
			assert.lengthOf(yield* engine.fixesIn(ROOT, "a.md", A), 1);
			for (const file of ["inside.md", "out.md", "linked/c.md", "node_modules/x.md", "not-saved.md", "../outside.md"])
				assert.deepStrictEqual(yield* engine.fixesIn(ROOT, file, A), [], file);
			// One that turned into a link since the bundle was read.
			yield* fs.remove(`${ROOT}/b.md`);
			yield* fs.symlink("a.md", `${ROOT}/b.md`);
			assert.deepStrictEqual(yield* engine.fixesIn(ROOT, "b.md", A), []);
		}).pipe(
			Effect.provide(
				enginePlatform({
					...SEED,
					"/repo/outside.md": A,
					[`${ROOT}/node_modules/x.md`]: A,
					[`${ROOT}/real/c.md`]: A,
				}),
			),
		),
	);
});

describe("Engine.fixes", () => {
	it.effect("answers the last validation: each file with a fix, and the text its findings are of", () =>
		Effect.gen(function* () {
			const engine = yield* engineWith({ lint: SPACES });
			const [only, ...rest] = yield* engine.fixes(ROOT);
			assert.lengthOf(rest, 0);
			assert.deepStrictEqual([only?.file, only?.text, only?.diagnostics.length], ["a.md", A, 1]);
			yield* committing(engine, [edited(`${ROOT}/a.md`, "no spaces")]);
			assert.strictEqual((yield* engine.fixes(ROOT))[0]?.text, A);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("no report carries it", () =>
		Effect.gen(function* () {
			const engine = yield* engineWith({ lint: SPACES });
			const reported = [...(yield* engine.bundleDiagnostics(ROOT)).values()].flat();
			assert.lengthOf(reported, 1);
			assert.isFalse("fix" in (reported[0] ?? {}));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

/** The diagnostics of `a.md` with what `run` gives as the fix of a profile check, from the report and over its own text. */
const profileFixes = (
	run: Parameters<typeof fixing>[0],
	options?: Parameters<typeof fixing>[1],
	then: (engine: Effect.Success<ReturnType<typeof makeGivenEngine>>) => Effect.Effect<unknown> = () => Effect.void,
) =>
	Effect.gen(function* () {
		const profile = yield* ProfileResolver.use((resolver) => resolver.resolve("fx"));
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [givenWith({}, profile)]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		const reported = ((yield* engine.bundleDiagnostics(ROOT)).get("a.md") ?? []).length;
		yield* then(engine);
		return {
			reported,
			stored: (yield* engine.fixes(ROOT)).flatMap(({ diagnostics }) => diagnostics),
			over: yield* engine.fixesIn(ROOT, "a.md", A),
			moved: yield* engine.fixesIn(ROOT, "a.md", `${A}.`),
		};
	}).pipe(
		Effect.provide(
			Layer.mergeAll(
				enginePlatform({ [`${ROOT}/a.md`]: A }),
				ProfileResolver.layer({ builtins: [fixing(run, options)] }),
			),
		),
	);

const GOOD = { title: "Shout", edits: [{ offset: 0, length: 0, content: "x" }], safe: true };

describe("the fix of a profile check's finding", () => {
	it.effect("is there, built with the profile API or as plain data", () =>
		Effect.gen(function* () {
			for (const make of [
				(api: Parameters<Parameters<typeof fixing>[0]>[0]) => api.DiagnosticFix.make(GOOD),
				() => GOOD,
			]) {
				const found = yield* profileFixes((api) => [{ fix: make(api) }]);
				for (const list of [found.stored, found.over, found.moved]) {
					assert.lengthOf(list, 1);
					assert.strictEqual(list[0]?.fix?.title, "Shout");
				}
			}
		}),
	);

	it.effect("has a plain title and a text that keeps its lines and nothing a reader cannot see", () =>
		Effect.gen(function* () {
			const [esc, rlo] = [String.fromCodePoint(0x1b), String.fromCodePoint(0x202e)];
			const { stored } = yield* profileFixes(() => [
				{
					fix: {
						title: `Do ${esc}[31m${rlo}it\nnow`,
						edits: [{ offset: 0, length: 0, content: `  a${rlo}b\r\n\tc${esc}\n` }],
						safe: true,
						group: "markdown",
					},
				},
			]);
			assert.strictEqual(stored[0]?.fix?.title, "Do [31mit now");
			assert.strictEqual(stored[0]?.fix?.edits[0]?.content, "  ab\r\n\tc\n");
			// The markdown rules' own policy is not another check's to use.
			assert.isUndefined(stored[0]?.fix?.group);
		}),
	);

	it.effect("is dropped when it is ill formed, and the finding is kept", () =>
		Effect.gen(function* () {
			const bad: ReadonlyArray<unknown> = [
				"a string",
				null,
				{},
				{ ...GOOD, title: 1 },
				{ ...GOOD, title: "\n" },
				{ ...GOOD, safe: "yes" },
				{ ...GOOD, edits: [] },
				{ ...GOOD, edits: "none" },
				{ ...GOOD, edits: [null] },
				{ ...GOOD, edits: [{ offset: 0, length: 0 }] },
				{ ...GOOD, edits: [{ offset: A.length, length: 1, content: "" }] },
				{ ...GOOD, edits: [{ offset: -1, length: 1, content: "" }] },
				{ ...GOOD, edits: [{ offset: Number.NaN, length: 1, content: "" }] },
				{
					...GOOD,
					edits: [
						{ offset: 0, length: 3, content: "" },
						{ offset: 2, length: 2, content: "" },
					],
				},
			];
			const found = yield* profileFixes(() => bad.map((fix) => ({ fix })));
			assert.strictEqual(found.reported, bad.length);
			assert.deepStrictEqual([found.stored, found.over], [[], []]);
		}),
	);

	it.effect("is dropped when reading it throws, and the finding is kept", () =>
		Effect.gen(function* () {
			const no = (): never => {
				throw new Error("no");
			};
			const trap = new Proxy({}, { get: no, has: no, ownKeys: no, getOwnPropertyDescriptor: no });
			const getter = (of: object, key: string) => Object.defineProperty({ ...of }, key, { get: no, enumerable: true });
			const found = yield* profileFixes(() => [
				...[trap, getter(GOOD, "title"), getter(GOOD, "group"), { ...GOOD, edits: [trap] }].map((fix) => ({ fix })),
				{ fix: { ...GOOD, edits: [getter({ offset: 0, length: 0 }, "content")] } },
				{ fix: GOOD },
			]);
			assert.strictEqual(found.reported, 6);
			assert.lengthOf(found.stored, 1);
			assert.lengthOf(found.over, 1);
		}),
	);

	it.effect("of a check that runs no document alone is there only while the text is the one it ran over", () =>
		Effect.gen(function* () {
			for (const options of [
				{ scope: "bundle", kind: "memoized" },
				{ scope: "document", kind: "opaque" },
			] as const) {
				const found = yield* profileFixes(() => [{ fix: GOOD }], options);
				assert.lengthOf(found.stored, 1, options.kind);
				assert.lengthOf(found.over, 1, options.kind);
				assert.deepStrictEqual(found.moved, [], options.kind);
			}
		}),
	);

	it.effect("of a check that fails over the text is simply not there", () =>
		Effect.gen(function* () {
			const found = yield* profileFixes((_api, text) => {
				if (text !== A) throw new Error("no");
				return [{ fix: GOOD }];
			});
			assert.lengthOf(found.over, 1);
			assert.deepStrictEqual(found.moved, []);
		}),
	);
});
