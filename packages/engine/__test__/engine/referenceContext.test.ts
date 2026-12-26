import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import type { Engine } from "../../src/engine/Engine.js";
import { makeEngineWith } from "../../src/engine/Engine.js";
import { SET_TREE, note } from "../fixtures/folderValidate.js";
import { NO_GIT_CHECKS, edited, eventOf, opened } from "../utils/engine.js";
import { added, folderAt } from "../utils/folders.js";
import { addAndValidateAll, committing, platformOver, recordingPlatform, validating } from "../utils/folderValidate.js";
import { withDir } from "../utils/git.js";
import { writeTree } from "../utils/set.js";

const build = () => makeEngineWith({ disabledChecks: NO_GIT_CHECKS });

const RENAMED = note().replace("title: Idea", "title: Renamed");

/** The titles of the concepts of the bundle named `name` that the references of the bundle at `root` can land in. */
const titlesIn = (engine: Engine, root: string, name: string) =>
	Effect.map(engine.referenceContext(root), (context) =>
		[...Option.getOrThrow(context).loaded.values()]
			.filter((entry) => entry.name === name)
			.flatMap(({ bundle }) => [...bundle.concepts.values()].map((concept) => concept.frontmatter.title)),
	);

describe("Engine.referenceContext", () => {
	it.effect("an unsaved edit in a sibling bundle is seen, before that bundle was validated and after", () =>
		withDir("okfit-refs-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const engine = yield* build();
				const aa = join(dir, "cc/aa");
				const bb = join(dir, "cc/bb");
				const file = join(bb, "ideas/x.md");
				yield* engine.dispatch(eventOf([added(folderAt(dir))], { validate: "none" }));
				// Control: with no buffer the file on disk is what is read.
				assert.deepStrictEqual(yield* titlesIn(engine, aa, "bb"), ["Idea"]);
				yield* committing(engine, [opened(file, RENAMED)]);
				assert.isTrue(Option.isNone(yield* engine.bundle(bb)), "control: the sibling has no result");
				assert.deepStrictEqual(yield* titlesIn(engine, aa, "bb"), ["Renamed"]);

				yield* validating(engine, [bb], "edit", { changes: [edited(file, RENAMED.replace("Renamed", "Again"))] });
				assert.deepStrictEqual(yield* titlesIn(engine, aa, "bb"), ["Again"]);
			}),
		).pipe(Effect.provide(platformOver())),
	);

	it.effect("a validated sibling is answered from its last run, and a bundle no reference reaches is not read", () => {
		const calls: Array<string> = [];
		return withDir("okfit-refs-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const engine = yield* build();
				yield* addAndValidateAll(engine, dir);
				const aa = join(dir, "cc/aa");
				calls.length = 0;
				const context = Option.getOrThrow(yield* engine.referenceContext(aa));
				assert.deepStrictEqual([...context.loaded.values()].map((entry) => entry.name).sort(), ["aa", "bb"]);
				assert.deepStrictEqual([...context.references.keys()], ["bb"]);
				assert.deepStrictEqual(
					calls.filter((call) => call.endsWith(".md")),
					[],
				);
			}),
		).pipe(Effect.provide(recordingPlatform(calls)));
	});

	it.effect("answers while any folder reaches the root, and nothing for one that declares no reference", () =>
		withDir("okfit-refs-", (dir) =>
			Effect.gen(function* () {
				yield* writeTree(dir, SET_TREE);
				const engine = yield* build();
				const aa = join(dir, "cc/aa");
				const project = folderAt(dir);
				yield* engine.dispatch(eventOf([added(folderAt(aa)), added(project)], { validate: "none" }));
				assert.isTrue(Option.isSome(yield* engine.referenceContext(aa)));
				// The folder that decided is gone: the other one still holds the root.
				yield* engine.dispatch(eventOf([{ _tag: "FolderRemoved", folder: aa }], { validate: "none" }));
				assert.isTrue(Option.isSome(yield* engine.referenceContext(aa)));
				assert.isTrue(Option.isNone(yield* engine.referenceContext(join(dir, "cc/bb"))));
				yield* engine.dispatch(eventOf([{ _tag: "FolderRemoved", folder: dir }], { validate: "none" }));
				assert.isTrue(Option.isNone(yield* engine.referenceContext(aa)));
			}),
		).pipe(Effect.provide(platformOver())),
	);
});
