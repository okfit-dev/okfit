import { assert, describe, it, vi } from "@effect/vitest";
import { MarkdownProse } from "@effected/markdown";
import { OkfitConfig } from "@okfit/core";
import { Effect, Option, Result, Schema } from "effect";
import { mergeResolvedConfig } from "../../src/config/severityLayers.js";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { repositoryLinter } from "../../src/repository/lint.js";
import { ROOT } from "../utils/bundle.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt, opened } from "../utils/engine.js";
import { lengthRule, ownStyle, withStyles, wordRule } from "../utils/styles.js";

// What a writing style costs: nothing while none is selected or every code of it is off, and one document's prose per edit
// of that document when one is. A build of the prose view is counted at the kit's own entry.

const A = `${ROOT}/a.md`;
const doc = (title: string, body: string) => `---\ntype: Note\ntitle: ${title}\n---\n\n# ${title}\n\n${body}\n`;
const SEED = {
	[A]: doc("A", "Do it in order to win."),
	[`${ROOT}/b.md`]: doc("B", "One two three four five six."),
	[`${ROOT}/c.md`]: doc("C", "Fine."),
	[`${ROOT}/index.md`]: "# Index\n\n* [A](a.md) - In order to test.\n",
};
const STYLES = ownStyle({ length: lengthRule(5), "in-order-to": wordRule("in order to", "to") });

/** The config the project's file `raw` gives and the plugins with `styles`, through the merge every front end uses. */
const givenOf = (raw: Record<string, unknown>, styles = STYLES) =>
	Effect.map(mergeResolvedConfig(undefined, Schema.decodeUnknownSync(OkfitConfig)(raw), styles), (config) => ({
		config,
		composition: withStyles(styles),
	}));

const started = (raw: Record<string, unknown>, styles = STYLES) =>
	Effect.gen(function* () {
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, yield* givenOf(raw, styles)))]);
		yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
		return engine;
	});
const edit = (engine: EngineShape, text: string) =>
	engine.dispatch(eventOf([opened(A, text)], { validate: [ROOT], tier: "edit" }));
const found = (engine: EngineShape) =>
	Effect.map(engine.bundleDiagnostics(ROOT), (byFile) =>
		[...byFile.entries()]
			.flatMap(([file, list]) =>
				list.filter(({ code }) => code.startsWith("style-")).map(({ code, severity }) => `${file} ${code} ${severity}`),
			)
			.sort(),
	);
const styleRuns = (outcome: EventOutcome) =>
	outcome.checkRuns.filter(({ id }) => id.startsWith("style-")).map(({ id, file }) => `${id} ${file}`);

/** Runs `body` with a count of the prose views built so far. */
const counting = <A, E, R>(body: (builds: () => number) => Effect.Effect<A, E, R>) =>
	Effect.acquireUseRelease(
		Effect.sync(() => vi.spyOn(MarkdownProse, "of")),
		(spy) => body(() => spy.mock.calls.length),
		(spy) => Effect.sync(() => spy.mockRestore()),
	);

describe("the cost of a writing style", () => {
	for (const [name, raw, styles] of [
		["no style is selected", {}],
		["the selection is none", { bundle: { style: "none" } }],
		["none is selected and both codes are on", { lint: { style_avoid: "warn", style_sentence_length: "warn" } }],
		[
			"one is selected and every code of it is off",
			{ bundle: { style: "own" }, lint: { style_avoid: "off", style_sentence_length: "off" } },
		],
		["the selected style has nothing to check", { bundle: { style: "own" } }, ownStyle({})],
	] as const) {
		it.effect(`no prose is built when ${name}, at the start or on an edit`, () =>
			counting((builds) =>
				Effect.gen(function* () {
					const engine = yield* started(raw, styles);
					yield* edit(engine, doc("A", "Done in order to win again."));
					assert.deepStrictEqual(yield* found(engine), []);
					assert.strictEqual(builds(), 0);
				}),
			).pipe(Effect.provide(enginePlatform(SEED))),
		);
	}

	it.effect("with one selected each concept's prose is built once, and an edit rebuilds that document's alone", () =>
		counting((builds) =>
			Effect.gen(function* () {
				const engine = yield* started({ bundle: { style: "own" } });
				assert.deepStrictEqual(yield* found(engine), [
					"a.md style-avoid warning",
					"a.md style-sentence-length info",
					"b.md style-sentence-length info",
				]);
				// Three concepts; both checks share one view, and the index is no concept.
				assert.strictEqual(builds(), 3);
				const outcome = yield* edit(engine, doc("A", "Do it to win."));
				assert.deepStrictEqual(styleRuns(outcome), ["style-avoid a.md", "style-sentence-length a.md"]);
				assert.strictEqual(builds(), 4);
				assert.deepStrictEqual(yield* found(engine), ["b.md style-sentence-length info"]);
			}),
		).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a file outside the bundles has no prose built and no style finding, whatever is selected", () =>
		counting((builds) =>
			Effect.gen(function* () {
				for (const bundle of [{}, { style: "own" }]) {
					const { config } = yield* givenOf({ bundle });
					const outside = repositoryLinter({ config, own: Option.none(), projectRoot: "/p" });
					const linted = yield* outside("README.md", "# T\n\nDo it in order to win this one.\n");
					assert.deepStrictEqual(linted, Result.succeed([]));
				}
				assert.strictEqual(builds(), 0);
			}),
		),
	);
});

describe("a style in the engine", () => {
	it.effect("a changed phrase or selection reruns its checks, and an unrelated config edit does not", () =>
		Effect.gen(function* () {
			const raw = { bundle: { style: "own" } };
			const engine = yield* started(raw);
			const reconfigure = (next: Record<string, unknown>, styles = STYLES) =>
				Effect.flatMap(givenOf(next, styles), (given) =>
					engine.dispatch(eventOf([givenBundle(inputsAt(ROOT, given))], { validate: [ROOT], tier: "edit" })),
				);
			assert.deepStrictEqual(styleRuns(yield* reconfigure({ ...raw, tags: { x: {} } })), []);
			// The same rules in another book, as after a reload of the plugin, are the same style.
			const reloaded = ownStyle({ length: lengthRule(5), "in-order-to": wordRule("in order to", "to") });
			assert.notStrictEqual(reloaded, STYLES);
			assert.deepStrictEqual(styleRuns(yield* reconfigure(raw, reloaded)), []);
			const other = ownStyle({ fine: wordRule("fine", "good") });
			yield* reconfigure(raw, other);
			assert.deepStrictEqual(yield* found(engine), ["c.md style-avoid warning"]);
			yield* reconfigure({}, other);
			assert.deepStrictEqual(yield* found(engine), []);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("a selection no style has is a config-unknown-key finding", () =>
		Effect.gen(function* () {
			const engine = yield* started({ bundle: { style: "plane" } });
			const all = [...(yield* engine.bundleDiagnostics(ROOT)).values()].flat();
			assert.deepStrictEqual(
				all.filter(({ code }) => code === "config-unknown-key").map(({ message }) => message),
				['Unknown style "plane" in bundle.style: no plugin has a style of that name (the styles are "local/own")'],
			);
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});
