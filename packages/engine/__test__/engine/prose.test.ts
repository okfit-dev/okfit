import { assert, describe, it, vi } from "@effect/vitest";
import { MarkdownProse } from "@effected/markdown";
import type { DocumentProse, OkfitConfig } from "@okfit/core";
import { Facts, ProfileFacts } from "@okfit/core";
import { Effect } from "effect";
import type { EngineShape } from "../../src/engine/Engine.js";
import { makeGivenEngine } from "../../src/engine/Engine.js";
import type { EventOutcome } from "../../src/engine/events.js";
import { ROOT, sessionConfig } from "../utils/bundle.js";
import { probe } from "../utils/checks.js";
import { NO_GIT_CHECKS, committing, enginePlatform, eventOf, givenBundle, inputsAt, opened } from "../utils/engine.js";

// The prose of a concept as a fact: each reader sees its own document's, an edit reruns that document's readers alone, and
// nothing is built until a reader looks.

const A = `${ROOT}/a.md`;
const B = `${ROOT}/b.md`;

const concept = (type: string, title: string, body: string): string =>
	`---\ntype: ${type}\ntitle: ${title}\n---\n\n# ${title}\n\n${body}\n`;
const SEED = {
	[A]: concept("Runbook", "A", "It explains.\n\n## Steps\n\n1. Do it. Then stop."),
	[B]: concept("Runbook", "B", "Other text."),
	[`${ROOT}/plain.md`]: "# No concept\n\nText. More text.\n",
	[`${ROOT}/index.md`]: "# Index\n\n* [A](a.md) - It explains.\n",
};

const started = (config: OkfitConfig, look: (prose: DocumentProse | undefined, file: string) => void) =>
	Effect.gen(function* () {
		const reader = probe({
			id: "reads-prose",
			code: "footnote-undefined",
			scope: "document",
			reads: { prose: Facts.Prose },
			give: ({ file, values }) => {
				look(values.prose as DocumentProse | undefined, file ?? "");
				return [];
			},
		});
		const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS }, { checks: [reader.check] });
		yield* committing(engine, [givenBundle(inputsAt(ROOT, { config }))]);
		return { engine, first: yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" })) };
	});
const filesOf = (outcome: EventOutcome) => outcome.checkRuns.map(({ file }) => file ?? "").sort();
const edit = (engine: EngineShape, path: string, text: string) =>
	engine.dispatch(eventOf([opened(path, text)], { validate: [ROOT], tier: "edit" }));

describe("Facts.Prose", () => {
	it("is core's own: a profile's code is not handed it", () => {
		assert.isFalse("Prose" in ProfileFacts);
		assert.lengthOf(Object.keys(ProfileFacts), 14);
	});

	it.effect("gives a reader the sentences of its own concept by name, and nothing for a file that is none", () =>
		Effect.gen(function* () {
			const seen = new Map<string, ReadonlyArray<string> | undefined>();
			yield* started(sessionConfig(), (prose, file) => {
				seen.set(
					file,
					prose?.sentences.map(({ name, text }) => `${name}: ${text}`),
				);
			});
			assert.deepStrictEqual(seen.get("a.md"), [
				"heading: A",
				"explanation: It explains.",
				"heading: Steps",
				"procedure-step: Do it.",
				"procedure-step: Then stop.",
			]);
			assert.isTrue(seen.has("plain.md"));
			assert.isUndefined(seen.get("plain.md"));
			assert.isUndefined(seen.get("index.md"));
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);

	it.effect("an edit of one paragraph reruns that document's readers alone and builds its prose alone", () =>
		Effect.gen(function* () {
			let looking = true;
			const { engine, first } = yield* started(sessionConfig(), (prose) => looking && prose?.sentences);
			assert.deepStrictEqual(filesOf(first), ["a.md", "b.md", "index.md", "plain.md"]);
			const build = vi.spyOn(MarkdownProse, "of");
			try {
				const outcome = yield* edit(engine, A, SEED[A]?.replace("It explains.", "It explains more.") ?? "");
				assert.deepStrictEqual(filesOf(outcome), ["a.md"]);
				assert.strictEqual(build.mock.calls.length, 1);
				// A reader that does not look pays nothing.
				looking = false;
				yield* edit(engine, B, concept("Runbook", "B", "Changed."));
				assert.strictEqual(build.mock.calls.length, 1);
			} finally {
				build.mockRestore();
			}
		}).pipe(Effect.provide(enginePlatform(SEED))),
	);
});

describe("shape-section-words in the engine", () => {
	const configOf = (steps: Record<string, unknown>): OkfitConfig => ({
		...sessionConfig(),
		types: { Runbook: { shape: { sections: { steps: { heading: "Steps", required: false, ...steps } } } } },
	});
	const reported = (config: OkfitConfig) =>
		Effect.gen(function* () {
			const engine = yield* makeGivenEngine({ disabledChecks: NO_GIT_CHECKS });
			yield* committing(engine, [givenBundle(inputsAt(ROOT, { config }))]);
			yield* engine.dispatch(eventOf([], { validate: [ROOT], tier: "full" }));
			return [...(yield* engine.bundleDiagnostics(ROOT)).entries()].flatMap(([file, found]) =>
				found
					.filter(({ code }) => code === "shape-section-words")
					.map(({ severity, message, range }) => [file, severity, message, range?.line]),
			);
		}).pipe(Effect.provide(enginePlatform(SEED)));

	it.effect("reports a section under its min_words, and builds no prose for a shape that declares none", () =>
		Effect.gen(function* () {
			const build = vi.spyOn(MarkdownProse, "of");
			try {
				assert.deepStrictEqual(yield* reported(configOf({})), []);
				assert.strictEqual(build.mock.calls.length, 0);
				assert.deepStrictEqual(yield* reported(configOf({ min_words: 5 })), [
					["a.md", "warning", 'Section "Steps" holds 4 words; its shape asks for at least 5', 9],
				]);
				assert.strictEqual(build.mock.calls.length, 1);
			} finally {
				build.mockRestore();
			}
		}),
	);
});
